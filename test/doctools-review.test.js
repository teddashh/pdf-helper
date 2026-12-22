"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const registry = require("../lib/doctools/registry");
const { runWorker } = require("../lib/doctools/python");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-review-"));
test.after(() => fs.rmSync(work, { recursive: true, force: true }));

const probe = payload => runWorker("pdf_probe.py", payload, { pyDir: path.join(__dirname, "fixtures", "py") });
async function source(name, fields = {}) {
  const file = { name, path: path.join(work, name), kind: "pdf" };
  await probe({ op: "make", pages: 1, label: "Test", path: file.path, ...fields });
  return file;
}

function review(id, inputs, options = {}) {
  const tool = registry.get(id);
  assert.equal(registry.catalogue().tools.find(t => t.id === id)?.suite, "pdf");
  const { script, op } = registry.call(tool, options);
  return runWorker(script, { op, inputs, options, outDir: fs.mkdtempSync(path.join(work, "out-")) });
}

test("scan cleanup reports blank and repeated pages before removing them", async () => {
  const first = await source("one.pdf");
  const empty = await source("blank.pdf", { op: "make_blank" });
  const rotated = await source("rotated.pdf", { rotation: 90 });
  const { files } = await runWorker("pdf_pages.py", {
    op: "merge", inputs: [first, empty, first, rotated], outDir: work, options: {},
  });
  const check = await review("pdf-clean-pages", files);
  assert.deepEqual(check.files, []);
  assert.deepEqual(check.report.sections[0].rows.map(row => row[0]), [2, 3]);
  const clean = await review("pdf-clean-pages", files, { apply: true, outputName: "kept.txt" });
  assert.equal(clean.files[0].name, "kept.pdf");
  const { pages } = await probe({ op: "dump", path: clean.files[0].path });
  assert.deepEqual(pages.map(p => p.rotation), [0, 90]);
  const deduped = await review("pdf-clean-pages", files, { apply: true, mode: "duplicates" });
  assert.equal((await probe({ op: "dump", path: deduped.files[0].path })).pages.length, 3);
});

test("cleanup refuses an empty output, invalid mode and extra files", async () => {
  const empty = await source("empty.pdf", { op: "make_blank", pages: 2 });
  await assert.rejects(review("pdf-clean-pages", [empty], { apply: true }), { code: "empty_result" });
  await assert.rejects(review("pdf-clean-pages", [empty], { mode: "no" }), { code: "bad_options" });
  await assert.rejects(review("pdf-clean-pages", [empty, empty]), { code: "bad_inputs" });
});

test("visual diff marks changed pixels, extra sheets and size changes", async () => {
  const a = await source("A.pdf", { pages: 2 });
  const b = await source("B.pdf", { label: "Other" });
  const diff = await review("pdf-visual-diff", [a, b]);
  assert.deepEqual(diff.report.sections[0].rows.map(r => r[1].en), ["Changed", "Removed"]);
  assert.equal((await probe({ op: "dump", path: diff.files[0].path })).pages.length, 2);
  const same = await review("pdf-visual-diff", [a, a], { changedOnly: true });
  assert.equal(same.files.length, 0);
  assert.equal(same.report.sections[0].rows[0][1].en, "Unchanged");
  const other = await source("size.pdf", { width: 400, height: 600 });
  const resized = await review("pdf-visual-diff", [other, a]);
  assert.deepEqual(resized.report.sections[0].rows.map(r => r[1].en), ["Resized", "Added"]);
  await assert.rejects(review("pdf-visual-diff", [a]), { code: "bad_inputs" });
  await assert.rejects(review("pdf-visual-diff", [b, a], { threshold: 500 }), { code: "bad_options" });
});
