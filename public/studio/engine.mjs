import {paintMarks, stamp} from "./marks.mjs";
import {navigation, writeOutline} from "./navigation.mjs";
import { sheetPlan, maxPages } from "./plan.mjs";

const asset = path => new URL("vendor/" + path, import.meta.url).href;
export const maxBytes = 60 * 1024 * 1024;

// PDF.js cannot interrupt every read. Detach UI work even if the worker stalls.
export async function abortable(promise, signal) {
  let cancel;
  const stopped = new Promise((_, reject) => {
    cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener("abort",cancel,{once:true});
  });
  try { return await Promise.race([promise,stopped]); }
  finally { signal.removeEventListener("abort",cancel); }
}

export async function openSource(file, signal) {
  if (!file.size || file.size > maxBytes) throw new RangeError("limit");
  signal.throwIfAborted();
  const reader = await abortable(import(asset("pdf.min.mjs")),signal);
  reader.GlobalWorkerOptions.workerSrc = asset("pdf.worker.min.mjs");
  const data = new Uint8Array(await abortable(file.arrayBuffer(),signal));
  signal.throwIfAborted();
  const task = reader.getDocument({
    data, cMapUrl:asset("cmaps/"), standardFontDataUrl:asset("standard_fonts/"),
    iccUrl:asset("iccs/"), wasmUrl:asset("wasm/"), useWasm:false,
    maxImageSize: 32_000_000, stopAtErrors:true, disableWorkerRendering:true,
  });
  const stop = () => void task.destroy().catch(error => console.warn("PDF cleanup failed",error.name));
  signal.addEventListener("abort", stop, {once:true});
  try {
    const pdf = await abortable(task.promise,signal);
    if (!pdf.numPages || pdf.numPages > maxPages) throw new RangeError("limit");
    if ((await abortable(pdf.getFieldObjects(),signal)) || pdf.isPureXfa) throw new Error("form");
    signal.throwIfAborted();
    return {file, pdf};
  } catch (e) {
    if (!signal.aborted) await abortable(task.destroy(),signal);
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function drawPage(sources, item, canvas, edge, signal, print = false) {
  const page = await abortable(sources[item.source].pdf.getPage(item.index + 1), signal);
  let cancel;
  try {
    signal.throwIfAborted();
    const rotation = (page.rotate + item.angle) % 360;
    const box = page.getViewport({scale:1, rotation});
    const longest = Math.max(box.width, box.height);
    if (!Number.isFinite(longest) || longest < 1) throw new Error("page");
    const viewport = page.getViewport({scale:edge / longest, rotation});
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    const paint = page.render({canvas, viewport,...(print ? {annotationMode:0} : {})});
    cancel = () => paint.cancel();
    signal.addEventListener("abort", cancel, {once:true});
    await abortable(paint.promise,signal);
    paintMarks(canvas,item.marks,item.angle);
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    page.cleanup();
  }
}

// Copy all pages of each source together to share embedded fonts and images.
// Install the copies in output order, including repeated source page indices.
export async function assemble(sources, pages, layout = "pages") {
  const lib = await import(asset("pdf-lib.min.mjs"));
  const {PDFDocument, PDFName, PDFNull, degrees} = lib;
  const output = await PDFDocument.create();
  const copies = new Array(pages.length);
  const outline = [];
  const byFile = new Map();
  pages.forEach((item, at) => {
    if (!byFile.has(item.source)) byFile.set(item.source, []);
    byFile.get(item.source).push(at);
  });
  for (const [id, positions] of byFile) {
    const doc = await PDFDocument.load(await sources[id].file.arrayBuffer(), {updateMetadata:false});
    // copyPages drops the catalogue's optional-content configuration.
    if (doc.catalog.has(PDFName.of("OCProperties"))) throw new Error("layers");
    const indices = positions.map(at => pages[at].index);
    const keep = new Set(indices);
    const nav = layout === "pages" ? navigation(doc,indices,lib) : null;
    if (nav) outline.push(...nav.outline(positions));
    // copyPages follows indirect references, even to pages outside the plan.
    // On this disposable source, sever excluded leaves before copying anything.
    for (const [index,page] of doc.getPages().entries()) {
      if (!keep.has(index)) {
        doc.context.assign(page.ref,PDFNull);
        continue;
      }
      page.node.delete(PDFName.of("AA"));
      if (layout !== "pages") {
        page.node.delete(PDFName.of("Annots"));
        continue;
      }
      nav.detach(page.node.Annots());
    }
    const group = await output.copyPages(doc, indices);
    nav?.reconnect(group,output.context);
    for (const [i,at] of positions.entries()) {
      const copy = group[i];
      copy.setRotation(degrees((copy.getRotation().angle + pages[at].angle) % 360));
      if (pages[at].marks?.length) await stamp(output,copy,pages[at],lib);
      copies[at] = copy;
    }
  }
  if (layout === "pages") {
    for (const page of copies) output.addPage(page);
    pages.forEach((page,at)=>{
      if (page.chapter) outline.push({at,title:page.chapter,view:["Fit"],children:[]});
    });
    writeOutline(output,copies,outline.sort((a,b)=>a.at-b.at),lib);
  } else {
    const {width,height,slots,columns,rows} = sheetPlan(copies.length,layout);
    const cellW = width/columns;
    const cellH = height/rows;
    for (const pair of slots) {
      const sheet = output.addPage([width,height]);
      for (const [slot,index] of pair.entries()) {
        if (index == null || !copies[index].node.Contents()) continue;
        const page = copies[index];
        const crop = page.getCropBox();
        const art = await output.embedPage(page,{
          left:crop.x, bottom:crop.y, right:crop.x + crop.width, top:crop.y + crop.height
        });
        // Form XObjects use the unrotated crop box. Translate its rotated
        // lower-left corner back into the centred half-sheet before drawing.
        const angle = (page.getRotation().angle % 360 + 360) % 360;
        const [w,h] = angle % 180 ? [art.height,art.width] : [art.width,art.height];
        const scale = Math.min(cellW/w,cellH/h);
        if (!Number.isFinite(scale) || scale <= 0) throw new Error("page");
        sheet.drawPage(art,{
          x: (slot%columns)*cellW + (cellW-w*scale)/2 + (angle >= 180 ? w*scale : 0),
          y: (rows-1-Math.floor(slot/columns))*cellH + (cellH-h*scale)/2 + (angle === 90 || angle === 180 ? h*scale : 0),
          xScale:scale, yScale:scale, rotate:degrees(-angle)
        });
      }
    }
  }
  return output.save();
}

export async function composePdf(sources,pages,layout,signal) {
  signal.throwIfAborted();
  const worker = new Worker(new URL("export-worker.mjs",import.meta.url),{type:"module"});
  try {
    const bytes = await abortable(new Promise((resolve,reject) => {
      worker.onmessage = event => event.data==="layers" ? reject(new Error("layers")) : resolve(event.data);
      worker.onerror = worker.onmessageerror = () => reject(new Error("export"));
      const inputs = {};
      for (const {source} of pages) inputs[source] = {file:sources[source].file};
      worker.postMessage({sources:inputs,pages,layout});
    }),signal);
    if (!(bytes instanceof Uint8Array) || !(bytes.buffer instanceof ArrayBuffer) || !bytes.length) throw new Error("export");
    return new Blob([bytes.buffer]).slice(bytes.byteOffset,bytes.byteOffset+bytes.length,"application/pdf");
  } finally {
    worker.terminate();
  }
}

// Draw from the original PDF.js view, including its layer visibility. Copying
// PDF objects first could burn a hidden layer into an otherwise clean image.
export async function imageCopy(sources, pages, layout, signal, onPage) {
  const {PDFDocument} = await abortable(import(asset("pdf-lib.min.mjs")),signal);
  const output = await PDFDocument.create({updateMetadata:false});
  const spec = layout==="pages" ? null : sheetPlan(pages.length,layout);
  const slots = spec?.slots ?? pages.map((_,i)=>[i]);
  const canvas = document.createElement("canvas");
  let remaining = maxBytes;
  try {
    for (const [n,cells] of slots.entries()) {
      signal.throwIfAborted();
      onPage(n+1,slots.length);
      const sheet = spec ? output.addPage([spec.width,spec.height]) : null;
      for (const [slot,index] of cells.entries()) {
        if (index==null) continue;
        const item = pages[index];
        const page = await abortable(sources[item.source].pdf.getPage(item.index+1),signal);
        const {width,height} = page.getViewport({scale:1, rotation:(page.rotate+item.angle)%360});
        if (!(Math.min(width,height)>0 && Math.max(width,height)<=14400)) throw new RangeError("limit");
        const cw = spec ? spec.width/spec.columns : width;
        const ch = spec ? spec.height/spec.rows : height;
        const scale = Math.min(cw/width,ch/height);
        const w = width*scale, h = height*scale;
        const edge = Math.min(4096,Math.ceil(2*Math.max(w,h)));
        await drawPage(sources,item,canvas,edge,signal,!!spec);
        const jpg = await abortable(new Promise(resolve=>canvas.toBlob(resolve,"image/jpeg",0.92)),signal);
        if (!jpg || !jpg.size || jpg.type!=="image/jpeg") throw new Error("export");
        remaining -= jpg.size;
        if (remaining<0) throw new RangeError("limit");
        const image = await output.embedJpg(await jpg.arrayBuffer());
        (sheet ?? output.addPage([width,height])).drawImage(image,{
          width:w,height:h,
          x:spec ? (slot%spec.columns)*cw+(cw-w)/2 : 0,
          y:spec ? (spec.rows-1-Math.floor(slot/spec.columns))*ch+(ch-h)/2 : 0
        });
      }
    }
    signal.throwIfAborted();
    const bytes = await abortable(output.save(),signal);
    if (bytes.length>maxBytes) throw new RangeError("limit");
    return new Blob([bytes],{type:"application/pdf"});
  } finally {
    canvas.width = canvas.height = 0;
  }
}
