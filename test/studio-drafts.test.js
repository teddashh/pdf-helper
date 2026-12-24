"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");

const modulePath = "../public/studio/drafts.mjs";
const project = new Blob(["fixture"]);

test("draft retention is bounded and starts at a successful snapshot", async () => {
  const {nextDraft} = await import(modulePath);
  for (const hours of [1,24,168]) {
    const row = nextDraft(null,null,project,hours,1000);
    assert.equal(row.expires, 1000 + hours * 3600000);
    assert.equal(row.hours,hours);
    assert.equal(row.blob,project);
    assert.ok(row.revision);
  }
  for (const hours of [0,-1,0.5,2,169,NaN,"24"]) {
    assert.throws(()=>nextDraft(null,null,project,hours,1000),RangeError);
  }
  assert.throws(()=>nextDraft(null,null,new Blob(),1,1000),RangeError);
});

test("concurrent tabs cannot silently replace or resurrect another tab's draft", async () => {
  const {nextDraft} = await import(modulePath);
  const first = nextDraft(null,null,project,1,1000);
  const second = nextDraft(first,first.revision,project,24,1000);
  assert.notEqual(first.revision,second.revision);
  assert.throws(()=>nextDraft(first,null,project,24,1001),/conflict/);
  assert.throws(()=>nextDraft(second,first.revision,project,24,1002),/conflict/);
  assert.throws(()=>nextDraft(second,first.revision,null,24,1002),/conflict/);
  assert.equal(nextDraft(second,second.revision,null,24,1003),null);
  assert.throws(()=>nextDraft(null,second.revision,project,24,1004),/conflict/);
  assert.throws(()=>nextDraft(first,first.revision,project,1,first.expires),/conflict/);
  assert.ok(nextDraft(first,null,project,1,first.expires));
});
