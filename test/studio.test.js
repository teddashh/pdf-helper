"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const plan = () => import("../public/studio/plan.mjs");

test("copies rotate independently across multiple PDFs, undo restores selection", async () => {
  const { PagePlan } = await plan();
  const p = new PagePlan();
  p.add([3, 2]);
  p.select([1, 3]);
  p.edit("copy");
  assert.deepEqual(p.pages.map(v => [v.source, v.index]), [[0,0],[0,1],[0,2],[1,0],[0,1],[1,0],[1,1]]);
  p.edit("turn");
  assert.deepEqual(p.pages.map(v => v.angle), [0,0,0,0,90,90,0]);
  p.move(0);
  assert.deepEqual(p.pages.map(v => v.angle), [90,90,0,0,0,0,0]);
  p.history(-1);
  assert.deepEqual(p.selection, [4, 5]);
  p.history(1);
  p.edit("delete");
  assert.equal(p.pages.length, 5);
  p.history(-1);
  p.edit("left");
  assert.equal(p.canRedo, false);
  assert.deepEqual(p.pages.map(v => v.angle), [0,0,0,0,0,0,0]);
});

test("move noncontiguous pages, reverse selection and restore prior layout", async () => {
  const { PagePlan } = await plan();
  const p = new PagePlan();
  p.add([5]);
  p.select([3,1,1]);
  p.move(5);
  assert.deepEqual(p.pages.map(v => v.index), [0,2,4,1,3]);
  p.edit("reverse");
  assert.deepEqual(p.pages.map(v => v.index), [0,2,4,3,1]);
  p.history(-1);
  p.history(-1);
  assert.deepEqual(p.pages.map(v => v.index), [0,1,2,3,4]);
  assert.deepEqual(p.selection, [1,3]);
  p.add([2]);
  p.history(-1);
  p.add([1]);
  assert.equal(p.pages.at(-1).source, 2);
});

test("guard ranges, undo limits and the last page", async () => {
  const { PagePlan, parseRange } = await plan();
  assert.deepEqual(parseRange("3, 1-2, 3，5", 5), [0,1,2,4]);
  for (const input of ["", "0", "1.5", "-1", "5-1", "2,", "4-999999999"]) {
    assert.throws(() => parseRange(input, 5));
  }
  const p = new PagePlan();
  p.add([2]);
  p.select([0,1]);
  assert.throws(() => p.edit("delete"));
  assert.throws(() => p.select([2]));
  assert.throws(() => p.move(-1));
  assert.throws(() => p.add([5000]));
  assert.equal(p.canUndo, false);
  for (let i = 0; i < 51; i++) p.edit("turn");
  let count = 0;
  while (p.canUndo) { p.history(-1); count++; }
  assert.equal(count, 50);
});

test("export preserves page boxes, rotations, independent duplicates and interleaved sources", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,degrees} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  async function source(sizes) {
    const doc = await PDFDocument.create();
    sizes.forEach(([width, angle]) => doc.addPage([width, 500]).setRotation(degrees(angle)));
    return { file: new File([await doc.save()], "example.pdf") };
  }
  const sources = [await source([[200, 90],[250,0]]), await source([[300,270]])];
  const pages = [[1,0,90],[0,1,90],[0,0,0],[1,0,180],[0,0,90]]
    .map(([source,index,angle])=>({source,index,angle}));
  const out = await PDFDocument.load(await assemble(sources, pages));
  assert.deepEqual(out.getPages().map(p=>[p.getWidth(),p.getRotation().angle]), [[300,0],[250,90],[200,90],[300,90],[200,180]]);
});

test("scan candidates skip annotated pages and retain the first occurrence", async () => {
  const {findPages} = await import("../public/studio/review.mjs");
  const signals = new AbortController();
  const scans = [{key:"a"},{key:"a"},{white:true},{protected:true,key:"a"},{key:"b"}];
  const rows = await findPages(scans, item => item,signals.signal);
  assert.deepEqual(rows, [{index:1,same:0},{index:2,blank:true}]);
  signals.abort();
  await assert.rejects(findPages(scans,item=>item,signals.signal), {name:"AbortError"});
});

