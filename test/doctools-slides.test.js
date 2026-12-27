"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { execFileSync } = require("node:child_process");
const { runWorker, resolvePython } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const slides = (payload) => runWorker("slides.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-slides-"));
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

let seq = 0;
async function sourcePdf(pages, name) {
  const file = { path: path.join(work, `src-${seq++}.pdf`), name: name || "report.pdf", kind: "pdf" };
  await probe({ op: "make_sized", path: file.path, pages });
  return file;
}

async function convert(file, options = {}) {
  const out = outDir("deck");
  const result = await slides({ op: "from_pdf", outDir: out, inputs: [file], options });
  const deck = await probe({ op: "deck", path: result.files[0].path });
  return { result, deck };
}

test("every page becomes a slide", async () => {
  const file = await sourcePdf([[720, 540], [720, 540], [720, 540]]);
  const { result, deck } = await convert(file);
  assert.equal(deck.slides.length, 3);
  assert.equal(pair(result.report, "Result", "Slides"), "3");
});

test("the slide size comes from the page rather than a fixed 4:3", async () => {
  const file = await sourcePdf([[960, 540]]);
  const { result, deck } = await convert(file);
  assert.deepEqual([deck.width, deck.height], [960, 540]);
  assert.equal(pair(result.report, "Result", "Slide size"), "13.33 x 7.5 in");
});

test("a page the same shape as the slide fills it edge to edge", async () => {
  const file = await sourcePdf([[720, 540]]);
  const { deck } = await convert(file);
  assert.deepEqual(deck.slides[0].picture, [0, 0, 720, 540]);
});

test("a page of a different shape is centred rather than stretched", async () => {
  // A portrait page in a landscape deck: 540x720 fits at 0.75, so 405 wide.
  const file = await sourcePdf([[720, 540], [540, 720]]);
  const { deck } = await convert(file);
  assert.deepEqual(deck.slides[1].picture, [157.5, 0, 405, 540]);
});

test("the page text is carried across as speaker notes", async () => {
  const file = await sourcePdf([[720, 540], [720, 540]]);
  const { result, deck } = await convert(file);
  assert.match(deck.slides[0].notes, /page 1/);
  assert.match(deck.slides[1].notes, /page 2/);
  assert.equal(pair(result.report, "Speaker notes", "Slides with notes"), "2");
});

test("the notes can be left off", async () => {
  const file = await sourcePdf([[720, 540]]);
  const { result, deck } = await convert(file, { notes: false });
  assert.equal(deck.slides[0].notes, "");
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "Speaker notes"),
    false
  );
});

test("only the chosen pages are converted", async () => {
  const file = await sourcePdf([[720, 540], [720, 540], [720, 540]]);
  const { deck } = await convert(file, { pages: "3,1" });
  assert.equal(deck.slides.length, 2);
  // The order asked for is the order they come out in.
  assert.match(deck.slides[0].notes, /page 3/);
  assert.match(deck.slides[1].notes, /page 1/);
});

test("the rendering quality is reported and changes the file size", async () => {
  const file = await sourcePdf([[720, 540]]);
  const coarse = await convert(file, { dpi: 72 });
  const fine = await convert(file, { dpi: 300 });
  assert.equal(pair(fine.result.report, "Result", "Rendered at"), "300 dpi");
  assert.ok(
    fine.result.files[0].bytes > coarse.result.files[0].bytes,
    "300 dpi should not produce a smaller file than 72"
  );
});

test("a page too large to be a slide is refused with a reason", async () => {
  const file = await sourcePdf([[5000, 400]]);
  await assert.rejects(convert(file), /too large to be slides/);
});

test("the deck is named after the PDF unless told otherwise", async () => {
  const file = await sourcePdf([[720, 540]], "quarterly.pdf");
  const { result } = await convert(file);
  assert.equal(result.files[0].name, "quarterly.pptx");
  const named = await convert(file, { outputName: "board.pptx" });
  assert.equal(named.result.files[0].name, "board.pptx");
});

test("a deck output cannot keep a misleading extension", async () => {
  const file = await sourcePdf([[720, 540]]);
  const { result } = await convert(file, { outputName: "board.docx" });
  assert.equal(result.files[0].name, "board.pptx");
});

test("the result says the words on the slides cannot be edited", async () => {
  const file = await sourcePdf([[720, 540]]);
  const { result } = await convert(file);
  const note = section(result.report, "Note");
  assert.equal(note.type, "note");
  assert.match(cell(note.text), /cannot be edited/);
});

function inspectPython(file, script) {
  return execFileSync(resolvePython(), ["-c", "import sys\n" + script, file], { encoding: "utf8" });
}

