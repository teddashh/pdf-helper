"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const registry = require("../lib/doctools/registry");
const { runWorker } = require("../lib/doctools/python");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-print-"));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

const probe = (payload) => runWorker("pdf_probe.py", payload, {
  pyDir: path.join(__dirname, "fixtures", "py"),
});

async function fixture(name, fields) {
  const file = { name, path: path.join(work, name), kind: "pdf" };
  await probe({ op: "make", path: file.path, ...fields });
  return file;
}

async function print(id, inputs, options = {}) {
  const tool = registry.catalogue().tools.find((item) => item.id === id);
  assert.equal(tool?.suite, "pdf");
  const { script, op } = registry.call(registry.get(id), options);
  const outDir = fs.mkdtempSync(path.join(work, "out-"));
  const { files } = await runWorker(script, { op, inputs, options, outDir });
  assert.equal(files.length, 1);
  return files[0];
}

test("booklet pairs inner and outer pages around the fold, padding only at the end", async () => {
  const input = await fixture("document.pdf", { pages: 5, label: "P" });
  const file = await print("pdf-booklet", [input], { outputName: "sheets.doc" });
  assert.equal(file.name, "sheets.pdf");
  const { pages } = await probe({ op: "spans", path: file.path });
  const slots = pages.map((runs) => runs.map((r) => [r.text, r.visualBBox[0] < 421 ? "L" : "R"]));
  assert.deepEqual(slots, [
    [["P1", "R"]], [["P2", "L"]], [["P3", "R"]], [["P4", "L"], ["P5", "R"]],
  ]);
});

test("right binding mirrors both sides and preserves rotated vector text on Letter", async () => {
  const input = await fixture("rtl.pdf", { pages: 4, label: "TURN", rotation: 90 });
  const file = await print("pdf-booklet", [input], { binding: "right", paper: "letter" });
  const { sizes } = await probe({ op: "page_sizes", path: file.path });
  assert.deepEqual(sizes, [[792, 612], [792, 612]]);
  const { pages } = await probe({ op: "spans", path: file.path });
  assert.deepEqual(pages.map((row) => row.map((r) => r.text)), [["TURN1", "TURN4"], ["TURN3", "TURN2"]]);
  const [x0, y0, x1, y1] = pages[0][0].visualBBox;
  assert.ok(x0 > 198 && x1 < 396 && y1 - y0 > x1 - x0);
});

test("booklet rejects unrecognized binding, paper and file counts", async () => {
  const input = await fixture("single.pdf", { pages: 1, label: "S" });
  await assert.rejects(print("pdf-booklet", [input], { binding: "top" }), { code: "bad_options" });
  await assert.rejects(print("pdf-booklet", [input], { paper: "XL" }), { code: "bad_options" });
  await assert.rejects(print("pdf-booklet", [input, input]), { code: "bad_inputs" });
});

test("interleave reverses the back stack on request and keeps surplus pages and rotations", async () => {
  const fronts = await fixture("fronts.pdf", { pages: 3, label: "F" });
  const backs = await fixture("backs.pdf", { pages: 2, label: "B", rotation: 270 });
  const file = await print("pdf-interleave", [fronts, backs], { reverseBacks: true });
  const { pages } = await probe({ op: "dump", path: file.path });
  assert.deepEqual(pages.map((p) => p.text), ["F1", "B2", "F2", "B1", "F3"]);
  assert.deepEqual(pages.map((p) => p.rotation), [0, 270, 0, 270, 0]);

  const flipped = await print("pdf-interleave", [backs, fronts]);
  const result = await probe({ op: "dump", path: flipped.path });
  assert.deepEqual(result.pages.map((p) => p.text), ["B1", "F1", "B2", "F2", "F3"]);
});

test("interleave requires two ordered inputs and a boolean reverse switch", async () => {
  const tool = registry.catalogue().tools.find((item) => item.id === "pdf-interleave");
  assert.ok(tool?.multiple && tool.ordered);
  assert.deepEqual(tool.inputs.groups, [{ kinds: ["pdf"], count: 2 }]);
  const input = await fixture("duplex.pdf", { pages: 1, label: "D" });
  await assert.rejects(print("pdf-interleave", [input]), { code: "bad_inputs" });
  await assert.rejects(print("pdf-interleave", [input, input], { reverseBacks: "false" }), { code: "bad_options" });
});

test("split spreads uses the visible fold even on clockwise and counterclockwise scans", async () => {
  for (const rotation of [90, 270]) {
    const input = await fixture(`spread-${rotation}.pdf`, { op: "make_markers", rotation });
    const options = rotation === 90 ? { order: "right", splitPercent: 40 } : {};
    const file = await print("pdf-split-spreads", [input], options);
    const { sizes } = await probe({ op: "page_sizes", path: file.path });
    assert.deepEqual(sizes, rotation === 90 ? [[505, 595], [337, 595]] : [[421, 595], [421, 595]]);
    const pixel = async (page, x, y) => (await probe({ op: "pixel", path: file.path, page, x, y })).colour;
    const red = rotation === 90 ? await pixel(0, 0.8, 0.2) : await pixel(0, 0.2, 0.8);
    const blue = rotation === 90 ? await pixel(1, 0.37, 0.73) : await pixel(1, 0.7, 0.25);
    assert.deepEqual(red, [255, 0, 0]);
    assert.deepEqual(blue, [0, 0, 255]);
  }
});

test("split spreads keeps blank halves and selectable text in page order", async () => {
  const input = await fixture("spreads.pdf", { pages: 2, label: "A", width: 800, height: 600 });
  const file = await print("pdf-split-spreads", [input]);
  const { pages } = await probe({ op: "dump", path: file.path });
  assert.deepEqual(pages.map((p) => p.text), ["A1", "", "A2", ""]);
});

test("split spreads rejects invalid folds and page order", async () => {
  const input = await fixture("fold.pdf", { pages: 1, label: "P" });
  for (const options of [{ splitPercent: 95 }, { splitPercent: "50" }, { order: "up" }]) {
    await assert.rejects(print("pdf-split-spreads", [input], options), { code: "bad_options" });
  }
});
