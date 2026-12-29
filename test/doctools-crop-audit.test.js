"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const {PY_DIR, resolvePython} = require("../lib/doctools/python");

function audit(body) {
  return JSON.parse(execFileSync(resolvePython(), ["-B", "-c", `
import json
import pymupdf as pdf
import pdf_crop_audit as audit
from _worker import WorkerError
doc = pdf.open()
${body}
`], {cwd: PY_DIR, encoding:"utf8"}));
}

test("crop audit counts whole characters and outside paths across rotations without dirtying the source", () => {
  const rows = audit(`
doc.new_page().insert_text((24, 32), "Full sheet")
for angle in (0, 90, 180, 270):
    p = doc.new_page()
    p.set_mediabox(pdf.Rect(-30, 50, 290, 250))
    p.insert_text((8, 24), "A B")
    p.insert_text((95, 92), "W", fontsize=20)  # crosses the crop boundary
    p.insert_text((115, 114), "Visible")
    p.draw_line((86, 5), (86, 110))
    p.draw_rect((215, 164, 240, 187), fill=(0, 1, 0))
    p.draw_line((3, 90), (240, 90))
    p.insert_text((-100, 80), "ABC")  # outside even the media box
    p.set_cropbox(pdf.Rect(70, 50, 235, 150))
    p.set_rotation(angle)
    doc.xref_set_key(p.xref, "UserUnit", "2")
with pdf.open(stream=doc.tobytes(), filetype="pdf") as source:
    before = [source.xref_object(page.xref) for page in source]
    rows = audit.scan(source)
    assert not source.is_dirty
    assert [source.xref_object(page.xref) for page in source] == before
    print(json.dumps(rows))
`);
  assert.deepEqual(rows, [2,3,4,5].map(page => ({page,text:2,images:0,drawings:2})));
});

test("uniform image borders and empty margins stay clean, but outside detail is counted per placement", () => {
  const rows = audit(`
for detail in (False, True):
    p = doc.new_page(width=300, height=200)
    pix = pdf.Pixmap(pdf.csRGB, pdf.IRect(0, 0, 200, 120), False)
    pix.set_rect(pix.irect, (32, 128, 20))
    pix.set_rect(pdf.IRect(80, 32, 96, 70), (32, 128, 230)) # visible
    if detail:
        pix.set_rect(pdf.IRect(7, 5, 23, 20), (32, 128, 200))
    p.insert_image((30, 30, 230, 150), pixmap=pix)
    p.set_cropbox(pdf.Rect(90, 10, 285, 184))
    p.set_rotation(270)
print(json.dumps(audit.scan(doc)))
`);
  assert.deepEqual(rows,[{page:2,text:0,images:1,drawings:0}]);
});

test("uncropped pages skip analysis, exceeding the audit limit fails explicitly without partial results", () => {
  const result = audit(`
doc.new_page()
audit.MAX_CROPPED_PAGES = 1
assert not audit.scan(doc)
for i in range(2):
    page = doc.new_page()
    page.insert_text((12, 26), "outside")
    page.set_cropbox(pdf.Rect(60, 0, 450, 620))
try:
    audit.scan(doc)
except WorkerError as exc:
    print(json.dumps(exc.code))
`);
  assert.equal(result,"render_limit");
});

test("image margins share a document-wide probe budget and reject oversized raster sources", () => {
  const codes = audit(`
p = doc.new_page(width=240, height=200)
pix = pdf.Pixmap(pdf.csRGB, pdf.IRect(0, 0, 60, 60), False)
pix.set_rect(pix.irect, (20, 145, 72))
pix.set_rect(pdf.IRect(5, 5, 15, 15), (180, 60, 30))
p.insert_image((10, 10, 70, 70), pixmap=pix)
p.insert_image((140, 80, 200, 140), pixmap=pix)
p.set_cropbox(pdf.Rect(100, 20, 230, 185))
doc.fullcopy_page(0)
assert [row["images"] for row in audit.scan(doc)] == [1,1]
codes = []
for key in ("MAX_PROBES", "MAX_IMAGE_PIXELS"):
    before = getattr(audit, key)
    setattr(audit, key, 1)
    try:
        audit.scan(doc)
    except WorkerError as exc:
        codes.append(exc.code)
    finally:
        setattr(audit, key, before)
print(json.dumps(codes))
`);
  assert.deepEqual(codes, ["render_limit","render_limit"]);
});
