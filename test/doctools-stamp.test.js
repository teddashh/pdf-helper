"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const stamp = (payload) => runWorker("pdf_stamp.py", payload);

let work;
let FOUR; // four pages reading "Page 1" ... "Page 4"
let CHOP; // a red disc on white paper
let WIDE_CHOP; // a non-square chop, so arbitrary rotation changes its aspect
let BLOCK; // one page painted black
let NOT_AN_IMAGE;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-stamp-"));
  FOUR = { path: path.join(work, "four.pdf"), name: "four.pdf", kind: "pdf" };
  CHOP = { path: path.join(work, "chop.png"), name: "chop.png", kind: "png" };
  WIDE_CHOP = { path: path.join(work, "wide-chop.png"), name: "wide-chop.png", kind: "png" };
  BLOCK = { path: path.join(work, "block.pdf"), name: "block.pdf", kind: "pdf" };
  NOT_AN_IMAGE = { path: path.join(work, "notes.txt"), name: "notes.txt", kind: "png" };
  await probe({ op: "make", path: FOUR.path, pages: 4, label: "Page " });
  await probe({ op: "make_chop", path: CHOP.path, width: 200, height: 200 });
  await probe({ op: "make_chop", path: WIDE_CHOP.path, width: 240, height: 120 });
  await probe({ op: "make_block", path: BLOCK.path });
  fs.writeFileSync(NOT_AN_IMAGE.path, "this is not a picture");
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

const MM = 72 / 25.4;

// --- stamp ------------------------------------------------------------------

test("the chop lands on every page at the size asked for", async () => {
  const { files, report } = await stamp({
    op: "stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("stamp"),
    options: { size: 30, outputName: "sealed.png" },
  });
  assert.strictEqual(files[0].name, "sealed.pdf");
  assert.strictEqual(pair(report, "Pages stamped"), "4");
  const { pages } = await boxes(files[0]);
  assert.strictEqual(pages.length, 4);
  for (const page of pages) assert.strictEqual(page.length, 1, "one chop per page");
  const [x0, y0, x1, y1] = pages[0][0];
  assert.ok(Math.abs(x1 - x0 - 30 * MM) < 1, `expected ~${30 * MM}pt wide, got ${x1 - x0}`);
  assert.ok(Math.abs(y1 - y0 - 30 * MM) < 1, "a square chop stays square");
});

test("the position picks the corner", async () => {
  const at = async (position) => {
    const { files } = await stamp({
      op: "stamp",
      inputs: [FOUR, CHOP],
      outDir: outDir("stamp-" + position),
      options: { position, pages: "1", size: 20, margin: 10 },
    });
    return (await boxes(files[0])).pages[0][0];
  };
  const [bottomRight, topLeft, centre] = await Promise.all([
    at("bottom-right"),
    at("top-left"),
    at("middle-center"),
  ]);
  assert.ok(bottomRight[0] > topLeft[0], "bottom-right sits further right");
  assert.ok(bottomRight[1] > topLeft[1], "and further down");
  assert.ok(centre[0] > topLeft[0] && centre[0] < bottomRight[0], "centre falls between the two");
});

test("a page range limits where the chop goes", async () => {
  const { files, report } = await stamp({
    op: "stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("stamp-range"),
    options: { pages: "2-3" },
  });
  assert.strictEqual(pair(report, "Pages stamped"), "2");
  const { pages } = await boxes(files[0]);
  assert.deepStrictEqual(pages.map((p) => p.length), [0, 1, 1, 0]);
});

test("the paper behind a scanned chop is dropped, so the page shows through", async () => {
  // Over a black page, the white part of the chop's bounding box is the whole
  // point: knocked out it stays black, kept it paints a white tile.
  const over = async (options) => {
    const { files } = await stamp({
      op: "stamp",
      inputs: [BLOCK, CHOP],
      outDir: outDir("stamp-knockout"),
      options: { position: "middle-center", size: 100, ...options },
    });
    // Inside the chop's box, above its red bar and inside its ring: paper.
    return (await probe({ op: "pixel", path: files[0].path, x: 0.5, y: 0.4 })).colour;
  };
  const [dropped, kept] = await Promise.all([over({}), over({ keepBackground: true })]);
  assert.ok(Math.max(...dropped) < 40, `the page shows through, got ${dropped}`);
  assert.ok(Math.min(...kept) > 200, `the paper is kept, got ${kept}`);
});

