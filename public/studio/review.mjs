import {abortable, drawPage} from "./engine.mjs";

function normalized(text) {
  return text.normalize("NFKC").toLowerCase().replace(/\s+/g,"");
}

export async function findPages(pages, inspect, signal, query = "") {
  const needle = normalized(query);
  const first = new Map();
  const matches = [];
  for (const [index,page] of pages.entries()) {
    signal.throwIfAborted();
    const record = await abortable(inspect(page, index), signal);
    signal.throwIfAborted();
    if (needle) {
      if (normalized(record.text).includes(needle)) matches.push({index});
    } else if (!record.protected) {
      if (record.white) matches.push({index,blank:true});
      else if (first.has(record.key)) matches.push({index,same:first.get(record.key)});
      else first.set(record.key,index);
    }
  }
  return matches;
}

// Only flag candidates. The user checks the page and decides what to do with it.
export async function inspectPage(sources, item, signal, textOnly) {
  const page = await sources[item.source].pdf.getPage(item.index+1);
  try {
    signal.throwIfAborted();
    const text = (await page.getTextContent()).items.map(run => run.str).join(" ");
    signal.throwIfAborted();
    if (textOnly) return {text};
    if ((await page.getAnnotations()).length) return {protected:true};
    const canvas = document.createElement("canvas");
    await drawPage(sources,item,canvas,720,signal);
    const rgba = canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height).data;
    canvas.width = canvas.height = 0;
    if (!text.trim() && rgba.every(channel => channel === 255)) return {white:true};
    const hash = await crypto.subtle.digest("SHA-256",rgba);
    const textHash = await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
    const key = JSON.stringify([page.view,page.userUnit,(page.rotate + item.angle) % 360,
      [...new Uint8Array(hash)], [...new Uint8Array(textHash)]]);
    return {key};
  } finally {
    page.cleanup();
  }
}
