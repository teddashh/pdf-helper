"use strict";
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const {chromium} = require("playwright");
const {start} = require("../server");

async function check() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"editor-"));
  const server = start(0,dir);
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({locale:"en-US"});
    const errors = [];
    page.on("pageerror",error=>errors.push(error.message));
    const url = "http://127.0.0.1:"+addr.port+"/apps/doctools";
    await page.goto(url+"#pdf-editor");
    await page.waitForSelector("#ed-drop");
    const id = "dj-"+"a".repeat(32);
    let polls = 0;
    await page.route("**/jobs",r=>r.request().method()==="POST" ? r.fulfill({json:{id}}) : r.continue());
    await page.route("**/jobs/"+id,r=>{
      polls++;
      return r.fulfill({json:{id,status:"running"}});
    });
    await page.route("**/jobs/"+id+"/cancel",r=>r.fulfill({json:{ok:true}}));
    const file = "public/studio/sample.pdf";
    const first = page.waitForResponse(r=>r.url().endsWith("/"+id));
    await page.setInputFiles("#ed-picker",file);
    await first;
    assert(await page.isVisible("#ed-stop"),"Opening should have a stop control");
    const cancel = page.waitForRequest(r=>r.url().endsWith("/"+id+"/cancel"));
    await page.click("#ed-stop");
    await cancel;
    await page.unroute("**/jobs");
    await page.setInputFiles("#ed-picker",file);
    await page.waitForSelector("#ed-sheet img");
    assert.equal(polls,1);
    assert(await page.isVisible("#ed-apply"));
    assert(await page.isHidden("#ed-stop"));
    const draw = async (finish,other = false) => {
      await page.click('[data-tool="rect"]');
      await page.evaluate(({finish,other})=>{
        const sheet = globalThis.document.querySelector("#ed-sheet");
        const box = sheet.getBoundingClientRect();
        const fire=(name,offset,id=7)=>sheet.ownerDocument.getElementById("ed-sheet").dispatchEvent(
          new globalThis.PointerEvent(name,{bubbles:true,cancelable:true,pointerId:id,isPrimary:true,
            clientX:box.left+offset,clientY:box.top+offset}));
        fire("pointerdown",10);
        fire("pointermove",90);
        if (other) fire("pointerup",95,11);
        fire(finish,95);
        fire("pointermove",140);
      },{finish,other});
    };
    await draw("pointercancel",true);
    assert.equal(await page.locator(".ed-item").count(),0,"Cancelled marks must be rolled back");
    await draw("pointerup");
    assert.equal(await page.locator(".ed-item").count(),1);
    assert(await page.isVisible("#ed-undo"),"Missing annotation history");
    await page.click("#ed-undo");
    assert.equal(await page.locator(".ed-item").count(),0);
    await page.click("#ed-redo");
    assert.equal(await page.locator(".ed-item").count(),1);
    await page.keyboard.press("Control+z");
    assert.equal(await page.locator(".ed-item").count(),0);
    await page.locator(".ed-span").first().dispatchEvent("pointerdown",{isPrimary:true,button:0});
    const text = page.locator(".ed-item textarea");
    await text.fill("Revised chapter");
    await page.click("#ed-undo");
    assert.equal(await text.count(),0);
    assert.equal(await page.locator(".ed-erase").count(),0);
    await page.click("#ed-redo");
    assert.equal(await text.inputValue(),"Revised chapter");
    assert.equal(await page.locator(".ed-erase").count(),1);
    const queued = page.waitForResponse(r=>r.url().endsWith("/jobs") && r.request().method()==="POST");
    await page.click("#ed-apply");
    assert((await queued).ok());
    await page.waitForSelector("#ed-msg:not(:empty)");
    await page.waitForSelector('#jobs a[download][href*="edited"]',{timeout:30000});
    await page.click("#ed-close");
    await page.setInputFiles("#ed-picker",file);
    await page.waitForSelector("#ed-sheet img");
    assert(await page.isDisabled("#ed-undo"));
    assert(await page.isDisabled("#ed-redo"));
    // A stalled request must not own controls or messages in a different tool.
    await page.goto(url+"#pdf-booklet");
    await page.waitForSelector("#drop");
    await page.setInputFiles("#picker",file);
    await page.waitForSelector(".dt-file");
    const hold = new AbortController();
    const pending = once(hold.signal,"abort");
    await page.route("**/jobs",async route=>{
      if (route.request().method()!=="POST") return route.continue();
      await pending;
      await route.fulfill({json:{id}});
    });
    const posted = page.waitForRequest(r=>r.url().endsWith("/jobs") && r.method()==="POST");
    await page.click("#run");
    await posted;
    try {
      await page.evaluate(()=>{globalThis.location.hash="pdf-rotate";});
      await page.waitForFunction(()=>globalThis.document.querySelectorAll(".dt-file").length===0);
      await page.setInputFiles("#picker",file);
      await page.waitForSelector(".dt-file");
      assert.equal(await page.isEnabled("#run"),true,"previous submission owns new controls");
    } finally { hold.abort(); }
    const denied = new AbortController();
    const failed = once(denied.signal,"abort");
    let offline = true;
    await page.unroute("**/jobs");
    await page.route("**/jobs",async route=>{
      if (offline) {
        await route.fulfill({status:503,body:"Unavailable"});
        denied.abort();
      } else await route.fulfill({json:{jobs:[]}});
    });
    await page.evaluate(()=>globalThis.document.dispatchEvent(new Event("doctools:job")));
    await failed;
    await page.waitForFunction(()=>globalThis.document.getElementById("jobs").textContent.includes("trying again"));
    assert(await page.isVisible("#job-retry"),"No manual refresh after connection loss");
    offline = false;
    await page.click("#job-retry");
    await page.waitForSelector("#job-retry",{state:"hidden"});
    assert(!(await page.textContent("#jobs")).includes("trying again"));
    assert.deepEqual(errors,[]);
    console.log("Editor cancellation, pointer rollback, undo, apply, stale submissions and offline retry passed");
  } finally {
    await browser.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(dir,{recursive:true,force:true});
  }
}
check().catch(error=>{console.error(error);process.exitCode=1;});
