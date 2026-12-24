"use strict";

// node scripts/benchmark_selection.js /path/to/trusted/earlier/checkout
const assert = require("node:assert/strict");
const { once } = require("node:events");
const path = require("node:path");
const { chromium } = require("playwright");
const express = require("express");

async function selectPages(page) {
  return page.evaluate(() => {
    const doc = globalThis.document;
    const pairs = doc.getElementById("ps-pairs");
    const prior = pairs.firstChild;
    const buttons = doc.getElementById("ps-grid").querySelectorAll("button");
    // Include synchronous style and layout, excluding PDF import and validation.
    const start = performance.now();
    for (let i = 0; i < 24; i++) {
      buttons[(i+1)%12].click();
      void doc.body.offsetHeight;
    }
    const elapsed = performance.now()-start;
    return {
      elapsed, retained:prior === pairs.firstChild,
      output:{
        status:doc.getElementById("ps-status").textContent,
        chosen:[...doc.querySelectorAll(".sheet.chosen")].map(el=>el.getAttribute("data-index")),
        toggles:[...doc.querySelectorAll(".sheet input:checked")].map(el=>el.id),
        pressed:[...buttons].map(el=>el.getAttribute("aria-pressed")),
        spreads:pairs.innerHTML
      }
    };
  });
}

async function benchmark() {
  if (!process.argv[2]) throw new Error("Pass the path to a trusted local checkout of the earlier version");
  const { PDFDocument } = await import("../public/studio/vendor/" + "pdf-lib.min.mjs");
  const pdf = await PDFDocument.create();
  for (let i = 1; i <= 500; i++) pdf.addPage().drawText(String(i));
  const input = {name:"500.pdf",mimeType:"application/pdf",buffer:Buffer.from(await pdf.save())};
  const app = express();
  for (const [name, root] of [["before", process.argv[2]], ["after", process.cwd()]]) {
    app.get("/"+name+"/", (_,res)=>res.send(
      '<!doctype html><html lang="en"><link rel="stylesheet" href="teams.css"><link rel="stylesheet" href="studio/panel.css">' +
      '<section id="studio"></section><script type="module" src="studio/workbench.mjs"></script></html>'
    ));
    app.use("/"+name,express.static(path.resolve(root,"public")));
  }
  const browser = await chromium.launch();
  const server = app.listen(0,"127.0.0.1");
  try {
    await once(server,"listening");
    const addr = server.address();
    assert(addr && typeof addr !== "string");
    const pages = new Map();
    const timings = {before:[],after:[]};
    const errors = [];
    for (const name of Object.keys(timings)) {
      const page = await browser.newPage({viewport:{width:1440,height:960}});
      page.on("pageerror",error=>errors.push(error.message));
      await page.goto("http://127.0.0.1:"+addr.port+"/"+name+"/");
      await page.waitForSelector(".sheet canvas[data-painted]");
      await page.setInputFiles("#ps-files",input);
      await page.waitForSelector(".sheet:nth-child(500)",{state:"attached"});
      await page.selectOption("#ps-layout","a4-left");
      assert.equal(await page.locator("#ps-pairs button").count(),250);
      pages.set(name,page);
    }
    for (let i = 0; i <= 7; i++) {
      const outputs = [];
      for (const name of i % 2 ? ["after","before"] : ["before","after"]) {
        const {elapsed,retained,output} = await selectPages(pages.get(name));
        assert.deepEqual(output.chosen,["0"]);
        assert.deepEqual(output.toggles,["mark-0"]);
        assert.equal(output.pressed[0],"true");
        assert(output.pressed.slice(1).every(value=>value==="false"));
        if (name === "after") assert(retained,"All-page spread changed on selection");
        outputs.push(output);
        if (i) timings[name].push(elapsed);
      }
      assert.deepEqual(outputs[0],outputs[1]);
    }
    assert.deepEqual(errors,[]);
    for (const [name,samples] of Object.entries(timings)) {
      console.log(name,samples.sort((a,b)=>a-b)[3].toFixed(1),"ms median");
    }
    console.log("24 selections in a 500-page booklet. Seven alternating pairs, matching selections, ARIA, checkboxes and print sides.");
  } finally {
    server.close();
    await browser.close();
  }
}
benchmark().catch(error=>{console.error(error);process.exitCode=1;});
