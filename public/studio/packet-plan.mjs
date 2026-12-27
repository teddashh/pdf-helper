import {pdfName} from "./archive.mjs";
import {abortable,maxBytes} from "./engine.mjs";

// Keys always refer to positions in the user's selected sequence, even when
// two positions point to the same input page. A cut starts a new document.
export function partition(count,cuts,excluded) {
  const groups = [];
  let group;
  for (let i=0;i<count;i++) {
    if (!i || cuts.has(i)) group = {start:i,title:cuts.get(i) || "",indices:[]};
    if (excluded.has(i)) continue;
    if (!group.indices.length) groups.push(group);
    group.indices.push(i);
  }
  return groups;
}

export function namesFor(groups,renamed,useTitles) {
  const used = new Set();
  const digits = Math.max(2,String(groups.length).length);
  return groups.map(({start,title},i)=>{
    const auto = useTitles && title.replace(/[/\\]/g,"_").trim() || "document";
    let name;
    try {
      if (renamed.has(start)) {
        const raw = renamed.get(start).trim().replace(/[.]pdf$/i,"").normalize("NFC");
        if (!raw || /[. ]$/.test(raw)) throw new Error("file");
        name = pdfName(raw+".pdf");
        if (name!==raw+".pdf") throw new Error("file");
      } else {
        name = pdfName(String(i+1).padStart(digits,"0")+"-"+auto+".pdf");
      }
    } catch {
      throw Object.assign(new Error("file"),{index:i});
    }
    const key = name.normalize("NFKC").toLowerCase();
    if (used.has(key)) throw Object.assign(new Error("duplicate"),{index:i});
    used.add(key);
    return name;
  });
}

async function titlesAt(pdf,depth,signal) {
  let rows = await abortable(pdf.getOutline(),signal) ?? [];
  for (let i=1;i<depth;i++) rows = rows.flatMap(row=>row.items ?? []);
  const titles = new Map();
  for (const row of rows) {
    signal.throwIfAborted();
    const dest = typeof row.dest==="string" ? await abortable(pdf.getDestination(row.dest),signal) : row.dest;
    if (!Array.isArray(dest) || dest[0]==null) continue;
    const page = typeof dest[0]==="number" ? dest[0] : await abortable(pdf.getPageIndex(dest[0]),signal);
    if (!titles.has(page)) titles.set(page,row.title || "");
  }
  return titles;
}

export async function bookmarks(sources,pages,depth,signal) {
  signal.throwIfAborted();
  const outlines = new Map();
  const cuts = new Map();
  for (const [index,page] of pages.entries()) {
    const id = page.source;
    if (!outlines.has(id)) outlines.set(id,await titlesAt(sources[id].pdf,depth,signal));
    const title = (depth===1 && page.chapter) || outlines.get(id).get(page.index);
    if (title!==undefined) cuts.set(index,title);
  }
  return cuts;
}

// Measure real PDFs, since shared fonts and images make page sizes non-additive.
// A successful probe is always safe even if a longer slice happens to be smaller.
export async function sizeCuts(count,limit,measure,signal) {
  const cuts = new Map();
  let hint = count;
  for (let start=0;start<count;) {
    let fit = 0;
    let end = count-start+1;
    let probe = Math.min(hint,end-1);
    while (fit+1<end) {
      signal.throwIfAborted();
      const slice = Array.from({length:probe},(_,i)=>start+i);
      const size = await measure(slice);
      signal.throwIfAborted();
      if (size<=limit) fit = probe;
      else end = probe;
      probe = end===count-start+1 ? Math.min(end-1,2*fit) : Math.floor((fit+end)/2);
    }
    if (!fit) throw Object.assign(new Error("oversize"),{index:start});
    cuts.set(start,"");
    hint = fit;
    start += fit;
  }
  return cuts;
}

// Materialize only one download at a time. The next click starts at the first
// unsaved item. The caller advances the cursor only after CRC + ZIP succeed.
export async function pack(names,from,read,signal) {
  const entries = [];
  let total = 0;
  for (let i=from;i<names.length && entries.length<12;i++) {
    signal.throwIfAborted();
    const output = await read(i);
    signal.throwIfAborted();
    if (total+output.size>maxBytes) {
      if (!entries.length) throw Object.assign(new Error("oversize"),{index:i});
      break;
    }
    total += output.size;
    entries.push({name:names[i],output});
  }
  return entries;
}
