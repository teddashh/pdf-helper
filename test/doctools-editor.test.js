"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-editor-"));
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section, got ${(report.sections || []).map((s) => cell(s.title))}`);
  return found;
}

function has(report, title) {
  return (report.sections || []).some((s) => cell(s.title) === title);
}

function pair(report, label) {
  const row = section(report, "Result").rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row`);
  return cell(row[1]);
}

async function pdfOf(pages, name = "letter.pdf") {
  const file = path.join(outDir("src"), name);
  await probe({ op: "make_lines", path: file, pages });
  return { path: file, name, kind: "pdf" };
}

async function pngOf(name = "sign.png") {
  const file = path.join(outDir("src"), name);
  await probe({ op: "make_image", path: file, width: 120, height: 60 });
  return { path: file, name, kind: "png" };
}

function open(inputs) {
  const out = outDir("open");
  return runWorker("pdf_editor.py", { op: "open", inputs, outDir: out, options: {} }).then((r) => ({
    ...r,
    out,
  }));
}

function apply(inputs, items, options = {}) {
  const out = outDir("apply");
  return runWorker("pdf_editor.py", {
    op: "apply",
    inputs,
    outDir: out,
    options: { items, ...options },
  }).then((r) => ({ ...r, out }));
}

function layoutOf(result) {
  return JSON.parse(fs.readFileSync(path.join(result.out, "layout.json"), "utf8"));
}

function textOf(result) {
  return probe({ op: "dump", path: path.join(result.out, result.files[0].name) });
}

// --- laying a document out ---------------------------------------------------

test("renders a picture of every page and says how big each one is", async () => {
  const result = await open([await pdfOf([["Alpha"], ["Beta"]])]);
  const layout = layoutOf(result);
  assert.strictEqual(layout.pageCount, 2);
  assert.deepStrictEqual(layout.pages.map((p) => p.image), ["page-1.png", "page-2.png"]);
  assert.strictEqual(Math.round(layout.pages[0].width), 595);
  assert.strictEqual(Math.round(layout.pages[0].height), 842);
  for (const name of ["page-1.png", "page-2.png", "layout.json"]) {
    assert.ok(result.files.some((f) => f.name === name), `expected ${name}`);
  }
});

test("says where every piece of text on the page sits, so it can be clicked", async () => {
  const result = await open([await pdfOf([["Total due"]])]);
  const span = layoutOf(result).pages[0].text[0];
  assert.strictEqual(span.text, "Total due");
  assert.ok(span.x > 55 && span.x < 65, `x was ${span.x}`);
  assert.ok(span.w > 40, `w was ${span.w}`);
  assert.strictEqual(span.size, 13);
  assert.strictEqual(span.colour, "#000000");
});

test("refuses anything that is not a PDF", async () => {
  const picture = await pngOf();
  await assert.rejects(() => open([picture]), /choose the PDF you want to edit/);
});

test("lays out only the first pages of a very long document, and says so", async () => {
  const pages = Array.from({ length: 104 }, (_, i) => [`Page ${i + 1}`]);
  const result = await open([await pdfOf(pages)]);
  assert.strictEqual(layoutOf(result).pages.length, 100);
  assert.strictEqual(pair(result.report, "Pages"), "104");
  assert.strictEqual(pair(result.report, "Ready to edit"), "100");
  assert.match(cell(section(result.report, "Only the first pages are shown").text), /100 pages/);
});

// --- drawing what came back --------------------------------------------------

test("writes text where it was placed", async () => {
  const result = await apply(
    [await pdfOf([["Original"]])],
    [{ type: "text", page: 1, x: 60, y: 200, w: 300, h: 30, text: "Approved by Alex", size: 14 }]
  );
  const read = await textOf(result);
  assert.match(read.pages[0].text, /Approved by Alex/);
  assert.strictEqual(pair(result.report, "Text added"), "1");
});

test("really deletes what was erased rather than covering it", async () => {
  const source = await pdfOf([["Salary 1,200,000", "Department Finance"]]);
  const before = await open([source]);
  const secret = layoutOf(before).pages[0].text.find((s) => /Salary/.test(s.text));
  const result = await apply(source ? [source] : [], [
    { type: "erase", page: 1, x: secret.x - 1, y: secret.y - 1, w: secret.w + 2, h: secret.h + 2 },
  ]);
  const read = await textOf(result);
  assert.ok(!/Salary/.test(read.pages[0].text), `still there: ${read.pages[0].text}`);
  assert.match(read.pages[0].text, /Department Finance/, "the rest of the page must survive");
  assert.strictEqual(pair(result.report, "Areas erased"), "1");
  assert.ok(has(result.report, "What erasing did"));
});

test("erases before it draws, so a replacement is not wiped with the original", async () => {
  const source = await pdfOf([["Salary 1,200,000"]]);
  const secret = layoutOf(await open([source])).pages[0].text[0];
  const result = await apply(
    [source],
    [
      { type: "text", page: 1, x: secret.x, y: secret.y, w: 200, h: 20, text: "Salary withheld", size: 11 },
      { type: "erase", page: 1, x: secret.x - 1, y: secret.y - 1, w: secret.w + 2, h: secret.h + 2 },
    ]
  );
  const read = await textOf(result);
  assert.match(read.pages[0].text, /Salary withheld/);
  assert.ok(!/1,200,000/.test(read.pages[0].text));
});

