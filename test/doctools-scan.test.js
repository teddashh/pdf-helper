"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const scan = (payload) => runWorker("pdf_scan.py", payload);

let work;
let FRONT; // a card in the upper left of an otherwise white page
let BACK; // a card lower down, a different size
let BLANK;
let PHOTO; // the same thing as a picture rather than a PDF

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-scan-"));
  FRONT = { path: path.join(work, "front.pdf"), name: "front.pdf" };
  BACK = { path: path.join(work, "back.pdf"), name: "back.pdf" };
  BLANK = { path: path.join(work, "blank.pdf"), name: "blank.pdf" };
  PHOTO = { path: path.join(work, "photo.png"), name: "photo.png" };
  await probe({ op: "make_scan", path: FRONT.path, x: 120, y: 200, w: 250, h: 160, label: "FRONT" });
  await probe({ op: "make_scan", path: BACK.path, x: 60, y: 500, w: 300, h: 120, label: "BACK" });
  await probe({ op: "make_blank", path: BLANK.path, pages: 2 });
  await probe({ op: "make_chop", path: PHOTO.path, width: 240, height: 160 });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, label) {
  const rows = (report.sections || [])[0].rows;
  const row = rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row`);
  return cell(row[1]);
}

const boxes = (file) => probe({ op: "page_images", path: file.path });

test("two scans land on one sheet with the scanner white trimmed off", async () => {
  const { files, report } = await scan({
    op: "merge",
    inputs: [FRONT, BACK],
    outDir: outDir("scan"),
    options: { outputName: "cards.png" },
  });
  assert.strictEqual(files[0].name, "cards.pdf");
  assert.strictEqual(pair(report, "Scans placed"), "2");
  assert.strictEqual(pair(report, "Sheets written"), "1");
  const { pages, count } = await probe({ op: "dump", path: files[0].path });
  assert.strictEqual(count, 1, "both scans share one sheet");
  assert.ok(pages[0].text.includes("FRONT"), "the first scan is there");
  assert.ok(pages[0].text.includes("BACK"), "and so is the second");
});

test("the trimmed scan is blown up to fill the sheet", async () => {
  const { files } = await scan({
    op: "merge",
    inputs: [FRONT],
    outDir: outDir("scan-trim"),
    options: { perSheet: 1, margin: 0 },
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.deepStrictEqual(sizes[0], [595, 842], "the sheet is a full A4");

  // The card is 250 pt wide and the sheet 595, so trimming the white away and
  // fitting to the width should magnify everything on it about 2.4 times.
  const [before, after] = await Promise.all([
    probe({ op: "text_boxes", path: FRONT.path }),
    probe({ op: "text_boxes", path: files[0].path }),
  ]);
  const width = (r) => r.pages[0][0][2] - r.pages[0][0][0];
  const scaled = width(after) / width(before);
  assert.ok(scaled > 2.2 && scaled < 2.6, `expected roughly 595/250, got ${scaled.toFixed(2)}`);
});

test("trimming can be turned off, which keeps the whole page", async () => {
  const trimmed = await scan({
    op: "merge",
    inputs: [FRONT],
    outDir: outDir("scan-on"),
    options: { perSheet: 1, margin: 0 },
  });
  const whole = await scan({
    op: "merge",
    inputs: [FRONT],
    outDir: outDir("scan-off"),
    options: { perSheet: 1, margin: 0, trim: false },
  });
  const [a, b] = await Promise.all([
    probe({ op: "text_boxes", path: trimmed.files[0].path }),
    probe({ op: "text_boxes", path: whole.files[0].path }),
  ]);
  const width = (r) => r.pages[0][0][2] - r.pages[0][0][0];
  assert.ok(width(a) > width(b) * 1.5, "trimming lets the content grow much larger");
});

test("side by side and stacked put the scans in different places", async () => {
  const at = async (layout) => {
    const { files } = await scan({
      op: "merge",
      inputs: [FRONT, BACK],
      outDir: outDir("scan-" + layout),
      options: { layout },
    });
    return (await probe({ op: "text_boxes", path: files[0].path })).pages[0];
  };
  const [stack, row] = await Promise.all([at("stack"), at("row")]);
  assert.ok(stack[1][1] > stack[0][1] + 100, "stacked, the second sits well below the first");
  assert.ok(Math.abs(row[1][1] - row[0][1]) < 100, "in a row they share a line");
  assert.ok(row[1][0] > row[0][0] + 100, "and the second is well to the right");
});

test("more scans than fit on a sheet spill onto the next", async () => {
  const { files, report } = await scan({
    op: "merge",
    inputs: [FRONT, BACK, FRONT, BACK, FRONT],
    outDir: outDir("scan-spill"),
    options: { perSheet: 2 },
  });
  assert.strictEqual(pair(report, "Sheets written"), "3");
  const { count } = await probe({ op: "dump", path: files[0].path });
  assert.strictEqual(count, 3);
});

test("a photograph is accepted alongside a PDF scan", async () => {
  const { files, report } = await scan({
    op: "merge",
    inputs: [FRONT, PHOTO],
    outDir: outDir("scan-mixed"),
    options: {},
  });
  assert.strictEqual(pair(report, "Scans placed"), "2");
  const { pages } = await boxes(files[0]);
  assert.strictEqual(pages[0].length, 1, "the photo is placed as an image");
});

test("blank pages are skipped and counted rather than left as gaps", async () => {
  const { report } = await scan({
    op: "merge",
    inputs: [FRONT, BLANK],
    outDir: outDir("scan-blank"),
    options: {},
  });
  assert.strictEqual(pair(report, "Scans placed"), "1");
  assert.strictEqual(pair(report, "Blank pages skipped"), "2");
});

test("a pile of nothing but blank pages is refused, with a way forward", async () => {
  await assert.rejects(
    () => scan({ op: "merge", inputs: [BLANK], outDir: outDir("scan-none"), options: {} }),
    /lower the content threshold/
  );
});

test("the text stays selectable rather than being flattened to a picture", async () => {
  const { files } = await scan({
    op: "merge",
    inputs: [FRONT],
    outDir: outDir("scan-vector"),
    options: {},
  });
  const { pages } = await probe({ op: "dump", path: files[0].path });
  assert.strictEqual(pages[0].text, "FRONT", "the label is still text");
});

test("an unknown layout is refused", async () => {
  await assert.rejects(
    () => scan({ op: "merge", inputs: [FRONT], outDir: outDir("scan-bad"), options: { layout: "spiral" } }),
    /unknown layout/
  );
});
