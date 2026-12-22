"use strict";
const { chromium } = require("playwright");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { start } = require("../server");
const { TOOLS } = require("../lib/doctools/registry");

async function smoke() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-ui-"));
  const server = start(0, dir);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    page.setDefaultTimeout(12000);
    for (const width of [390, 768, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(base);
      await page.waitForSelector(".suite-card");
      assert.equal(await page.locator(".suite-card").count(), TOOLS.length);
      assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), width);
      if (process.env.SCREENSHOTS) await page.screenshot({ path: path.join(process.env.SCREENSHOTS, "pdf-" + width + ".png") });
      await page.fill("#suite-q", "pdf-merge");
      assert.equal(await page.locator(".suite-card").count(), 1);
      await page.click("#lang");
      await page.waitForSelector('html[lang="zh-Hant"] .suite-card');
      await page.click('a[href="/apps/doctools#pdf-merge"]');
      await page.waitForSelector("#run");
      assert.match(await page.title(), /合併/);
      await page.click("#lang");
      await page.waitForSelector('html[lang="en"] #run');
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
smoke().catch(e => { console.error(e); process.exit(1); });