test("find text across run boundaries with fullwidth input and zero matches", async () => {
  const {findPages} = await import("../public/studio/review.mjs");
  const docs = [{text:"Coast\n Guide"},{text:"island"}];
  const signal = new AbortController().signal;
  assert.deepEqual(await findPages(docs, s=>s, signal, "ＣＯａｓｔ guide"),[{index:0}]);
  assert.deepEqual(await findPages(docs, s=>s, signal, "ocean"),[]);
});

test("booklet pairs pad at the end and swap sides for right binding", async () => {
  const {bookletPairs} = await plan();
  assert.deepEqual(bookletPairs(5,false),[[null,0],[1,null],[null,2],[3,4]]);
  assert.deepEqual(bookletPairs(4,true),[[0,3],[2,1]]);
  for (let n = 1; n <= 500; n++) {
    const pairs = bookletPairs(n,n%2 === 0);
    assert.equal(pairs.length,2*Math.ceil(n/4));
    assert.deepEqual(pairs.flat().filter(x=>x !== null).sort((a,b)=>a-b), Array.from({length:n}, (_,i)=>i));
  }
});

test("booklet emits vector sheets, respects blank pages and paper size", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const doc = await PDFDocument.create();
  for (let i=0; i<5; i++) {
    const p = doc.addPage([320,400]);
    p.setCropBox(12,16,280,360);
    if (i !== 3) p.drawText("Leaf " + (i+1), {x:28,y:50});
  }
  const file = new File([await doc.save()],"test.pdf");
  const pages = doc.getPages().map((_,index)=>({source:0,index,angle:(index%4)*90}));
  for (const [key,width] of [["letter-right",792],["a4-left",842]]) {
    const sheets = await PDFDocument.load(await assemble([{file}],pages,key));
    assert.equal(sheets.getPageCount(),4);
    for (const p of sheets.getPages()) {
      assert.equal(Math.round(p.getWidth()),width);
      assert(p.getWidth()>p.getHeight());
      assert(p.node.Contents());
    }
  }
});

test("collation uses retained leaves, supports reverse backs, and never drops a front", async () => {
  const {PagePlan} = await plan();
  const p = new PagePlan();
  p.add([3,2]);
  p.select([3]);
  p.edit("turn");
  p.edit("weave-reverse");
  assert.deepEqual(p.pages.map(row=>[row.source,row.index,row.angle]),
    [[0,0,0],[1,1,0],[0,1,0],[1,0,90],[0,2,0]]);
  p.history(-1);
  assert.deepEqual(p.selection,[3]);
  p.edit("weave");
  assert.deepEqual(p.pages.map(row=>row.source), [0,1,0,1,0]);
  const uneven = new PagePlan();
  uneven.add([2,4]);
  assert.throws(()=>uneven.edit("weave"),/stacks/);
  assert.equal(uneven.pages.length,6);
  uneven.add([1]);
  assert.throws(()=>uneven.edit("weave"),/stacks/);
});

