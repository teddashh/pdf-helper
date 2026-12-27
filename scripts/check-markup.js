"use strict";
const assert=require("node:assert/strict");
const {chromium}=require("playwright");
const {execFileSync}=require("node:child_process");
const fs=require("node:fs");
const os=require("node:os");
const path=require("node:path");
const {once}=require("node:events");
const {start}=require("../server");

async function run(){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"markup-check-"));
  const server=start(0,root);
  await once(server,"listening");
  const addr=server.address();
  assert(addr&&typeof addr!=="string");
  const browser=await chromium.launch();
  try{
    for(const width of [390,1280]){
      const page=await browser.newPage({locale:width===390?"zh-TW":"en-US",viewport:{width,height:850}});
      const errors=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.on("dialog",d=>d.accept());
      await page.goto(process.env.STUDIO_URL||"http://127.0.0.1:"+addr.port+"/apps/pdf");
      await page.waitForSelector(".sheet canvas[data-painted]");
      await page.keyboard.press("Control+k");
      await page.fill("#ps-menu input","2");
      await page.press("#ps-menu input","Enter");
      assert(await page.locator("#ps-grid .sheet").nth(1).locator("button").getAttribute("aria-pressed")==="true");
      await page.click("#ps-grid .sheet:first-child button");
      await page.click("#ps-copy");
      await page.click("#ps-ink");
      const canvas=await page.waitForSelector("#ink-draw[data-ready]");
      assert(await page.locator("#ink-dialog").evaluate(d=>d.scrollWidth<=d.clientWidth));
      const box=await canvas.boundingBox();
      const point=(x,y)=>page.mouse.move(box.x+box.width*x,box.y+box.height*y,{steps:5});
      await point(.1,.1);await page.mouse.down();await point(.7,.7);await page.mouse.up();
      await page.click("#ink-back");
      await page.click("#ink-next");
      await page.click('#ink-tools [value="move"]');
      await point(.3,.3);await page.mouse.down();await point(.4,.3);await page.mouse.up();
      await page.click('#ink-tools [value="text"]');
      await page.fill("#ink-text","Approved 核准");
      await canvas.click({position:{x:50,y:125}});
      assert.equal(await page.locator("#ink-layer option").count(),2);
      await page.click("#ink-apply");
      await page.click("#ps-turn");
      const download=async id=>{
        const pending=page.waitForEvent("download");
        await page.click(id);
        return (await pending).path();
      };
      const file=await download("#ps-save");
      await page.click("#ps-undo");
      await page.setInputFiles("#ps-project",{name:"edit.pdfstudio",mimeType:"application/octet-stream",buffer:fs.readFileSync(file)});
      await page.waitForSelector("#ps-ink:enabled");
      await page.click("#ps-ink");
      await page.waitForSelector("#ink-draw[data-ready]");
      assert.equal(await page.locator("#ink-layer option").count(),2);
      await page.click("#ink-cancel");
      const output=await download("#ps-export");
      execFileSync("python3",["-c",`
import sys, pymupdf as pdf
with pdf.open(sys.argv[1],filetype='pdf') as doc:
    a,b=doc[0],doc[1]
    assert a.rotation==0 and b.rotation==90
    assert a.get_text()==b.get_text()
    assert len(b.get_image_info())==1+len(a.get_image_info())
    p=b.get_pixmap()
    x,y=round(.6*p.width),round(.5*p.height)
    assert any(max(abs(i-j) for i,j in zip(p.pixel(x+u,y+v),(39,68,175)))<10
               for u in range(-6,7) for v in range(-6,7)), (x,y,p.pixel(x,y))
`,output]);
      assert.deepEqual(errors,[]);
      await page.close();
      console.log("Verified layer movement, project recovery, rotation, independent copies and exported pixels at",width);
    }
  }finally{
    await browser.close();server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
