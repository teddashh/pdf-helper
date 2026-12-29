"use strict";
const {test}=require("node:test");
const assert=require("node:assert/strict");
const marks=import("../public/studio/marks.mjs");
const mark={tool:"imprint",angle:90,color:"#bc2417",size:1,points:[.2,.4,.6,.8],
  raster:{width:3,height:2,runs:"AfEB"}};
test("seal layers survive project and worker copies without external references",async()=>{
  const {validateMarks}=await marks;
  assert.deepEqual(validateMarks([mark]),[mark]);
  for(const bad of [{width:99999},{height:-1},{runs:"//8="},{runs:"AQ=="},{runs:"not png"},{runs:""},{runs:"https://example.com"}]){
    assert.throws(()=>validateMarks([{...mark,raster:{...mark.raster,...bad}}]),/project/);
  }
  assert.throws(()=>validateMarks([{...mark,points:[1,0,0,1]}]),/project/);
});
test("packing preserves transparent pixels, dark ink and antialiasing",async()=>{
  const {packAlpha,unpackAlpha}=await import("../public/studio/imprint.mjs");
  const pixels=new Uint8ClampedArray(4*1500);
  for(let i=0;i<1500;i++) pixels[i*4+3]=i<250?0:i<750?255:i%256;
  const raster={width:30,height:50,runs:packAlpha(pixels)};
  const output=new Uint8ClampedArray(pixels.length);
  unpackAlpha(raster,output, [188,36,23]);
  for(let i=0;i<1500;i++)assert(Math.abs(output[i*4+3]-pixels[i*4+3])<=9);
});

test("date marks use local time and reject invalid calendar dates",async()=>{
  const {dateLabel}=await import("../public/studio/maker.mjs");
  assert.equal(dateLabel("datetime","roc","",new Date(2026,11,29,8,5)),"115/12/29 08:05");
  assert.equal(dateLabel("date","gregorian","2024-02-29"),"2024-02-29");
  assert.throws(()=>dateLabel("date","roc","1911-12-31"),/1912/);
  assert.throws(()=>dateLabel("date","gregorian","2025-02-29"),/Invalid/);
});
