"use strict";

const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { mkdtempSync, rmSync } = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { runWorker, resolvePython, PY_DIR } = require("../lib/doctools/python");
const { get } = require("../lib/doctools/registry");

const work = mkdtempSync(path.join(os.tmpdir(), "ink-"));
test.after(() => rmSync(work, { recursive: true, force: true }));
function py(code, ...args) {
  return execFileSync(resolvePython(), ["-c", "import sys\nfrom PIL import Image\n" + code, ...args],
    { cwd: PY_DIR, encoding: "utf8" }).trim();
}
const run = (id, options = {}, inputs = []) => {
  const { script, op } = get(id).worker;
  return runWorker(script, { op, inputs, options, outDir: work });
};

test("seals have irregular vermilion ink, transparent cuts and margin, no loss in _prepare", async () => {
  for (const [shape, style, text, font] of [["square", "white", "陳小明印", "wenkai"], ["round", "red", "林", "mashan"]]) {
    const { files: [img] } = await run("seal-generate", { text, shape, style, font });
    py(`
from pdf_stamp import _prepare
a = Image.open(sys.argv[1])
assert a.mode == "RGBA" and a.width == a.height >= 1024
assert a.getpixel((0,0))[3] == 0
assert a.tobytes() == _prepare({"path":sys.argv[1]}, {}).tobytes()
alpha = a.getchannel("A")
assert sum(bool(n) for n in alpha.histogram()) > 40
assert 0 < alpha.histogram()[0] < a.width*a.height * .96
r,g,b,_ = a.resize((1,1)).getpixel((0,0))
assert r > g + 80 and r > b + 80
if sys.argv[2] == 'round':
    assert not alpha.getpixel((100,100)) and alpha.getpixel((a.width//2,40)) > 0
else:
    assert alpha.getpixel((90,90)) > 0
`, img.path, shape);
  }
});

test("font signatures report every unsupported glyph and never silently fall back", async () => {
  await assert.rejects(run("sign-type", { text: "陳黃😊陳", font: "zhimang" }), /陳.*黃.*😊/u);
  await assert.rejects(run("seal-generate", { text: "一二三四五" }), /1.*4/);
  await assert.rejects(run("sign-type", { text: "王", font: "../unknown" }), /font/i);
  for (const [font, text] of [["chenyu", "陳黃"], ["zhimang", "王小明"], ["wenkai", "張 𠮷"]]) {
    const { files: [img] } = await run("sign-type", { text, font });
    py(`
a = Image.open(sys.argv[1])
assert a.mode == "RGBA" and a.width > a.height
assert a.getchannel("A").getextrema() == (0,255)
`, img.path);
  }
});

test("a pen signature drops unused space and refuses a blank canvas", async () => {
  const input = { path: path.join(work, "pad.png"), kind: "png" };
  py(`
a = Image.new("RGBA",(1200,400))
a.save(sys.argv[1])
`, input.path);
  await assert.rejects(run("sign-draw", {}, [input]), /draw/i);
  py(`
from PIL import ImageDraw
a = Image.open(sys.argv[1])
ImageDraw.Draw(a).line((50,100,300,125),fill="black",width=10)
a.save(sys.argv[1])
`, input.path);
  const { files: [img] } = await run("sign-draw", {}, [input]);
  py(`
a = Image.open(sys.argv[1])
assert 250 < a.width < 400 and a.height < 120 and a.getpixel((0,0))[3] == 0
`, img.path);
});

test("date marks follow the artwork on all five tools, support 24-hour time and reject impossible dates", async () => {
  const dt = { dateMark: "datetime", dateFormat: "roc", dateValue: "2026-12-29T23:05" };
  assert.equal(py(`
from _marks import date_label
assert date_label({}) == ""
assert date_label({"dateMark":"date","dateValue":"2024-02-29"}) == "2024-02-29"
assert date_label({"dateMark":"date","dateFormat":"roc","dateValue":"1912-01-01"}) == "1/01/01"
import json
print(date_label(json.loads(sys.argv[1])))
`, JSON.stringify(dt)), "115/12/29 23:05");
  await assert.rejects(run("sign-type", { text: "安", ...dt, dateValue: "2026-02-29T14:55" }), /date/i);
  const art = await run("seal-generate", { text: "安" });
  const img = art.files[0];
  const images = [{ ...img, kind: "png" }];
  const pdf = { path: path.join(work, "paper.pdf"), kind: "pdf" };
  py(`
import pymupdf as f
d = f.open()
d.new_page()
d.new_page().set_rotation(90)
d.save(sys.argv[1])
`, pdf.path);
  for (const id of ["seal-generate", "sign-type", "sign-draw", "pdf-stamp", "pdf-seam-stamp"]) {
    const inputs = id.startsWith("pdf-") ? [pdf,...images] : id === "sign-draw" ? images : [];
    const options = { ...dt, outputName: id + "-marked", ...(inputs.length ? {} : { text: "安" }) };
    const result = await run(id, options, inputs);
    assert.ok(JSON.stringify(result.report).includes("115/12/29 23:05"), id);
    if (id.startsWith("pdf-")) {
      py(`
import pymupdf as f
for page in f.open(sys.argv[1]):
    info = page.get_image_info()[0]
    assert info['height'] > info['width']
    # PDF matrices round to fractions of a point at the outer edge.
    assert (page.rect + (-.01,-.01,.01,.01)).contains(f.Rect(info['bbox']) * page.rotation_matrix)
`, result.files[0].path);
    } else {
      py(`
a=Image.open(sys.argv[1])
assert a.height > a.width and a.getchannel("A").crop((0,a.width,a.width,a.height)).getbbox()
`, result.files[0].path);
    }
  }
});

