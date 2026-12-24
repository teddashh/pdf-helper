"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const {once} = require("node:events");
const os = require("node:os");
const path = require("node:path");
const {chromium} = require("playwright");
const {start} = require("../server");

async function checkWorkflow() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"workflow-"));
  const server = start(0,dir);
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const site = process.env.STUDIO_URL;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({locale:"en-US",viewport:{width:390,height:844}});
    page.setDefaultTimeout(16000);
    const errors = [];
    const writes = [];
    page.on("pageerror",e=>errors.push(e.message));
    page.on("request",r=>{ if(r.method()!=="GET") writes.push(r.url()); });
    await page.goto(site || "http://127.0.0.1:"+addr.port+"/apps/pdf");
    await page.waitForSelector(".sheet canvas[data-painted]");
    const click = id=>page.click("#wf-"+id);
    const download = async selector=>{
      const [result] = await Promise.all([page.waitForEvent("download"),page.click(selector)]);
      assert.equal(await result.failure(),null);
      return fs.readFileSync(await result.path());
    };
    assert.equal(await page.locator("#wf-open").count(),1);
    await click("open");
    const fit = async ()=>{
      assert.equal(await page.locator("#wf-dialog").evaluate(el=>el.scrollWidth<=el.clientWidth),true);
    };
    await fit();
    await page.selectOption("#wf-preset","fold");
    const settings = await download("#wf-save");
    const {steps} = JSON.parse(settings.toString());
    assert.deepEqual(steps.map(step=>step.tool),["pdf-rotate","pdf-booklet"]);
    await page.click("#wf-steps button[data-move=up]:enabled");
    assert.equal(await page.locator(".wf-tool").first().inputValue(),"pdf-booklet");
    const upload = buffer=>page.setInputFiles("#wf-settings",{name:"workflow.json",mimeType:"application/json",buffer});
    await upload(Buffer.from('{"version":1,"steps":[{"tool":"arbitrary"}]}'));
    await page.waitForSelector("#wf-status.error");
    assert.equal(await page.locator(".wf-tool").first().inputValue(),"pdf-booklet");
    await upload(settings);
    await page.waitForFunction(()=>/** @type {HTMLSelectElement} */(globalThis.document.querySelector(".wf-tool")).value==="pdf-rotate");
    assert.deepEqual(writes,[]);
    await click("run");
    await page.waitForSelector("#wf-approve:enabled");
    await click("next");
    await page.waitForSelector("#wf-approve:enabled");
    assert.match(await page.textContent("#wf-page"),/2 \/ 6/);
    await click("cancel");
    await page.waitForSelector("#wf-run:enabled");
    assert.equal(await page.locator(".wf-download").count(),0);
    await click("run");
    for (const count of [6,4]) {
      await page.waitForSelector("#wf-approve:enabled");
      await fit();
      assert.equal(await page.locator("#wf-proof canvas").count(),2);
      assert.match(await page.textContent("#wf-page"),new RegExp("1 / "+count));
      await click("approve");
    }
    const {PDFDocument} = await import("../public/studio/vendor/"+"pdf-lib.min.mjs");
    const file = await download(".wf-download");
    assert.equal((await PDFDocument.load(file)).getPageCount(),4);
    assert.equal(await page.locator(".sheet").count(),6);
    await page.click(".wf-append");
    await page.waitForSelector(".sheet:nth-child(10)");
    await page.click("#ps-undo");
    assert.equal(await page.locator(".sheet").count(),6);
    await page.click("#lang");
    await page.waitForSelector('html[lang^="zh"]');
    await click("open");
    await page.setViewportSize({width:320,height:740});
    await fit();
    assert.match(await page.textContent("#wf-run"),/執行/);
    assert.deepEqual(errors,[]);
    if (site) assert.deepEqual(writes,[]);
    else assert.equal(writes.filter(url=>url.endsWith("/jobs")).length,3);
    console.log("Portable settings, cancellation, visual review, output PDF, reversible append and responsive UI passed");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
checkWorkflow().catch(error=>{ console.error(error); process.exitCode=1; });
