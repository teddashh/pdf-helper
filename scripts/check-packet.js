"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {once} = require("node:events");
const {execFileSync} = require("node:child_process");
const os = require("node:os");
const path = require("node:path");
const {chromium} = require("playwright");
const {resolvePython} = require("../lib/doctools/python");
const {start} = require("../server");

async function checkPacket() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"packet-"));
  const server = start(0,dir);
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({locale:"en-US"});
    page.setDefaultTimeout(12000);
    const errors = [], writes = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>{ if(r.method()!=="GET") writes.push(r.url()); });
    const url=process.env.STUDIO_URL || "http://127.0.0.1:"+addr.port+"/apps/pdf";
    await page.route("**/*",route=>{
      if (new URL(route.request().url()).origin===new URL(url).origin) return route.continue();
      errors.push("Unexpected network request");
      return route.abort();
    });
    await page.goto(url);
    await page.waitForSelector(".sheet canvas[data-painted]");
    const click = id=>page.click("#pk-"+id);
    const names = page.locator(".pk-name");
    const rule = value=>page.selectOption("#pk-rule",value);
    const ready = ()=>page.waitForSelector("#pk-apply:enabled");
    const download = async selector=>{
      const [result] = await Promise.all([page.waitForEvent("download"),page.click(selector)]);
      assert.equal(await result.failure(),null);
      return fs.readFileSync(await result.path());
    };
    assert.equal(await page.locator("#ps-split").count(),1);
    const qrInput=execFileSync(resolvePython(),["-c",`
import cv2,sys,pymupdf as pdf
d=pdf.open()
for contents in ["https://example.invalid/test","SPLIT-42","SPLIT-420"]:
    p=d.new_page()
    qr=cv2.QRCodeEncoder_create().encode(contents)
    png=cv2.imencode(".png",cv2.resize(qr,(480,480),interpolation=cv2.INTER_NEAREST))[1]
    p.insert_image(pdf.Rect(110,230,490,610),stream=png.tobytes())
sys.stdout.buffer.write(d.tobytes())`]);
    await page.setInputFiles("#ps-files",{name:"codes.pdf",mimeType:"application/pdf",buffer:qrInput});
    await page.waitForSelector("#ps-sample",{state:"hidden"});
    await page.click("#ps-split");
    await rule("qr");
    await page.fill("#pk-word","SPLIT-42");
    await click("apply");
    await ready();
    assert.deepEqual(await page.locator(".pk-divider").evaluateAll(nodes=>nodes.map(node=>node.getAttribute("data-index"))),["1"]);
    assert.equal(await names.count(),2);
    await click("close");
    await page.reload();
    await page.waitForSelector(".sheet canvas[data-painted]");
    await page.click("#ps-split");
    await page.waitForSelector("#pk-tiles canvas[data-painted]");
    const widths = async()=>{
      for (const width of [320,390,768,1440]) {
        await page.setViewportSize({width,height:840});
        for(const selector of ["#pk-dialog","#pk-tiles","#pk-files"]) {
          assert(await page.locator(selector).evaluate(el=>el.scrollWidth<=el.clientWidth),selector+" overflows "+width);
        }
      }
    };
    await widths();
    assert.equal(await names.count(),3);
    await names.nth(0).fill("A");
    await names.nth(1).fill("ａ");
    assert(await page.isDisabled("#pk-zip"));
    await names.nth(1).fill("../danger");
    assert(await page.isDisabled("#pk-zip"));
    await names.nth(1).fill("sample");
    assert(await page.isEnabled("#pk-zip"));
    await page.locator(".pk-cut").nth(2).click();
    assert.equal(await names.count(),2);
    await page.locator(".pk-thumb").first().click();
    await page.waitForSelector("#ps-view[open] canvas[data-painted]");
    await page.keyboard.press("Escape");
    await page.waitForSelector("#pk-dialog[open]");
    await rule("keyword");
    await page.fill("#pk-word","coast");
    await click("apply");
    await ready();
    assert(!(await page.locator("#pk-status").evaluate(el=>el.classList.contains("error"))));
    await rule("size");
    await page.fill("#pk-limit","1");
    await click("apply");
    await ready();
    assert.equal(await names.count(),1);
    await rule("patch");
    const marker=await download("#pk-sheet");
    await click("close");
    const input=execFileSync(resolvePython(),["-c",`
import sys,pymupdf as pdf
d=pdf.open()
for i in range(1,9):
    p=d.new_page()
    if i!=3: p.insert_text((52,72), "Receipt "+str(i),fontsize=18)
d.set_toc([[1,"Receipt",1],[2,"Second",2],[1,"Receipt",4],[1,"Report",6]])
sys.stdout.buffer.write(d.tobytes())`]);
    await page.setInputFiles("#ps-files",{name:"packet.pdf",mimeType:"application/pdf",buffer:input});
    await page.waitForSelector(".sheet:nth-child(8)");
    await page.click("#ps-split");
    await rule("bookmark");
    await click("apply");
    await ready();
    await page.check("#pk-titles");
    assert.deepEqual(await names.evaluateAll(rows=>rows.map(row=>/** @type {HTMLInputElement} */(row).value)),["01-Receipt","02-Receipt","03-Report"]);
    await page.check("#pk-keep");
    await rule("blank");
    await click("apply");
    await ready();
    assert.equal(await page.locator(".pk-divider").count(),1);
    const mapping=async()=>JSON.parse((await download("#pk-map")).toString());
    assert.deepEqual((await mapping()).excluded,[]);
    page.once("dialog",d=>d.accept());
    await click("omit");
    await names.nth(2).fill("文件");
    const mapped=await mapping();
    assert.deepEqual(mapped.excluded,[3]);
    assert.deepEqual(mapped.files.map(f=>f.pages),[[1,2],[4,5],[6,7,8]]);
    const zip=await download("#pk-zip");
    const verify=`
import sys,io,zipfile,pymupdf as pdf
with zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())) as z:
    assert z.testzip() is None
    assert z.namelist()==["01-Receipt.pdf","02-Receipt.pdf","文件.pdf"]
    for name,expected in zip(z.namelist(),[[1,2],[4,5],[6,7,8]]):
        with pdf.open(stream=z.read(name),filetype="pdf") as d:
            assert [int(p.get_text().split()[-1]) for p in d]==expected`;
    execFileSync(resolvePython(),["-c",verify],{input:zip});
    await click("close");
    assert.equal(await page.locator(".sheet").count(),8);
    await page.fill("#ps-range","1,4,8");
    await page.click("#ps-select");
    await page.selectOption("#ps-scope","selection");
    await page.click("#ps-split");
    assert.match(await page.textContent("#pk-counts"),/Selection only/);
    assert.deepEqual((await mapping()).files.map(f=>f.pages),[[1,4],[8]]);
    const one=await download("#pk-files>div:first-child button");
    execFileSync(resolvePython(),["-c",`
import sys,pymupdf
with pymupdf.open(stream=sys.stdin.buffer.read(),filetype="pdf") as doc:
    assert [p.get_text().strip() for p in doc]==["Receipt 1","Receipt 4"]`],{input:one});
    await click("close");
    await page.selectOption("#ps-scope","all");
    await page.click("#lang");
    await page.waitForSelector('html[lang^="zh"]');
    await page.setInputFiles("#ps-files",[
      {name:"marker.pdf",mimeType:"application/pdf",buffer:marker},
      {name:"more.pdf",mimeType:"application/pdf",buffer:input}
    ]);
    await page.waitForSelector(".sheet:nth-child(17)");
    await page.click("#ps-split");
    await rule("patch");
    await click("apply");
    await ready();
    await page.waitForSelector(".pk-divider");
    assert.equal(await page.locator(".pk-divider").count(),1);
    await widths();
    await rule("count");
    await page.fill("#pk-count","1");
    await click("apply");
    await ready();
    const packCount=async()=>Number(execFileSync(resolvePython(),["-c","import sys,io,zipfile; print(len(zipfile.ZipFile(io.BytesIO(sys.stdin.buffer.read())).namelist()))"],{input:await download("#pk-zip")}));
    assert.equal(await packCount(),12);
    assert.equal(await packCount(),5);
    await rule("blank");
    await page.evaluate(()=>{
      globalThis.document.getElementById("pk-apply").click();
      globalThis.document.getElementById("pk-cancel").click();
    });
    await ready();
    assert.equal(await names.count(),17);
    assert.match(await page.textContent("#pk-status"),/取消/);
    assert.deepEqual(writes,[]);
    assert.deepEqual(errors,[]);
    console.log("Packet review, mark/omit, ZIP pages, budgets, Patch T and exact QR, cancellation, 320–1440px and both languages passed.");
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
checkPacket().catch(error=>{ console.error(error); process.exitCode=1; });
