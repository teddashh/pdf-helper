"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {execFileSync} = require("node:child_process");
const {runWorker,resolvePython} = require("../lib/doctools/python");
const registry = require("../lib/doctools/registry");

const work=fs.mkdtempSync(path.join(os.tmpdir(),"repair-"));
const python=(code,...args)=>execFileSync(resolvePython(),["-B","-c",code,...args],{encoding:"utf8"});
const original=path.join(work,"mixed.pdf");
const photo=path.join(work,"phone.png");
test.before(()=>{
  python(`
import cv2 as cv, numpy as np, pymupdf as pdf, sys
img=np.full((800,600,3),246,dtype=np.uint8)
for y in range(170,690,52):
    cv.line(img,(80,y),(520,y),(25,25,25),3)
    cv.putText(img,'Reference 0012',(83,y-14),cv.FONT_HERSHEY_SIMPLEX,0.7,(40,40,40),1)
img=((np.arange(600)/600*0.25+0.75)[None,:,None]*img).astype(np.uint8)
tilted=cv.warpAffine(img,cv.getRotationMatrix2D((300,400),-6,1),(600,800),borderMode=cv.BORDER_REPLICATE)
src=np.float32([[0,0],[599,0],[599,799],[0,799]])
dst=np.float32([[139,98],[570,120],[649,889],[70,875]])
photo=cv.warpPerspective(img,cv.getPerspectiveTransform(src,dst),(720,960),borderValue=(25,25,25))
cv.imwrite(sys.argv[2],photo)
with pdf.open() as doc:
    for scan in (tilted,photo):
        doc.new_page(width=360,height=480).insert_image(pdf.Rect(0,0,360,480),stream=cv.imencode('.png',scan)[1].tobytes())
    doc.new_page().insert_text((50,80),'Original searchable page')
    doc[2].insert_link({'kind':pdf.LINK_GOTO,'from':pdf.Rect(40,40,140,80),'page':0,'to':pdf.Point(0,0)})
    doc.set_toc([[1,'Scanned',1],[1,'Text',3]])
    doc.save(sys.argv[1])
`,original,photo);
});
test.after(()=>fs.rmSync(work,{recursive:true,force:true}));
function repair(options,source=original) {
  const outDir=fs.mkdtempSync(path.join(work,"output-"));
  return runWorker("pdf_repair.py",{op:"repair",inputs:[{path:source,name:path.basename(source)}],outDir,options});
}

test("the registry links photo and PDF repair to a single PDF worker",()=>{
  const tool=registry.get("scan-repair");
  assert.ok(tool?.ready);
  assert.equal(tool.multiple,undefined);
  assert.ok(tool.accepts.includes("jpg") && tool.accepts.includes("pdf"));
  assert.deepEqual(registry.call(tool,{}),{script:"pdf_repair.py",op:"repair"});
});

test("deskew preserves page order, unselected pixels and native text, navigation and links",async()=>{
  const {files,report}=await repair({pages:"1,3",proof:true});
  assert.equal(files.length,2);
  assert.equal(files[0].name,"repaired.pdf");
  const rows=report.sections.find(s=>s.type==="table").rows;
  assert.match(rows[1][1].en,/Preserved/);
  assert.ok(Math.abs(Number.parseFloat(rows[0][2])-6)<0.5,JSON.stringify(rows));
  python(`
import cv2 as cv, numpy as np, pymupdf as pdf, sys
with pdf.open(sys.argv[1]) as before, pdf.open(sys.argv[2]) as after, pdf.open(sys.argv[3]) as proof:
    assert len(after)==3 and len(proof)==1
    assert before[1].get_pixmap().samples==after[1].get_pixmap().samples
    assert before.get_toc()==after.get_toc()
    assert after[2].get_links()[0]['page']==0 and 'searchable' in after[2].get_text()
    assert len(after[0].get_images())==1 and 'Before' in proof[0].get_text()
    pix=after[0].get_pixmap(matrix=pdf.Matrix(2,2),colorspace=pdf.csGRAY)
    img=np.frombuffer(pix.samples,dtype=np.uint8).reshape(pix.height,pix.width)
    assert abs(float(img[100:130,170:210].mean())-float(img[100:130,490:530].mean())) < 12
    lines=cv.HoughLinesP(cv.Canny(img,60,180),1,np.pi/720,60,minLineLength=200,maxLineGap=10)
    assert len(lines)>6 and all(abs(y2-y1) < 6 for x1,y1,x2,y2 in lines.reshape(-1,4))
`,original,files[0].path,files[1].path);
});

test("photo perspective detection removes a trapezoidal surround; manual corners allow correction",async()=>{
  for(const perspective of ["auto","manual"]) {
    const {files,report}=await repair({perspective,corners:"19.3,10.2 79.2,12.5 90.1,92.6 9.7,91.2",deskew:false,whiten:false},photo);
    assert.equal(files.length,1);
    assert.match(report.sections.find(s=>s.type==="table").rows[0][1].en,/Perspective/);
    python(`
import pymupdf as pdf, numpy as np, sys
with pdf.open(sys.argv[1]) as out:
    p=out[0].get_pixmap(colorspace=pdf.csGRAY)
    img=np.frombuffer(p.samples,dtype=np.uint8).reshape(p.height,p.width)
    middle=img[p.height//5:p.height*4//5]
    assert (middle < 110).mean() < 0.16 and (middle < 110).mean() > 0.02
    assert img[5:20].mean() > 150
`,files[0].path);
  }
});

test("a rotated image can be trimmed and proof naming cannot overwrite the result",async()=>{
  const rotated=path.join(work,"rotated.pdf");
  python(`
import pymupdf as pdf,sys
with pdf.open(sys.argv[1]) as doc:
    doc[0].set_rotation(90)
    doc.save(sys.argv[2])
`,original,rotated);
  const {files}=await repair({pages:"1",trimEdges:true,proof:true,outputName:"comparison.pdf"},rotated);
  assert.equal(new Set(files.map(f=>f.name)).size,2);
  python(`
import pymupdf as pdf,sys
with pdf.open(sys.argv[1]) as doc:
    assert doc[0].rect.width==480 and doc[0].rect.height==360
    assert len(doc[0].get_images())==1
`,files[0].path);
});

test("invalid, crossed and out-of-range corners and page ranges fail before export",async()=>{
  for(const corners of ["", "0,0 99,0", "0,0 99,99 99,0 0,99", "-1,0 99,0 99,99 0,99","0,0 1,0 1,1 0,1"]) {
    await assert.rejects(repair({perspective:"manual",corners},photo),/corner/);
  }
  await assert.rejects(repair({pages:"4"}),/out of range/);
});
