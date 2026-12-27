"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { resolvePython } = require("../lib/doctools/python");

async function checkEditableSlides() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-slides-"));
  const server = start(0, directory);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const browser = await chromium.launch();
  try {
    const file = path.join(directory, "brief.pdf");
    execFileSync(resolvePython(), ["-c", `
import pymupdf as pdf, sys
doc = pdf.open()
doc.new_page().insert_text((48, 70), "Board review", fontsize=25)
doc.new_page().draw_rect((40, 50, 250, 240), fill=(1, 0, 0))
doc.save(sys.argv[1])
`, file]);
    for (const direct of [false, true]) {
      const page = await browser.newPage({ viewport: { width: direct ? 1280 : 390, height: 844 } });
      if (!direct) await page.addInitScript(() => localStorage.setItem("pdf-lang", "zh"));
      const errors = [];
      page.on("pageerror", error => errors.push(error.message));
      const screen = direct ? "/apps/doctools#pdf-to-doc" : "/apps/convert";
      await page.goto("http://127.0.0.1:" + address.port + screen);
      if (direct) await page.selectOption("#opt-target", "pptx");
      await page.setInputFiles("#picker", file);
      if (direct) {
        await page.waitForSelector(".dt-file");
      } else {
        const card = page.locator('[data-to="pptx"]');
        await card.click();
        assert.match(await card.textContent(), /可編輯/);
      }
      assert.equal(await page.isChecked("#opt-editableText"), false);
      await page.fill("#opt-pages", "2,1");
      await page.check("#opt-editableText");
      if (!direct) await page.uncheck("#opt-notes");
      const name = direct ? "with-notes" : "without-notes";
      await page.fill("#opt-outputName", name);
      await page.click("#run");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.click(`a[download][href$="/${name}.pptx"]`),
      ]);
      if (!direct) assert.match(await page.textContent("#jobs"), /僅保留圖片的原頁碼\D*2/);
      assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
      const result = path.join(directory, download.suggestedFilename());
      await download.saveAs(result);
      execFileSync(resolvePython(), ["-c", `
import sys, zipfile, xml.etree.ElementTree as ET
from pptx import Presentation
with zipfile.ZipFile(sys.argv[1]) as archive:
    picture, editable = [ET.fromstring(archive.read(f"ppt/slides/slide{i}.xml")) for i in (1, 2)]
    assert picture.find(".//{*}pic") is not None and picture.find(".//{*}t") is None
    assert [t.text for t in editable.findall(".//{*}sp/{*}txBody//{*}t")] == ["Board review"]
deck = Presentation(sys.argv[1])
assert len(deck.slides) == 2 and not deck.slides[0].has_notes_slide
if sys.argv[2] == "with-notes":
    assert deck.slides[1].notes_slide.notes_text_frame.text == "Board review"
else:
    assert not deck.slides[1].has_notes_slide
`, result, name]);
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log("Verified editable PowerPoint text, fallback page, page order and notes in both conversion views");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

checkEditableSlides().catch(error => { console.error(error); process.exit(1); });