test("editable slides preserve graphics, text styles, CJK, rotation and page order", async () => {
  const file = { path: path.join(work, "layout.pdf"), name: "layout.pdf", kind: "pdf" };
  inspectPython(file.path, `
import pymupdf as pdf
doc = pdf.open()
page = doc.new_page(width=300, height=200)
page.insert_text((26, 50), "Rotated", fontsize=16)
page.set_rotation(90)
doc.new_page()
page = doc.new_page(width=400, height=300)
page.draw_rect(page.rect, fill=(0, 1, 0), color=None)
page.insert_text((32, 60), "Title", fontname="hebo", fontsize=28, color=(0, 0, 1))
page.insert_text((32, 112), "繁體中文", fontname="china-t", fontsize=24)
doc.save(sys.argv[1])
`);
  const { result, deck } = await convert(file, { editableText: true, pages: "3,1", dpi: 72 });
  assert.equal(pair(result.report, "Editable text", "Slides with editable text"), "2");
  assert.equal(pair(result.report, "Speaker notes", "Slides with notes"), "2");
  assert.match(deck.slides[0].notes, /Title\n繁體中文/);
  assert.deepEqual(deck.slides[1].picture, [100, 0, 200, 300]);
  inspectPython(result.files[0].path, `
from io import BytesIO
from PIL import Image
from pptx import Presentation
deck = Presentation(sys.argv[1])
back, title, cjk = deck.slides[0].shapes
image = Image.open(BytesIO(back.image.blob)).convert('RGB')
assert image.getextrema() == ((0, 0), (255, 255), (0, 0)), 'original ink left under text'
assert title.text == "Title" and cjk.text == "繁體中文"
assert abs(title.left.pt - 32) < 0.1 and title.top.pt < 60 < (title.top + title.height) / 12700
font = title.text_frame.paragraphs[0].runs[0].font
assert font.bold and font.size.pt == 28 and str(font.color.rgb) == "0000FF"
assert 'a:ea' in cjk.element.xml
rotated = deck.slides[1].shapes[1]
assert rotated.text == 'Rotated' and rotated.rotation == 90
assert 245 < (rotated.left + rotated.width / 2) / 12700 < 260
assert 40 < (rotated.top + rotated.height / 2) / 12700 < 70
title.text = "Updated"
saved = BytesIO()
deck.save(saved)
assert Presentation(saved).slides[0].shapes[1].text == "Updated"
`);
});

test("editable conversion reports picture fallback and omits unverified text from notes", async () => {
  const file = { path: path.join(work, "unsafe.pdf"), name: "unsafe.pdf", kind: "pdf" };
  inspectPython(file.path, `
import pymupdf as pdf
doc = pdf.open()
for kind in ("hidden", "covered", "white", "scan", "clipped", "vertical", "overprinted"):
    page = doc.new_page(width=200, height=200)
    if kind == "scan":
        page.draw_circle((100, 100), 15, fill=(1, 0, 0))
        continue
    page.insert_text((165 if kind == "clipped" else 20, 100), "SECRET", fontsize=18,
                     render_mode=3 if kind == "hidden" else 0, rotate=90 if kind == "vertical" else 0,
                     color=(1, 1, 1) if kind == "white" else (0, 0, 0))
    if kind in ("covered", "overprinted"):
        page.draw_rect((15, 70, 145, 110), fill=(0, 0, 0))
    if kind == "overprinted":
        page.insert_text((20, 100), "PUBLIC", fontsize=18, color=(1, 1, 1))
doc.save(sys.argv[1])
`);
  const { result, deck } = await convert(file, { editableText: true });
  assert.equal(pair(result.report, "Editable text", "Picture-only pages"), "1, 2, 3, 4, 5, 6, 7");
  assert.ok(deck.slides.every((s) => s.notes === "" && s.picture));
  inspectPython(result.files[0].path, `
from pptx import Presentation
assert all(len(slide.shapes) == 1 for slide in Presentation(sys.argv[1]).slides)
`);
});

test("editable slides respect the notes switch", async () => {
  const file = await sourcePdf([[720, 540]]);
  const { result, deck } = await convert(file, { editableText: true, notes: false });
  assert.equal(pair(result.report, "Editable text", "Slides with editable text"), "1");
  assert.equal(deck.slides[0].notes, "");
});

test("editable decks reject excessively large selections before rendering", async () => {
  const file = { path: path.join(work, "many.pdf"), name: "many.pdf", kind: "pdf" };
  inspectPython(file.path, `
import pymupdf as pdf
doc = pdf.open()
for _ in range(501):
    doc.new_page(width=200, height=200)
doc.save(sys.argv[1])
`);
  await assert.rejects(convert(file, { editableText: true }), /up to 500 pages/);
});

test("a covered last digit cannot borrow ink from its neighbour in editable slides or notes", async () => {
  const file = { path: path.join(work, "masked.pdf"), name: "masked.pdf", kind: "pdf" };
  inspectPython(file.path, `
import pymupdf as pdf
doc = pdf.open()
for digit in ("9", "0"):
    page = doc.new_page(width=200, height=200)
    page.insert_text((15, 70), "PIN: 127" + digit, fontname="helv", fontsize=10)
    x = page.get_texttrace()[0]["chars"][-1][3][0]
    page.draw_rect(pdf.Rect(x, 30, 190, 110), fill=(1, 1, 1), color=None)
for dpi in (72, 144, 300):
    assert doc[0].get_pixmap(dpi=dpi).samples == doc[1].get_pixmap(dpi=dpi).samples
doc.save(sys.argv[1])
`);
  const { result, deck } = await convert(file, { editableText: true });
  assert.equal(pair(result.report, "Editable text", "Picture-only pages"), "1, 2");
  assert.ok(deck.slides.every((s) => s.picture && !s.notes));
  inspectPython(result.files[0].path, `
from pptx import Presentation
assert all(len(slide.shapes) == 1 for slide in Presentation(sys.argv[1]).slides)
`);
});