test("internal links cannot carry excluded appendix objects into exports", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,PDFName,PDFPageLeaf} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const input = await PDFDocument.create();
  const cover = input.addPage();
  cover.drawText("Cover");
  const appendix = input.addPage();
  const marker = "EXCLUDED-APPENDIX-7859";
  const ctx = input.context;
  appendix.node.set(PDFName.of("Contents"),ctx.register(ctx.stream("% "+marker+"\n")));
  const dest = [appendix.ref, "Fit"];
  for (const target of [{Dest:dest},{A:{S:"GoTo",D:dest}}]) {
    cover.node.addAnnot(ctx.register(ctx.obj({Type:"Annot",Subtype:"Link",Rect:[0,0,20,20],...target})));
  }
  cover.node.addAnnot(ctx.register(ctx.obj({Type:"Annot",Subtype:"Text",P:cover.ref,Rect:[0,0,10,10]})));
  const file = new File([await input.save()],"linked.pdf");
  assert(Buffer.from(await file.arrayBuffer()).includes(marker));
  for (const layout of ["pages","a4-right"]) {
    const data = await assemble([{file}],[{source:0,index:0,angle:0}],layout);
    assert(!Buffer.from(data).includes(marker), "hidden appendix survived export");
    const out = await PDFDocument.load(data);
    if (layout === "pages") {
      assert.equal(out.context.enumerateIndirectObjects().filter(([,obj]) => obj instanceof PDFPageLeaf).length,1);
      assert.equal(out.getPage(0).node.Annots().size(),1);
    }
  }
});

test("editable projects retain only referenced inputs and reject corrupt page maps", async () => {
  const {PagePlan} = await plan();
  const {saveProject, readProject} = await import("../public/studio/project.mjs");
  const sources = ["omitted","書"].map(n => ({file:new File(["%PDF-"+n],n+".pdf")}));
  const p = new PagePlan();
  p.add([1,2]);
  p.edit("delete");
  p.edit("copy");
  p.edit("turn");
  const blob = saveProject(p,sources,"selection","letter-right");
  const {files,manifest} = await readProject(blob);
  assert.equal(files.length,1);
  assert.equal(files[0].name,"書.pdf");
  assert.equal(await files[0].text(),"%PDF-書");
  assert.equal(manifest.layout,"letter-right");
  assert.equal(manifest.scope,"selection");
  const restored = PagePlan.restore(manifest,[2]);
  assert.deepEqual(restored.selection,p.selection);
  assert.deepEqual(restored.pages,p.pages.map(row=>({...row,source:0})));
  assert.equal(restored.canUndo,false);
  restored.add([1]);
  assert.equal(restored.pages.at(-1).source,1);
  await assert.rejects(readProject(blob.slice(0,-1)),/project/);
  await assert.rejects(readProject(new Blob([blob,"x"])),/project/);
  for (const bad of [{angle:45},{source:-1},{index:2},{index:"1"}]) {
    assert.throws(()=>PagePlan.restore({...manifest,pages:[{...manifest.pages[0],...bad}],selection:[0]},[2]),/project/);
  }
  assert.throws(()=>PagePlan.restore({...manifest,selection:[-1]},[2]));
});

test("only undo and live pages reserve capacity after branching off a redo", async () => {
  const {PagePlan} = await plan();
  const p = new PagePlan();
  p.add([1]);
  p.add([1]);
  p.history(-1);
  assert.deepEqual([...p.retainedSources(false)],[0]);
  assert.deepEqual([...p.retainedSources(true)].sort(),[0,1]);
  p.add([1]);
  assert.deepEqual([...p.retainedSources(true)].sort(),[0,2]);
  p.edit("delete");
  assert(p.retainedSources(true).has(2));
  for(let i=0;i<50;i++) p.edit("turn");
  assert.deepEqual([...p.retainedSources(true)],[0]);
});

test("stopping review frees the UI even when the current page read stalls", async () => {
  const {findPages} = await import("../public/studio/review.mjs");
  const controller = new AbortController();
  const wait = Promise.withResolvers();
  const running = findPages([1,2],()=>wait.promise,controller.signal,"query");
  controller.abort();
  const result = await Promise.race([running.catch(e=>e.name),new Promise(done=>setTimeout(()=>done("blocked"),50))]);
  wait.resolve({text:"query"});
  assert.equal(result,"AbortError");
});

