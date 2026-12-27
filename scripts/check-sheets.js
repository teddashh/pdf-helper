"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { resolvePython, runWorker } = require("../lib/doctools/python");

async function checkSheets() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-sheets-"));
  const server = start(0, directory);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const browser = await chromium.launch();
  try {
    const file = path.join(directory, "report.pdf");
    await runWorker("pdf_probe.py", { op: "make_structured", path: file },
      { pyDir: path.resolve("test/fixtures/py") });
    for (const direct of [true, false]) {
      const page = await browser.newPage({
        viewport: { width: direct ? 1280 : 390, height: 844 },
        locale: direct ? "en-US" : "zh-TW",
      });
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const screen = direct ? "/apps/doctools#pdf-to-doc" : "/apps/convert";
      await page.goto("http://127.0.0.1:" + address.port + screen);
      if (direct) await page.selectOption("#opt-target", "xlsx");
      await page.setInputFiles("#picker", file);
      if (direct) {
        await page.waitForSelector(".dt-file");
      } else {
        await page.click('[data-to="xlsx"]');
        await page.uncheck("#opt-numbers");
      }
      assert.equal(await page.locator("#opt-numbers").isChecked(), direct);
      assert.equal(await page.locator("#opt-tables, #opt-dpi, #opt-notes").count(), 0);
      const name = direct ? "numeric" : "text";
      await page.fill("#opt-pages", "1");
      await page.fill("#opt-outputName", name);
      await page.click("#run");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.click(`a[download][href$="/${name}.xlsx"]`),
      ]);
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
      const result = path.join(directory, download.suggestedFilename());
      await download.saveAs(result);
      execFileSync(resolvePython(), ["-c", `
import openpyxl, sys
sheet = openpyxl.load_workbook(sys.argv[1]).active
assert sheet.title == "P1-T1"
assert sheet["B1"].value == "Sales"
assert sheet["B2"].value == (120 if sys.argv[2] == "numeric" else "120")
`, result, name]);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Downloaded and reopened numeric and text XLSX from both conversion views");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

checkSheets().catch(error => { console.error(error); process.exit(1); });
