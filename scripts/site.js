"use strict";
const fs = require("node:fs");
const assert = require("node:assert/strict");
const { catalogue } = require("../lib/doctools/registry");

const { tools, categories } = catalogue();
function bilingual({ en, zh }) {
  assert(en?.trim() && zh?.trim(), "Missing catalogue translation");
  return { en, zh };
}
const entries = tools.map(tool => ({
  ...bilingual(tool), id: tool.id, desc: bilingual(tool.desc),
  group: bilingual(categories.find(c => c.id === tool.category)),
}));
const html = fs.readFileSync("docs/index.html","utf8") + fs.readFileSync("public/studio/panel.html","utf8");
const labels = [...html.matchAll(/data-zh="([^"]*)">([^<]*)</g)];
assert.equal(labels.length, html.match(/data-zh=/g).length);
for (const [, zh, en] of labels) bilingual({ en, zh });
const files = ["index.html", "site.css", "site.js"];
fs.mkdirSync("_site", { recursive: true });
for (const file of files) fs.copyFileSync("docs/" + file, "_site/" + file);
fs.cpSync("public/studio","_site/studio",{recursive:true});
const assets = fs.readdirSync("_site/studio",{recursive:true,encoding:"utf8"})
  .map(file=>"studio/"+file).filter(file => fs.statSync("_site/"+file).isFile());
fs.copyFileSync("public/teams.css", "_site/teams.css");
fs.writeFileSync("_site/catalogue.json", JSON.stringify(entries));
const sizes = [...files, ...assets, "teams.css", "catalogue.json"].map(f => fs.statSync("_site/" + f).size);
console.log(entries.length, "tools,", labels.length, "translated labels,", sizes.reduce((a, b) => a + b), "bytes");
