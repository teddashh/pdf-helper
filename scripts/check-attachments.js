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

async function checkAttachments() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"attachment-choice-"));
  const server = start(0,directory);
  let browser;
  try {
    await once(server,"listening");
    const address = server.address();
    assert(address && typeof address!=="string");
    const base = "http://127.0.0.1:"+address.port;
    const file = path.join(directory,"template.pdf");
    const fixture = {pyDir:path.join(__dirname,"../test/fixtures/py")};
    await runWorker("pdf_probe.py",{op:"make_content",path:file},fixture);
    browser = await chromium.launch();
    const page = await browser.newPage({locale:"en-US",viewport:{width:390,height:844}});
    const errors = [];
    page.on("pageerror",e=>errors.push(e.message));
    let downloads = 0;
    let uploads = 0;
    page.on("download",()=>downloads++);
    page.on("request",req=>{
      if (req.method()==="POST" && req.url().includes("/uploads?")) uploads++;
    });
    await page.goto(base+"/apps/doctools#pdf-extract");
    await page.waitForSelector("#drop");
    await page.setInputFiles("#picker",file);
    await page.waitForSelector(".dt-file");
    await page.selectOption("#opt-take","attachments");
    await page.click("#run");
    const picker = page.locator("#attachment-picker");
    await picker.waitFor({timeout:10000});
    const remove = picker.locator("[data-action=strip]");
    const save = picker.locator("[data-action=save]");
    assert(await remove.isDisabled() && await save.isDisabled());
    assert.match(await picker.innerText(), /reviewer notes/);
    await picker.getByLabel(/notes.txt/).check();
    await save.click();
    const attachment = page.locator("a[download][href$='/notes.txt']");
    await attachment.waitFor({timeout:10000});
    assert.equal(await page.locator("a[download][href$='/data.csv']").count(),0);
    assert.equal(downloads,0);
    const [doc] = await Promise.all([page.waitForEvent("download"),attachment.click()]);
    assert.equal(fs.readFileSync(await doc.path(),"utf8"),"attached notes");
    await remove.click();
    const archived = page.locator("a[download][href$='/template_selected_removed.pdf']");
    await archived.waitFor({timeout:10000});
    assert.equal(downloads,1);
    assert.equal(await page.locator("html").evaluate(el=>el.scrollWidth),390);
    const [copy] = await Promise.all([page.waitForEvent("download"),archived.click()]);
    const row = await runWorker("pdf_probe.py",{op:"attachments",path:await copy.path()},fixture);
    assert.deepEqual(row.names,["data.csv"]);
    assert.equal(uploads,1);
    await page.click("[data-drop]");
    assert.equal(await picker.count(),0);
    await runWorker("pdf_probe.py",{op:"make_empty_text",path:file},fixture);
    await page.setInputFiles("#picker",file);
    await page.waitForSelector(".dt-file");
    await page.click("#run");
    await page.getByText("No attachments",{exact:true}).waitFor({timeout:10000});
    assert.equal(await picker.count(),0,"same filename must not restore stale choices");
    const outsider = await browser.newContext();
    const forbidden = await outsider.request.get(base+await attachment.getAttribute("href"));
    assert.equal(forbidden.status(),404);
    await outsider.close();
    assert.deepEqual(errors,[]);
    console.log("Selective save, removal, isolation, same-name replacement and mobile layout passed.");
  } finally {
    await browser?.close();
    await new Promise(resolve=>server.close(resolve));
    fs.rmSync(directory,{recursive:true});
  }
}
checkAttachments().catch(error=>{console.error(error);process.exitCode=1;});
