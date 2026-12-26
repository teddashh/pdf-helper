"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

const probe = payload => runWorker("pdf_probe.py", payload, { pyDir: path.resolve("test/fixtures/py") });

async function checkWatermark() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "watermark-"));
  const server = start(0, directory);
  await once(server, "listening");
  const browser = await chromium.launch();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const file = path.join(directory, "sample.pdf");
    const image = path.join(directory, "logo.png");
    await probe({ op: "make", path: file, pages: 2, label: "Sample " });
    await probe({ op: "make_image", path: image, width: 200, height: 100 });
    const page = await browser.newPage({ locale: "en-US", viewport: { width: 390, height: 840 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.goto("http://127.0.0.1:" + address.port + "/apps/doctools#pdf-watermark");
    await page.waitForSelector("#opt-text");
    await page.setInputFiles("#picker", file);
    await page.waitForSelector(".dt-file");
    await page.selectOption("#opt-mode", "image");
    await page.click("#run");
    assert.match(await page.textContent("#msg"), /one image/i);
    assert.equal(await page.locator("#opt-text, #opt-colour, #opt-gap_mm").count(), 0);
    await page.setInputFiles("#picker", image);
    await page.waitForSelector(".dt-file:nth-child(2)");
    await page.selectOption("#opt-layout", "tiled");
    await page.fill("#opt-size_mm", "50.8");
    await page.fill("#opt-gap_mm", "12.7");
    await page.fill("#opt-pages", "2");
    await page.fill("#opt-angle", "0");
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
    await page.click("#run");
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.click('a[download][href$="/sample_watermark.pdf"]'),
    ]);
    const result = path.join(directory, download.suggestedFilename());
    await download.saveAs(result);
    const { pages } = await probe({ op: "page_images", path: result });
    assert.deepEqual(pages[0], []);
    const [first, second] = pages[1];
    assert.equal(first[2] - first[0], 144);
    assert.equal(second[0] - first[2], 36);
    assert.deepEqual(errors, []);
    console.log("Mobile upload, image validation, tiled watermark and measured PDF download passed");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
checkWatermark().catch(error => { console.error(error); process.exit(1); });
