"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const express = require("express");
const {createDoctoolsRouter} = require("../lib/doctools/routes");
const {catalogue} = require("../lib/doctools/registry");
const pipeline = () => import("../public/studio/pipeline.mjs");
const input = () => new File([fs.readFileSync(path.join(__dirname,"../public/studio/sample.pdf"))],"海岸線.pdf",{type:"application/pdf"});
const steps = [{tool:"pdf-rotate",options:{angle:90}},{tool:"pdf-booklet",options:{paper:"letter"}}];

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"studio-flow-"));
  const {router,queue} = createDoctoolsRouter({
    directory,
    gate: (_req,_res,next)=>next(),
    userOf: ()=>"reader",
  });
  const app = express();
  app.use("/api/apps/doctools",router);
  const server = app.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    await new Promise(resolve=>server.close(resolve));
    queue.close();
    fs.rmSync(directory,{force:true,recursive:true});
  });
  const fetchLocal = globalThis.fetch;
  const requests = [];
  const http = async (url,options)=>{
    assert(url.startsWith("/api/apps/doctools/"));
    requests.push((options?.method || "GET")+" "+url);
    return fetchLocal("http://127.0.0.1:"+server.address().port+url,options);
  };
  t.mock.method(globalThis,"fetch",http);
  return {queue,requests,http,directory};
}

test("preflight validates every step and its defaults before sending any bytes",async t=>{
  const {validatePipeline,runPipeline,pipelineTools} = await pipeline();
  const cat = catalogue();
  t.mock.method(globalThis,"fetch",()=>assert.fail("unexpected request"));
  for (const tool of pipelineTools) {
    const options = tool === "pdf-watermark" ? {text:"Proof"} : {};
    assert.equal(validatePipeline([{tool,options}],cat)[0].tool,tool);
  }
  for (const plan of [[],Array(9).fill(steps[0]),null,{},[null]]) assert.throws(()=>validatePipeline(plan,cat));
  for (const [step,code] of [
    [{tool:"translate"},"unavailable"],
    [{tool:"pdf-rotate",options:{userPassword:"not a pipeline option"}},"option"],
    [{tool:"pdf-rotate",options:{angle:[90]}},"option"],
    [{tool:"pdf-compress",options:{quality:999}},"option"],
    [{tool:"pdf-watermark",options:{text:"  "}},"option"],
    [{tool:"pdf-ocr",options:{languages:[]}},"option"],
    [{tool:"pdf-ocr",options:{languages:["unknown"]}},"option"],
    [{tool:"pdf-booklet",options:{binding:"middle"}},"option"],
    [{tool:"pdf-pageno",options:{footerCenter:""}},"option"],
  ]) await assert.rejects(runPipeline(input(),[steps[0],step],{catalogue:cat}),{index:1,code});
  cat.tools.find(t=>t.id==="pdf-ocr").limits=[{level:"blocked",en:"Unavailable",zh:"無法使用"}];
  assert.throws(()=>validatePipeline([{tool:"pdf-ocr"}],cat),{code:"unavailable"});
  await assert.rejects(runPipeline(new Blob(["invalid"]),steps,{catalogue:cat}),{code:"file"});
  await assert.rejects(runPipeline(input(),steps,{catalogue:cat,signal:AbortSignal.abort()}),{name:"AbortError"});
  assert.equal(globalThis.fetch.mock.callCount(),0);
});

test("two real worker jobs preserve preview bytes, use one upload and reclaim both inputs",async t=>{
  const {runPipeline} = await pipeline();
  const {PDFDocument} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const {queue,requests,directory} = await fixture(t);
  const reviews = [], progress = [];
  const plan = structuredClone(steps);
  const result = await runPipeline(input(),plan,{
    catalogue:catalogue(),
    onProgress:entry=>progress.push(entry),
    async review(file,{index,total,tool,jobId}) {
      assert.equal(tool,steps[index].tool);
      assert.equal(total,2);
      assert.equal(queue.list("reader").length,index+1);
      const actual = fs.readFileSync(path.join(queue.jobDir(jobId),"out",file.name));
      assert.deepEqual(Buffer.from(await file.arrayBuffer()),actual);
      const pdf = await PDFDocument.load(actual);
      if (index===0) {
        assert.equal(pdf.getPage(0).getRotation().angle,90);
        plan[1].options.paper = "a3";
      } else {
        assert.equal(pdf.getPageCount(),4);
        assert.equal(pdf.getPage(0).getWidth(),792);
      }
      reviews.push(file);
      return true;
    },
  });
  assert.equal(reviews.length,2);
  assert.equal(result,reviews.at(-1));
  assert.equal(progress.at(-1).status,"done");
  assert.equal(requests.filter(req=>req.startsWith("POST ") && req.includes("/uploads?")).length,1);
  assert.equal(requests.filter(req=>req.endsWith("/stage")).length,1);
  assert.deepEqual(fs.readdirSync(path.join(directory,"uploads"),{recursive:true}).filter(f=>/\.(json|bin)$/.test(f)),[]);
});

