"use strict";

// Exercise the same catalogue-driven controls as the installed application.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { chromium } = require("playwright");
const { start } = require("../server");
const { runWorker } = require("../lib/doctools/python");

async function checkForms() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"form-workbench-"));
  const server = start(0,directory);
  let browser;
  try {
    await once(server,"listening");
    const address = server.address();
    assert(address && typeof address!=="string");
    const base = "http://127.0.0.1:"+address.port;
    const file = path.join(directory,"template.pdf");
    const fixture = {pyDir:path.join(__dirname,"../test/fixtures/py")};
    await runWorker("pdf_probe.py",{op:"make_form",path:file},fixture);
    browser = await chromium.launch();
    const page = await browser.newPage({locale:"en-US",viewport:{width:390,height:844}});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    await page.goto(base+"/apps/doctools#pdf-fill");
    await page.waitForSelector("#drop");
    await page.setInputFiles("#picker",file);
    await page.waitForSelector(".dt-file");
    assert.equal(await page.locator("[data-key=values]").count(),1);
    const data = Buffer.from("姓名,company\n王小明,0012\nLee,1234\n");
    await page.setInputFiles("#picker",{name:"contact.csv",mimeType:"text/csv",buffer:data});
    await page.fill("[data-key=mapping]","name = 姓名");
    await page.click("#run");
    const preview = page.locator("a[download][href$='/preview-001.pdf']");
    await preview.waitFor();
    assert.match(await page.locator(".dt-report").first().innerText(),/Field mapping/);
    assert.equal(await page.locator("html").evaluate(el=>el.scrollWidth),390);
    const [doc] = await Promise.all([page.waitForEvent("download"),preview.click()]);
    const row = await runWorker("pdf_probe.py",{op:"form_fields",path:await doc.path()},fixture);
    assert.equal(row.fields.find(field=>field.name==="name").value,"王小明");
    await page.selectOption("[data-key=batch]","zip");
    assert.equal(await page.inputValue("[data-key=mapping]"),"name = 姓名");
    await page.click("#run");
    const archive = page.locator("a[download][href$='/forms.zip']");
    await archive.waitFor();
    const [zip] = await Promise.all([page.waitForEvent("download"),archive.click()]);
    assert.equal(fs.readFileSync(await zip.path()).subarray(0,2).toString(),"PK");
    const outsider = await browser.newContext();
    const forbidden = await outsider.request.get(base+await archive.getAttribute("href"));
    assert.equal(forbidden.status(),404);
    await outsider.close();
    assert.deepEqual(errors,[]);
    console.log("CSV preview, multilingual field mapping, ZIP, 390px layout and private downloads passed.");
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(directory,{recursive:true});
  }
}
checkForms().catch(error=>{console.error(error);process.exitCode=1;});
