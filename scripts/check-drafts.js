"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");

async function checkDrafts() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"studio-drafts-"));
  const server = start(0,directory);
  await once(server,"listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = process.env.STUDIO_URL || "http://127.0.0.1:"+address.port+"/apps/pdf";
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({locale:"en-US",viewport:{width:320,height:740}});
    const errors = [];
    page.on("pageerror",error=>errors.push(error.message));
    page.on("request",req=>{
      if (req.method() !== "GET" || req.url().includes("/uploads")) errors.push(req.url());
    });
    page.setDefaultTimeout(12000);
    const ready = async () => {
      await page.waitForSelector(".sheet canvas[data-painted]");
      await page.waitForSelector("#ps-drafts[data-state=off],#ps-drafts[data-state=available]");
    };
    await page.goto(url);
    await ready();
    const click = id=>page.click("#ps-"+id);
    const select = value=>page.selectOption("#ps-layout",value);
    const state = value=>page.waitForSelector('#ps-drafts[data-state="'+value+'"]');
    await page.setInputFiles("#ps-files","public/studio/sample.pdf");
    await page.waitForSelector("#ps-sample",{state:"hidden"});
    await click("copy");
    assert.equal(await page.locator(".sheet").count(),7);
    await state("off");
    await page.click("#ps-drafts summary");
    await page.selectOption("#ps-draft-hours","1");
    await click("draft-enable");
    await state("saved");
    await select("a4-4");
    await click("copy");
    await state("saved");
    assert.equal(await page.locator(".sheet").count(),8);
    assert.match(await page.textContent("#ps-draft-status"),/KiB|MiB/);
    if (!process.env.STUDIO_URL) {
      const cookies = await page.context().cookies();
      await page.context().clearCookies();
      await page.reload();
      await ready();
      await state("off");
      await page.context().addCookies(cookies);
      console.log("Local owner isolation passed");
    }
    await page.reload();
    await ready();
    await state("available");
    assert.equal(await page.locator(".sheet").count(),6);
    if (!process.env.STUDIO_URL) {
      const cookies = await page.context().cookies();
      await page.context().clearCookies();
      await click("draft-restore");
      await page.waitForFunction(()=>["unavailable","saved"].includes(globalThis.document.getElementById("ps-drafts").dataset.state));
      assert.equal(await page.locator(".sheet").count(),6,"stale tab must not restore another owner's source PDFs");
      await state("unavailable");
      assert.equal(await page.isVisible("#ps-draft-restore"),false);
      await page.context().addCookies(cookies);
      await page.reload();
      await ready();
      await state("available");
    }
    await click("draft-restore");
    await page.waitForSelector(".sheet:nth-child(8)");
    await state("saved");
    assert.equal(await page.inputValue("#ps-layout"),"a4-4");
    assert.equal(await page.inputValue("#ps-draft-hours"),"1");
    await page.click("#lang");
    await page.waitForSelector('html[lang^="zh"]');
    assert.match(await page.textContent("#ps-draft-clear"),/刪除/);
    assert.equal(await page.locator("html").evaluate(el=>el.scrollWidth),320);
    await click("copy");
    page.once("dialog",dialog=>dialog.accept());
    await click("draft-clear");
    await state("off");
    assert.equal(await page.locator(".sheet").count(),9);
    await page.reload();
    await ready();
    await state("off");
    await page.setInputFiles("#ps-files","public/studio/sample.pdf");
    await page.waitForSelector("#ps-sample",{state:"hidden"});
    await page.click("#ps-drafts summary");
    await page.selectOption("#ps-draft-hours","1");
    await click("draft-enable");
    await state("saved");
    await page.clock.setFixedTime(new Date(Date.now()+7200000));
    await page.reload();
    await ready();
    await state("off");
    assert.deepEqual(errors,[]);
    console.log("Draft opt-in, restore, expiry, bilingual mobile UI and clear passed");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(directory,{recursive:true,force:true});
  }
}

checkDrafts().catch(error=>{console.error(error);process.exitCode=1;});
