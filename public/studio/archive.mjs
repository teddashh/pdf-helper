import {abortable,maxBytes} from "./engine.mjs";

const encoder = new TextEncoder();
const decoder = new TextDecoder();

export function pdfName(name) {
  if (typeof name!=="string" || !/[.]pdf$/i.test(name) || name.includes("\0") ||
      /[/\\]|^[a-z]:/i.test(name)) throw new Error("file");
  const stem = name.slice(0,-4).normalize("NFC").replace(/[\p{Cc}\p{Cf}<>:"|?*]/gu,"_").trim();
  if (!stem || /^[.]+$/.test(stem) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])([.]|$)/i.test(stem)) throw new Error("file");
  // Keep the caller's index prefix. Reserve four UTF-8 bytes for the extension.
  const bytes = encoder.encode(stem);
  let end = Math.min(bytes.length,251);
  while ((bytes[end] & 0xc0)===0x80) end--;
  return decoder.decode(bytes.subarray(0,end))+".pdf";
}

const table = Uint32Array.from({length:256},(_,value)=>{
  for (let i=0;i<8;i++) value = (value>>>1) ^ (value&1 ? 0xedb88320 : 0);
  return value;
});

async function crc32(pdf,signal) {
  let crc = 0xffffffff;
  const chunk = 512*1024;
  for (let start=0;start<pdf.size;start+=chunk) {
    signal.throwIfAborted();
    const part = pdf.slice(start,start+chunk);
    const bytes = new Uint8Array(await abortable(part.arrayBuffer(),signal));
    if (start===0 && decoder.decode(bytes.subarray(0,5))!=="%PDF-") throw new Error("file");
    for (let i=0;i<bytes.length;i++) crc = (crc>>>8) ^ table[(crc^bytes[i])&255];
  }
  return (crc^0xffffffff)>>>0;
}

// ZIP32, stored method. The central record also carries the local header offset.
// Unused metadata is zeroed and the DOS timestamp is fixed to 1980-01-01.
function header(name,size,crc,offset=null) {
  const central = offset!==null;
  const fixed = central ? 46 : 30;
  const bytes = new Uint8Array(fixed+name.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0,central ? 0x02014b50 : 0x04034b50,true);
  if (central) {
    view.setUint16(4,20,true);
    view.setUint32(42,offset,true);
  }
  const start = central ? 6 : 4;
  view.setUint16(start,20,true);
  view.setUint16(start+2,0x800,true); // UTF-8 names
  view.setUint16(start+8,0x21,true);
  view.setUint32(start+10,crc,true);
  view.setUint32(start+14,size,true);
  view.setUint32(start+18,size,true);
  view.setUint16(start+22,name.length,true);
  bytes.set(name,fixed);
  return bytes;
}

export async function collectResults(entries,signal=new AbortController().signal) {
  signal.throwIfAborted();
  if (!Array.isArray(entries) || !entries.length || entries.length>12) throw new RangeError("limit");
  let total = 0;
  const names = new Set();
  const files = Array.from(entries,entry=>{
    const output = entry?.output;
    if (!(output instanceof Blob) || !output.size) throw new Error("file");
    total += output.size;
    if (total>maxBytes) throw new RangeError("limit");
    const name = pdfName(entry.name);
    const key = name.normalize("NFKC").toLowerCase();
    if (names.has(key)) throw new Error("file");
    names.add(key);
    return {name:encoder.encode(name),output};
  });

  // Keep the PDFs as Blob parts rather than copying the whole batch into RAM.
  const parts = [], directory = [];
  let offset = 0;
  for (const {name,output} of files) {
    const crc = await crc32(output,signal);
    signal.throwIfAborted();
    const local = header(name,output.size,crc);
    parts.push(local,output);
    directory.push(header(name,output.size,crc,offset));
    offset += local.length+output.size;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true);
  end.setUint16(8,files.length,true);
  end.setUint16(10,files.length,true);
  end.setUint32(12,directory.reduce((size,item)=>size+item.length,0),true);
  end.setUint32(16,offset,true);
  return new Blob([...parts,...directory,end.buffer],{type:"application/zip"});
}
