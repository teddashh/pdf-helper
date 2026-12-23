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
    // Cancel before the worker completes. No file or upload may outlive cancellation.
    const wasCancelled = await page.evaluate(() => {
      const doc = globalThis.document;
      doc.getElementById("ps-export").click();
      const stop = doc.getElementById("ps-cancel");
      if (stop.hidden) return false;
      stop.click();
      return true;
    });
    assert(wasCancelled,"export must be cancellable");
    await page.waitForFunction(()=>globalThis.document.getElementById("ps-status").textContent==="Cancelled");
    assert.equal(await tiles.count(),6);
    await page.click(".ps-chapters summary");
    await page.fill("#ps-chapter","Field notes");
    await page.press("#ps-chapter","Enter");
    assert.equal(await page.textContent("#ps-index button"),"1 · Field notes");
    await page.click("#ps-index button");
    await click("unmark");
    assert.equal(await page.textContent("#ps-marks"),"0");
    await click("undo");
    assert.equal(await page.textContent("#ps-marks"),"1");
    await page.click(".ps-chapters summary");
    const untouched = await page.waitForSelector(".sheet:nth-child(2) canvas[data-painted]");
    await click("turn");
    assert(await untouched.evaluate(el => el.isConnected), "unmodified thumbnail redrawn");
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
    await page.click("#lang");
    await page.waitForSelector('html[lang^="zh"] #ps-count');
    assert.equal(await tiles.count(),12);
    await page.click("#lang");
    await page.waitForSelector('html[lang="en"] #ps-count');
    assert.equal(await tiles.count(),12);
    await page.setInputFiles("#ps-files", [
      {name:"valid.pdf",mimeType:"application/pdf",buffer:data},
      {name:"broken.pdf",mimeType:"application/pdf",buffer:Buffer.from("broken")},
    ]);
    await page.waitForSelector("#ps-status.error");
    assert.equal(await tiles.count(),12);
    await page.setInputFiles("#ps-files",Array(11).fill("public/studio/sample.pdf"));
    await page.waitForSelector("#ps-status.error");
    assert.match(await page.textContent("#ps-status"),/60 MiB/);
    assert.equal(await tiles.count(),12);
    await page.check("#ps-backs");
    await click("weave");
    assert.match(await tiles.nth(1).getAttribute("title"), / · 6$/);
    await click("undo");
    assert.match(await tiles.nth(1).getAttribute("title"), / · 2$/);
    await page.fill("#ps-find", "coast");
    await page.press("#ps-find","Enter");
    await page.waitForSelector("#ps-proof-list button");
    assert.equal(await page.locator("#ps-proof-list button").count(),6);
    await click("audit");
    await page.waitForSelector('#ps-proof-list button[data-same="0"]');
    assert.equal(await page.locator("#ps-proof-list button").count(),6);
    await page.click('#ps-proof-list button[data-same="0"]');
    await page.waitForSelector('dialog[open] canvas[data-painted] + canvas[data-painted]');
    assert.equal(await page.textContent("#ps-page"), "1 | 7");
    await page.keyboard.press("Escape");
    await click("pick");
    assert.equal(await page.locator(".sheet.chosen").count(),6);
    await click("delete");
    assert.equal(await tiles.count(),6);
    await click("undo");
    assert.equal(await tiles.count(),12);
    await page.selectOption("#ps-layout","letter-right");
    assert.equal(await page.locator("#ps-pairs button").count(),6);
    assert.deepEqual(await page.locator("#ps-pairs button:first-child b").allTextContents(),["1","12"]);
    await page.click("#ps-pairs button:first-child");
    await page.waitForSelector('dialog[open] canvas[data-painted] + canvas[data-painted]');
    assert.equal(await page.textContent("#ps-page"), "1 | 12");
    await page.keyboard.press("ArrowRight");
    assert.equal(await page.textContent("#ps-page"), "11 | 2");
    await page.keyboard.press("Escape");
    const imposition = page.waitForEvent("download");
    await click("export");
    const booklet = await PDFDocument.load(fs.readFileSync(await (await imposition).path()));
    assert.equal(booklet.getPageCount(),6);
    assert.equal(booklet.getPage(0).getWidth(),792);
    await page.selectOption("#ps-layout","pages");
    page.once("dialog",dialog=>dialog.accept());
    const saved = page.waitForEvent("download");
    await click("save");
    const project = await saved;
    assert.equal(project.suggestedFilename(),"layout.pdfstudio");
    await click("reset");
    await page.setInputFiles("#ps-project",{name:"layout.pdfstudio",mimeType:"application/octet-stream",buffer:fs.readFileSync(await project.path())});
    await tiles.nth(11).waitFor();
    assert.equal(await page.locator(".sheet.chosen").count(),6);
    await page.setInputFiles("#ps-project",{name:"broken.pdfstudio",mimeType:"application/octet-stream",buffer:Buffer.from("invalid")});
    await page.waitForSelector("#ps-status.error");
    assert.equal(await tiles.count(),12);
    if (!process.env.STUDIO_URL) {
      // Force only the action timeout to fire, keeping the real page clock.
      await page.evaluate(() => {
        Reflect.set(globalThis,"normalTimer",globalThis.setTimeout);
        const normal = globalThis.setTimeout;
        globalThis.setTimeout = new Proxy(normal, {
          apply(target, receiver, args) {
            if (args[1] === 60000) args[1] = 1;
            return Reflect.apply(target,receiver,args);
          },
        });
      });
      await click("send");
      await page.click("#next-run");
      await page.waitForSelector("dialog.dt-next [role=status]:not(:empty)", {timeout:5000});
      assert.equal(await page.isDisabled("#next-run"),false);
      await page.keyboard.press("Escape");
      assert.equal(await tiles.count(),12);
      await page.evaluate(() => { globalThis.setTimeout = Reflect.get(globalThis,"normalTimer"); });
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
