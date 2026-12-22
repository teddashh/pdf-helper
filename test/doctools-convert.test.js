"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const convert = (payload) => runWorker("pdf_convert.py", payload);

let work;
let DOC; // headings, body text and a ruled table
let WIDE; // landscape image
let TALL; // portrait image

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-convert-"));
  DOC = { path: path.join(work, "report.pdf"), name: "report.pdf" };
  WIDE = { path: path.join(work, "wide.png"), name: "wide.png" };
  TALL = { path: path.join(work, "tall.png"), name: "tall.png" };
  await probe({ op: "make_structured", path: DOC.path });
  await probe({ op: "make_image", path: WIDE.path, width: 400, height: 200 });
  await probe({ op: "make_image", path: TALL.path, width: 200, height: 400, color: [200, 40, 40] });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

function section(report, title) {
  const found = (report.sections || []).find((s) => s.title.en === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

// --- PDF to image -----------------------------------------------------------

test("every page comes out as a PNG", async () => {
  const { files, report } = await convert({
    op: "to-image",
    inputs: [DOC],
    outDir: outDir("img"),
    options: {},
  });
  assert.strictEqual(files.length, 1);
  assert.match(files[0].name, /\.png$/);
  assert.strictEqual(pair(report, "Result", "Resolution"), "150 dpi");
  const header = fs.readFileSync(files[0].path).subarray(1, 4).toString("latin1");
  assert.strictEqual(header, "PNG", "the bytes should really be a PNG");
});

test("resolution changes the pixel size of the render", async () => {
  const small = await convert({ op: "to-image", inputs: [DOC], outDir: outDir("dpi-lo"), options: { dpi: 72 } });
  const large = await convert({ op: "to-image", inputs: [DOC], outDir: outDir("dpi-hi"), options: { dpi: 300 } });
  assert.ok(
    large.files[0].bytes > small.files[0].bytes,
    "300 dpi should produce a bigger image than 72 dpi"
  );
});

test("an absurd resolution is clamped rather than obeyed", async () => {
  const { report } = await convert({
    op: "to-image",
    inputs: [DOC],
    outDir: outDir("dpi-huge"),
    options: { dpi: 100000 },
  });
  assert.strictEqual(pair(report, "Result", "Resolution"), "600 dpi");
});

test("JPG output really is a JPEG", async () => {
  const { files } = await convert({
    op: "to-image",
    inputs: [DOC],
    outDir: outDir("jpg"),
    options: { format: "jpg", quality: 60 },
  });
  assert.match(files[0].name, /\.jpg$/);
  const magic = fs.readFileSync(files[0].path).subarray(0, 3);
  assert.deepStrictEqual([...magic], [0xff, 0xd8, 0xff]);
});

test("an unknown image format is refused", async () => {
  await assert.rejects(
    () => convert({ op: "to-image", inputs: [DOC], outDir: outDir("bad-fmt"), options: { format: "tiff" } }),
    /unsupported image format/
  );
});

// --- images to PDF ----------------------------------------------------------

test("images become one PDF, one page each, sized to the picture", async () => {
  const { files, report } = await convert({
    op: "from-images",
    inputs: [WIDE, TALL],
    outDir: outDir("pdf-auto"),
    options: {},
  });
  assert.strictEqual(pair(report, "Result", "Pages written"), "2");
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  // Images are read at 96 dpi, so 400x200 pixels is a 300x150 point page.
  assert.deepStrictEqual(sizes, [[300, 150], [150, 300]]);
});

test("an image-PDF output name cannot claim to be another format", async () => {
  const { files } = await convert({
    op: "from-images",
    inputs: [WIDE],
    outDir: outDir("pdf-suffix"),
    options: { outputName: "pictures.docx" },
  });
  assert.strictEqual(files[0].name, "pictures.pdf");
  assert.strictEqual(fs.readFileSync(files[0].path).subarray(0, 4).toString(), "%PDF");
});

test("a fixed paper size turns to match each picture", async () => {
  const { files } = await convert({
    op: "from-images",
    inputs: [WIDE, TALL],
    outDir: outDir("pdf-a4"),
    options: { pageSize: "a4" },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  // A4 is 595x842; the landscape image gets the landscape sheet.
  assert.deepStrictEqual(sizes, [[842, 595], [595, 842]]);
});

test("a margin grows the auto-sized page on every side", async () => {
  const { files } = await convert({
    op: "from-images",
    inputs: [WIDE],
    outDir: outDir("pdf-margin"),
    options: { margin: 10 },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  // The 400x200px image is a 300x150pt page; 10mm is 28.35pt on each side.
  assert.deepStrictEqual(sizes, [[357, 207]]);
});

test("a PDF handed to the image tool is named in the error", async () => {
  await assert.rejects(
    () =>
      convert({
        op: "from-images",
        inputs: [{ path: DOC.path, name: "report.pdf" }],
        outDir: outDir("pdf-bad"),
        options: {},
      }),
    /report\.pdf/
  );
});

test("an unsupported paper size is refused", async () => {
  await assert.rejects(
    () => convert({ op: "from-images", inputs: [WIDE], outDir: outDir("pdf-paper"), options: { pageSize: "b7" } }),
    /unsupported paper size/
  );
});

// --- PDF to Markdown --------------------------------------------------------

test("Markdown keeps the heading hierarchy", async () => {
  const { files } = await convert({
    op: "to-markdown",
    inputs: [DOC],
    outDir: outDir("md"),
    options: {},
  });
  const md = fs.readFileSync(files[0].path, "utf8");
  assert.match(md, /^# Quarterly Report$/m, "24pt against 12pt body is a top-level heading");
  assert.match(md, /^## Revenue$/m, "17pt is one level down");
  assert.match(md, /^Body text runs at twelve point\.$/m, "body text stays unmarked");
});

test("Markdown output always has a Markdown extension", async () => {
  const { files } = await convert({
    op: "to-markdown",
    inputs: [DOC],
    outDir: outDir("md-suffix"),
    options: { outputName: "report.docx" },
  });
  assert.strictEqual(files[0].name, "report.md");
  assert.match(fs.readFileSync(files[0].path, "utf8"), /^# Quarterly Report$/m);
});

test("a ruled table comes out as a Markdown table", async () => {
  const { files, report } = await convert({
    op: "to-markdown",
    inputs: [DOC],
    outDir: outDir("md-table"),
    options: {},
  });
  assert.strictEqual(pair(report, "Result", "Tables found"), "1");
  const md = fs.readFileSync(files[0].path, "utf8");
  assert.match(md, /\| Region \| Sales \|/);
  assert.match(md, /\| --- \| --- \|/);
  assert.match(md, /\| North \| 120 \|/);
});

test("table cells are not also emitted as loose prose", async () => {
  const { files } = await convert({
    op: "to-markdown",
    inputs: [DOC],
    outDir: outDir("md-nodup"),
    options: {},
  });
  const md = fs.readFileSync(files[0].path, "utf8");
  assert.strictEqual(md.match(/North/g).length, 1, "'North' should appear only inside the table");
});

test("table detection can be turned off", async () => {
  const { files, report } = await convert({
    op: "to-markdown",
    inputs: [DOC],
    outDir: outDir("md-notable"),
    options: { tables: false },
  });
  assert.strictEqual(pair(report, "Result", "Tables found"), "0");
  const md = fs.readFileSync(files[0].path, "utf8");
  assert.doesNotMatch(md, /\| --- \|/);
  assert.match(md, /North/, "the cell text still comes through, just as prose");
});

test("pixel limits are checked before allocating a raster", async () => {
  const file = { name: "banner.pdf", path: path.join(work, "banner.pdf") };
  await probe({ op: "make_blank", path: file.path, width: 12000, height: 10 });
  await assert.rejects(convert({
    op: "to-image", inputs: [file], outDir: outDir("huge"), options: { dpi: 300 },
  }), { code: "render_limit" });
  const result = await convert({
    op: "to-image", inputs: [file], outDir: outDir("small"), options: { dpi: 72 },
  });
  assert.equal(result.files.length, 1);
});
