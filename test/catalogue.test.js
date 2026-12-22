"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { TOOLS, call, catalogue } = require("../lib/doctools/registry");
const { PY_DIR } = require("../lib/doctools/python");

test("all public modes select an installed worker with bilingual options", () => {
  const tools = catalogue().tools;
  assert.equal(new Set(tools.map(t => t.id)).size, TOOLS.length);
  for (const tool of TOOLS) {
    const entry = tools.find(t => t.id === tool.id);
    assert.ok(entry.ready && entry.en && entry.zh && entry.desc.zh && entry.desc.en);
    assert.equal(entry.worker, undefined);
    for (const field of entry.options) {
      assert.ok(field.en && field.zh, tool.id + "." + field.key);
      for (const choice of field.choices || []) assert.ok(choice.en && choice.zh, field.key);
    }
    const selector = entry.options.find(o => o.key === tool.worker.from);
    for (const mode of selector ? selector.choices : [{}]) {
      const op = call(tool, selector ? { [selector.key]: mode.value } : {});
      assert.ok(op.op && fs.existsSync(path.join(PY_DIR, op.script)), tool.id);
    }
  }
});
