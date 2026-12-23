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
