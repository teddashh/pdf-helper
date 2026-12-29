"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { resolvePython, runWorker } = require("../lib/doctools/python");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "redaction-thumbnails-"));
const python = (code, ...args) => execFileSync(resolvePython(), ["-B", "-c", code, ...args]);
const source = { name: "sample.pdf", path: path.join(work, "sample.pdf"), kind: "pdf" };
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

test.before(() => {
  python(`
import pymupdf as pdf, sys

def thumbnail(doc, page):
    pix = page.get_pixmap(matrix=pdf.Matrix(0.5, 0.5))
    ref = doc.get_new_xref()
    doc.update_object(ref, f"<< /Type /XObject /Subtype /Image /Width {pix.width} /Height {pix.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 >>")
    doc.update_stream(ref, pix.samples)
    doc.xref_set_key(page.xref, "Thumb", f"{ref} 0 R")
    return ref

with pdf.open() as doc:
    page = doc.new_page()
    page.insert_text((30, 70), "A123456789", fontsize=28)
    old = thumbnail(doc, page)
    alias = doc.new_page()
    doc.xref_set_key(alias.xref, "Thumb", f"{old} 0 R")
    other = doc.new_page()
    other.insert_text((30, 70), "Other page", fontsize=28)
    thumbnail(doc, other)
    doc.save(sys.argv[1])
`, source.path);
});

for (const [script, op, options] of [
  ["pdf_editor.py", "apply", {items: [{type:"erase", page:1, x:10, y:20, w:300, h:70}]}],
  ["deident.py", "document", {style:"remove"}],
]) {
  test(script + " discards stale thumbnails and aliases, preserving independent previews", async () => {
    const bytes = fs.readFileSync(source.path);
    const outDir = fs.mkdtempSync(path.join(work, "result-"));
    const result = await runWorker(script, {op, options, inputs:[source], outDir});
    assert.deepEqual(fs.readFileSync(source.path), bytes);
    python(`
import pymupdf as pdf, sys

def preview(doc, page):
    kind, ref = doc.xref_get_key(doc.page_xref(page), "Thumb")
    assert kind == "xref"
    return doc.xref_stream(int(ref.split()[0]))

with pdf.open(sys.argv[1]) as before, pdf.open(sys.argv[2]) as after:
    stale = preview(before, 0)
    assert stale == preview(before, 1) and stale != preview(before, 2)
    assert "A123456789" not in after[0].get_text()
    for n in (0, 1):
        assert after.xref_get_key(after.page_xref(n), "Thumb")[0] == "null"
    assert all(after.xref_stream(x) != stale for x in range(1, after.xref_length()) if after.xref_is_stream(x))
    assert preview(before, 2) == preview(after, 2)
    assert before[2].get_pixmap().samples == after[2].get_pixmap().samples
`, source.path, result.files[0].path);
  });
}

test("dropping a stale thumbnail keeps artwork explicitly painted on another page", async () => {
  const file = {...source, path: path.join(work, "shared.pdf")};
  python(`
import pymupdf as pdf, sys
with pdf.open(sys.argv[1]) as doc:
    xref = int(doc.xref_get_key(doc.page_xref(0), "Thumb")[1].split()[0])
    doc[1].insert_image(pdf.Rect(10, 10, 310, 410), xref=xref)
    doc.save(sys.argv[2])
`, source.path, file.path);
  const result = await runWorker("deident.py", {
    op:"document", options:{style:"remove", pages:"1"}, inputs:[file],
    outDir:fs.mkdtempSync(path.join(work, "shared-")),
  });
  python(`
import pymupdf as pdf, sys
with pdf.open(sys.argv[1]) as before, pdf.open(sys.argv[2]) as after:
    assert after.xref_get_key(after.page_xref(1), "Thumb")[0] == "null"
    assert before[1].get_pixmap().samples == after[1].get_pixmap().samples
`, file.path, result.files[0].path);
});
