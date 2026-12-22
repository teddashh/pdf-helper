"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const office = (payload) => runWorker("office.py", payload);

let work;
let modules = [];
let DECK;
let DECK2;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-office-"));
  modules = (await probe({ op: "lo_modules" })).modules;
  DECK = { path: path.join(work, "a.pptx"), name: "quarterly.pptx", kind: "pptx" };
  DECK2 = { path: path.join(work, "b.pptx"), name: "annex.pptx", kind: "pptx" };
  await probe({ op: "make_deck", path: DECK.path, titles: ["第一份 報告", "Page 2"] });
  await probe({ op: "make_deck", path: DECK2.path, titles: ["Annex"] });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section`);
  const row = found.rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

async function run(op, inputs, options = {}) {
  const out = outDir(op);
  return office({ op, outDir: out, inputs: Array.isArray(inputs) ? inputs : [inputs], options });
}

// Impress is the module the machine is expected to have; without it there is
// no office file this suite can convert at all. Checked inside each test
// because a test's options are read before the `before` hook has run.
const needsImpress = (t) =>
  modules.includes("impress") ? false : (t.skip("LibreOffice Impress is not installed"), true);

// --- what can be converted at all --------------------------------------------

test("a format nothing can open is refused before LibreOffice is started", async () => {
  const bogus = { path: DECK.path, name: "notes.xyz", kind: "xyz" };
  await assert.rejects(run("to_pdf", bogus), /not a format this can convert/);
});

test("a format whose module is missing names the package that would fix it", async () => {
  // Told what is installed, so the answer is the same on a bare machine and on
  // one where every module happens to be there.
  process.env.DOCTOOLS_LO_MODULES = "impress";
  try {
    const file = { path: DECK.path, name: "sample.docx", kind: "docx" };
    await assert.rejects(run("to_pdf", file), /libreoffice-writer/);
  } finally {
    delete process.env.DOCTOOLS_LO_MODULES;
  }
});

test("a spreadsheet is not converted into a presentation", async () => {
  const sheet = { path: DECK.path, name: "figures.xlsx", kind: "xlsx" };
  await assert.rejects(
    run("convert", sheet, { target: "pptx" }),
    /does not become a PPTX/
  );
});

test("a target format that does not exist is refused", async () => {
  await assert.rejects(run("convert", DECK, { target: "wordperfect" }), /choose a format/);
});

// --- converting to PDF --------------------------------------------------------

test("a presentation becomes a PDF with a page per slide", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", DECK);
  // The name it was uploaded under, not the content id it is stored under.
  assert.equal(result.files[0].name, "quarterly.pdf");
  assert.equal(pair(result.report, "Result", "Pages"), "2");
  const { pages } = await probe({ op: "dump", path: result.files[0].path });
  assert.match(pages[0].text, /第一份 報告/);
});

test("several files convert to several PDFs", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", [DECK, DECK2]);
  assert.equal(result.files.length, 2);
  assert.deepEqual(
    result.files.map((f) => f.name),
    ["quarterly.pdf", "annex.pdf"]
  );
  assert.equal(pair(result.report, "Result", "Files converted"), "2");
  assert.equal(pair(result.report, "Result", "Pages"), "3");
});

test("two files of the same name stay two downloads", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", [DECK, { ...DECK2, name: DECK.name }]);
  assert.deepEqual(
    result.files.map((f) => f.name),
    ["quarterly.pdf", "quarterly (2).pdf"]
  );
});

test("a display name cannot overwrite a later conversion with that private stem", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", [
    { ...DECK, name: "b.pptx" },
    { ...DECK2, name: "normal.pptx" },
  ]);
  assert.deepEqual(result.files.map((file) => file.name), ["b.pdf", "normal.pdf"]);
  assert.match((await probe({ op: "dump", path: result.files[0].path })).pages[0].text, /第一份 報告/);
  assert.match((await probe({ op: "dump", path: result.files[1].path })).pages[0].text, /Annex/);
});

test("they can be joined into one PDF in the order given", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", [DECK, DECK2], { combine: true });
  assert.equal(result.files.length, 1);
  assert.equal(pair(result.report, "Result", "Pages"), "3");
  const { pages, count } = await probe({ op: "dump", path: result.files[0].path });
  assert.equal(count, 3);
  assert.match(pages[0].text, /第一份 報告/);
  assert.match(pages[2].text, /Annex/);
});

test("a joined output may use the first converted file's name", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", [DECK, DECK2], {
    combine: true,
    outputName: "quarterly.pdf",
  });
  assert.deepEqual(result.files.map((file) => file.name), ["quarterly.pdf"]);
  assert.equal((await probe({ op: "dump", path: result.files[0].path })).count, 3);
});

test("joining is skipped when there is only one file to join", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("to_pdf", DECK, { combine: true, outputName: "just-one.pdf" });
  assert.equal(result.files.length, 1);
  assert.equal(result.files[0].name, "just-one.pdf");
});

// --- converting between office formats ---------------------------------------

test("a presentation converts to the other slide format", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("convert", DECK, { target: "odp" });
  assert.equal(result.files[0].name, "quarterly.odp");
  assert.equal(pair(result.report, "Result", "New format"), "ODP");
  assert.ok(result.files[0].bytes > 0);
});

test("the converted file can be given a name", async (t) => {
  if (needsImpress(t)) return;
  const result = await run("convert", DECK, { target: "odp", outputName: "board.odp" });
  assert.equal(result.files[0].name, "board.odp");
});

test("Office output names are corrected to the format actually written", async (t) => {
  if (needsImpress(t)) return;
  const pdf = await run("to_pdf", DECK, { outputName: "board.docx" });
  assert.equal(pdf.files[0].name, "board.pdf");
  const odp = await run("convert", DECK, { target: "odp", outputName: "board.pdf" });
  assert.equal(odp.files[0].name, "board.odp");
});
