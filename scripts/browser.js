"use strict";
const { chromium } = require("playwright");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const assert = require("node:assert/strict");
const { start } = require("../server");
const { TOOLS } = require("../lib/doctools/registry");

async function exercise(page, base, dir) {
  const { runWorker } = require("../lib/doctools/python");
  const files = [path.join(dir, "front.pdf"), path.join(dir, "back.pdf")];
  for (const file of files) {
    await runWorker("pdf_probe.py", { op: "make", path: file, label: path.basename(file), pages: 3 },
      { pyDir: path.resolve("test/fixtures/py") });
  }
  await page.setViewportSize({ width: 390, height: 844 });
  /** @type {Array<[string, number, string, string | boolean | number, string]>} */
  const workflows = [
    ["pdf-merge", 2, "bookmarkPerFile", true, "merged.pdf"],
    ["pdf-booklet", 1, "binding", "right", "booklet.pdf"],
    ["pdf-interleave", 2, "reverseBacks", true, "interleaved.pdf"],
    ["pdf-split-spreads", 1, "splitPercent", 37, "pages.pdf"],
    ["pdf-clean-pages", 1, "apply", true, "cleaned.pdf"],
    ["pdf-visual-diff", 2, "changedOnly", true, "comparison.pdf"],
  ];
  for (const [id, count, field, value, output] of workflows) {
    await page.goto(base);
    await page.click('a[href$="#' + id + '"]');
    const option = page.locator('[data-key="' + field + '"]');
    await option.waitFor();
    await page.locator("#picker").setInputFiles(files.slice(0, count));
    await page.locator(".dt-file").nth(count - 1).waitFor();
    if (typeof value === "boolean") await option.setChecked(value);
    else if (typeof value === "number") await option.fill(String(value));
    else await option.selectOption(value);
    const submitted = page.waitForResponse(r => r.url().endsWith("/jobs") && r.request().method() === "POST");
    await page.click("#run");
    const job = await (await submitted).json();
    assert.equal(job.params.options[field], value);
    const link = page.locator('a[download][href$="/' + output + '"]');
    await link.waitFor();
    const result = await page.request.get(base + await link.getAttribute("href"));
    assert.equal((await result.body()).toString("ascii", 0, 5), "%PDF-");
    assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), 390, id);
    console.log("Verified PDF download for", id);
  }
  await page.goto(base + "/apps/doctools#pdf-editor");
  await page.locator("#ed-picker").setInputFiles(files[0]);
  await page.waitForSelector("#ed-stage img");
  await page.click("#ed-next");
  await page.waitForFunction(() => globalThis.document.getElementById("ed-pageno").textContent.includes("2"));
  await page.goto(base + "/apps/convert");
  await page.locator("#picker").setInputFiles(files[0]);
  await page.waitForSelector("[data-to]");
}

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
    page.setDefaultTimeout(30000);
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
    await exercise(page, base, dir);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
smoke().catch(e => { console.error(e); process.exit(1); });
