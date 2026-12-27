"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });

// Recognition is slow, so a document here is short and every test that can
// share one does.
const READ_MS = 240_000;

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-ocr-"));
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);
const zh = (v) => (v && typeof v === "object" ? v.zh : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section, got ${(report.sections || []).map((s) => cell(s.title))}`);
  return found;
}

const has = (report, title) => (report.sections || []).some((s) => cell(s.title) === title);

function pair(report, label) {
  const row = section(report, "Result").rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row, got ${section(report, "Result").rows.map((r) => cell(r[0]))}`);
  return row[1];
}

const LINES = ["PURCHASE ORDER 2026-0417", "Total due USD 12,480.00", "測試文件公司 採購單"];

// A page that was typed rather than scanned: covered in its own words, the way
// a written page is and a stamped scan is not.
const TYPED = Array.from(
  { length: 24 },
  (_, i) => `Clause ${i + 1}. This page was never scanned, and needs no reading at all.`
);

async function scanOf(options = {}) {
  const name = options.name || "scan.pdf";
  const file = path.join(outDir("src"), name);
  await probe({ op: "make_page_scan", path: file, lines: LINES, ...options });
  return { path: file, name, kind: options.imageOnly ? "png" : "pdf" };
}

function ocr(inputs, options = {}) {
  const out = outDir("ocr");
  return runWorker(
    "pdf_ocr.py",
    { op: "ocr", inputs, outDir: out, options },
    { timeoutMs: READ_MS }
  ).then((r) => ({ ...r, out }));
}

const readBack = (result, op = "dump") =>
  probe({ op, path: path.join(result.out, result.files[0].name) });

// One reading shared by the tests that only look at what came out of it.
let plain;

test.before(async () => {
  plain = await ocr([await scanOf()]);
});

// --- putting the words back --------------------------------------------------

test("a scan that had no text at all comes back searchable", { timeout: READ_MS }, async () => {
  const before = await probe({ op: "dump", path: (await scanOf()).path });
  assert.strictEqual(before.pages[0].text, "", "the fixture must be a picture, not text");
  const after = await readBack(plain);
  assert.match(after.pages[0].text, /PURCHASE ORDER/);
  assert.match(after.pages[0].text, /12,480/);
});

test("reads Chinese and English off the same page", { timeout: READ_MS }, async () => {
  const after = await readBack(plain);
  assert.match(after.pages[0].text, /測試文件公司/);
});

test("keeps a phrase together, so it can be searched as a phrase", { timeout: READ_MS }, async () => {
  // Chinese arrives a character or two at a time; written back one box at a
  // time, no phrase in it would ever be found.
  for (const needle of ["PURCHASE ORDER", "測試文件公司"]) {
    const { found } = await probe({
      op: "find_ink",
      path: path.join(plain.out, plain.files[0].name),
      text: needle,
    });
    assert.strictEqual(found.length, 1, `"${needle}" was not findable as one phrase`);
  }
});

test("puts the words exactly over the marks they came from", { timeout: READ_MS }, async () => {
  const file = path.join(plain.out, plain.files[0].name);
  const { found } = await probe({ op: "find_ink", path: file, text: "PURCHASE ORDER" });
  assert.ok(found[0].ink > 0.04, `found it over blank paper: ${found[0].ink}`);
  // The same measurement on a margin, to show the check can tell the difference.
  const blank = await probe({ op: "find_ink", path: file, rect: [20, 20, 140, 60] });
  assert.ok(blank.found[0].ink < 0.01, `the margin is not blank: ${blank.found[0].ink}`);
});

test("leaves the scan itself alone — the text is added, not drawn", { timeout: READ_MS }, async () => {
  const source = await scanOf();
  const before = fs.statSync(source.path).size;
  const result = await ocr([source]);
  const images = await probe({
    op: "page_images",
    path: path.join(result.out, result.files[0].name),
  });
  assert.strictEqual(images.pages[0].length, 1, "the picture of the page must survive");
  const after = fs.statSync(path.join(result.out, result.files[0].name)).size;
  assert.ok(after < before * 1.5, `the file grew from ${before} to ${after}`);
});

// --- pages that arrive the wrong way up --------------------------------------

for (const turn of [90, 180, 270]) {
  test(`reads a page fed in ${turn}° round, and puts the words back straight`, { timeout: READ_MS }, async () => {
    const result = await ocr([await scanOf({ turn, name: `turned-${turn}.pdf` })]);
    const file = path.join(result.out, result.files[0].name);
    const read = await probe({ op: "dump", path: file });
    assert.match(read.pages[0].text, /PURCHASE ORDER/, "sideways text was not read");
    const { found } = await probe({ op: "find_ink", path: file, text: "PURCHASE ORDER" });
    assert.ok(found.length, "it was read but cannot be found");
    assert.ok(found[0].ink > 0.04, `the words landed off the marks: ${found[0].ink}`);
    assert.strictEqual(cell(pair(result.report, "Sideways pages straightened")), "1");
  });
}