test("text search reuses bounded text by PDF and source page, never across files", async () => {
  const {inspectPage} = await import("../public/studio/review.mjs");
  let reads = 0;
  const make = str=>({pdf:{getPage:async()=>({
    getTextContent:async()=>{ reads++;return {items:[{str}]}; },cleanup(){}
  })}});
  const item = {source:0,index:0,angle:0};
  const signal = new AbortController().signal;
  const a = make("coast");
  const b = make("harbour");
  const long = make("L".repeat(100000));
  const read = async (file,angle)=> (await inspectPage([file],{...item,angle},signal,true)).text;
  assert.equal(await read(a,90),"coast");
  assert.equal(await read(a,0),"coast");
  assert.equal(await read(b,0),"harbour");
  assert.equal(reads,2);
  await read(long,0);
  await read(long,0);
  assert.equal(reads,4);
});

test("reordered links follow retained destinations, including named destinations and duplicates", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,PDFName,PDFString} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const doc = await PDFDocument.create();
  const cover = doc.addPage();
  const target = doc.addPage();
  const ctx = doc.context;
  const name = PDFString.of("chapter");
  doc.catalog.set(PDFName.of("Names"),ctx.obj({Dests:{Kids:[{Names:[name,{D:[target.ref,"Fit"]}]}]}}));
  for (const link of [{Dest:[target.ref,"XYZ",0,120,null]},{A:{S:"GoTo",D:name}},
    {A:{S:"URI",URI:PDFString.of("https://example.org/"),Next:{S:"Launch"}}},{A:{S:"JavaScript"}}]) {
    cover.node.addAnnot(ctx.register(ctx.obj({Type:"Annot",Subtype:"Link",Rect:[0,0,30,40],...link})));
  }
  const file = new File([await doc.save()],"links.pdf");
  const exportPages = async order=>PDFDocument.load(await assemble([{file}],order.map(index=>({source:0,index,angle:0}))));
  const out = await exportPages([1,0,1,0]);
  for (const where of [1,3]) {
    const notes = out.getPage(where).node.Annots();
    assert.equal(notes.size(),3);
    for (const n of [0,1]) {
      const dest = notes.lookup(n).lookup(PDFName.of("Dest"));
      assert.equal(dest.get(0),out.getPage(0).ref);
      assert.equal(dest.get(1),PDFName.of(n===0 ? "XYZ" : "Fit"));
    }
    assert.equal(notes.lookup(2).lookup(PDFName.of("A")).has(PDFName.of("Next")),false);
  }
  assert.equal((await exportPages([0])).getPage(0).node.Annots().size(),1);
});

test("export remaps nested outline entries and drops omitted titles with cyclic siblings", async () => {
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,PDFName,PDFHexString} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const input = await PDFDocument.create();
  const ctx = input.context;
  const pages = [input.addPage(),input.addPage(),input.addPage()];
  const key = PDFName.of;
  const entry = (title,index)=>ctx.register(ctx.obj({Title:PDFHexString.fromText(title),Dest:[pages[index].ref,"Fit"]}));
  const root = entry("目錄",0);
  const hidden = entry("Excluded",1);
  const nested = entry("Harbour",2);
  ctx.lookup(root).set(key("Next"),hidden);
  ctx.lookup(root).set(key("First"),nested);
  ctx.lookup(hidden).set(key("Next"),root);
  input.catalog.set(key("Outlines"),ctx.obj({First:root}));
  const file = new File([await input.save()],"index.pdf");
  const out = await PDFDocument.load(await assemble([{file}],[2,0].map(index=>({source:0,index,angle:0}))));
  const menu = out.catalog.lookup(key("Outlines"));
  assert.equal(menu.lookup(key("Count")).asNumber(),2);
  const first = menu.lookup(key("First"));
  assert.equal(first.lookup(key("Title")).decodeText(),"目錄");
  assert(!first.has(key("Next")));
  assert.equal(first.lookup(key("Dest")).get(0),out.getPage(1).ref);
  const child = first.lookup(key("First"));
  assert.equal(child.lookup(key("Title")).decodeText(),"Harbour");
  assert.equal(child.lookup(key("Dest")).get(0),out.getPage(0).ref);
  assert.equal(child.lookup(key("Parent")),first);
});

