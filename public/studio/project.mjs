import {maxBytes} from "./engine.mjs";

// A bounded UTF-8 directory followed by raw PDFs. Blob slices avoid base64 copies.
const headerLimit = 512 * 1024;
export function saveProject(plan, sources, scope, layout) {
  const ids = plan.sourceIds;
  const files = ids.map(id => sources[id].file);
  const header = new TextEncoder().encode(JSON.stringify({
    format:"pdf-studio/1", scope, layout, selection:plan.selection,
    pages:plan.pages.map(({source,index,angle,chapter,marks})=>({source:ids.indexOf(source),index,angle,chapter,marks})),
    inputs:files.map(({name,size})=>({name,size}))
  }));
  if (header.length > headerLimit) throw new Error("limit");
  const size = new DataView(new ArrayBuffer(4));
  size.setUint32(0,header.length);
  return new Blob([size,header,...files], {type:"application/octet-stream"});
}

export async function readProject(blob) {
  if (blob.size < 5 || blob.size > maxBytes + headerLimit + 4) throw new Error("project");
  const length = new DataView(await blob.slice(0,4).arrayBuffer()).getUint32(0);
  if (!length || length > headerLimit) throw new Error("project");
  let offset = length+4;
  let manifest;
  try { manifest = JSON.parse(await blob.slice(4,offset).text()); }
  catch { throw new Error("project"); }
  if (manifest?.format !== "pdf-studio/1" || !["all","selection"].includes(manifest.scope) ||
      !Array.isArray(manifest.inputs) || !manifest.inputs.length || manifest.inputs.length > 12 ||
      typeof manifest.layout !== "string") throw new Error("project");
  const files = manifest.inputs.map(input => {
    if (!Number.isSafeInteger(input?.size) || input.size <= 0 || typeof input.name !== "string" ||
        !input.name || input.name.includes("/") || input.name.includes("\0")) throw new Error("project");
    const end = offset + input.size;
    if (end > blob.size) throw new Error("project");
    const file = new File([blob.slice(offset,end)],input.name,{type:"application/pdf"});
    offset = end;
    return file;
  });
  if (offset !== blob.size || offset-4-length > maxBytes) throw new Error("project");
  return {files,manifest};
}
