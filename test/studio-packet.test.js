"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const packet = () => import("../public/studio/packet-plan.mjs");

test("boundaries keep every sheet once, even with adjacent exclusions, reordered pages and duplicate titles", async () => {
  const {partition, namesFor} = await packet();
  const cuts = new Map([[0,"Receipt"],[2,"Receipt"],[3,"Receipt"],[5,"Report"]]);
  const groups = partition(8,cuts,new Set([2]));
  assert.deepEqual(groups.map(g=>g.indices),[[0,1],[3,4],[5,6,7]]);
  assert.deepEqual(namesFor(groups,new Map(),true),["01-Receipt.pdf","02-Receipt.pdf","03-Report.pdf"]);
  assert.deepEqual(namesFor(groups,new Map(),false),["01-document.pdf","02-document.pdf","03-document.pdf"]);
  assert.deepEqual(partition(4,new Map([[1,"Early"],[2,"Later"]]),new Set([0,1,3])),
    [{start:2,title:"Later",indices:[2]}]);
  assert.deepEqual(partition(4,new Map(),new Set([0,1,2,3])),[]);
  assert.equal(partition(2,new Map([[0,"Chapter"]]),new Set([0]))[0].title,"Chapter");
});

test("unsafe bookmark text cannot write ZIP paths and renamed collisions are blocked before assembly", async () => {
  const {partition, namesFor} = await packet();
  const groups = partition(2,new Map([[0,"../Receipt\u202e"],[1,"../Receipt"]]),new Set());
  const names = namesFor(groups,new Map(),true);
  assert(names.every(name=>!name.includes("/")&&!name.includes("\u202e")));
  for (const value of ["", "  ", "CON", "../escape", "invoice\\a", "\u202e.pdf", "a".repeat(252)]) {
    assert.throws(()=>namesFor(groups,new Map([[0,value]]),false),/file/);
  }
  assert.throws(()=>namesFor(groups,new Map([[0,"Ａ"],[1,"a"]]),false),/duplicate/);
  assert.deepEqual(namesFor(groups,new Map([[1,"分頁.pdf"]]),false),["01-document.pdf","分頁.pdf"]);
});

test("bookmark levels and custom chapters map onto the current selection and order", async ()=>{
  const {bookmarks} = await packet();
  const pdf = {
    getOutline:async()=>[
      {title:"Scope",dest:"parent",items:[
        {title:"Child",dest:[{num:2}]},{dest:"no-target"},{dest:[0],title:"Intro"}
      ]},
      {title:"End",dest:[2]}
    ],
    getDestination:async name=>name==="parent" ? [1] : null,
    getPageIndex:async ref=>ref.num,
  };
  const pages = [{source:0,index:2},{source:0,index:1,chapter:"Override"},{source:0,index:2}];
  const signal = new AbortController().signal;
  assert.deepEqual([...await bookmarks([{pdf}],pages,1,signal)],[[0,"End"],[1,"Override"],[2,"End"]]);
  assert.deepEqual([...await bookmarks([{pdf}],pages,2,signal)],[[0,"Child"],[2,"Child"]]);
  await assert.rejects(bookmarks([{pdf}],pages,1,AbortSignal.abort()),{name:"AbortError"});
});

test("size rule measures the generated files and pinpoints an oversized single page",async()=>{
  const {sizeCuts} = await packet();
  const sizes = [4,4,5,3,1,1];
  const signal = new AbortController().signal;
  const measure = async indices=>1+indices.reduce((n,i)=>n+sizes[i],0);
  const cuts = await sizeCuts(sizes.length,10,measure,signal);
  const starts = [...cuts.keys()];
  for(const [i,start] of starts.entries()){
    const sum = sizes.slice(start,starts[i+1]).reduce((a,b)=>a+b,1);
    assert(sum<=10);
  }
  assert.deepEqual(starts,[0,2,5]);
  await assert.rejects(sizeCuts(6,5,measure,signal),e=>e.message==="oversize"&&e.index===2);
  await assert.rejects(sizeCuts(6,5,measure,AbortSignal.abort()),{name:"AbortError"});
});

test("packages respect per-archive count and byte budgets, never skipping a file on retry",async()=>{
  const {pack} = await packet();
  const signal = new AbortController().signal;
  const names = Array.from({length:19},(_,i)=>i+".pdf");
  const read = async i=>({size:i===12?60*1024*1024:1});
  const first = await pack(names,0,read,signal);
  const second = await pack(names,12,read,signal);
  const last = await pack(names,13,read,signal);
  assert.equal(first.length,12);
  assert.equal(second.length,1);
  assert.deepEqual([...first,...second,...last].map(f=>f.name),names);
  await assert.rejects(pack(names,0,read,AbortSignal.abort()),{name:"AbortError"});
  await assert.rejects(pack(names,0,async()=>({size:61*1024*1024}),signal),/oversize/);
});

test("marked white pages must not become blank separators or duplicate candidates",async()=>{
  const {inspectPage}=await import("../public/studio/review.mjs");
  const result=await inspectPage([], {marks:[{text:"Signed"}]}, new AbortController().signal,false);
  assert.deepEqual(result,{protected:true});
});
