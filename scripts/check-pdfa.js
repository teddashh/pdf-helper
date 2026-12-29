"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

async function checkPdfa() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "check-pdfa-"));
  const server = start(0, dir);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  try {
    for (const direct of [true, false]) {
      const page = await browser.newPage({ viewport: { width: direct ? 1280 : 390, height: 844 } });
      const name = direct ? "direct" : "mobile";
      const file = path.join(dir, name + ".pdf");
      await runWorker("pdf_probe.py", { op: "make", path: file, pages: 2, label: name },
        { pyDir: path.resolve("test/fixtures/py") });
      await page.addInitScript(lang => localStorage.setItem("pdf-lang", lang), direct ? "en" : "zh");
      await page.goto(base + (direct ? "/apps/doctools#submission-check" : "/apps/convert"));
      if (direct) {
        await page.click('#tool-desc a[href="#pdf-to-pdfa"]');
        await page.click('#tool-desc a[href="#submission-check"]');
        await page.click('#tool-desc a[href="#pdf-to-pdfa"]');
        await page.waitForSelector('#tool-desc a[href="#submission-check"]');
      }
      await page.setInputFiles("#picker", file);
      await page.waitForSelector(".dt-file");
      if (!direct) {
        await page.click('[data-to="pdfa"]');
        assert.match(await page.textContent('#options a[href$="#submission-check"]'), /送件前檢核/);
      }
      await page.click("#run");
      const link = page.locator('a[download][href$="/' + name + '-pdfa-2b.pdf"]');
      await link.waitFor();
      const result = await page.request.get(base + await link.getAttribute("href"));
      assert.equal((await result.body()).toString("ascii", 0, 5), "%PDF-");
      assert.match(await page.innerText("#jobs"), direct ? /PDF\/A-2b validation passed/ : /PDF\/A-2b 驗證通過/);
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
      await page.close();
    }
    console.log("Verified PDF/A-2b downloads, reports and pre-submission links in both views");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

checkPdfa().catch(error => { console.error(error); process.exit(1); });
