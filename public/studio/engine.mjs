import { bookletPairs, maxPages } from "./plan.mjs";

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
  const reader = await import(asset("pdf.min.mjs"));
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
    if (!signal.aborted) await task.destroy();
    throw e;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function drawPage(sources, item, canvas, edge, signal) {
  const page = await abortable(sources[item.source].pdf.getPage(item.index + 1), signal);
  signal.throwIfAborted();
  const rotation = (page.rotate + item.angle) % 360;
  const box = page.getViewport({scale:1, rotation});
  const longest = Math.max(box.width, box.height);
  if (!Number.isFinite(longest) || longest < 1) throw new Error("page");
  const viewport = page.getViewport({scale:edge / longest, rotation});
  canvas.width = Math.max(1, Math.round(viewport.width));
  canvas.height = Math.max(1, Math.round(viewport.height));
  const paint = page.render({canvas, viewport});
  const cancel = () => paint.cancel();
  signal.addEventListener("abort", cancel, {once:true});
  try {
    await paint.promise;
  } finally {
    signal.removeEventListener("abort", cancel);
    page.cleanup();
  }
}

// Copy all pages of each source together to share embedded fonts and images.
// Install the copies in output order, including repeated source page indices.
export async function assemble(sources, pages, layout = "pages") {
  const {PDFDocument, PDFName, PDFNull, degrees} = await import(asset("pdf-lib.min.mjs"));
  const output = await PDFDocument.create();
  const copies = new Array(pages.length);
  const byFile = new Map();
  pages.forEach((item, at) => {
    if (!byFile.has(item.source)) byFile.set(item.source, []);
    byFile.get(item.source).push(at);
  });
  for (const [id, positions] of byFile) {
    const doc = await PDFDocument.load(await sources[id].file.arrayBuffer(), {updateMetadata:false});
    const indices = positions.map(at => pages[at].index);
    const keep = new Set(indices);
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
      const annotations = page.node.Annots();
      for (let i = (annotations?.size() ?? 0)-1; i >= 0; i--) {
        const note = annotations.lookup(i);
        const action = note.lookup(PDFName.of("A"));
        if (note.has(PDFName.of("Dest")) || action?.lookup(PDFName.of("S")) === PDFName.of("GoTo")) {
          annotations.remove(i);
          continue;
        }
        // The optional page pointer can otherwise copy the original leaf again.
        note.delete(PDFName.of("P"));
        note.delete(PDFName.of("AA"));
      }
    }
    const group = await output.copyPages(doc, indices);
    positions.forEach((at, i) => {
      const copy = group[i];
      copy.setRotation(degrees((copy.getRotation().angle + pages[at].angle) % 360));
      copies[at] = copy;
    });
  }
  if (layout === "pages") {
    for (const page of copies) output.addPage(page);
  } else {
    const [width,height] = layout.startsWith("letter-") ? [792,612] : [841.89,595.28];
    for (const pair of bookletPairs(copies.length,layout.endsWith("-right"))) {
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
        const scale = Math.min(width/2/w,height/h);
        if (!Number.isFinite(scale) || scale <= 0) throw new Error("page");
        sheet.drawPage(art,{
          x: slot*width/2 + (width/2-w*scale)/2 + (angle >= 180 ? w*scale : 0),
          y: (height-h*scale)/2 + (angle === 90 || angle === 180 ? h*scale : 0),
          xScale:scale, yScale:scale, rotate:degrees(-angle)
        });
      }
    }
  }
  return output.save();
}
