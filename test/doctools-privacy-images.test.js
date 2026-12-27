"use strict";
const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"),path=require("node:path"),os=require("node:os");
const {runWorker}=require("../lib/doctools/python");
const work=fs.mkdtempSync(path.join(os.tmpdir(),"audit-images-"));
test.after(()=>fs.rmSync(work,{recursive:true,force:true}));
const probe=(op,file)=>runWorker("pdf_probe.py",{op,path:file.path},{pyDir:path.join(__dirname,"fixtures/py")});
const input={path:path.join(work,"source.pdf"),name:"source.pdf",kind:"pdf"};
const call=(script,op,options={},inputs=[input])=>runWorker(script+".py",{op,inputs,options,outDir:fs.mkdtempSync(path.join(work,"case"))});
test.before(()=>probe("hidden_picture",input));
test("off-sheet pictures are flagged on export and removed only on request",async()=>{
 const scan=await call("pdf_security","hidden-scan");
 assert(!scan.files?.length);
 assert.match(JSON.stringify(scan.report),/Outside page/);
 const extracted=await call("pdf_extract","images",{minSide:0});
 assert(extracted.files.some(f=>f.name.includes("_hidden.")));
 const clean=await call("pdf_security","hidden-scan",{removeImages:true});
 assert.equal(clean.files.length,1);
 const again=await call("pdf_security","hidden-scan",{},clean.files);
 assert.doesNotMatch(JSON.stringify(again.report),/Outside page/);
 assert.match((await probe("dump",clean.files[0])).pages[0].text,/Visible/);
});
test("watermark warns about hidden images and can bake a whole document into one image per page",async()=>{
 const normal=await call("pdf_layout","watermark",{text:"COPY"});
 assert.match(JSON.stringify(normal.report),/hidden image/i);
 const flat=await call("pdf_layout","watermark",{text:"COPY",flatten:true,dpi:120});
 assert.equal((await probe("dump",flat.files[0])).pages[0].text.trim(),"");
 assert.equal((await call("pdf_extract","images",{minSide:0},flat.files)).files.length,1);
 assert.match((await probe("dump",input)).pages[0].text,/Visible/);
});
test("a visible image with a nonzero generation survives cleanup",async()=>{
 const stream="q 80 0 0 80 10 10 cm /Logo Do Q";
 let pdf="%PDF-1.4\n";
 const offsets=[];
 for(const [i,content] of [
  "<< /Type /Catalog /Pages 2 0 R >>",
  "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << /XObject << /Logo 5 1 R >> >> /Contents 4 0 R >>",
  "<< /Length "+stream.length+" >>\nstream\n"+stream+"\nendstream",
  "<< /Type /XObject /Subtype /Image /Width 20 /Height 20 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Length 1200 >>\nstream\n"+"R00".repeat(400)+"\nendstream"
 ].entries()){
  const gen=i===4?1:0;
  offsets.push(String(pdf.length).padStart(10,"0")+" 0000"+gen+" n \n");
  pdf+=(i+1)+" "+gen+" obj\n"+content+"\nendobj\n";
 }
 const xref=pdf.length;
 pdf+="xref\n0 6\n0000000000 65535 f \n"+offsets.join("")+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+xref+"\n%%EOF\n";
 const source={...input,path:path.join(work,"incremental.pdf")};
 fs.writeFileSync(source.path,pdf);
 const scan=await call("pdf_security","hidden-scan",{removeImages:true},[source]);
 assert.doesNotMatch(JSON.stringify(scan.report),/Unreferenced|Unused resource/);
 assert.equal((await call("pdf_extract","images",{minSide:0},scan.files)).files.length,1);
});
test("a share copy has one image per page and never reports private attachment or review details",async()=>{
 const source={...input,path:path.join(work,"with-notes.pdf")};
 await probe("make_content",source);
 const bytes=fs.readFileSync(source.path);
 const result=await call("pdf_security","hidden-scan",{shareCopy:true},[source]);
 assert.doesNotMatch(JSON.stringify(result.report),/notes\.txt|data\.csv|Reviewer A|Hello world/);
 const copy=result.files[0];
 const {pages}=await probe("dump",copy);
 assert.equal(pages.length,2);
 assert.ok(pages.every(p=>!p.text.trim()));
 assert.equal((await call("pdf_extract","images",{minSide:0},[copy])).files.length,2);
 assert.match(JSON.stringify((await call("pdf_security","hidden-scan",{},[copy])).report),/Nothing found/);
 assert.deepEqual(fs.readFileSync(source.path),bytes);
});
test("private reports cannot be enabled alongside a share copy",async()=>{
 for(const options of [{shareCopy:"yes"},{shareCopy:true,thumbnails:true},{shareCopy:true,removeImages:true}]){
   await assert.rejects(call("pdf_security","hidden-scan",options),e=>e.code==="bad_options");
 }
});