test("the ink survives the background knockout", async () => {
  const { files } = await stamp({
    op: "stamp",
    inputs: [BLOCK, CHOP],
    outDir: outDir("stamp-ink"),
    options: { position: "middle-center", size: 100 },
  });
  // Dead centre is the chop's red bar.
  const { colour } = await probe({ op: "pixel", path: files[0].path, x: 0.5, y: 0.5 });
  assert.ok(colour[0] > 150 && colour[1] < 100, `expected red ink, got ${colour}`);
});

test("opacity lets the page read through the ink", async () => {
  const { files } = await stamp({
    op: "stamp",
    inputs: [BLOCK, CHOP],
    outDir: outDir("stamp-opacity"),
    options: { position: "middle-center", size: 100, opacity: 30 },
  });
  const { colour } = await probe({ op: "pixel", path: files[0].path, x: 0.5, y: 0.5 });
  // Still reddest of the three channels, but darkened by the black underneath.
  assert.ok(colour[0] > colour[1] && colour[0] < 150, `expected faded red, got ${colour}`);
});

test("a stamp can be rotated by an angle that is not a multiple of 90", async () => {
  const { files } = await stamp({
    op: "stamp",
    inputs: [FOUR, WIDE_CHOP],
    outDir: outDir("stamp-turn-37"),
    options: { pages: "1", size: 40, rotate: 37 },
  });
  const [x0, y0, x1, y1] = (await boxes(files[0])).pages[0][0];
  assert.ok(Math.abs(x1 - x0 - 40 * MM) < 1, "the requested width is kept after rotation");
  const ratio = (y1 - y0) / (x1 - x0);
  assert.ok(ratio > 0.7 && ratio < 1.1, `a diagonal 2:1 chop should become nearly square, got ${ratio}`);
});

test("the report says whether the background was removed", async () => {
  const { report } = await stamp({
    op: "stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("stamp-report"),
    options: { pages: "1", keepBackground: true },
  });
  assert.strictEqual(pair(report, "Background"), "kept");
});

test("a missing chop image is refused rather than producing a blank stamp", async () => {
  await assert.rejects(
    () => stamp({ op: "stamp", inputs: [FOUR], outDir: outDir("stamp-nochop"), options: {} }),
    /chop, signature or logo/
  );
});

test("a missing PDF is refused", async () => {
  await assert.rejects(
    () => stamp({ op: "stamp", inputs: [CHOP], outDir: outDir("stamp-nopdf"), options: {} }),
    /PDF you want to stamp/
  );
});

test("a file that only claims to be an image is refused by name", async () => {
  await assert.rejects(
    () => stamp({ op: "stamp", inputs: [FOUR, NOT_AN_IMAGE], outDir: outDir("stamp-bad"), options: {} }),
    /notes\.txt/
  );
});

test("an unknown position is refused", async () => {
  await assert.rejects(
    () =>
      stamp({
        op: "stamp",
        inputs: [FOUR, CHOP],
        outDir: outDir("stamp-pos"),
        options: { position: "middle-of-nowhere" },
      }),
    /unknown position/
  );
});

// --- straddle seal ----------------------------------------------------------

test("the chop is cut into one sliver per page, flush to the right edge", async () => {
  const { files, report } = await stamp({
    op: "seam-stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("seam"),
    options: { size: 40 },
  });
  assert.strictEqual(pair(report, "Pages sealed"), "4");
  assert.strictEqual(pair(report, "Seals"), "1");
  const { pages } = await boxes(files[0]);
  const width = 40 * MM;
  for (const [index, page] of pages.entries()) {
    assert.strictEqual(page.length, 1, `page ${index + 1} carries a sliver`);
    const [x0, , x1] = page[0];
    assert.ok(Math.abs(x1 - 595) < 1, `sliver ${index + 1} is flush to the page edge`);
    assert.ok(Math.abs(x1 - x0 - width / 4) < 1, "each sliver is a quarter of the chop");
  }
});

test("the slivers together add up to the whole chop", async () => {
  const { files } = await stamp({
    op: "seam-stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("seam-sum"),
    options: { size: 40 },
  });
  const { pages } = await boxes(files[0]);
  const total = pages.reduce((sum, p) => sum + (p[0][2] - p[0][0]), 0);
  assert.ok(Math.abs(total - 40 * MM) < 1, `slivers total ${total}, expected ${40 * MM}`);
});

