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
