"use strict";
const assert = require("node:assert/strict");
const {chromium} = require("playwright");
const {execFileSync} = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const {once} = require("node:events");
const {start} = require("../server");

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "share-check-"));
  const server = start(0, root);
  await once(server, "listening");
  const addr = server.address();
  assert(addr && typeof addr !== "string");
  const browser = await chromium.launch();
  try {
    const input = path.join(root, "private.pdf");
    execFileSync("python3", ["-c", `
import sys, pymupdf as pdf
with pdf.open() as doc:
    p = doc.new_page(width=480, height=240)
    layer = doc.add_ocg("Separate review", on=False)
    p.insert_text((10, 46), "Hidden layer", fontsize=16, oc=layer)
    p.insert_text((80, 70), "sample")
    p.insert_text((80, 80), "private-layer", render_mode=3)
    p.draw_rect(pdf.Rect(120, 96, 360, 144), fill=(1,0,0))
    p.insert_link({"kind":pdf.LINK_URI, "from":pdf.Rect(0,0,50,50), "uri":"https://example.org/"})
    doc.new_page()
    doc.embfile_add("private.txt", b"private-file")
    doc.set_metadata({"author":"private-author"})
    doc.save(sys.argv[1])
`, input]);
    for (const width of [390,1280]) {
      const page = await browser.newPage({viewport:{width,height:850}});
      const errors = [];
      page.on("pageerror", e => errors.push(e.message));
      page.on("request", r => { if (r.method() === "POST") errors.push("unexpected upload"); });
      await page.goto(process.env.STUDIO_URL || "http://127.0.0.1:"+addr.port+"/apps/pdf");
      await page.waitForSelector(".sheet canvas[data-painted]");
      assert.equal(await page.locator("#ps-share").count(), 1);
      await page.setInputFiles("#ps-files", input);
      await page.waitForFunction(()=>globalThis.document.querySelectorAll("#ps-grid .sheet").length===2);
      await page.click("#ps-grid .sheet:first-child button");
      await page.click("#ps-turn");
      await page.selectOption("#ps-scope", "selection");
      page.once("dialog", d=>d.dismiss());
      await page.click("#ps-share");
      assert.equal(await page.locator("#ps-share").isEnabled(), true);
      page.on("dialog", d=>d.accept());
      await page.evaluate(()=>{
        globalThis.document.getElementById("ps-share").click();
        globalThis.document.getElementById("ps-cancel").click();
      });
      await page.waitForSelector("#ps-share:enabled");
      const [download] = await Promise.all([page.waitForEvent("download"), page.click("#ps-share")]);
      assert.equal(download.suggestedFilename(), "share.pdf");
      execFileSync("python3", ["-c", `
import sys, pymupdf as pdf
with pdf.open(sys.argv[1], filetype="pdf") as doc:
    assert len(doc)==1 and doc.embfile_count()==0 and not doc.metadata["author"]
    p=doc[0]
    assert not p.get_text() and not p.get_links() and not p.first_annot
    assert len(p.get_images())==1 and p.rect==pdf.Rect(0,0,240,480), p.rect
    hidden=p.get_pixmap(clip=pdf.Rect(184,5,218,115))
    assert min(hidden.samples)>238, "hidden content became visible"
    r,g,b=p.get_pixmap().pixel(120,240)
    assert r>220 and g<30 and b<30
`, await download.path()]);
      await page.click("#ps-export");
      await page.getByText(/optional layers|可切換圖層/).waitFor({timeout:5000});
      await page.selectOption("#ps-layout", "a4-4");
      const [sheet] = await Promise.all([page.waitForEvent("download"), page.click("#ps-share")]);
      execFileSync("python3", ["-c", `
import sys, pymupdf as pdf
with pdf.open(sys.argv[1], filetype="pdf") as doc:
    p=doc[0]
    assert len(doc)==1 and len(p.get_images())==1
    r,g,b=p.get_pixmap().pixel(149,210)
    assert r>220 and g<30 and b<30
`, await sheet.path()]);
      assert.deepEqual(errors, []);
      await page.close();
      console.log("Local image-only copy, selection, rotation, cancellation and reopened pixels verified at",width);
    }
    if (!process.env.STUDIO_URL) {
      const page = await browser.newPage({viewport:{width:390,height:850}});
      await page.goto("http://127.0.0.1:"+addr.port+"/apps/doctools#pdf-hidden-scan");
      await page.waitForSelector("#drop");
      await page.setInputFiles("#picker", input);
      await page.waitForSelector(".dt-file");
      await page.check("#opt-thumbnails");
      await page.check("#opt-shareCopy");
      assert.equal(await page.locator("#opt-thumbnails,#opt-removeImages").count(),0);
      await page.fill("#opt-dpi","120");
      await page.click("#run");
      const [download] = await Promise.all([
        page.waitForEvent("download"),
        page.click('a[download][href$="/share.pdf"]',{timeout:15000}),
      ]);
      execFileSync("python3",["-c",`
import sys, pymupdf as pdf
with pdf.open(sys.argv[1], filetype="pdf") as doc:
    assert len(doc)==2 and not doc.embfile_count() and not doc.metadata["author"]
    p=doc[0]
    assert not p.get_links() and not p.get_text()
    assert min(p.get_pixmap(clip=pdf.Rect(5,22,115,56)).samples)>238
`,await download.path()]);
      assert.doesNotMatch(await page.locator("#jobs").innerText(),/private-author|private\.txt|private-layer/);
      console.log("Installed share copy verified with an embedded file and an invisible layer");
      const cropped = path.join(root,"margins.pdf");
      execFileSync("python3",["-c",`
import sys, pymupdf as pdf
with pdf.open() as doc:
    p=doc.new_page(width=400,height=300)
    p.insert_text((20,50),"PRIVATE-MARGIN")
    p.set_cropbox((0,100,400,300))
    image=pdf.Pixmap(pdf.csRGB,pdf.IRect(0,0,200,100),False)
    image.clear_with(240)
    image.set_rect(pdf.IRect(140,10,165,80),(0,0,255))
    p.insert_image((300,0,500,100),pixmap=image)
    doc.save(sys.argv[1])
`,cropped]);
      await page.goto("http://127.0.0.1:"+addr.port+"/apps/doctools#pdf-hidden-scan");
      await page.reload();
      await page.waitForSelector("#drop");
      await page.setInputFiles("#picker",cropped);
      await page.waitForSelector(".dt-file");
      await page.uncheck("#opt-shareCopy");
      await page.click("#run");
      const reports = page.locator("#jobs .dt-report[open]");
      await reports.getByText("Outside the crop box",{exact:true}).first().waitFor({timeout:15000});
      await reports.getByText("Clipped images",{exact:true}).first().waitFor({timeout:5000});
      assert.doesNotMatch(await reports.first().innerText(), /PRIVATE-MARGIN/);
      assert.equal(await page.evaluate(()=>globalThis.document.documentElement.scrollWidth<=globalThis.innerWidth),true);
      console.log("Crop and clip counts verified without storing hidden text");
      await page.close();
    }
  } finally {
    await browser.close();
    server.close();
    fs.rmSync(root,{recursive:true,force:true});
  }
}
run().catch(e=>{console.error(e);process.exitCode=1;});
