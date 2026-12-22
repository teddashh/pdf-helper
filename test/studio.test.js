"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const plan = () => import("../public/studio/plan.mjs");

test("copies rotate independently across multiple PDFs, undo restores selection", async () => {
  const { PagePlan } = await plan();
  const p = new PagePlan();
  p.add([3, 2]);
  p.select([1, 3]);
  p.edit("copy");
  assert.deepEqual(p.pages.map(v => [v.source, v.index]), [[0,0],[0,1],[0,2],[1,0],[0,1],[1,0],[1,1]]);
  p.edit("turn");
  assert.deepEqual(p.pages.map(v => v.angle), [0,0,0,0,90,90,0]);
  p.move(0);
  assert.deepEqual(p.pages.map(v => v.angle), [90,90,0,0,0,0,0]);
  p.history(-1);
  assert.deepEqual(p.selection, [4, 5]);
  p.history(1);
  p.edit("delete");
  assert.equal(p.pages.length, 5);
  p.history(-1);
  p.edit("left");
  assert.equal(p.canRedo, false);
  assert.deepEqual(p.pages.map(v => v.angle), [0,0,0,0,0,0,0]);
});

test("move noncontiguous pages, reverse selection and restore prior layout", async () => {
  const { PagePlan } = await plan();
  const p = new PagePlan();
  p.add([5]);
  p.select([3,1,1]);
  p.move(5);
  assert.deepEqual(p.pages.map(v => v.index), [0,2,4,1,3]);
  p.edit("reverse");
  assert.deepEqual(p.pages.map(v => v.index), [0,2,4,3,1]);
  p.history(-1);
  p.history(-1);
  assert.deepEqual(p.pages.map(v => v.index), [0,1,2,3,4]);
  assert.deepEqual(p.selection, [1,3]);
  p.add([2]);
  p.history(-1);
  p.add([1]);
  assert.equal(p.pages.at(-1).source, 2);
});

test("guard ranges, undo limits and the last page", async () => {
  const { PagePlan, parseRange } = await plan();
  assert.deepEqual(parseRange("3, 1-2, 3，5", 5), [0,1,2,4]);
  for (const input of ["", "0", "1.5", "-1", "5-1", "2,", "4-999999999"]) {
    assert.throws(() => parseRange(input, 5));
  }
  const p = new PagePlan();
  p.add([2]);
  p.select([0,1]);
  assert.throws(() => p.edit("delete"));
  assert.throws(() => p.select([2]));
  assert.throws(() => p.move(-1));
  assert.throws(() => p.add([5000]));
  assert.equal(p.canUndo, false);
  for (let i = 0; i < 51; i++) p.edit("turn");
  let count = 0;
  while (p.canUndo) { p.history(-1); count++; }
  assert.equal(count, 50);
});

test("export preserves page boxes, rotations, independent duplicates and interleaved sources", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,degrees} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  async function source(sizes) {
    const doc = await PDFDocument.create();
    sizes.forEach(([width, angle]) => doc.addPage([width, 500]).setRotation(degrees(angle)));
    return { file: new File([await doc.save()], "example.pdf") };
  }
  const sources = [await source([[200, 90],[250,0]]), await source([[300,270]])];
  const pages = [[1,0,90],[0,1,90],[0,0,0],[1,0,180],[0,0,90]]
    .map(([source,index,angle])=>({source,index,angle}));
  const out = await PDFDocument.load(await assemble(sources, pages));
  assert.deepEqual(out.getPages().map(p=>[p.getWidth(),p.getRotation().angle]), [[300,0],[250,90],[200,90],[300,90],[200,180]]);
});

test("scan candidates skip annotated pages and retain the first occurrence", async () => {
  const {findPages} = await import("../public/studio/review.mjs");
  const signals = new AbortController();
  const scans = [{key:"a"},{key:"a"},{white:true},{protected:true,key:"a"},{key:"b"}];
  const rows = await findPages(scans, item => item,signals.signal);
  assert.deepEqual(rows, [{index:1,same:0},{index:2,blank:true}]);
  signals.abort();
  await assert.rejects(findPages(scans,item=>item,signals.signal), {name:"AbortError"});
});

test("find text across run boundaries with fullwidth input and zero matches", async () => {
  const {findPages} = await import("../public/studio/review.mjs");
  const docs = [{text:"Coast\n Guide"},{text:"island"}];
  const signal = new AbortController().signal;
  assert.deepEqual(await findPages(docs, s=>s, signal, "ＣＯａｓｔ guide"),[{index:0}]);
  assert.deepEqual(await findPages(docs, s=>s, signal, "ocean"),[]);
});