test("puts searchable text onto a page whose PDF metadata supplies its rotation", { timeout: READ_MS }, async () => {
  // The scan pixels are turned counter-clockwise and the PDF page is marked
  // /Rotate 90 clockwise, so the rendered page is visually upright.  This is
  // how scanners commonly store portrait pages without rewriting the image.
  const result = await ocr([
    await scanOf({ turn: 90, pageRotation: 90, name: "metadata-rotated.pdf" }),
  ]);
  const file = path.join(result.out, result.files[0].name);
  const read = await probe({ op: "dump", path: file });
  assert.strictEqual(read.pages[0].rotation, 90, "the worker must preserve /Rotate");
  assert.match(read.pages[0].text, /PURCHASE ORDER/, "the page was read but cannot be searched");
  const { found } = await probe({ op: "find_ink", path: file, text: "PURCHASE ORDER" });
  assert.ok(found.length, "the recognised phrase cannot be found");
  assert.ok(found[0].ink > 0.04, `the words landed off the marks: ${found[0].ink}`);
});

test("says nothing about straightening when nothing was crooked", { timeout: READ_MS }, () => {
  assert.strictEqual(
    section(plain.report, "Result").rows.some((r) => /Sideways/.test(cell(r[0]))),
    false
  );
});

// --- pages that already read -------------------------------------------------

test("leaves a page that can already be searched exactly as it was", { timeout: READ_MS }, async () => {
  const source = await scanOf({ textPages: [TYPED] });
  const result = await ocr([source]);
  assert.strictEqual(cell(pair(result.report, "Pages")), "2");
  assert.strictEqual(cell(pair(result.report, "Pages read")), "1");
  assert.strictEqual(cell(pair(result.report, "Pages already readable")), "1");
  assert.ok(has(result.report, "Pages that already had text"));
  const read = await probe({ op: "dump", path: path.join(result.out, result.files[0].name) });
  assert.strictEqual(read.pages[1].text, TYPED.join(""));
});

// The reason for measuring how much of the page its words cover rather than
// counting them: a filing stamp is real text, so a stamped scan looks written,
// and skipping it would leave the whole page unread.
test("still reads a scan that someone stamped a reference onto", { timeout: READ_MS }, async () => {
  const file = path.join(outDir("src"), "stamped.pdf");
  await probe({ op: "make_page_scan", path: file, lines: LINES });
  await probe({ op: "write_on", path: file, text: "RECEIVED 2026-08-19 · FILE 04-117" });
  const before = await probe({ op: "dump", path: file });
  assert.match(before.pages[0].text, /RECEIVED/, "the fixture must look written");

  const result = await ocr([{ path: file, name: "stamped.pdf", kind: "pdf" }]);
  assert.strictEqual(cell(pair(result.report, "Pages read")), "1");
  assert.match((await readBack(result)).pages[0].text, /PURCHASE ORDER/);
});

test("reads every page when told not to skip", { timeout: READ_MS }, async () => {
  const source = await scanOf({ textPages: [TYPED] });
  const result = await ocr([source], { skipPagesWithText: false });
  assert.strictEqual(cell(pair(result.report, "Pages read")), "2");
  assert.strictEqual(has(result.report, "Pages that already had text"), false);
});

// --- what it takes and what it makes -----------------------------------------

test("turns a photograph of a page into a searchable document", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf({ imageOnly: true, name: "receipt.png" })]);
  assert.strictEqual(result.files[0].name, "receipt_searchable.pdf");
  assert.match((await readBack(result)).pages[0].text, /PURCHASE ORDER/);
});

test("names the file after the document unless told otherwise", { timeout: READ_MS }, async () => {
  assert.strictEqual(plain.files[0].name, "scan_searchable.pdf");
  const named = await ocr([await scanOf()], { outputName: "contract.docx" });
  assert.strictEqual(named.files[0].name, "contract.pdf");
});

test("gives each document of a batch its own file", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf({ name: "one.pdf" }), await scanOf({ name: "two.pdf" })]);
  assert.deepStrictEqual(
    result.files.map((f) => f.name),
    ["one_searchable.pdf", "two_searchable.pdf"]
  );
  assert.strictEqual(cell(pair(result.report, "Pages")), "2");
});

test("saves the text on its own when asked", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf()], { saveText: true });
  const side = result.files.find((f) => f.name.endsWith(".txt"));
  assert.ok(side, `expected a text file, got ${result.files.map((f) => f.name)}`);
  assert.match(fs.readFileSync(path.join(result.out, side.name), "utf8"), /PURCHASE ORDER/);
});

