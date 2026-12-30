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
const faceOptions = require("../lib/doctools/fonts/faces.json").map(({value,en,zh})=>
  `<option value="${value}" data-zh="${zh}">${en}</option>`).join("\n");
const index = fs.readFileSync("docs/index.html","utf8").replace("<!-- seal-typefaces -->", faceOptions);
const html = index + fs.readFileSync("public/studio/panel.html","utf8");
const labels = [...html.matchAll(/data-zh="([^"]*)">([^<]*)</g)];
assert.equal(labels.length, html.match(/data-zh=/g).length);
for (const [, zh, en] of labels) bilingual({ en, zh });
// Keep the comparison lightweight. The custom editor loads its selected font on demand.
const seal = tools.find(tool => tool.id === "seal-generate");
const choices = key => seal.options.find(option => option.key === key).choices.map(choice => choice.value);
const proofs = choices("font").flatMap(font => choices("shape").flatMap(shape =>
  choices("style").map(style => `seals/${font}-${shape}-${style}.webp`)));
const proofBytes = proofs.reduce((total, name) => total + fs.statSync("docs/" + name).size, 0);
assert(proofBytes <= 300 * 1024, "Keep the static seal samples under 300 KiB");
const files = ["index.html", "site.css", "site.js", ...proofs];
fs.mkdirSync("_site/seals", { recursive: true });
fs.writeFileSync("_site/index.html",index);
for (const file of files.slice(1)) fs.copyFileSync("docs/" + file, "_site/" + file);
fs.cpSync("public/studio","_site/studio",{recursive:true});
fs.cpSync("lib/doctools/fonts","_site/studio/fonts",{recursive:true,filter:src=>!src.endsWith(".gitattributes")});
fs.copyFileSync("public/signature-pad.js","_site/signature-pad.js");
const assets = fs.readdirSync("_site/studio",{recursive:true,encoding:"utf8"})
  .map(file=>"studio/"+file).filter(file => fs.statSync("_site/"+file).isFile());
fs.copyFileSync("public/teams.css", "_site/teams.css");
fs.writeFileSync("_site/catalogue.json", JSON.stringify(entries));
const sizes = [...files, ...assets, "signature-pad.js", "teams.css", "catalogue.json"].map(f => fs.statSync("_site/" + f).size);
console.log(entries.length, "tools,", labels.length, "translated labels,", sizes.reduce((a, b) => a + b), "bytes");
