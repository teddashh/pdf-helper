"use strict";
const test=require("node:test");
const assert=require("node:assert/strict");
test("per-copy annotation layers rotate, undo, and survive project exchange",async()=>{
  const {PagePlan}=await import("../public/studio/plan.mjs");
  const {saveProject,readProject}=await import("../public/studio/project.mjs");
  const p=new PagePlan();
  p.add([1]);
  p.edit("copy");
  const mark={tool:"text",points:[.1,.3],angle:0,text:"報價",color:"#105080",size:2};
  p.markup(1,[mark]);
  p.edit("turn");
  assert.equal(p.pages[0].marks,undefined);
  const blob=saveProject(p,[{file:new File(["%PDF-"],"file.pdf")}],"all","pages");
  const {manifest}=await readProject(blob);
  assert.deepEqual(PagePlan.restore(manifest,[1]).pages[1].marks,[mark]);
  assert.equal(manifest.pages[1].angle,90);
  p.history(-1);p.history(-1);
  assert.equal(p.pages[1].marks,undefined);
  for(const bad of [{points:[null,.4]},{points:[1,2]},{text:"x".repeat(251)},{tool:"image"},{color:"url(x)"},{angle:-90},{size:1e8}]){
    manifest.pages[1].marks=[{...mark,...bad}];
    assert.throws(()=>PagePlan.restore(manifest,[1]),/project/);
  }
});