test("an empty strip of a typed signature cannot pass as a sealed page", async () => {
  const {files:[img]} = await run("sign-type", { text: "Li", outputName: "short" });
  const pdf = {path:path.join(work,"sixteen.pdf"), kind:"pdf"};
  py(`
import pymupdf as f
d=f.open()
for _ in range(16):
    d.new_page()
d.save(sys.argv[1])
`,pdf.path);
  const inputs = [pdf, {...img,kind:"png"}];
  await assert.rejects(run("pdf-seam-stamp", {}, inputs), /empty strip.*分組/);
  const {files:[grouped]} = await run("pdf-seam-stamp", {groupSize:2}, inputs);
  py(`
import pymupdf as f
with f.open(sys.argv[1]) as d:
    assert len(d)==16
    for page in d:
        assert min(page.get_pixmap(clip=(530,280,595,556)).samples) < 180
`,grouped.path);
});

test("the seal, regular and clerical faces ship in both tools with distinct rendered ink",async()=>{
  const fonts=key=>get(key).options.find(o=>o.key==="font").choices;
  assert.deepEqual(fonts("seal-generate"),fonts("sign-type"));
  const digests=new Set();
  for (const font of ["shuowen","jingfeng","lxgwseal","bopokai","bakudai","mobo"]) {
    assert(fonts("seal-generate").some(c=>c.value===font && c.en && c.zh),font);
    const {files:[img]}=await run("seal-generate",{text:"春日平安",font,style:"red"});
    digests.add(py("import hashlib; im=Image.open(sys.argv[1]); assert im.getbbox(); print(hashlib.sha256(im.tobytes()).hexdigest())",img.path));
  }
  assert.equal(digests.size,6);
  for(const font of ["shuowen","bopokai","bakudai","mobo"]) await run("sign-type",{text:"陳小明",font});
  await assert.rejects(run("seal-generate",{font:"shuowen",text:"丫印"}),/丫.*U\+4E2B/);
  await assert.rejects(run("sign-type",{font:"bakudai",text:"王ﬁ"}),/ﬁ.*U\+FB01/);
  await assert.rejects(run("sign-type",{font:"jingfeng",text:"陳小明"}),/陳.*U\+9673/);
});

test("the local typeface index distinguishes unsupported names from covered names",()=>{
  const index=require("../lib/doctools/fonts/coverage.json");
  const faces=require("../lib/doctools/fonts/faces.json");
  const names=[..."陳林黃張李王吳劉蔡楊許鄭謝郭洪邱曾廖賴徐周葉蘇莊呂江何蕭羅高潘簡朱鍾游彭詹胡施沈余盧梁趙顏柯翁魏孫戴范宋方鄧杜傅侯曹薛丁卓阮馬董溫唐藍石蔣古汪紀姚連馮歐程湯姜田白鄒萬錢巫康尤龔嚴鐘黎邵武齊蘭褚牛顧鄺常"];
  assert.equal(new Set(names).size,100);
  const counts={shuowen:94,lxgwseal:17,jingfeng:47,bopokai:100,wenkai:100,mashan:58,mobo:100,bakudai:100,chenyu:100,zhimang:58};
  assert.deepEqual(Object.keys(index),faces.map(f=>f.value));
  for (const {value,blank} of faces) {
    function has(char) {
      const cp=char.codePointAt(0);
      const block=index[value][cp>>8];
      return block && (Buffer.from(block,"base64")[(cp&255)>>3] & (1<<(cp&7)));
    }
    assert.equal(names.filter(has).length,counts[value],value);
    assert.equal([...(blank||"")].filter(has).length,0,value);
    assert([..."春日平安"].every(has),value);
  }
});
