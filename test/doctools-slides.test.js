"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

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
