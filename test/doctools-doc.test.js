"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const doc = (payload) => runWorker("pdf_doc.py", payload);
const layout = (payload) => runWorker("pdf_layout.py", payload);

let work;
let THREE; // three pages reading "Page 1" ... "Page 3"
let REPORT; // headings at three sizes plus body text and a table
let HEAVY; // a page carrying a big photographic image

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-doc-"));
  THREE = { path: path.join(work, "three.pdf"), name: "three.pdf" };
  REPORT = { path: path.join(work, "report.pdf"), name: "report.pdf" };
  HEAVY = { path: path.join(work, "heavy.pdf"), name: "heavy.pdf" };
  await probe({ op: "make", path: THREE.path, pages: 3, label: "Page " });
  await probe({ op: "make_structured", path: REPORT.path });
  await probe({ op: "make_heavy", path: HEAVY.path });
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

const MM = 72 / 25.4;

// --- compress ---------------------------------------------------------------

test("a picture-heavy PDF comes out smaller", async () => {
  const before = fs.statSync(HEAVY.path).size;
  const { files, report } = await doc({
    op: "compress",
    inputs: [HEAVY],
    outDir: outDir("zip"),
    options: { imageDpi: 72, quality: 40 },
  });
  const after = fs.statSync(files[0].path).size;
  assert.ok(after < before, `expected under ${before} bytes, got ${after}`);
  assert.match(pair(report, "Result", "Saved"), /%/);
});

test("the pages still read the same after compressing", async () => {
  const { files } = await doc({
    op: "compress",
    inputs: [REPORT],
    outDir: outDir("zip-text"),
    options: { outputName: "archive.docx" },
  });
  assert.strictEqual(files[0].name, "archive.pdf");
  const { pages } = await probe({ op: "dump", path: files[0].path });
  assert.ok(pages[0].text.includes("Quarterly Report"), "the text survives");
});

test("a file that cannot be squeezed says so instead of pretending", async () => {
  // Running the tool twice is the case people actually hit: the second pass
  // has nothing left to take out.
  const once = await doc({ op: "compress", inputs: [THREE], outDir: outDir("zip-1"), options: {} });
  const { report } = await doc({
    op: "compress",
    inputs: [{ path: once.files[0].path, name: "three.pdf" }],
    outDir: outDir("zip-none"),
    options: {},
  });
  const note = (report.sections || []).find((s) => s.type === "note");
  assert.ok(note, "expected a note explaining there was no saving");
  assert.match(cell(note.text), /Keep the file you started with/);
});

test("metadata is only stripped when asked", async () => {
  const kept = await doc({ op: "compress", inputs: [REPORT], outDir: outDir("zip-meta"), options: {} });
  const stripped = await doc({
    op: "compress",
    inputs: [REPORT],
    outDir: outDir("zip-nometa"),
    options: { stripMetadata: true },
  });
  const [a, b] = await Promise.all([
    probe({ op: "inspect", path: kept.files[0].path }),
    probe({ op: "inspect", path: stripped.files[0].path }),
  ]);
  assert.ok(a.metadata.producer || a.metadata.format, "the producer line is normally left alone");
  assert.ok(!b.metadata.producer, "and cleared when stripping");
});

// --- bookmarks --------------------------------------------------------------

test("the outline is read off the headings", async () => {
  const { files, report } = await doc({
    op: "bookmark",
    inputs: [REPORT],
    outDir: outDir("toc"),
    options: {},
  });
  const { toc } = await probe({ op: "dump", path: files[0].path });
  assert.ok(toc.length >= 2, `expected at least two bookmarks, got ${toc.length}`);
  assert.strictEqual(toc[0][1], "Quarterly Report");
  assert.strictEqual(toc[0][0], 1, "the biggest heading is the top level");
  assert.strictEqual(toc[1][1], "Revenue");
  assert.strictEqual(toc[1][0], 2, "the next size down nests under it");
  assert.strictEqual(pair(report, "Result", "Bookmarks added"), String(toc.length));
});

test("a typed outline takes its depth from the indent", async () => {
  const { files } = await doc({
    op: "bookmark",
    inputs: [THREE],
    outDir: outDir("toc-typed"),
    // A `lines` field arrives as an array, which is what the form sends.
    options: {
      source: "typed",
      outline: ["Introduction | 1", "  Background | 2", "  Method | 2", "Results | 3"],
    },
  });
  const { toc } = await probe({ op: "dump", path: files[0].path });
  assert.deepStrictEqual(toc, [
    [1, "Introduction", 1],
    [2, "Background", 2],
    [2, "Method", 2],
    [1, "Results", 3],
  ]);
});

test("a full-width vertical bar is accepted, since that is what a Chinese keyboard types", async () => {
  const { files } = await doc({
    op: "bookmark",
    inputs: [THREE],
    outDir: outDir("toc-cjk"),
    options: { source: "typed", outline: ["第一章 緣起 ｜ 1", "  第一節 背景 ｜ 2"] },
  });
  const { toc } = await probe({ op: "dump", path: files[0].path });
  assert.deepStrictEqual(toc, [
    [1, "第一章 緣起", 1],
    [2, "第一節 背景", 2],
  ]);
});

