"use strict";
const assert = require("node:assert/strict");
const test = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {resolvePython} = require("../lib/doctools/python.js");
const load = ()=>import("../public/studio/separators.mjs");

test("Patch T detection handles all four edges with skew, rejecting other strips", async()=>{
  const {hasPatch} = await load();
  function pixels(bars,edge) {
    const width=820,height=1150;
    const data=new Uint8ClampedArray(width*height*4).fill(252);
    for (let offset=220;offset<512;offset++) {
      let pos=64+Math.round(offset*0.033);
      for (const thickness of bars) {
        for(let i=0;i<thickness;i++){
          const x=[offset,width-pos-1,offset,pos][edge];
          const y=[pos,offset,height-pos-1,offset][edge];
          data.fill(28,4*(x+y*width),4*(x+y*width)+3);
          pos++;
        }
        pos+=8;
      }
    }
    return {width,height,data};
  }
  for(const edge of [0,1,2,3]){
    assert.equal(hasPatch(pixels([8,20,8,20],edge)),true);
    assert.equal(hasPatch(pixels([20,8,20,8],edge)),false);
    assert.equal(hasPatch(pixels([20,8,8,20],edge)),false);
    assert.equal(hasPatch(pixels([8,8,8,8],edge)),false);
  }
});

test("a printed marker rasterizes as a Patch T and no sample page is a false separator",async()=>{
  const {hasPatch,separatorSheet}=await load();
  function render(bytes,index) {
    const script=`
import pymupdf,sys
with pymupdf.open(stream=sys.stdin.buffer.read(),filetype='pdf') as doc:
    white=doc[int(sys.argv[1])].get_pixmap(matrix=pymupdf.Matrix(1.5,1.5))
    sys.stdout.buffer.write(white.width.to_bytes(4,'little')+white.height.to_bytes(4,'little')+pymupdf.Pixmap(white,True).samples)
`;
    const image=execFileSync(resolvePython(),["-c",script,String(index)],{input:bytes,maxBuffer:32*1024*1024});
    return hasPatch({width:image.readUInt32LE(),height:image.readUInt32LE(4),data:image.subarray(8)});
  }
  const marker=await separatorSheet();
  assert.equal(render(Buffer.from(await marker.arrayBuffer()),0),true);
  const sample=fs.readFileSync(path.join(__dirname,"../public/studio/sample.pdf"));
  for(let i=0;i<6;i++)assert.equal(render(sample,i),false);
});
