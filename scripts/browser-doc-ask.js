"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

async function exercise() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ask-ui-"));
  const browser = await chromium.launch();
  const calls = [];
  const mock = http.createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const prompt = JSON.parse(JSON.parse(body).messages[1].content);
    calls.push(prompt);
    const text = prompt.question ? "Friday." : "A deadline for payment.";
    const content = JSON.stringify({ points: [{ text, page: 2, quote: "Due Friday" }] });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  });
  const servers = [mock];
  try {
    mock.listen(0, "127.0.0.1");
    await once(mock, "listening");
    const address = mock.address();
    assert(address && typeof address !== "string");
    process.env.LLM_BASE_OPENAI = "http://127.0.0.1:" + address.port;
    process.env.OPENAI_API_KEY = "browser-stub";
    process.env.PPTX_ROLE_DOC_ASK = "openai:mock";
    delete process.env.PDF_ENABLE_TRANSLATION;
    delete process.env.PDF_ENABLE_DOC_ASK;
    const file = path.join(dir, "report.pdf");
    await runWorker("pdf_probe.py", { op: "make_lines", path: file, pages: [["Invoice"], ["Due Friday"]] },
      { pyDir: path.resolve("test/fixtures/py") });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on("pageerror", e => errors.push(e.message));
    page.on("request", req => { if (!req.url().startsWith("http://127.0.0.1:")) errors.push(req.url()); });
    for (const enabled of [false, true]) {
      if (enabled) process.env.PDF_ENABLE_DOC_ASK = "1";
      const server = start(0, path.join(dir, String(enabled)));
      servers.push(server);
      await once(server, "listening");
      const addr = server.address();
      assert(addr && typeof addr !== "string");
      const base = "http://127.0.0.1:" + addr.port;
      await page.goto(base);
      await page.waitForSelector('a.blocked[href$="#translate-doc"]');
      assert.match(await page.locator("#suite-desc").innerText(), /off by default/);
      await page.click('a[href$="#doc-ask"]');
      await page.waitForSelector("#run");
      if (!enabled) {
        await page.waitForSelector("#limits .blocked");
        assert.equal(await page.locator("#drop").isVisible(), false);
        assert.match(await page.locator("#limits").innerText(), /PDF_ENABLE_DOC_ASK/);
        continue;
      }
      await page.click("#lang");
      await page.waitForSelector('html[lang="zh-Hant"] #drop');
      assert.match(await page.locator("#tool-desc").innerText(), /openai:mock/);
      await page.locator("#picker").setInputFiles(file);
      await page.waitForSelector(".dt-file");
      assert.equal(calls.length, 0);
      await page.click("#run");
      await page.getByText("A deadline for payment.", { exact: true }).waitFor();
      await page.selectOption('[data-key="mode"]', "ask");
      if (!await page.locator(".dt-file").count()) await page.locator("#picker").setInputFiles(file);
      await page.waitForSelector(".dt-file");
      await page.fill('[data-key="question"]', "何時付款？");
      await page.click("#run");
      const row = page.locator(".dt-report tr").filter({ has: page.getByText("Friday.", { exact: true }) });
      await row.waitFor();
      assert.deepEqual(await row.locator("td").allTextContents(), ["Friday.", "2", "Due Friday"]);
      assert.equal(calls.length, 2);
      assert.equal(calls[1].question, "何時付款？");
      assert.equal(await page.locator("html").evaluate(el => el.scrollWidth), 390);
    }
    assert.deepEqual(errors, []);
    console.log("Verified document Q&A opt-in, summary and cited answer.");
  } finally {
    await browser.close();
    for (const server of servers) await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
exercise().catch(error => { console.error(error); process.exitCode = 1; });