test("an outline line missing its page number is refused, with the line number", async () => {
  await assert.rejects(
    () =>
      doc({
        op: "bookmark",
        inputs: [THREE],
        outDir: outDir("toc-bad"),
        options: { source: "typed", outline: ["Introduction | 1", "Results"] },
      }),
    /line 2/
  );
});

test("an outline pointing past the end of the document is refused", async () => {
  await assert.rejects(
    () =>
      doc({
        op: "bookmark",
        inputs: [THREE],
        outDir: outDir("toc-past"),
        options: { source: "typed", outline: ["Appendix | 40"] },
      }),
    /document has 3/
  );
});

test("a document with no headings says so rather than writing an empty outline", async () => {
  await assert.rejects(
    () => doc({ op: "bookmark", inputs: [THREE], outDir: outDir("toc-flat"), options: {} }),
    /type the outline instead/
  );
});

test("existing bookmarks can be kept and added to", async () => {
  const first = await doc({
    op: "bookmark",
    inputs: [THREE],
    outDir: outDir("toc-first"),
    options: { source: "typed", outline: ["Introduction | 1"] },
  });
  const second = await doc({
    op: "bookmark",
    inputs: [{ path: first.files[0].path, name: "three.pdf" }],
    outDir: outDir("toc-second"),
    options: { source: "typed", outline: ["Results | 3"], replace: false },
  });
  const { toc } = await probe({ op: "dump", path: second.files[0].path });
  assert.deepStrictEqual(toc, [
    [1, "Introduction", 1],
    [1, "Results", 3],
  ]);
});

// --- borders ----------------------------------------------------------------

test("a frame is drawn inside the edge of every page", async () => {
  const { files, report } = await layout({
    op: "border",
    inputs: [THREE],
    outDir: outDir("border"),
    options: { inset: 10, width: 2 },
  });
  assert.strictEqual(pair(report, "Result", "Pages framed"), "3");
  const { pages } = await probe({ op: "dump", path: files[0].path });
  assert.strictEqual(pages[0].text, "Page 1", "the content is untouched");
  // The frame sits 10 mm in, so the page edge itself stays white and the
  // inset line is dark.
  const [edge, line] = await Promise.all([
    probe({ op: "pixel", path: files[0].path, x: 0.01, y: 0.5 }),
    probe({ op: "pixel", path: files[0].path, x: (10 * MM) / 595, y: 0.5 }),
  ]);
  assert.ok(Math.min(...edge.colour) > 240, `the margin outside the frame is clear: ${edge.colour}`);
  assert.ok(Math.max(...line.colour) < 120, `the frame is drawn: ${line.colour}`);
});

test("a doubled frame draws a second line inside the first", async () => {
  const single = await layout({
    op: "border",
    inputs: [THREE],
    outDir: outDir("border-1"),
    options: { pages: "1", style: "solid", width: 2, inset: 10 },
  });
  const double = await layout({
    op: "border",
    inputs: [THREE],
    outDir: outDir("border-2"),
    options: { pages: "1", style: "double", width: 2, inset: 10 },
  });
  // Six points further in is between the two lines of the double frame and
  // inside the single one, so only the double has ink there.
  const x = (10 * MM + 6) / 595;
  const [one, two] = await Promise.all([
    probe({ op: "pixel", path: single.files[0].path, x, y: 0.5 }),
    probe({ op: "pixel", path: double.files[0].path, x, y: 0.5 }),
  ]);
  assert.ok(Math.min(...one.colour) > 240, `a single frame leaves this clear: ${one.colour}`);
  assert.ok(Math.max(...two.colour) < 200, `the second line lands here: ${two.colour}`);
});

test("rounded corners clear the corner itself", async () => {
  const { files } = await layout({
    op: "border",
    inputs: [THREE],
    outDir: outDir("border-round"),
    options: { pages: "1", width: 3, inset: 0, radius: 25 },
  });
  const [corner, middle] = await Promise.all([
    probe({ op: "pixel", path: files[0].path, x: 0.004, y: 0.003 }),
    probe({ op: "pixel", path: files[0].path, x: 0.5, y: 0.002 }),
  ]);
  assert.ok(Math.min(...corner.colour) > 240, `the corner is cut away: ${corner.colour}`);
  assert.ok(Math.max(...middle.colour) < 200, `but the top edge is drawn: ${middle.colour}`);
});

test("an inset wider than the page is refused", async () => {
  // 50 mm a side is 283 pt, which A4 absorbs but a receipt-sized page does not.
  const small = { path: path.join(work, "receipt.pdf"), name: "receipt.pdf" };
  await probe({ op: "make", path: small.path, pages: 1, label: "R", width: 200, height: 260 });
  await assert.rejects(
    () => layout({ op: "border", inputs: [small], outDir: outDir("border-bad"), options: { inset: 50 } }),
    /wider than the page/
  );
});

test("an unknown border style is refused", async () => {
  await assert.rejects(
    () => layout({ op: "border", inputs: [THREE], outDir: outDir("border-style"), options: { style: "wavy" } }),
    /unknown border style/
  );
});
