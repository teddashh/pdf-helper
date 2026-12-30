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
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"studio-maker-"));
  const server=start(0,root);
  await once(server,"listening");
  const addr=server.address();
  assert(addr&&typeof addr!=="string");
  const url=process.env.STUDIO_URL||"http://127.0.0.1:"+addr.port+"/apps/pdf";
  const browser=await chromium.launch();
  try{
    for(const width of [320,1280]){
      const page=await browser.newPage({viewport:{width,height:850},hasTouch:width===320});
      const errors=[],fonts=[];
      page.on("pageerror",e=>errors.push(e.message));
      page.on("dialog",d=>d.accept());
      page.on("request",r=>{
        if(r.url().startsWith("blob:")||r.url().startsWith("data:")) return;
        if(r.method()!=="GET"||new URL(r.url()).origin!==new URL(url).origin) errors.push(r.method()+" "+r.url());
        if(r.url().endsWith(".ttf")) fonts.push(r.url());
      });
      const download=async id=>{
        const pending=page.waitForEvent("download");
        await page.click(id);
        return (await pending).path();
      };
      await page.goto(url);
      await page.waitForSelector(".sheet canvas[data-painted]");
      if(width===320) await page.click("#lang");
      await page.click("#ps-seal");
      await page.waitForSelector("#mk-font");
      assert.equal(await page.inputValue("#mk-font"),"shuowen");
      assert.equal(fonts.length,0);
      // Pause after the first character, then edit again while the font is in flight.
      /** @type {() => void} */
      let resume;
      const gate=new Promise(resolve=>{resume=()=>resolve(true);});
      await page.route("**/studio/fonts/*.ttf",async route=>{await gate;await route.continue();});
      const fetched=page.waitForRequest("**/studio/fonts/*.ttf");
      await page.fill("#mk-text","春");
      await fetched;
      await page.fill("#mk-text","🛸");
      await page.waitForTimeout(320);
      resume();
      await page.waitForFunction(()=>globalThis.document.querySelector("#mk-status").textContent.includes("U+1F6F8"));
      assert(await page.isDisabled("#mk-place"));
      await page.fill("#mk-text","陳小明印");
      await page.selectOption("#mk-shape","round");
      await page.selectOption("#mk-date","datetime");
      await page.fill("#mk-at","2026-12-29T18:32");
      await page.selectOption("#mk-format","roc");
      await page.waitForSelector("#mk-save:enabled");
      assert.equal(fonts.length,1);
      assert.match(await page.textContent("#mk-coverage"),/7 (of|\/) 10/);
      assert.match(await page.textContent("#mk-font option[value=jingfeng]"),/陳/);
      assert.doesNotMatch(await page.textContent("#mk-font option[value=shuowen]"),/陳/);
      assert(await page.locator("#maker").evaluate(el=>el.scrollWidth<=el.clientWidth));
      const image=await download("#mk-save");
      execFileSync("python3",["-c",`
import sys
from PIL import Image
im=Image.open(sys.argv[1])
assert im.mode=='RGBA' and im.width>=1152 and im.height>1152
assert im.getpixel((0,0))[3]==0 and im.crop((0,1152,im.width,im.height)).getbbox()
`,image]);
      await page.setInputFiles("#mk-file",{name:"bad.pdf",mimeType:"application/pdf",buffer:Buffer.from("bad")});
      await page.waitForSelector("#mk-open:enabled");
      assert(await page.isEnabled("#mk-save"));
      assert.equal(await page.inputValue("#mk-text"),"陳小明印");
      await page.setInputFiles("#mk-file","public/studio/sample.pdf");
      await page.waitForSelector("#mk-open",{state:"hidden"});
      assert.equal(await page.getAttribute("#mk-page","max"),"6");
      await page.fill("#mk-page","7");
      await page.click("#mk-place");
      assert(await page.isVisible("#maker"));
      await page.fill("#mk-page","1");
      await page.click("#mk-place");
      await page.waitForSelector("#ink-draw[data-ready]");
      await page.fill("#ink-width","30");
      const area=await page.locator("#ink-draw").boundingBox();
      await page.mouse.move(area.x+area.width*.5,area.y+area.height*.5);
      await page.mouse.down();
      await page.mouse.move(area.x+area.width*.27,area.y+area.height*.3);
      await page.mouse.up();
      await page.click("#ink-apply");
      await page.click("#ps-turn");
      const buffer=fs.readFileSync(await download("#ps-save"));
      const mark=JSON.parse(buffer.subarray(4,buffer.readUInt32BE()+4).toString()).pages[0].marks[0];
      assert(Math.abs(mark.points[0]-.12)<.015);
      assert(!buffer.includes(Buffer.from("陳小明印")));
      await page.setInputFiles("#ps-project",{name:"seal.pdfstudio",mimeType:"application/octet-stream",buffer});
      await page.waitForSelector("#ps-ink:enabled");
      const pdf=await download("#ps-export");
      execFileSync("python3",["-c",`
import pymupdf as fitz,sys
with fitz.open(sys.argv[1],filetype='pdf') as doc:
    page=doc[0]
    assert page.rotation==90 and len(doc)==6
    assert len(page.get_image_info())>len(doc[1].get_image_info())
    p=page.get_pixmap()
    assert any(abs(r-188)<12 and abs(g-36)<12 and abs(b-23)<12
               for x in range(int(.53*p.width),int(.87*p.width),2)
               for y in range(int(.12*p.height),int(.42*p.height),2)
               for r,g,b in [p.pixel(x,y)])
`,pdf]);
      await page.click("#ps-seal");
      await page.click('#maker button[value="type"]');
      await page.fill("#mk-text","陳小明");
      await page.waitForSelector("#mk-save:enabled");
      await page.click('#maker button[value="draw"]');
      const pad=await page.locator("signature-pad canvas").boundingBox();
      await page.mouse.move(pad.x+20,pad.y+20);
      await page.mouse.down();
      await page.mouse.move(pad.x+160,pad.y+55);
      await page.mouse.up();
      await page.waitForSelector("#mk-save:enabled");
      await page.click("signature-pad button:last-child");
      assert(await page.isDisabled("#mk-save"));
      await page.click("#mk-close");
      assert.deepEqual(errors,[]);
      console.log("Verified fonts, seal, date, drag, scale, rotation, project, PDF pixels, type and pen at",width);
      await page.close();
    }
  }finally{
    await browser.close();server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
