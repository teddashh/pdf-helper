"use strict";

// Isolated HTTP processes share only their temporary document directory.
const assert = require("node:assert/strict");
const {fork} = require("node:child_process");
const {once} = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {setTimeout:delay} = require("node:timers/promises");

async function restart() {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"pdf-restart-"));
  const sample = fs.readFileSync("public/studio/sample.pdf");
  let child,base,cookie;
  async function boot() {
    child = fork(__filename,[directory],{env:{...process.env,DOCTOOLS_LANE_GENERAL:"1"}});
    const [port] = await once(child,"message",{signal:AbortSignal.timeout(20000)});
    base = "http://127.0.0.1:"+port+"/api/apps/doctools";
    if (!cookie) {
      const response = await fetch(base+"/jobs");
      cookie = response.headers.get("set-cookie").split(";")[0];
      await response.body.cancel();
    }
  }
  async function stop() {
    if (child && child.exitCode===null && !child.signalCode) {
      const stopped = once(child,"exit",{signal:AbortSignal.timeout(15000)});
      child.kill("SIGTERM");
      const [code] = await stopped;
      assert.equal(code,0);
    }
  }
  async function api(url,body=undefined) {
    const headers = {cookie,"Content-Type":Buffer.isBuffer(body) ? "application/pdf" : "application/json"};
    const res = await fetch(base+url,{headers,method:body ? "POST" : "GET",body,signal:AbortSignal.timeout(15000)});
    assert(res.ok,url+" returned "+res.status);
    return res;
  }
  async function submit() {
    const upload = await (await api("/uploads?name=sample.pdf",sample)).json();
    const request = JSON.stringify({tool:"pdf-rotate",options:{angle:90},uploadIds:[upload.id]});
    return (await api("/jobs",request)).json();
  }
  const get = async id=>(await api("/jobs/"+id)).json();
  async function completed() {
    let job = await submit();
    const limit = AbortSignal.timeout(60000);
    while (["running","queued"].includes(job.status)) {
      await delay(100,null,{signal:limit});
      job = await get(job.id);
    }
    assert.equal(job.status,"done");
    return "/jobs/"+job.id+"/files/"+encodeURIComponent(job.result.files[0].name);
  }
  try {
    await boot();
    const file = await completed();
    const saved = await (await api(file)).arrayBuffer();
    const ids = await Promise.all(Array.from({length:12},submit));
    const queued = ids.findLast(job=>job.status==="queued");
    assert(queued);
    const cancel = await api("/jobs/"+queued.id+"/cancel","{}");
    assert.equal((await cancel.json()).status,"cancelled");
    await stop();
    await boot();
    const after = await Promise.all(ids.map(job=>get(job.id)));
    assert(after.every(job=>["interrupted","done","cancelled"].includes(job.status)));
    assert.equal(after.find(job=>job.id===queued.id).status,"cancelled");
    assert(after.some(job=>job.status==="interrupted"));
    assert.deepEqual(await (await api(file)).arrayBuffer(),saved);
    const newFile = await completed();
    const {PDFDocument} = await import("../public/studio/vendor/"+"pdf-lib.min.mjs");
    const document = await PDFDocument.load(await (await api(newFile)).arrayBuffer());
    assert.equal(document.getPageCount(),6);
    assert.equal(document.getPage(0).getRotation().angle,90);
    console.log("Twelve concurrent uploads, queued cancellation, restart recovery, byte-identical saved result and new work passed.");
  } finally {
    await stop();
    fs.rmSync(directory,{force:true,recursive:true});
  }
}

if (process.send) {
  const server = require("../server").start(0,process.argv[2]);
  server.once("listening",()=>{
    const address = server.address();
    assert(address && typeof address !== "string");
    process.send(address.port);
  });
  const shutdown = ()=>server.close(()=>{if(process.connected) process.disconnect();});
  process.once("SIGTERM",shutdown);
  process.once("disconnect",()=>{if(server.listening) shutdown();});
} else restart().catch(error=>{console.error(error);process.exitCode=1;});