test("does not write an empty text file when nothing was read", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf({ lines: [] })], { saveText: true });
  assert.strictEqual(result.files.length, 1);
});

// --- saying how it went ------------------------------------------------------

test("reports what it found, and how sure it was", { timeout: READ_MS }, () => {
  assert.ok(Number(cell(pair(plain.report, "Words found"))) >= 8);
  assert.match(cell(pair(plain.report, "Confidence")), /^\d+%$/);
  assert.ok(Number(cell(pair(plain.report, "Confidence")).replace("%", "")) > 70);
});

test("names the languages it looked for, in both languages", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf()], { languages: ["eng"] });
  assert.strictEqual(cell(pair(result.report, "Languages")), "English");
  assert.strictEqual(zh(pair(result.report, "Languages")), "英文");
});

test("says so plainly when a page yielded nothing", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf({ lines: [] })]);
  assert.strictEqual(cell(pair(result.report, "Words found")), "0");
  assert.match(cell(section(result.report, "No text was found").text), /200 dots per inch/);
  assert.strictEqual(has(result.report, "The reading is uncertain"), false);
});

test("still produces a file when it read nothing, so nothing is silently lost", { timeout: READ_MS }, async () => {
  const result = await ocr([await scanOf({ lines: [] })]);
  assert.strictEqual(result.files.length, 1);
  assert.ok(fs.existsSync(path.join(result.out, result.files[0].name)));
});

// --- refusing what it cannot do ----------------------------------------------

test("refuses a language it has no training for", { timeout: READ_MS }, async () => {
  const source = await scanOf();
  await assert.rejects(
    () => ocr([source], { languages: ["klingon"] }),
    /choose at least one language/
  );
});

test("refuses an explicitly empty language selection", { timeout: READ_MS }, async () => {
  const source = await scanOf();
  await assert.rejects(
    () => ocr([source], { languages: [] }),
    (error) => error.code === "no_language" && /at least one language/.test(error.message)
  );
});

test("refuses a file that is neither a document nor a picture", { timeout: READ_MS }, async () => {
  const junk = path.join(outDir("junk"), "notes.txt");
  fs.writeFileSync(junk, "just some words");
  await assert.rejects(
    () => ocr([{ path: junk, name: "notes.txt", kind: "txt" }]),
    /neither a PDF nor a picture/
  );
});

test("refuses an empty request rather than producing an empty file", { timeout: READ_MS }, async () => {
  await assert.rejects(() => ocr([]), /no input files/);
});

test("page 201 is searchable after 200 typed pages and has a measured outcome", {timeout: READ_MS}, async () => {
  const input=await scanOf({textPages:Array.from({length:200},()=>TYPED.slice(0,3))});
  const moved=await runWorker("pdf_pages.py",{
    op:"reorder",inputs:[input],outDir:outDir("moved"),options:{order:"2-201,1"},
  });
  const result=await ocr([{...moved.files[0],kind:"pdf"}]);
  const output=await readBack(result);
  assert.match(output.pages[200].text,/PURCHASE ORDER/);
  assert.equal(cell(pair(result.report,"Pages already readable")),"200");
  assert.equal(cell(pair(result.report,"Pages read")),"1");
  assert.equal(result.report.ocr[0].ranges.existing,"1-200");
  assert.equal(result.report.ocr[0].ranges.recognized,"201");
  assert.ok(result.report.ocr[0].confidence[201]>=70);
  assert.doesNotMatch(JSON.stringify(result.report),/PURCHASE ORDER|Clause 1/);
});

test("OCR limits work to selected pages, retains other pages and reports incomplete scope", {timeout: READ_MS},async()=>{
  const input=await scanOf({pages:2});
  const result=await ocr([input],{pages:"2"});
  const output=await readBack(result);
  assert.equal(output.pages[0].text,"");
  assert.match(output.pages[1].text,/PURCHASE ORDER/);
  assert.equal(result.report.ocr[0].ranges.excluded,"1");
  assert.equal(cell(pair(result.report,"Pages read")),"1");
  const retry=await ocr([{...result.files[0],kind:"pdf"}],{pages:"1"});
  const again=await readBack(retry);
  assert.ok(again.pages.every(p=>p.text.split("PURCHASE ORDER").length===2));
  await assert.rejects(ocr([input],{pages:"3"}));
});

test("no readable words marks a review page, even alongside searchable pages",{timeout: READ_MS},async()=>{
  const result=await ocr([await scanOf({lines:[],textPages:[TYPED]})]);
  assert.equal(result.report.ocr[0].ranges.empty,"1");
  assert.equal(result.report.ocr[0].ranges.existing,"2");
  assert.ok(has(result.report,"Pages to review"));
});
