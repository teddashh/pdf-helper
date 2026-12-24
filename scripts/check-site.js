"use strict";

const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { TOOLS } = require("../lib/doctools/registry");

async function checkSite() {
  const app = express();
  app.use("/pdf-helper", express.static("_site"));
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const url = process.env.PAGES_URL || `http://127.0.0.1:${address.port}/pdf-helper/`;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ locale: "en-US" });
    const errors = [];
    page.on("request", r => {
      if (r.method() !== "GET" || new URL(r.url()).origin !== new URL(url).origin || r.url().includes("/api/")) errors.push(r.url());
    });
    page.on("pageerror", e => errors.push(e.message));
    page.on("response", r => { if (r.status() >= 400) errors.push(r.url()); });
    page.on("requestfailed", r => errors.push(r.url()));
    page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
    for (const width of [320, 390, 768, 1024, 1440]) {
      await page.setViewportSize({ width, height: 920 });
      await page.goto(url);
      await page.waitForSelector("article");
      await page.waitForFunction(()=>globalThis.document.querySelectorAll(".sheet canvas[data-painted]").length===6);
      assert.equal(await page.isVisible("#ps-send"),false);
      for (const locale of ["en", "zh-Hant"]) {
        assert.equal(await page.locator("html").getAttribute("lang"), locale);
        assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), width);
        const source = page.locator('footer a[href="https://github.com/teddashh/pdf-helper/tree/v1.2.0"]');
        assert.equal(await source.textContent(), locale === "en" ? "Source code · AGPL-3.0" : "原始碼 · AGPL-3.0");
        assert.equal(await page.locator("article").count(), TOOLS.length);
        assert.equal(await page.locator("#ps-layout option").count(),25);
        assert.equal(await page.textContent("#ps-save"),locale === "en" ? "Save project" : "儲存專案");
        assert.match(await page.textContent(".intro"),/\.pdfstudio/);
        assert.match(await page.textContent(".timings"),/166\.7 → 2\.4 ms/);
        assert.match(await page.textContent(".timings"),/469[.]0 → 42[.]4 ms/);
        assert.match(await page.textContent(".intro"),/ZIP/);
        assert.equal(await page.textContent("#studio h1"),locale === "en" ? "Page Studio" : "頁面工作台");
        assert.equal(await page.locator(".sheet").count(),6);
        await page.evaluate(()=>globalThis.scrollTo(0,0));
        const invalid = await page.locator('a[href^="#"]').evaluateAll(links =>
          links.map(el => el.getAttribute("href")).filter(href => !globalThis.document.querySelector(href)));
        assert.deepEqual(invalid, []);
        if (process.env.SCREENSHOTS) {
          await page.screenshot({ path: `${process.env.SCREENSHOTS}/site-${width}-${locale}.png` });
        }
        await page.click("#wf-open");
        await page.selectOption("#wf-preset","fold");
        for (let i=0;i<2;i++) await page.click("#wf-add");
        const flow = page.locator("#wf-dialog");
        assert.equal(await flow.locator("li").count(),4);
        assert(await flow.evaluate(el=>el.scrollWidth<=el.clientWidth),"workflow exceeds viewport");
        await page.click("#wf-close");
        await page.fill("#search", "pdf-merge");
        assert.equal(await page.locator("article").count(), 1);
        await page.fill("#search", "不存在-0");
        assert(await page.isVisible("#empty"));
        await page.fill("#search", "");
        await page.click("#lang");
      }
      await page.fill("#pages", "8");
      assert.deepEqual(await page.locator(".pair b").allTextContents(), ["8", "1", "2", "7"]);
      await page.selectOption("#binding", "right");
      assert.deepEqual(await page.locator(".pair b").allTextContents(), ["1", "8", "7", "2"]);
      await page.fill("#pages", "10");
      assert.deepEqual(await page.locator(".pair b").allTextContents(), ["1", "Blank", "Blank", "2"]);
      await page.fill("#pages", "0");
      assert.match(await page.textContent("#summary"), /whole number/);
      console.log(width, "px, both languages verified");
    }
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    server.close();
  }
}
checkSite().catch(error => { console.error(error); process.exit(1); });
