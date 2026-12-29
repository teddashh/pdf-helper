"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

async function checkBatch() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "batch-browser-"));
  const server = start(0, directory);
  let browser;
  try {
    await once(server, "listening");
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const pdf = path.join(directory, "first.pdf");
    const png = path.join(directory, "stamp.png");
    const fixture = {pyDir:path.join(__dirname, "../test/fixtures/py")};
    await runWorker("pdf_probe.py", {op:"make",path:pdf,pages:1,label:"A123456789"}, fixture);
    await runWorker("pdf_probe.py", {op:"make_image",path:png,width:32,height:32}, fixture);
    const bad = path.join(directory, "broken.pdf");
    const last = path.join(directory, "last.pdf");
    const text = path.join(directory, "last.txt");
    fs.writeFileSync(bad, "%PDF-corrupted");
    fs.copyFileSync(pdf, last);
    fs.writeFileSync(text, "ID A123456789");

    browser = await chromium.launch();
    const page = await browser.newPage({locale:"en-US",viewport:{width:390,height:844}});
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    for (const [tool, zip] of [["pdf-compress","compressed"],["pdf-stamp","stamped"],["deident","masked"]]) {
      await page.goto(base + "/apps/doctools#" + tool);
      await page.waitForSelector("#drop");
      const stamp = tool === "pdf-stamp";
      if (!stamp) {
        await page.setInputFiles("#picker", Array(13).fill(pdf));
        await page.waitForSelector("#msg:text('Batch limit exceeded')");
        assert.equal(await page.locator(".dt-file").count(), 0);
      }
      await page.setInputFiles("#picker", stamp ? [png,pdf] : [pdf]);
      await page.locator(".dt-file").nth(stamp ? 1 : 0).waitFor();
      assert.equal(await page.locator("[data-key=outputName]").count(), 1);
      await page.setInputFiles("#picker", [bad, tool === "deident" ? text : last]);
      await page.locator(".dt-file").nth(stamp ? 3 : 2).waitFor();
      assert.equal(await page.locator("[data-key=outputName]").count(), 0);
      await page.click("#run");
      const link = page.locator("a[download][href$='/" + zip + ".zip']");
      await link.waitFor();
      const row = page.locator(".dt-job").filter({has:link});
      const report = await row.locator(".dt-report").innerText();
      assert.match(report,/2 succeeded, 1 failed/);
      assert.match(report,/broken.pdf\s+Failed\s+Unreadable PDF/);
      assert.match(report,/last\.(pdf|txt)\s+Success/);
      assert.equal(await row.locator(".dt-st").innerText(),"Partial");
      assert.equal(await page.locator("html").evaluate(el=>el.scrollWidth),390);
      const [download] = await Promise.all([page.waitForEvent("download"), link.click()]);
      assert.equal(fs.readFileSync(await download.path()).subarray(0,2).toString(),"PK");
    }
    assert.deepEqual(errors,[]);
    console.log("Batch limits, shared image, mixed de-identification, partial results and ZIP downloads passed at 390px.");
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(directory,{recursive:true});
  }
}
checkBatch().catch(error => {console.error(error); process.exitCode=1;});
