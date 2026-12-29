"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {execFileSync} = require("node:child_process");
const {runWorker, resolvePython} = require("../lib/doctools/python");

const root = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-clips-"));
test.after(() => fs.rmSync(root,{recursive:true,force:true}));

// Every document contains the same image resource. Only its placement changes.
function fixture(mode) {
  const filename = path.join(root, mode+".pdf");
  execFileSync(resolvePython(), ["-c", `
import pymupdf as pdf, sys
mode, output = sys.argv[1:]
with pdf.open() as doc:
    pic = pdf.Pixmap(pdf.csRGB, pdf.IRect(0,0,200,100), False)
    pic.clear_with(240)
    pic.set_rect(pdf.IRect(10,30,60,70),(255,0,0))
    if mode != "margin":
        pic.set_rect(pdf.IRect(130,30,160,70),(0,20,250))
    def paint(clip, xref=0):
        page = doc.new_page(width=100 if mode=="paper" else 200,height=100)
        xref = page.insert_image(pdf.Rect(0,0,200,100),pixmap=pic,xref=xref)
        stream = page.get_contents()[0]
        doc.update_stream(stream,b"q "+clip+b" "+doc.xref_stream(stream)+b" Q")
        return xref
    left = b"0 0 100 100 re W n"
    if mode=="paper":
        paint(b"")
    elif mode=="hole":
        paint(b"0 0 200 100 re 105 10 82 80 re W* n")
    elif mode=="complex":
        paint(b"0 0 m "+b"1 1 l "*6000+b"W n")
    elif mode=="form":
        with pdf.open() as src:
            src.new_page(width=200,height=100).insert_image(pdf.Rect(0,0,200,100),pixmap=pic)
            doc.new_page(width=100,height=100).show_pdf_page(pdf.Rect(0,0,100,100),src,0,clip=pdf.Rect(0,0,100,100))
    else:
        ref=paint(left)
        doc[0].set_rotation(90)
        if mode=="complement":
            paint(b"100 0 100 100 re W n",ref)
        if mode=="reuse":
            paint(b"",ref)
    doc.save(output)
`,mode,filename]);
  return {path:filename,name:mode+".pdf",kind:"pdf"};
}

const scan = (file,options={}) => runWorker("pdf_security.py",{
  op:"hidden-scan",inputs:[file],options,outDir:fs.mkdtempSync(path.join(root,"out-"))
});
const headings = result => result.report.sections.map(s=>s.title.en);

test("inspect path, even-odd, paper and Form XObject clipping without saving exposed pixels",async()=>{
  for (const mode of ["path","hole","paper","form"]) {
    const file=fixture(mode);
    const before=fs.readFileSync(file.path);
    const result=await scan(file);
    assert.ok(headings(result).includes("Clipped images"),mode);
    assert.doesNotMatch(JSON.stringify(result.report),/data:image|Nothing found/);
    assert.deepEqual(fs.readFileSync(file.path),before);
  }
});

test("do not flag uniform margins or images fully shown across placements",async()=>{
  for (const mode of ["margin","complement","reuse"]) {
    assert.ok(!headings(await scan(fixture(mode))).includes("Clipped images"),mode);
  }
});

test("keep partial images distinct from hidden ones and clear their concealed data in a share copy",async()=>{
  const file=fixture("path");
  const result=await scan(file,{removeImages:true});
  assert.ok(headings(await scan(result.files[0])).includes("Clipped images"));
  const share=await scan(file,{shareCopy:true});
  assert.ok(headings(await scan(share.files[0])).includes("Nothing found"));
  execFileSync(resolvePython(),["-c",`
import pymupdf as pdf,sys
with pdf.open(sys.argv[1]) as doc:
    p=doc[0]
    assert p.rect==pdf.Rect(0,0,100,200) and len(p.get_images())==1
    r,g,b=p.get_pixmap().pixel(50,30)
    assert r>220 and g<30 and b<30
    assert p.get_images()[0][2:4]==(200,400)
`,share.files[0].path]);
});

test("oversized clipping paths cause an explicit incomplete review",async()=>{
  const result=await scan(fixture("complex"));
  assert.ok(headings(result).includes("Incomplete inspection"));
  assert.ok(!headings(result).includes("Nothing found"));
});

test("visible images survive removal on rotated pages with offset crop boxes",async()=>{
  const file={name:"rotated.pdf",path:path.join(root,"rotated.pdf"),kind:"pdf"};
  execFileSync(resolvePython(),["-c",`
import pymupdf as pdf,sys
with pdf.open() as doc:
    for angle in (0,90,180,270):
        p = doc.new_page(width=600,height=500)
        p.set_mediabox((25,35,625,535))
        image = pdf.Pixmap(pdf.csRGB,pdf.IRect(0,0,90,90),False)
        image.set_rect(image.irect,(angle//2,10,20))
        p.insert_image((340,270,430,360),pixmap=image)
        p.set_cropbox((300,250,470,450))
        p.set_rotation(angle)
    doc.save(sys.argv[1])
`,file.path]);
  const result=await scan(file);
  assert.doesNotMatch(JSON.stringify(result.report),/Outside page/);
  const clean=await scan(file,{removeImages:true});
  execFileSync(resolvePython(),["-c",`
import pymupdf as pdf,sys
with pdf.open(sys.argv[1]) as doc:
    for p in doc:
        assert p.get_pixmap().pixel(int(p.rect.width/2), int(p.rect.height/2))[1]==10
`,clean.files[0].path]);
});

test("the installed scan lists cropped characters and paths without copying their text into job history",async()=>{
  const file={name:"margins.pdf",path:path.join(root,"margins.pdf"),kind:"pdf"};
  execFileSync(resolvePython(),["-c",`
import pymupdf as pdf,sys
with pdf.open() as doc:
    page=doc.new_page(width=400,height=300)
    page.insert_text((25,48),"CONFIDENTIAL")
    page.draw_line((15,60),(300,60))
    page.insert_text((40,160),"Visible")
    page.set_cropbox((0,100,400,300))
    doc.save(sys.argv[1])
`,file.path]);
  const inspected=await scan(file);
  const table=inspected.report.sections.find(s=>s.type==="table" && s.title.en==="Outside the crop box");
  assert.deepEqual(table?.rows,[["1","12","0","1"]]);
  assert.doesNotMatch(JSON.stringify(inspected.report),/CONFIDENTIAL/);
  const share=await scan(file,{shareCopy:true});
  assert.deepEqual(headings(await scan(share.files[0])),["Summary","Nothing found"]);
});
