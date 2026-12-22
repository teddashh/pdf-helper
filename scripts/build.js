"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const { TOOLS, catalogue } = require("../lib/doctools/registry");
const { resolvePython, PY_DIR } = require("../lib/doctools/python");

const files = fs.readdirSync("public").filter(name => fs.statSync(path.join("public", name)).isFile());
const studio = fs.readdirSync("public/studio", { recursive: true, encoding: "utf8" })
  .map(file => path.join("public/studio", file)).filter(file => fs.statSync(file).isFile());
for (const file of studio.filter(file => file.endsWith(".mjs") && !file.includes("vendor"))) {
  execFileSync(process.execPath, ["--check", file]);
}
const total = studio.reduce((n, file) => n + fs.statSync(file).size, 0);
console.log("Studio including browser engines and language assets:", total, "bytes");
for (const name of files) {
  const source = fs.readFileSync(path.join("public", name), "utf8");
  if (name.endsWith(".js")) new vm.Script(source, { filename: name });
  if (name.endsWith(".html")) {
    for (const [, asset] of source.matchAll(/(?:src|href)="\/([^"?]+\.(?:css|m?js))/g)) {
      assert(files.includes(asset) || studio.includes(path.join("public",asset)), asset);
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

const dictionary = fs.readFileSync("public/i18n.js", "utf8");
const blocks = dictionary.split("    zh: {");
assert.equal(blocks.length, 2);
function messages(block) {
  const pairs = [...block.matchAll(/^ {6}"([^"]+)": "(.*)",$/gm)];
  const entries = new Map(pairs.map(([, key, value]) => [key, [...value.matchAll(/\{\w+\}/g)].map(m => m[0]).sort()]));
  assert.equal(entries.size, pairs.length, "Repeated translation");
  return entries;
}
const english = messages(blocks[0]);
assert.deepEqual(messages(blocks[1]), english, "Translation keys and placeholders must agree");
for (const asset of files.filter(name => /\.(?:js|html)$/.test(name))) {
  const source = fs.readFileSync(path.join("public", asset), "utf8");
  for (const [, key] of source.matchAll(/(?:\bt\("|data-i18n(?:-ph|-title)?=")([\w.-]+)"/g)) {
    if (!key.endsWith(".")) assert(english.has(key), asset + " missing " + key);
  }
}
console.log(english.size, "message pairs");
