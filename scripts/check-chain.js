"use strict";

// One browser upload across an image conversion, booklet and editor session.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

async function checkChain() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-chain-smoke-"));
  const server = start(0, directory);
  await once(server, "listening");
  const address = server.address();
  assert(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const browser = await chromium.launch();
  try {
    const file = path.join(directory, "cover.png");
    await runWorker("pdf_probe.py", { op: "make_image", path: file, width: 200, height: 300 },
      { pyDir: path.resolve("test/fixtures/py") });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: "en-US" });
    const errors = [];
    const submissions = [];
    let uploads = 0;
    const lookups = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => {
      const endpoint = new URL(req.url()).pathname;
      if (req.method() === "GET" && endpoint.includes("/uploads/")) lookups.push(endpoint.split("/").pop());
      if (req.method() !== "POST") return;
      if (endpoint.endsWith("/uploads")) uploads++;
      if (endpoint.endsWith("/jobs")) submissions.push(req.postDataJSON());
    });
    // Hold the capability probe until after file selection. A cold server
    // must not reject this file just because its catalogue is still empty.
    const barrier = new AbortController();
    const waiting = once(barrier.signal, "abort");
    await page.route("**/catalogue", async route => {
      await waiting;
      await route.continue();
    }, { times: 1 });
    await page.goto(base + "/apps/convert");
    await page.locator("#picker").setInputFiles(file);
    const notice = await page.textContent("#msg");
    barrier.abort();
    assert.match(notice, /Preparing the document/);
    await page.click('[data-to="pdf"]');
    await page.click("#run");
    for (const [name, tool] of [["images.pdf", "pdf-booklet"], ["booklet.pdf", "pdf-editor"]]) {
      const download = page.locator(`a[download][href$="/${name}"]`).first();
      await download.waitFor();
      const href = await download.getAttribute("href");
      const row = download.locator("..");
      assert.equal(await row.locator("a.dt-studio").count(), 1);
      const studio = new URL(await row.locator("a.dt-studio").getAttribute("href"), base);
      assert.equal(studio.pathname, "/apps/pdf");
      assert.equal(studio.searchParams.get("file"), name);
      assert(href.includes("/" + studio.searchParams.get("job") + "/files/"));
      assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), 390);
      await row.locator("button[data-continue]").click();
      assert.equal(await page.locator('#next-tool option[value="image-to-pdf"]').count(), 0);
      await page.selectOption("#next-tool", tool);
      const staging = page.waitForResponse(r => r.url() === base + href + "/stage");
      await page.click("#next-run");
      assert.equal((await staging).status(), 200);
      await page.waitForURL(base + "/apps/doctools#" + tool);
      if (tool === "pdf-booklet") {
        await page.waitForSelector(".dt-file");
        assert.match(await page.textContent(".dt-file"), /images.pdf/);
        await Promise.all([
          page.waitForRequest(r => r.url().endsWith("/jobs") && r.method() === "POST"),
          page.click("#run"),
        ]);
      } else {
        await page.waitForSelector("#ed-stage img");
      }
      assert.equal(page.url(), base + "/apps/doctools#" + tool);
      assert.match(lookups.at(-1), /^[a-f0-9]{32}$/);
      assert.deepEqual(submissions.at(-1).uploadIds, [lookups.at(-1)]);
    }
    assert.equal(uploads, 1);
    assert.equal(new Set(lookups).size, 2);
    assert.deepEqual(submissions.map(row => row.tool), ["image-to-pdf", "pdf-booklet", "pdf-editor"]);
    await page.goto(base + "/apps/doctools?upload=" + "0".repeat(32) + "#pdf-merge");
    await page.waitForFunction(() => globalThis.document.getElementById("msg").textContent.includes("expired"));
    assert.equal(page.url(), base + "/apps/doctools#pdf-merge");
    assert.equal(await page.locator(".dt-file").count(), 0);
    assert.deepEqual(errors, []);
    console.log("One upload, three jobs, two validated Studio links and expired handle recovery");
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(directory, { recursive: true, force: true });
  }
}
checkChain().catch(error => { console.error(error); process.exit(1); });
