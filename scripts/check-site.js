"use strict";

const assert = require("node:assert/strict");
const express = require("express");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { TOOLS } = require("../lib/doctools/registry");

async function checkSeals(page, locale, width) {
  const english = locale === "en";
  assert.match(await page.textContent("#seals"), english ? /Static samples/ : /靜態範例/);
  assert.match(await page.textContent("#seals"), english ? /Date mark/ : /日期標記/);
  assert.match(await page.textContent("#seals"), /46/);
  assert.match(await page.textContent(".installed"), /12.*500.*60 MiB/s);
  assert.match(await page.textContent(".installed"), /Ghostscript.*veraPDF/s);
  assert.match(await page.textContent(".installed"), english ? /model provider/ : /模型服務/);
  const picker = page.locator("#seal-face");
  if (!english) {
    assert.equal(await picker.inputValue(), "zhimang");
    assert(await page.isChecked('input[name="seal-shape"][value="round"]'));
  }
  const faces = await picker.locator("option").evaluateAll(items => items.map(item => item.value));
  assert.equal(faces.length, 10);
  const buttons = page.locator(".seal-faces button");
  assert.equal(await buttons.count(), faces.length);
  assert.equal(await buttons.first().textContent(), english ? "Shuowen Jiezi" : "全字庫說文解字");
  assert.deepEqual(await buttons.locator("img").evaluateAll(items => Promise.all(items.map(async image => {
    await image.decode();
    return image.getAttribute("src");
  }))), faces.map(face => `seals/${face}-square-red.webp`));
  const images = page.locator(".impressions img");
  const pairs = new Set();
  async function verifyPair(face, shape) {
    const paths = await images.evaluateAll(async items => Promise.all(items.map(async image => {
      await image.decode();
      if (image.naturalWidth !== 320 || image.naturalHeight !== 320) throw Error(image.src);
      return image.getAttribute("src");
    })));
    assert.deepEqual(paths, ["white", "red"].map(style => `seals/${face}-${shape}-${style}.webp`));
    assert.equal(await page.locator(".seal-faces [aria-pressed=true]").getAttribute("value"),face);
    pairs.add(paths.join());
  }
  const initialShape = await page.inputValue('input[name="seal-shape"]:checked');
  await buttons.nth(1).click();
  assert.equal(await picker.inputValue(), faces[1]);
  await verifyPair(faces[1], initialShape);
  await buttons.nth(2).press("Enter");
  assert.equal(await picker.inputValue(), faces[2]);
  await verifyPair(faces[2], initialShape);
  for (const face of faces) {
    await picker.selectOption(face);
    // Changing the face also loads a pair in the previously selected shape.
    // Let both responses decode before a second action can abort a download.
    let selected = await page.inputValue('input[name="seal-shape"]:checked');
    await verifyPair(face, selected);
    for (const shape of ["square", "round"]) {
      if (shape === selected) continue;
      await page.check('input[name="seal-shape"][value="' + shape + '"]');
      await verifyPair(face, shape);
      selected = shape;
    }
  }
  assert.equal(pairs.size, 20);
  assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), width);
  if (process.env.SCREENSHOTS) {
    await page.locator("#seals").screenshot({ path: `${process.env.SCREENSHOTS}/seals-${width}-${locale}.png` });
  }
}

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
        const source = page.locator('footer a[href="https://github.com/teddashh/pdf-helper/tree/v1.6.1"]');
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
        await checkSeals(page, locale, width);
        if (width===390 || width===1440) {
          await page.click("#custom-seal");
          await page.waitForSelector("#mk-save:enabled");
          assert.equal(await page.inputValue("#mk-font"), "zhimang");
          assert.equal(await page.inputValue("#mk-shape"), "round");
          assert.equal(await page.inputValue("#mk-text"), "春日平安");
          assert(await page.locator("#maker").evaluate(el=>el.scrollWidth<=el.clientWidth));
          await page.click("#mk-close");
        }
        await page.click("#wf-open");
        await page.selectOption("#wf-preset","fold");
        for (let i=0;i<2;i++) await page.click("#wf-add");
        const flow = page.locator("#wf-dialog");
        assert.equal(await flow.locator("li").count(),4);
        assert(await flow.evaluate(el=>el.scrollWidth<=el.clientWidth),"workflow exceeds viewport");
        await page.click("#wf-close");
        for (const id of ["seal-generate", "sign-draw", "sign-type", "doc-ask", "pdf-to-pdfa"]) {
          await page.fill("#search", id);
          assert.equal(await page.locator("article").count(), 1);
          assert((await page.textContent("article small")).includes(id));
        }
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
