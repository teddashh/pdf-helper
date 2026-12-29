"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {resolvePython,runWorker} = require("../lib/doctools/python");

const work = fs.mkdtempSync(path.join(os.tmpdir(),"batch-tests-"));
test.after(() => fs.rmSync(work, {recursive:true,force:true}));
const source = (name, kind="pdf") => ({path:path.join(work,name),name,kind});
const pdf = source("甲.pdf");
const bad = source("bad.pdf");
const image = source("seal.png","png");
const many = source("many.pdf");
const twice = source("two.pdf");
const outDir = () => fs.mkdtempSync(path.join(work,"out-"));

test.before(() => {
  execFileSync(resolvePython(),["-c",`
import pymupdf as pdf, sys
from PIL import Image
for dest,count in zip(sys.argv[1:4], [1,2,250]):
    with pdf.open() as doc:
        for _ in range(count):
            doc.new_page().insert_text((10,20), "ID A123456789")
        doc.save(dest)
Image.new("RGB",(10,10),"red").save(sys.argv[4])
`,pdf.path,twice.path,many.path,image.path]);
  fs.writeFileSync(bad.path,"%PDF-broken");
});

function unpack(result) {
  const [zip] = result.files;
  assert.deepEqual(fs.readdirSync(path.dirname(zip.path)), [zip.name]);
  return JSON.parse(execFileSync(resolvePython(), ["-c",`
import json,sys,zipfile,pymupdf as pdf
with zipfile.ZipFile(sys.argv[1]) as z:
    assert z.testzip() is None
    entries = []
    for name in z.namelist():
        blob = z.read(name)
        if name.endswith(".pdf"):
            with pdf.open(stream=blob,filetype="pdf") as doc:
                entries.append([name,doc[0].get_text(),len(doc[0].get_images())])
        else:
            entries.append([name,blob.decode("utf-8-sig")])
    print(json.dumps(entries))
`,zip.path],{encoding:"utf8"}));
}

for (const [script,op,suffix] of [["pdf_doc.py","compress","small"],["pdf_stamp.py","stamp","stamped"],["deident.py","run","masked"]]) {
  const run = (docs, options={}, folder=outDir()) => runWorker(script,{
    op,outDir:folder,options,inputs:op==="stamp" ? [image,...docs] : docs,
  });
  test(op+" isolates failures and preserves both same-name outputs", async () => {
    const result = await run([pdf,bad,pdf],{outputName:"ignore.pdf"});
    assert.deepEqual(result.report.batch,{succeeded:2,failed:1});
    const rows = result.report.sections[0].rows;
    assert.deepEqual(rows.map(r=>r[2].zh),["成功","失敗","成功"]);
    assert.equal(rows[1][3].en,"Unreadable PDF");
    assert.ok(!JSON.stringify(result.report).includes(work));
    const entries = unpack(result);
    assert.deepEqual(entries.map(r=>r[0]),["甲_"+suffix+".pdf","甲_"+suffix+" (2).pdf"]);
    for (const [,text,images] of entries) {
      assert.equal(images,op==="stamp" ? 1 : 0);
      assert.equal(text.includes("A123456789"),op!=="run");
    }
  });
  test(op+" enforces aggregate limits before transformation and skips empty ZIPs", async () => {
    const folder = outDir();
    await assert.rejects(run([many,many,pdf],{pages:"1"},folder),/500 PDF pages/);
    await assert.rejects(run(Array(13).fill(pdf),{},folder),/12 documents/);
    const result = await run([bad,bad],{},folder);
    assert.deepEqual(result.report.batch,{succeeded:0,failed:2});
    assert.deepEqual(result.files,[]);
    assert.deepEqual(fs.readdirSync(folder),[]);
  });
}

test("stamp accepts 12 PDFs plus one shared image and keeps going after a page selection error", async () => {
  const inputs = [pdf,image,...Array(11).fill(twice)];
  const result = await runWorker("pdf_stamp.py",{op:"stamp",outDir:outDir(),inputs,options:{pages:"2"}});
  assert.deepEqual(result.report.batch,{succeeded:11,failed:1});
  assert.match(result.report.sections[0].rows[0][3].en,/page selection/);
  assert.equal(unpack(result).length,11);
});

test("mixed preview keeps file positions and private codes, and masks every text format independently", async () => {
  const texts = ["csv","md","txt","json","xml"].map(kind => source("same."+kind,kind));
  texts.forEach((file,i)=>fs.writeFileSync(file.path,"row "+i+" A123456789"));
  const inputs = [pdf,bad,...texts,pdf];
  const run = options => runWorker("deident.py",{op:"run",inputs,options,outDir:outDir()});
  const preview = await run({preview:true});
  assert.deepEqual(preview.files,[]);
  assert.ok(!JSON.stringify(preview.report).includes("A123456789"));
  const locations = preview.report.sections.find(s=>s.title.en==="PDF locations").rows;
  assert.deepEqual(locations.map(row=>row[1]),[1,8]);
  const result = await run({preserve:[locations[1][0]]});
  const entries = unpack(result);
  assert.equal(entries.length,7);
  assert.ok(!entries[0][1].includes("A123456789"));
  assert.ok(entries[6][1].includes("A123456789"));
  texts.forEach((_,i) => {
    assert.match(entries[i+1][1],new RegExp("^row "+i+" "));
    assert.ok(!entries[i+1][1].includes("A123456789"));
  });
  await assert.rejects(run({preserve:["stale"]}),/outdated preview code/);
});

test("500 PDF pages are allowed and input bytes are checked on disk", async () => {
  const run = inputs=>runWorker("deident.py",{op:"run",inputs,outDir:outDir(),options:{preview:true,pages:"1"}});
  assert.equal((await run([many,many])).report.batch.succeeded,2);
  const huge = source("huge.txt","txt");
  fs.writeFileSync(huge.path,"x");
  fs.truncateSync(huge.path,60*1024*1024);
  await assert.rejects(run([pdf,huge]),/60 MiB/);
});
