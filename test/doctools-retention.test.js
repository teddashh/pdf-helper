"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {JobQueue} = require("../lib/doctools/jobs");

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