test("chapter bookmarks follow pages through moves, undo, project save and PDF export", async () => {
  const {PagePlan} = await plan();
  const {saveProject,readProject} = await import("../public/studio/project.mjs");
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument,PDFName} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const doc = await PDFDocument.create();
  doc.addPage(); doc.addPage();
  const file = new File([await doc.save()],"chapters.pdf");
  const p = new PagePlan();
  p.add([2]);
  p.chapter("  第一章  ");
  p.move(2);
  p.chapter("");
  p.history(-1);
  assert.equal(p.pages[1].chapter,"第一章");
  const {manifest} = await readProject(saveProject(p,[{file}],"all","pages"));
  const restored = PagePlan.restore(manifest,[2]);
  assert.equal(restored.pages[1].chapter,"第一章");
  const out = await PDFDocument.load(await assemble([{file}],restored.pages));
  const mark = out.catalog.lookup(PDFName.of("Outlines")).lookup(PDFName.of("First"));
  assert.equal(mark.lookup(PDFName.of("Title")).decodeText(),"第一章");
  assert.equal(mark.lookup(PDFName.of("Dest")).get(0),out.getPage(1).ref);
  assert.throws(()=>p.chapter("x".repeat(121)));
  manifest.pages[0].chapter = {};
  assert.throws(()=>PagePlan.restore(manifest,[2]));
});

test("handout and booklet plans cover each leaf once on bounded physical sheets", async () => {
  const {sheetPlan} = await plan();
  for (const paper of ["a4","letter","a3","legal"]) {
    for (const style of ["left","right","2","4","6","9"]) {
      const {slots,columns,rows,width,height} = sheetPlan(17,paper+"-"+style);
      assert(width>0 && height>0);
      assert(slots.every(row=>row.length===columns*rows));
      assert.deepEqual(slots.flat().filter(i=>i!==null).sort((a,b)=>a-b), Array.from({length:17},(_,i)=>i));
    }
  }
  assert.throws(()=>sheetPlan(1,"a4-0"));
  const {assemble} = await import("../public/studio/engine.mjs");
  const {PDFDocument} = await import("../public/studio/vendor/pdf-lib.min.mjs");
  const file = new File([require("node:fs").readFileSync("public/studio/sample.pdf")],"leaf.pdf");
  const pages = Array.from({length:6},(_,index)=>({source:0,index,angle:90}));
  for (const [layout,count,w,h] of [["a4-4",2,595,842],["legal-right",4,1008,612],["letter-6",1,792,612],["a3-9",1,842,1191]]) {
    const out = await PDFDocument.load(await assemble([{file}],pages,layout));
    assert.equal(out.getPageCount(),count);
    const page = out.getPage(0);
    assert.deepEqual([Math.round(page.getWidth()),Math.round(page.getHeight())],[w,h]);
    assert(page.node.Contents());
  }
});

test("preview releases page resources on bad geometry, render failure and stalled cancellation", async () => {
  const {drawPage} = await import("../public/studio/engine.mjs");
  let cleanups = 0, cancels = 0;
  const page = {
    rotate:0,
    cleanup() { cleanups++; },
    getViewport:()=>({width:NaN,height:100}),
    render:()=>{ throw new Error("render failed"); },
  };
  const controller = new AbortController();
  const paint = ()=>drawPage([{pdf:{getPage:async()=>page}}],{source:0,index:0,angle:0},{},420,controller.signal);
  await assert.rejects(paint(),/page/);
  assert.equal(cleanups,1);
  page.getViewport = ()=>({width:100,height:100});
  await assert.rejects(paint(),/render failed/);
  assert.equal(cleanups,2);
  page.render = ()=>({promise:new Promise(()=>{}),cancel(){ cancels++; }});
  const painting = paint();
  await new Promise(resolve=>setImmediate(resolve));
  controller.abort();
  await assert.rejects(painting,{name:"AbortError"});
  assert.equal(cancels,1);
  assert.equal(cleanups,3);
});
