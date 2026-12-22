"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { TOOLS, catalogue } = require("../lib/doctools/registry");
const { resolvePython, PY_DIR } = require("../lib/doctools/python");

const files = fs.readdirSync("public");
for (const name of files) {
  const source = fs.readFileSync(path.join("public", name), "utf8");
  if (name.endsWith(".js")) new vm.Script(source, { filename: name });
  if (name.endsWith(".html")) {
    for (const [, asset] of source.matchAll(/(?:src|href)="\/([^"?]+\.(?:css|js))/g)) {
      assert(files.includes(asset), asset);
    }
  }
}
for (const tool of TOOLS) {
  assert(tool.ready, tool.id);
  for (const call of [tool.worker, ...Object.values(tool.worker.calls || {})]) {
    assert(fs.existsSync(path.join(PY_DIR, call.script || tool.worker.script)), tool.id);
  }
}
execFileSync(resolvePython(), ["-m", "compileall", "-q", PY_DIR]);
const bytes = files.reduce((n, file) => n + fs.statSync(path.join("public", file)).size, 0);
console.log(catalogue().tools.length, "tools,", bytes, "static bytes");
