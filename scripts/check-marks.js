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

async function checkMarks() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "stamp-pad-"));
  const server = start(0, directory);
  await once(server, "listening");
  const browser = await chromium.launch();
  try {
    const address = server.address();
    assert(address && typeof address !== "string");
    const base = "http://127.0.0.1:" + address.port;
    const file = path.join(directory, "sample.pdf");
    await probe({ op: "make", path: file, pages: 2, label: "Demo " });
    const page = await browser.newPage({ locale: "en-US", timezoneId: "Asia/Taipei", hasTouch: true,
      viewport: { width: 375, height: 840 } });
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("request", r => { if (!r.url().startsWith(base + "/")) errors.push(r.url()); });
    await page.clock.setFixedTime(new Date("2026-12-28T16:35:00Z"));
    const outsider = await browser.newContext();
    for (const [id, target] of [["seal-generate","pdf-stamp"], ["sign-type","pdf-seam-stamp"], ["sign-draw","pdf-stamp"]]) {
      await page.goto(base + "/apps/doctools#" + id);
      await page.waitForSelector("#opt-dateMark");
      if (id === "sign-draw") {
        await page.click("#run");
        assert.match(await page.textContent("#msg"), /draw|手寫|簽名/i);
        const pad = page.locator("signature-pad canvas");
        const box = await pad.boundingBox();
        const x = box.x + 36, y = box.y + box.height / 2;
        await page.touchscreen.tap(x, y);
        await page.locator("signature-pad button").last().click();
        assert.equal(await pad.getAttribute("data-ink"), null);
        await page.locator("signature-pad input").fill("15");
        await page.mouse.move(x,y);
        await page.mouse.down();
        await page.mouse.move(x + 45, y - 23, { steps: 10 });
        await page.mouse.move(x + 135, y + 20, { steps: 10 });
        await page.mouse.up();
        await page.touchscreen.tap(x + 135, y);
        await page.locator("signature-pad button").first().click();
      } else {
        await page.fill("#opt-text", id === "sign-type" ? "王小明" : "張小明印");
        if (id === "seal-generate") {
          assert.equal(await page.inputValue("#opt-font"), "wenkai");
          await page.waitForFunction(()=>globalThis.document.querySelector("#opt-font option[value=jingfeng]").textContent.includes("張"));
          assert.match(await page.textContent("#font-coverage"), /7 (of|\/) 10/);
          await page.selectOption("#opt-font","shuowen");
          await page.selectOption("#opt-shape","round");
          assert.equal(await page.inputValue("#opt-font"),"shuowen");
        }
        else await page.selectOption("#opt-font", "zhimang");
      }
      await page.selectOption("#opt-dateMark","datetime");
      await page.selectOption("#opt-dateFormat","roc");
      if (id === "sign-type") await page.fill("#opt-dateValue", "2020-02-29T20:16");
      await page.fill("#opt-outputName",id);
      await page.click("#run");
      const art = page.locator('.dt-ink:has(a[href$="/' + id + '.png"])');
      await art.waitFor();
      const mark = id === "sign-type" ? "109/02/29 20:16" : "115/12/29 00:35";
      assert((await art.locator("../..").textContent()).includes(mark));
      const img = art.locator("img");
      await img.scrollIntoViewIfNeeded();
      await img.evaluate(el => el instanceof globalThis.HTMLImageElement && el.decode());
      const link = await art.locator("a").getAttribute("href");
      assert.equal((await outsider.request.post(base + link + "/stage")).status(),404);
      const png = await (await page.request.get(base + link)).body();
      assert.equal(png.subarray(0,8).toString("hex"),"89504e470d0a1a0a");
      assert.equal(png[25],6); // RGBA
      assert(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
      await art.locator('button[data-mark="' + target + '"]').click();
      await page.waitForURL(url => url.hash === "#" + target);
      await page.waitForSelector(".dt-file");
      assert((await page.textContent("#files")).includes(id + ".png"));
      assert.equal(await page.inputValue("#opt-dateMark"), "none");
      await page.setInputFiles("#picker", file);
      await page.waitForSelector(".dt-file:nth-child(2)");
      await page.fill("#opt-outputName",id + "-paper");
      await page.click("#run");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.click('a[download][href$="/' + id + '-paper.pdf"]'),
      ]);
      const result = path.join(directory, download.suggestedFilename());
      await download.saveAs(result);
      const { pages } = await probe({ op: "page_images", path: result });
      assert.deepEqual(pages.map(images => images.length), [1,1]);
      if (id === "seal-generate") await page.click("#lang");
    }
    await outsider.close();
    assert.deepEqual(errors, []);
    console.log("Mouse, touch, typed signature, seal, local and manual dates, isolated PNG staging and PDF downloads passed.");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
checkMarks().catch(error => { console.error(error); process.exit(1); });
