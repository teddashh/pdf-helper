"use strict";
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { start } = require("../server");

async function checkStudio() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),"studio-check-"));
  const server = start(0,root);
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({acceptDownloads:true, locale:"en-US"});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    await page.goto(process.env.STUDIO_URL || "http://127.0.0.1:"+addr.port+"/apps/pdf");
    page.setDefaultTimeout(15000);
    const tiles = page.locator(".sheet");
    await page.waitForSelector(".sheet canvas[data-painted]");
    assert.equal(await tiles.count(), 6);
    const click = key => page.click("#ps-"+key);
    await click("turn");
    await click("copy");
    assert.equal(await tiles.count(), 7);
    await click("undo");
    assert.equal(await tiles.count(), 6);
    await click("redo");
    await click("delete");
    await click("preview");
    await page.waitForSelector("dialog[open] canvas[data-painted]");
    await page.keyboard.press("Escape");
    await page.fill("#ps-range", "1,3-4");
    await page.press("#ps-range","Enter");
    assert.equal(await page.locator(".sheet.chosen").count(),3);
    const pending = page.waitForEvent("download");
    await click("export");
    const download = await pending;
    const data = fs.readFileSync(await download.path());
    const { PDFDocument } = await import("../public/studio/vendor/" + "pdf-lib.min.mjs");
    const doc = await PDFDocument.load(data);
    assert.equal(doc.getPageCount(),6);
    assert.equal(doc.getPage(0).getRotation().angle,90);
    await page.setInputFiles("#ps-files",["public/studio/sample.pdf","public/studio/sample.pdf"]);
    await tiles.nth(11).waitFor();
    assert.equal(await tiles.count(),12);
    if (!process.env.STUDIO_URL) {
      let sent = 0;
      page.on("request", r => { if (r.method() === "POST" && r.url().includes("/uploads?")) sent++; });
      await page.fill("#ps-range","2-5");
      await click("select");
      await page.selectOption("#ps-scope","selection");
      await click("send");
      await page.selectOption("#next-tool","pdf-booklet");
      await page.click("#next-run");
      await page.waitForSelector(".dt-file");
      await page.click("#run");
      await page.locator("a.dt-studio").first().click();
      await page.waitForSelector(".sheet canvas[data-painted]");
      assert.equal(await tiles.count(),2);
      assert.equal(sent,1);
      assert.equal(new URL(page.url()).search,"");
    }
    assert.deepEqual(errors,[]);
    console.log("Studio PDF render, edit, preview, download and multi-file import passed");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
checkStudio().catch(err => { console.error(err); process.exit(1); });