test("a declined review ends the chain before staging or submitting another job",async t=>{
  const {runPipeline} = await pipeline();
  const {requests,queue} = await fixture(t);
  queue.runner = async(_job,{dir})=>{
    fs.mkdirSync(path.join(dir,"out"));
    const file = input();
    fs.writeFileSync(path.join(dir,"out",file.name),Buffer.from(await file.arrayBuffer()));
    return {files:[{name:file.name,bytes:file.size}]};
  };
  await assert.rejects(runPipeline(input(),steps,{catalogue:catalogue(),review:()=>false}),{name:"AbortError"});
  assert.equal(queue.list("reader").length,1);
  assert(!requests.some(req=>req.endsWith("/stage")));
});

test("cancelling while admission is in flight stops the late job without starting step two", {timeout:10000}, async t=>{
  const {runPipeline} = await pipeline();
  const {http,queue} = await fixture(t);
  const controller = new AbortController();
  const arrived = Promise.withResolvers(), resume = Promise.withResolvers(), stopped = Promise.withResolvers();
  queue.runner = (_job,{signal})=>new Promise(resolve=>{
    signal.addEventListener("abort",()=>{ stopped.resolve(); resolve({files:[]}); },{once:true});
  });
  globalThis.fetch.mock.mockImplementation(async(url,options)=>{
    const response = await http(url,options);
    if (url.endsWith("/jobs")) {
      arrived.resolve();
      await resume.promise;
    }
    return response;
  });
  const running = runPipeline(input(),steps,{catalogue:catalogue(),signal:controller.signal});
  await arrived.promise;
  controller.abort();
  await assert.rejects(running,{name:"AbortError"});
  resume.resolve();
  await stopped.promise;
  assert.deepEqual(queue.list("reader").map(job=>job.status),["cancelled"]);
});

test("an account switch blocks the next batch upload before creating a job",async t=>{
  const {runPipeline} = await pipeline();
  const {queue,requests} = await fixture(t);
  const switched = {...catalogue(),draftScope:"0".repeat(64)};
  await assert.rejects(runPipeline(input(),steps,{catalogue:switched}),{code:"auth"});
  assert.equal(queue.list("reader").length,0);
  assert.equal(requests.length,1);
});

test("review reports survive unattended runs and final preflight audits exactly the downloaded PDF",async t=>{
  const {runPipeline,validatePipeline}=await pipeline();
  const {requests,directory}=await fixture(t);
  const {runWorker}=require("../lib/doctools/python");
  const probe=payload=>runWorker("pdf_probe.py",payload,{pyDir:path.join(__dirname,"fixtures","py")});
  const source=path.join(directory,"source.pdf");
  await probe({op:"make_lines",path:source,font:"china-t",pages:[["身分證A123456789先生"],[]]});
  const file=new File([fs.readFileSync(source)],"input.pdf");
  const plan=[{tool:"deident",options:{style:"remove",clearProperties:true}},{tool:"submission-check"}];
  assert.throws(()=>validatePipeline([...plan,steps[0]],catalogue()),{code:"terminal"});
  const reports=[];
  const result=await runPipeline(file,plan,{catalogue:catalogue(),onReport:r=>reports.push(r)});
  assert.deepEqual(reports.map(r=>r.tool),["deident","submission-check"]);
  assert.equal(reports[0].report.privacy.remaining,0);
  assert.ok(reports[1].report.issues>0);
  assert.doesNotMatch(JSON.stringify(reports),/A123456789/);
  const output=path.join(directory,"output.pdf");
  fs.writeFileSync(output,Buffer.from(await result.arrayBuffer()));
  const checked=await probe({op:"dump",path:output});
  assert.doesNotMatch(checked.pages[0].text,/A123456789/);
  assert.equal(requests.filter(r=>r.endsWith("/stage")).length,1);
  assert.equal(requests.filter(r=>r.startsWith("GET")&&r.includes("/files/")).length,1);
});

test("scan repair recipes chain a single PDF into OCR and retain per-page checks",async t=>{
  const {runPipeline,validatePipeline} = await pipeline();
  const {requests,directory} = await fixture(t);
  const cat = catalogue();
  const plan = [{tool:"scan-repair"},{tool:"pdf-ocr",options:{languages:["eng"]}}];
  for (const options of [{proof:true},{perspective:"manual"},{corners:"50,50"}]) {
    assert.throws(()=>validatePipeline([{...plan[0],options}],cat),{code:"option"});
  }
  const {runWorker}=require("../lib/doctools/python");
  const probe=payload=>runWorker("pdf_probe.py",payload,{pyDir:path.join(__dirname,"fixtures","py")});
  const source=path.join(directory,"scan.pdf");
  await probe({op:"make_page_scan",path:source,dpi:180,lines:["PURCHASE ORDER","Reference 12345"]});
  const file=new File([fs.readFileSync(source)],"input.pdf");
  const reports=[];
  const result=await runPipeline(file,plan,{catalogue:cat,onReport:r=>reports.push(r)});
  assert.equal(reports[0].report.sections[0].rows[0][1].en,"Repaired");
  assert.equal(reports[1].report.ocr[0].pages,1);
  const output=path.join(directory,"result.pdf");
  fs.writeFileSync(output,Buffer.from(await result.arrayBuffer()));
  assert.match((await probe({op:"dump",path:output})).pages[0].text,/PURCHASE ORDER/i);
  assert.equal(requests.filter(r=>r.endsWith("/stage")).length,1);
  assert.equal(requests.filter(r=>r.startsWith("GET")&&r.includes("/files/")).length,1);
});
