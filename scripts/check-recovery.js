"use strict";

const {once} = require("node:events");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {chromium} = require("playwright");
const {start} = require("../server");

async function checkRecovery() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),"studio-recovery-"));
  const server = start(0,dir);
  await once(server,"listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const base = "http://127.0.0.1:"+addr.port;
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({locale:"en-US",viewport:{width:390,height:844}});
    const posts = [];
    page.on("request",request=>{ if(request.method()==="POST") posts.push(request.url()); });
    // Leave just the capability request hanging. All other resources are real.
    await page.route("**/api/apps/doctools/catalogue",()=>{});
    await page.goto(base+"/apps/pdf",{waitUntil:"domcontentloaded"});
    await page.waitForSelector("#ps-export:enabled");
    await page.waitForSelector("#wf-open:enabled",{timeout:22000});
    await page.click("#wf-open");
    await page.waitForSelector("#wf-mode");
    assert.match(await page.textContent("#wf-mode"),/browser/);
    assert.equal(await page.locator(".wf-tool").first().locator("option").count(),3);
    assert.equal(await page.isDisabled("#ps-draft-enable"),true);
    await page.uncheck("#wf-review");
    await page.click("#wf-run");
    const [file] = await Promise.all([page.waitForEvent("download"),page.click(".wf-download")]);
    assert.equal(fs.readFileSync(await file.path()).subarray(0,5).toString(),"%PDF-");
    assert.deepEqual(posts,[]);
    await page.unrouteAll();
    await page.reload({waitUntil:"domcontentloaded"});
    await page.click("#wf-open");
    await page.selectOption("#wf-preset","handout");
    await page.uncheck("#wf-review");
    await page.context().clearCookies();
    const denied = page.waitForResponse(r=>r.url().includes("/uploads?"));
    await page.click("#wf-run");
    assert.equal((await denied).status(),403);
    await page.waitForSelector("#wf-status.error");
    assert.match(await page.textContent("#wf-status"),/Sign in/);
    assert.equal(posts.length,1);
    await page.click("#wf-close");
    await page.click("#ps-send");
    const stale = page.waitForResponse(r=>r.url().includes("/uploads?"));
    await page.click("#next-run");
    assert.equal((await stale).status(),403);
    await page.waitForSelector("dialog.dt-next [role=status]:not(:empty)");
    assert.equal(posts.length,2);
    console.log("Stalled catalogue fell back to local print without uploads. Changed owner rejected before admission.");
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

checkRecovery().catch(error=>{console.error(error);process.exitCode=1;});