test("sealing along the top edge cuts the chop the other way", async () => {
  const { files } = await stamp({
    op: "seam-stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("seam-top"),
    options: { size: 40, edge: "top" },
  });
  const { pages } = await boxes(files[0]);
  const [x0, y0, x1, y1] = pages[0][0];
  assert.ok(Math.abs(y0) < 1, "the sliver starts at the top of the page");
  assert.ok(Math.abs(x1 - x0 - 40 * MM) < 1, "and runs the full width of the chop");
  assert.ok(y1 - y0 < x1 - x0, "cut across, so it is wide and shallow");
});

test("a long document is sealed in groups so the slivers stay legible", async () => {
  const { files, report } = await stamp({
    op: "seam-stamp",
    inputs: [FOUR, CHOP],
    outDir: outDir("seam-group"),
    options: { size: 40, groupSize: 2 },
  });
  assert.strictEqual(pair(report, "Seals"), "2");
  assert.strictEqual(pair(report, "Pages per seal"), "2");
  const { pages } = await boxes(files[0]);
  const widths = pages.map((p) => Math.round(p[0][2] - p[0][0]));
  assert.strictEqual(new Set(widths).size, 1, "every sliver is the same width");
  assert.ok(Math.abs(widths[0] - (40 * MM) / 2) < 1, "halves, not quarters");
});

test("the offset slides the seal along the edge", async () => {
  const at = async (offset) => {
    const { files } = await stamp({
      op: "seam-stamp",
      inputs: [FOUR, CHOP],
      outDir: outDir("seam-off-" + offset),
      options: { size: 40, offset },
    });
    return (await boxes(files[0])).pages[0][0][1];
  };
  const [top, bottom] = await Promise.all([at(0), at(100)]);
  assert.ok(Math.abs(top) < 1, "0% puts it at the top");
  assert.ok(bottom > 700, `100% puts it at the bottom, got ${bottom}`);
});

test("a seal too finely sliced to read is refused", async () => {
  // 10 mm across 200 pages is 0.14 pt a page -- not a seal anyone could check.
  const many = { path: path.join(work, "many.pdf"), name: "many.pdf", kind: "pdf" };
  await probe({ op: "make", path: many.path, pages: 200, label: "P" });
  await assert.rejects(
    () =>
      stamp({
        op: "seam-stamp",
        inputs: [many, CHOP],
        outDir: outDir("seam-thin"),
        options: { size: 10 },
      }),
    /seal in groups/
  );
});

test("an unknown edge is refused", async () => {
  await assert.rejects(
    () =>
      stamp({
        op: "seam-stamp",
        inputs: [FOUR, CHOP],
        outDir: outDir("seam-edge"),
        options: { edge: "diagonal" },
      }),
    /unknown edge/
  );
});

// The page asks for the pair up front rather than letting the worker refuse a
// job the user already waited for, so the catalogue has to carry the request.
test("both stamping tools ask the browser for a PDF and an image", () => {
  const registry = require("../lib/doctools/registry");
  for (const id of ["pdf-stamp", "pdf-seam-stamp"]) {
    const tool = registry.catalogue().tools.find((t) => t.id === id);
    assert.ok(tool.inputs, `${id} should say what it wants`);
    assert.ok(tool.inputs.en && tool.inputs.zh, `${id} should ask in both languages`);
    const [pdf, image] = tool.inputs.groups;
    assert.equal(image.count, 1);
    if (id === "pdf-stamp") assert.deepEqual([pdf.min, pdf.max], [1, 12]);
    else assert.equal(pdf.count, 1);
    const wanted = tool.inputs.groups.flatMap((g) => g.kinds);
    assert.deepEqual(
      wanted.filter((kind) => !tool.accepts.includes(kind)),
      [],
      `${id} cannot ask for a kind its own drop zone rejects`,
    );
  }
});

// A tool that has not asked for a mixed-kind combination must not grow one by
// accident. A single group may still express a useful exact/minimum count,
// such as two PDFs for merge or document comparison.
test("only batch forms, stamps and image watermarks combine input kinds", () => {
  const registry = require("../lib/doctools/registry");
  assert.deepEqual(
    registry.catalogue().tools.filter((t) => t.inputs?.groups?.length > 1).map((t) => t.id),
    ["pdf-fill", "pdf-stamp", "pdf-seam-stamp", "pdf-watermark"],
  );
});
