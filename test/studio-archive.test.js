"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const {resolvePython} = require("../lib/doctools/python");

const load = ()=>import("../public/studio/archive.mjs");
const sample = fs.readFileSync(path.join(__dirname,"../public/studio/sample.pdf"));
const entry = (name,output=new Blob([sample]))=>({name,output});

test("Python zipfile reads twelve UTF-8 PDFs in order, including a multi-chunk file, byte for byte",async()=>{
  const {collectResults} = await load();
  const entries = Array.from({length:12},(_,i)=>entry((i+1)+"-海岸線.pdf",new Blob([sample,new Uint8Array(i===1 ? 1200001 : i)])));
  entries[2].name = "3-🪸"+"海".repeat(128)+".pdf";
  entries[3].name = "4-Proof:*?\u202E.pdf";
  const archive = await collectResults(entries,new AbortController().signal);
  assert.equal(archive.type,"application/zip");
  const check = `
import io, json, pathlib, sys, zipfile
source = pathlib.Path(sys.argv[1]).read_bytes()
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as archive:
    assert archive.testzip() is None
    for index, item in enumerate(archive.infolist()):
        assert item.compress_type == zipfile.ZIP_STORED
        assert item.flag_bits & 0x800
        assert archive.read(item) == source + bytes(1200001 if index == 1 else index)
    print(json.dumps(archive.namelist()))
`;
  const names = JSON.parse(execFileSync(resolvePython(),["-c",check,path.join(__dirname,"../public/studio/sample.pdf")],{
    input:Buffer.from(await archive.arrayBuffer()),encoding:"utf8",
  }));
  assert.equal(names.length,12);
  assert.match(names[2],/^3-🪸海+[.]pdf$/u);
  assert(Buffer.byteLength(names[2])<=255);
  assert.match(names[3],/^4-Proof_+[.]pdf$/);
  for (const [i,name] of names.entries()) if (i!==2 && i!==3) assert.equal(name,entries[i].name);
});

test("unsafe paths, invalid PDFs and name collisions fail before a partial ZIP escapes",async()=>{
  const {collectResults} = await load();
  for (const name of ["","../x.pdf","dir/n.pdf","dir\\n.pdf","/absolute.pdf","C:escape.pdf","a\u0000b.pdf","a.zip",".pdf","NUL.pdf"]) {
    await assert.rejects(collectResults([entry(name)]),/file/);
  }
  for (const [one,two] of [
    ["Bill.pdf","bill.PDF"],["café.pdf","cafe\u0301.pdf"],["x?.pdf","x*.pdf"],
    ["長".repeat(100)+"1.pdf","長".repeat(100)+"2.pdf"],
  ]) await assert.rejects(collectResults([entry(one),entry(two)]),/file/);
  for (const invalid of [null,{},entry("a.pdf",new Blob()),entry("a.pdf",new Blob(["invalid"]))]) {
    await assert.rejects(collectResults([invalid]),/file/);
  }
});

test("count and aggregate PDF limits are checked before reading any bytes",async()=>{
  const {collectResults} = await load();
  const chunk = new Blob([new Uint8Array(1024*1024)]);
  class Unreadable extends Blob { slice() { assert.fail("unexpected read"); } }
  const huge = new Unreadable(Array(60).fill(chunk));
  for (const batch of [[],Array(13).fill(entry("x.pdf")),[entry("1.pdf",huge),entry("2.pdf")]]) {
    await assert.rejects(collectResults(batch),/limit/);
  }
});

test("cancellation before and during a read never publishes a download",async()=>{
  const {collectResults} = await load();
  await assert.rejects(collectResults([entry("a.pdf")],AbortSignal.abort()),{name:"AbortError"});
  const controller = new AbortController();
  const pending = collectResults([entry("a.pdf")],controller.signal);
  controller.abort();
  await assert.rejects(pending,{name:"AbortError"});
});
