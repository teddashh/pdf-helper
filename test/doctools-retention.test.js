"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {JobQueue} = require("../lib/doctools/jobs");
const {UploadStore} = require("../lib/doctools/uploads");
const crypto = require("node:crypto");

function temp(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(),"pdf-retention-"));
  t.after(()=>fs.rmSync(directory,{force:true,recursive:true}));
  return directory;
}
function queue(t,runner) {
  const directory = temp(t);
  const q = new JobQueue({directory,runner});
  t.after(()=>q.close());
  return q;
}
const request = {owner:"reader",tool:"fixture",lane:"office"};

test("failed inserts and invalid parameters leave no scratch directories or pending secrets", t=>{
  const q = queue(t,async()=>({}));
  assert.throws(()=>q.submit({...request,params:{bad:1n}}));
  q.db.exec("CREATE TRIGGER blocked BEFORE INSERT ON jobs BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
  assert.throws(()=>q.submit({...request,runtimeParams:{private:true}}),/blocked/);
  assert.deepEqual(fs.readdirSync(q.jobsDir),[]);
  assert.equal(q.runtimeParams.size,0);
  assert.equal(q.running.size,0);
});

test("unserializable runner results fail safely and release the next office job", async t=>{
  const q = queue(t,async job=>job.tool === "fixture" ? {bad:1n} : {ok:true});
  const first = q.submit(request);
  const next = q.submit({...request,tool:"second"});
  await new Promise(resolve=>setImmediate(resolve));
  const failed = q.get(first.id,request.owner);
  assert.equal(failed.status,"failed");
  assert.match(failed.error,/serializ/);
  assert.equal(failed.result,null);
  assert.deepEqual(q.get(next.id,request.owner).result,{ok:true});
  assert.equal(q.running.size,0);
});

const pdf = Buffer.from("%PDF-1.7\n");
test("partial writes leave no unreadable upload or detached metadata", t=>{
  const directory = temp(t);
  const store = new UploadStore({directory});
  const write = fs.writeFileSync;
  for (const binary of [false,true]) {
    const mock = t.mock.method(fs,"writeFileSync",(file,data,...args)=>{
      write(file,data,...args);
      if (Buffer.isBuffer(data) === binary) throw Object.assign(new Error("full"),{code:"ENOSPC"});
    });
    assert.throws(()=>store.put("a",pdf,"a.pdf"),{code:"ENOSPC"});
    mock.mock.restore();
    const [dir] = fs.readdirSync(directory);
    assert.deepEqual(fs.readdirSync(path.join(directory,dir)),[]);
  }
});

test("a metadata collision preserves the original and rolls back both upload paths", async t=>{
  const directory = temp(t);
  const store = new UploadStore({directory});
  t.mock.method(crypto,"randomBytes",size=>Buffer.alloc(size,1));
  const file = store.put("a",pdf,"first.pdf");
  const binary = store.get("a",file.id).path;
  const metadata = binary.replace(/\.bin$/, ".json");
  const original = fs.readFileSync(metadata,"utf8");
  fs.unlinkSync(binary);
  const source = path.join(temp(t),"result.pdf");
  fs.writeFileSync(source,pdf);
  assert.throws(()=>store.put("a",pdf,"retry.pdf"),{code:"EEXIST"});
  assert.equal(fs.existsSync(binary),false);
  await assert.rejects(store.stagePdf("a",source,"retry.pdf",100),{code:"EEXIST"});
  assert.equal(fs.existsSync(binary),false);
  assert.equal(fs.readFileSync(metadata,"utf8"),original);
});

test("expiry stays inside actual owner directories and collects orphaned metadata", t=>{
  const directory = temp(t);
  const store = new UploadStore({directory,ttlMs:1000});
  const file = store.put("a",pdf,"a.pdf");
  const binary = store.get("a",file.id).path;
  fs.unlinkSync(binary);
  const outside = temp(t);
  fs.symlinkSync(outside,path.join(directory,"a".repeat(32)),"dir");
  const foreign = path.join(outside,file.id+".bin");
  const unrelated = path.join(path.dirname(binary),"other.bin");
  const link = path.join(path.dirname(binary),"b".repeat(32)+".bin");
  fs.writeFileSync(foreign,pdf);
  fs.writeFileSync(unrelated,pdf);
  fs.symlinkSync(foreign,link);
  assert.equal(store.sweep(Date.now()+5000),1);
  assert.ok(fs.existsSync(foreign));
  assert.ok(fs.existsSync(unrelated));
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.existsSync(binary.replace(/\.bin$/, ".json")),false);
  assert.equal(store.sweep(Date.now()+5000),0);
});

