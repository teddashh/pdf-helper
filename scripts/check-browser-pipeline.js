"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");
const {once} = require("node:events");
const express = require("express");
const {chromium} = require("playwright");

// Use a Pages-style subdirectory on a static server with no doctools backend.
async function checkBrowserPipeline() {
  const app = express();
  const base = "/pdf-helper/studio/";
  app.get(base,(_req,res)=>res.send('<!doctype html><link rel="icon" href="data:,">'));
  app.use(base,express.static(path.resolve(__dirname,"../public/studio")));
  const server = app.listen(0,"127.0.0.1");
  let browser;
  try {
    await once(server,"listening");
    const addr = server.address();
    assert(addr && typeof addr!=="string");
    const url = "http://127.0.0.1:"+addr.port+base;
    browser = await chromium.launch();
    const page = await browser.newPage();
    const errors = [], workers = new Set();
    page.on("pageerror",e=>errors.push(e.message));
    page.on("response",res=>{ if (res.status()>=400) errors.push(res.url()); });
    page.on("worker",worker=>{
      workers.add(worker);
      worker.on("close",()=>workers.delete(worker));
    });
    await page.route("**/*",route=>{
      const req = route.request();
      if (req.method()==="GET" && req.url().startsWith(url)) return route.continue();
      errors.push(req.method()+" "+req.url());
      return route.abort();
    });
    await page.goto(url);
    const checks = await page.evaluate(async()=>{
      const load = name=>import(new URL(name,globalThis.location.href).href);
      const {runBrowserPipeline, browserCatalogue} = await load("browser-pipeline.mjs");
      const {PDFDocument} = await load("vendor/pdf-lib.min.mjs");
      const source = await (await fetch("sample.pdf")).blob();
      const file = new File([source],"海岸線.pdf",{type:"application/pdf"});
      const steps = [
        {tool:"pdf-rotate",options:{angle:270}},
        {tool:"pdf-booklet",options:{binding:"right",paper:"letter"}},
        {tool:"pdf-nup",options:{perSheet:2,paper:"legal"}},
      ];
      const reviewed = [], events = [];
      let last;
      const result = await runBrowserPipeline(file,steps,{
        catalogue:browserCatalogue,
        onProgress:entry=>events.push(entry.status),
        async review(pdf,{index,total,tool}) {
          if (index===0) steps[1].options.paper="a4";
          const doc = await PDFDocument.load(await pdf.arrayBuffer());
          const first = doc.getPage(0);
          reviewed.push([index,total,tool,doc.getPageCount(),first.getRotation().angle,Math.round(first.getWidth())]);
          last = pdf;
          return true;
        },
      });
      const single = await runBrowserPipeline(file,[{tool:"pdf-nup"}],{});
      const stopped = [];
      for (const plan of [[{tool:"pdf-ocr"}],[{tool:"pdf-nup",options:{perSheet:8}}],steps]) {
        const controller = new AbortController();
        try {
          await runBrowserPipeline(file,plan,{
            signal:controller.signal,
            review:()=>{
              controller.abort();
              return new Promise(()=>{});
            },
          });
          stopped.push("unexpected success");
        } catch (e) { stopped.push(e.name==="AbortError" ? e.name : e.code); }
      }
      return {
        reviewed,events,stopped,accepted:last===result,
        handouts:(await PDFDocument.load(await single.arrayBuffer())).getPageCount(),
      };
    });
    assert.deepEqual(checks.reviewed,[
      [0,3,"pdf-rotate",6,270,480],
      [1,3,"pdf-booklet",4,0,792],
      [2,3,"pdf-nup",2,0,1008],
    ]);
    assert.equal(checks.handouts,2);
    assert(checks.accepted);
    assert.equal(checks.events.at(-1),"done");
    assert.deepEqual(checks.stopped,["unavailable","option","AbortError"]);
    assert.deepEqual(errors,[]);
    assert.equal(workers.size,0,"reader and export workers must close before returning");
    console.log("Browser pipeline verified rotation, booklet, N-up, review, cancellation and local-only execution");
  } finally {
    await browser?.close();
    server.close();
  }
}

checkBrowserPipeline().catch(error=>{ console.error(error); process.exitCode=1; });
