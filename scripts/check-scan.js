"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const {chromium} = require("playwright");
const {runWorker} = require("../lib/doctools/python");
const {start} = require("../server");

const probe = (op,file,extra={})=>runWorker("pdf_probe.py",{op,path:file,...extra},{
  pyDir:path.join(__dirname,"../test/fixtures/py"),
});

async function checkScan() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"pdf-scan-"));
  let server,browser;
  try {
    const input = path.join(directory,"scan.pdf");
    await probe("make_page_scan",input,{
      lines:["PURCHASE ORDER 2026-0417","Total due USD 12,480.00","測試文件公司 採購單"],
      textPages:[Array.from({length:20},(_,n)=>"Original clause "+(n+1)+" is already searchable and must remain intact.")],
    });
    assert.equal((await probe("dump",input)).pages[0].text,"");
    browser = await chromium.launch();
    const page = await browser.newPage({locale:"en-US",viewport:{width:1280,height:900}});
    page.setDefaultTimeout(20000);
    const errors = [], jobs = [], previews = [];
    let uploads = 0, stages = 0;
    const cold = performance.now();
    server = start(0,directory);
    await once(server,"listening");
    const address = server.address();
    assert(address && typeof address!=="string");
    const base = "http://127.0.0.1:"+address.port;
    await page.route("**/*",route=>{
      if (route.request().url().startsWith(base+"/")) return route.continue();
      errors.push("Unexpected external request");
      return route.abort();
    });
    page.on("pageerror",error=>errors.push(error.message));
    page.on("response",response=>{
      const url = new URL(response.url());
      if (response.status()>=400) errors.push(response.status()+" "+url.pathname);
      if (response.request().method()==="POST") {
        if (url.pathname.endsWith("/jobs")) jobs.push(response.request().postDataJSON().tool);
        if (url.pathname.endsWith("/uploads")) uploads++;
        if (url.pathname.endsWith("/stage")) stages++;
      } else if (url.pathname.includes("/files/")) previews.push(response);
    });
    await page.goto(base+"/apps/pdf");
    await page.locator(".sheet").first().scrollIntoViewIfNeeded();
    await page.waitForSelector(".sheet canvas[data-painted]");
    await page.waitForSelector("#wf-open:enabled");
    const startup = Math.round(performance.now()-cold);
    await page.setInputFiles("#ps-files",input);
    await page.waitForSelector("#ps-sample",{state:"hidden"});
    assert.equal(await page.locator(".sheet").count(),2);
    await page.click("#wf-open");
    const steps = page.locator("#wf-steps li");
    const add = async tool=>{
      await page.click("#wf-add");
      await steps.last().locator(".wf-tool").selectOption(tool);
      return steps.last().locator(".wf-fields");
    };
    const resultPath = tool=>path.join(directory,tool+".pdf");
    async function run(tools) {
      const first = jobs.length;
      await page.check("#wf-review");
      await page.click("#wf-run");
      for (const [index,tool] of tools.entries()) {
        await page.waitForSelector("#wf-approve:enabled, #wf-status.error",{timeout:90000});
        assert.equal(await page.locator("#wf-status.error").count(),0,await page.textContent("#wf-status"));
        assert.equal(await page.locator("#wf-proof canvas").count(),2);
        assert.equal(jobs.length,first+index+1,"next step started before approval");
        assert.equal(jobs.at(-1),tool);
        assert.equal(previews.length,jobs.length);
        if (tool==="pdf-ocr") {
          assert.match(await page.textContent(".wf-extracted"),/PURCHASE\s+ORDER/);
          assert.match(await page.textContent("#wf-proof"),/Confidence/);
          await page.fill(".wf-jump input","2");
          await page.click(".wf-jump button");
          await page.waitForFunction(()=>globalThis.document.querySelector(".wf-extracted")?.textContent.includes("Original clause 20"));
        }
        const bytes = await previews.at(-1).body();
        assert.equal(bytes.subarray(0,5).toString(),"%PDF-");
        fs.writeFileSync(resultPath(tool),bytes);
        await page.click("#wf-approve");
      }
      await page.waitForSelector("#wf-run:enabled");
      const [file] = await Promise.all([page.waitForEvent("download"),page.locator(".wf-download").last().click()]);
      assert.equal(await file.failure(),null);
      assert(fs.readFileSync(await file.path()).equals(fs.readFileSync(resultPath(tools.at(-1)))));
    }

    await page.selectOption("#wf-preset","repair");
    const choices = steps.first().getByLabel("Paper corners").locator("option");
    assert.deepEqual(await choices.evaluateAll(items=>items.map(item=>item.getAttribute("value"))),["off","auto"]);
    assert.equal(await steps.last().locator(".wf-tool").inputValue(),"pdf-ocr");
    await page.selectOption("#wf-preset","scan");
    await steps.nth(1).getByLabel("Paper size").selectOption("letter");
    await steps.nth(2).getByLabel("Footer").fill("Record {n}");
    await steps.nth(2).getByLabel("Start at").fill("17");
    const border = await add("pdf-border");
    await border.getByLabel("Colour").selectOption("blue");
    await border.getByLabel("Line width").fill("5");
    const mark = await add("pdf-watermark");
    await mark.getByLabel("Watermark text").fill("PROOF");
    const compress = await add("pdf-compress");
    await compress.getByLabel("Image resolution").fill("90");
    assert.equal(uploads,0);
    await run(["pdf-ocr","pdf-page-size","pdf-pageno","pdf-border","pdf-watermark","pdf-compress"]);
    const recognized = await probe("dump",resultPath("pdf-ocr"));
    assert.match(recognized.pages[0].text,/PURCHASE ORDER/);
    assert.match(recognized.pages[0].text,/測試文件公司/);
    assert.match(recognized.pages[1].text,/Original clause 20/);
    assert.deepEqual((await probe("page_sizes",resultPath("pdf-page-size"))).sizes,[[612,792],[612,792]]);
    const {colour:[r,g,b]} = await probe("pixel",resultPath("pdf-border"),{x:28/612,y:0.5});
    assert(b>r && b>g,"blue frame missing from left edge");
    const compact = resultPath("pdf-compress");
    const output = await probe("dump",compact);
    assert.equal(output.count,2);
    assert.match(output.pages[0].text,/PURCHASE ORDER/);
    assert.match(output.pages[0].text,/Record 17/);
    assert.match(output.pages[1].text,/Record 18/);
    for (const {text} of output.pages) assert.match(text,/PROOF/);
    const before = fs.statSync(resultPath("pdf-watermark")).size;
    const after = fs.statSync(compact).size;
    assert(after<before,"scan images were not compressed");

    await page.selectOption("#wf-preset","fold");
    await steps.first().getByLabel("Turn by").selectOption("180");
    await steps.nth(1).getByLabel("Binding edge").selectOption("right");
    const nup = await add("pdf-nup");
    await nup.getByLabel("Pages per sheet").selectOption("2");
    await nup.getByLabel("Paper size").selectOption("legal");
    await run(["pdf-rotate","pdf-booklet","pdf-nup"]);
    const rotated = await probe("dump",resultPath("pdf-rotate"));
    assert.deepEqual(rotated.pages.map(p=>p.rotation),[180,180]);
    assert.deepEqual((await probe("page_sizes",resultPath("pdf-booklet"))).sizes,[[842,595],[842,595]]);
    const handout = resultPath("pdf-nup");
    assert.deepEqual((await probe("page_sizes",handout)).sizes,[[1008,612]]);
    assert.match((await probe("dump",handout)).pages[0].text,/Original clause 20/);
    assert.equal(uploads,2);
    assert.equal(stages,7);

    // Run without review on mobile. Findings should outlive the workflow dialog.
    await page.setViewportSize({width:390,height:844});
    const privateFile = resultPath("private");
    await probe("make_lines",privateFile,{font:"china-t",pages:[["證號A123456789先生"],[]]});
    await page.setInputFiles("#wf-batch",privateFile);
    await page.selectOption("#wf-preset","privacy");
    await page.uncheck("#wf-review");
    await page.click("#wf-run");
    await page.waitForSelector(".wf-download");
    await page.waitForSelector("#wf-cancel",{state:"hidden"});
    assert.match(await page.textContent("#wf-status"),/Review required/);
    assert.deepEqual(jobs.slice(-2),["deident","submission-check"]);
    assert.equal(uploads,3);
    assert.equal(stages,8);
    await page.click("#wf-close");
    await page.click("#wf-open");
    assert.equal(await page.locator("#wf-results .wf-quality.attention").count(),2);
    const summary = await page.textContent("#wf-results");
    assert.match(summary,/Review or OCR pages 2/);
    assert.doesNotMatch(summary,/A123456789/);
    const [redacted] = await Promise.all([page.waitForEvent("download"),page.click(".wf-download")]);
    assert.doesNotMatch((await probe("dump",await redacted.path())).pages[0].text,/A123456789/);
    assert(await page.evaluate(()=>{
      const pane = globalThis.document.getElementById("wf-dialog");
      return pane.scrollWidth<=pane.clientWidth;
    }));
    await page.click("#wf-clear");
    await page.setInputFiles("#wf-batch",privateFile);
    await page.setInputFiles("#wf-settings",{
      name:"retry.json",mimeType:"application/json",
      buffer:Buffer.from(JSON.stringify({version:1,steps:[{tool:"pdf-ocr",options:{pages:"2"}}]}))
    });
    await page.waitForFunction(()=>globalThis.document.querySelector("#wf-status").textContent.includes("Settings loaded"));
    await page.click("#wf-run");
    await page.waitForSelector(".wf-download");
    await page.waitForSelector("#wf-cancel",{state:"hidden"});
    assert.match(await page.textContent("#wf-status"),/Review required/);
    const coverage = await page.textContent("#wf-results .wf-quality.attention");
    assert.match(coverage,/Outside selection · 1/);
    assert.match(coverage,/No readable text · 2/);
    assert.match(coverage,/Retry selected pages/);
    assert.deepEqual(errors,[]);
    console.log("Mobile batch preflight, private text removal, page navigation and OCR retry reports verified.");
    console.log("Cold Studio ready in",startup,"ms. Nine PDF operations verified with two uploads, seven handoffs and nine approvals.");
    console.log("Bilingual scan, searchable text, numbering, frame, watermark, rotation and print geometry passed. Compression:",before,"→",after,"bytes.");
  } finally {
    await browser?.close();
    if (server) await new Promise(resolve=>server.close(resolve));
    fs.rmSync(directory,{recursive:true,force:true});
  }
}
checkScan().catch(error=>{ console.error(error); process.exitCode=1; });