test("explicit removal distinguishes already gone files from a filesystem failure", t=>{
  const store = new UploadStore({directory:temp(t)});
  const {id} = store.put("a",pdf,"a.pdf");
  const mock = t.mock.method(fs,"unlinkSync",()=>{ throw Object.assign(new Error("denied"),{code:"EACCES"}); });
  assert.throws(()=>store.remove("a",id),{code:"EACCES"});
  mock.mock.restore();
  assert.equal(store.remove("a",id),true);
  assert.equal(store.remove("a",id),false);
});

test("expiry respects queued, running and cancelling input leases scoped by owner", async t=>{
  const store = new UploadStore({directory:temp(t),ttlMs:1000});
  const binary = () => store.put(request.owner,pdf,"input.pdf").id;
  const active = binary(), waiting = binary(), unused = binary();
  const completion = Promise.withResolvers();
  const q = queue(t,()=>completion.promise);
  const submit = id=>q.submit({...request,params:{uploadIds:[id]}});
  const first = submit(active), next = submit(waiting);
  const sweep = ()=>store.sweep(Date.now()+5000,q.activeInputs());
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(first.status,"running");
  assert.equal(next.status,"queued");
  const other = q.submit({...request,owner:"other",params:{uploadIds:[unused]}});
  assert.equal(sweep(),1);
  assert.throws(()=>store.get(request.owner,unused),{statusCode:404});
  assert.equal(store.get(request.owner,waiting).id,waiting);
  q.cancel(other.id,"other");
  q.cancel(next.id,request.owner);
  q.cancel(first.id,request.owner);
  assert.equal(sweep(),1);
  assert.equal(store.get(request.owner,active).id,active);
  completion.resolve({});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(sweep(),1);
  assert.equal(sweep(),0);
});

test("upload handles never coerce nested arrays or objects to a filename", t=>{
  const store = new UploadStore({directory:temp(t)});
  const {id} = store.put("a",pdf,"a.pdf");
  for (const value of [[id],[[id]],{toString:id}]) {
    assert.throws(()=>store.get("a",value),{statusCode:404});
    assert.equal(store.remove("a",value),false);
  }
  assert.equal(store.get("a",id).id,id);
});

test("cancellation, validation failure and restart discard scratch PDFs once workers stop", async t => {
  const directory = temp(t);
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const runner = async (job, {dir}) => {
    const scratch = path.join(dir,"out","archive");
    fs.mkdirSync(scratch,{recursive:true});
    fs.writeFileSync(path.join(scratch,"source.pdf"),pdf);
    fs.writeFileSync(path.join(scratch,"candidate.pdf"),pdf);
    if (job.params.wait) await gate;
    throw new Error("validation failed");
  };
  const q = new JobQueue({directory,runner});
  t.after(()=>q.close());
  const job = {...request,tool:"pdf-to-pdfa"};
  const a = q.submit({...job,params:{wait:true}});
  await new Promise(resolve=>setImmediate(resolve));
  q.cancel(a.id,request.owner);
  const files = id => path.join(q.jobDir(id),"out","archive");
  assert(fs.existsSync(files(a.id)));
  release();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.get(a.id,request.owner).status,"cancelled");
  assert(!fs.existsSync(files(a.id)));
  const b = q.submit(job);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(q.get(b.id,request.owner).status,"failed");
  assert(!fs.existsSync(files(b.id)));
  const c = q.submit(job);
  fs.mkdirSync(files(c.id),{recursive:true});
  fs.writeFileSync(path.join(files(c.id),"source.pdf"),pdf);
  q.close();
  const fresh = new JobQueue({directory,runner});
  t.after(()=>fresh.close());
  assert.equal(fresh.get(c.id,request.owner).status,"interrupted");
  assert(!fs.existsSync(files(c.id)));
});