test("shrinks text that is too big for its box rather than losing the tail", async () => {
  const long = "This sentence is far longer than the little box it has been given to live in.";
  const result = await apply(
    [await pdfOf([["Page"]])],
    [{ type: "text", page: 1, x: 60, y: 200, w: 150, h: 40, text: long, size: 20 }]
  );
  const read = await textOf(result);
  // The dump runs the wrapped lines together, so the tail is what proves
  // nothing was cut off.
  assert.match(read.pages[0].text, /This sentence is far longer/);
  assert.match(read.pages[0].text, /live in\./);
  assert.strictEqual(has(result.report, "Some text did not fit"), false);
});

test("leaves out text that will not fit even at the smallest size, and says which page", async () => {
  const result = await apply(
    [await pdfOf([["Page"]])],
    [{ type: "text", page: 1, x: 60, y: 200, w: 12, h: 8, text: "far too much text for this", size: 20 }]
  );
  assert.match(cell(section(result.report, "Some text did not fit").text), /1 text boxes were too small/);
  assert.strictEqual(pair(result.report, "Text added"), "1");
});

test("draws Chinese in a font that has the glyphs", async () => {
  const result = await apply(
    [await pdfOf([["Page"]])],
    [{ type: "text", page: 1, x: 60, y: 200, w: 300, h: 40, text: "已核准，請存查。", size: 14 }]
  );
  const read = await textOf(result);
  assert.match(read.pages[0].text, /已核准/);
});

test("draws the shapes it was given, counting each kind", async () => {
  const result = await apply(
    [await pdfOf([["Page"]])],
    [
      { type: "highlight", page: 1, x: 55, y: 80, w: 200, h: 18, colour: "#ffe066" },
      { type: "rect", page: 1, x: 60, y: 200, w: 120, h: 60, colour: "#c4314b", width: 2 },
      { type: "ellipse", page: 1, x: 60, y: 300, w: 120, h: 60, colour: "#237b4b" },
      { type: "line", page: 1, x: 60, y: 400, x2: 300, y2: 430, colour: "#000000", width: 1 },
    ]
  );
  assert.strictEqual(pair(result.report, "Highlights"), "1");
  assert.strictEqual(pair(result.report, "Rectangles"), "1");
  assert.strictEqual(pair(result.report, "Ellipses"), "1");
  assert.strictEqual(pair(result.report, "Lines"), "1");
});

test("places a picture from a second upload", async () => {
  const result = await apply(
    [await pdfOf([["Page"]]), await pngOf()],
    [{ type: "image", page: 1, image: 0, x: 60, y: 500, w: 120, h: 60 }]
  );
  const read = await probe({ op: "page_images", path: path.join(result.out, result.files[0].name) });
  assert.strictEqual(read.pages[0].length, 1);
  assert.strictEqual(pair(result.report, "Pictures"), "1");
});

test("refuses a picture that was never uploaded with the document", async () => {
  await assert.rejects(
    async () =>
      apply([await pdfOf([["Page"]])], [{ type: "image", page: 1, image: 0, x: 60, y: 500, w: 120, h: 60 }]),
    /was not uploaded with it/
  );
});

test("counts the pages it changed, not the pages there are", async () => {
  const result = await apply(
    [await pdfOf([["One"], ["Two"], ["Three"]])],
    [
      { type: "rect", page: 1, x: 60, y: 100, w: 80, h: 40, colour: "#000000" },
      { type: "rect", page: 3, x: 60, y: 100, w: 80, h: 40, colour: "#000000" },
    ]
  );
  assert.strictEqual(pair(result.report, "Pages changed"), "2");
});

test("names the file after the document unless told otherwise", async () => {
  const items = [{ type: "rect", page: 1, x: 60, y: 100, w: 80, h: 40, colour: "#000000" }];
  const source = await pdfOf([["Page"]], "contract.pdf");
  assert.strictEqual((await apply([source], items)).files[0].name, "contract_edited.pdf");
  assert.strictEqual(
    (await apply([source], items, { outputName: "signed.docx" })).files[0].name,
    "signed.pdf"
  );
});

// --- refusing what it cannot draw --------------------------------------------

test("refuses a page the document does not have", async () => {
  await assert.rejects(
    async () => apply([await pdfOf([["Page"]])], [{ type: "rect", page: 4, x: 1, y: 1, w: 9, h: 9 }]),
    /there is no page 4 in this document/
  );
});

test("refuses an item it has no way to draw", async () => {
  await assert.rejects(
    async () => apply([await pdfOf([["Page"]])], [{ type: "hologram", page: 1, x: 1, y: 1, w: 9, h: 9 }]),
    /'hologram' is not something the editor can draw/
  );
});

test("refuses a colour that is not one", async () => {
  await assert.rejects(
    async () =>
      apply([await pdfOf([["Page"]])], [{ type: "rect", page: 1, x: 1, y: 1, w: 9, h: 9, colour: "red" }]),
    /'red' is not a colour/
  );
});

test("refuses a coordinate that is not a number", async () => {
  await assert.rejects(
    async () => apply([await pdfOf([["Page"]])], [{ type: "rect", page: 1, x: "over there", y: 1, w: 9, h: 9 }]),
    /has to be a number/
  );
});

test("refuses an item with no size at all", async () => {
  await assert.rejects(
    async () => apply([await pdfOf([["Page"]])], [{ type: "rect", page: 1, x: 10, y: 10, w: 0, h: 0 }]),
    /no width or height/
  );
});

test("refuses an empty edit rather than writing the file back unchanged", async () => {
  await assert.rejects(async () => apply([await pdfOf([["Page"]])], []), /nothing was placed on the page/);
});
