import {abortable,composePdf,drawPage,maxBytes} from "./engine.mjs";
import {findPages,inspectPage} from "./review.mjs";
import {collectResults} from "./archive.mjs";
import {bookmarks,namesFor,pack,partition,sizeCuts} from "./packet-plan.mjs";
import {hasPatch,separatorSheet} from "./separators.mjs";

const get = id=>/** @type {HTMLButtonElement} */(document.getElementById("pk-"+id));
const input = id=>/** @type {HTMLInputElement} */(document.getElementById("pk-"+id));
const element = (tag,text="")=>Object.assign(document.createElement(tag),{textContent:text});

function ranges(numbers) {
  const spans = [];
  for (let i=0;i<numbers.length;i++){
    const start = numbers[i];
    while (numbers[i+1]===numbers[i]+1) i++;
    spans.push(start===numbers[i] ? start : start+"–"+numbers[i]);
  }
  return spans.join(", ");
}

async function markerPages(pages,sources,qr,signal,checking) {
  const matches = [];
  let scanner;
  function qrMatches({data:pixels,width,height}) {
    return abortable(new Promise((resolve,reject)=>{
      scanner.onmessage = event=>resolve(event.data===true);
      scanner.onerror = scanner.onmessageerror = ()=>reject(new Error("qr"));
      scanner.postMessage({pixels,width,height,expected:qr},[pixels.buffer]);
    }),signal);
  }
  const canvas = document.createElement("canvas");
  try {
    for (const [i,page] of pages.entries()) {
      signal.throwIfAborted();
      checking(i);
      await drawPage(sources,page,canvas,1200,signal);
      // A separator is opt-in. Do not treat arbitrary QR data or URLs as instructions.
      const image = canvas.getContext("2d").getImageData(0,0,canvas.width,canvas.height);
      if (qr) scanner ??= new Worker(new URL("qr-worker.js",import.meta.url));
      const found = qr ? await qrMatches(image) : hasPatch(image);
      if (found) matches.push(i);
    }
    return matches;
  } finally {
    scanner?.terminate();
    canvas.width = canvas.height = 0;
  }
}

export function mountPacket({ui,source,download,inspect,thumbnails}) {
  const dialog = /** @type {HTMLDialogElement} */(document.getElementById("pk-dialog"));
  let pages = [], sources = [], positions = [];
  const tiles = get("tiles"), files = get("files");
  const painter = thumbnails(tiles,i=>pages[i],()=>sources);
  const renamed = new Map(), excluded = new Set();
  let cuts = new Map(), separators = new Set();
  let groups = [], names = [];
  let active;
  let originalCount;
  let cap = maxBytes;
  let cursor = 0;

  function message(text,error=false) {
    get("status").textContent = text;
    get("status").classList.toggle("error",error);
  }
  function ruleChanged() {
    const rule = get("rule").value;
    dialog.querySelectorAll("[data-rule]").forEach(node=>{
      const el = /** @type {HTMLElement} */(node);
      el.hidden = !el.dataset.rule.split(" ").includes(rule);
    });
    get("label").textContent = rule==="qr" ? ui("Exact value","完整內容") : ui("Keyword","關鍵字");
    get("hint").textContent = {
      count:ui("Starts a new file every few pages. The final file may have fewer pages.","每隔指定頁數建立一份檔案，最後一份可少於指定頁數。"),
      bookmark:ui("Start at matching PDF bookmarks. Level 1 includes your Studio chapters.","從指定層級的書籤開始新檔。第 1 層包含工作台章節。"),
      blank:ui("Split after white pages without text or annotations. Check the preview before excluding them.","在無文字與註解的全白頁後分件。請核對預覽後再排除。"),
      keyword:ui("Every page containing these words starts a file. Scans need OCR first.","每張含關鍵字的頁面都是新檔首頁。掃描頁需先做 OCR。"),
      patch:ui("Place a printed Patch T sheet between documents. Each marker ends the previous file and stays in it unless excluded.","在每份文件間插入列印好的 Patch T 分隔頁。它預設保留在前一份文件末頁。"),
      qr:ui("Use one QR code per separator. An exact match ends a file. The page is kept by default.","每張分隔頁請放一個 QR 碼。內容完全相符才會分件，預設保留該頁。"),
      size:ui("Measures the exported PDFs. A single oversized page must be compressed before splitting.","依實際輸出檔案大小分件。單頁若超過上限，請先壓縮。"),
    }[rule];
  }
  get("rule").onchange = ruleChanged;

  function zipLabel() {
    get("zip").textContent = cursor
      ? ui("Next ZIP from file ","下一包從第 ")+(cursor+1)+ui(""," 份開始")
      : ui("Download ZIP","下載 ZIP");
  }
  function validate() {
    cursor = 0;
    zipLabel();
    names = [];
    for (const invalid of files.querySelectorAll("[aria-invalid]")) invalid.removeAttribute("aria-invalid");
    try {
      names = namesFor(groups,renamed,input("titles").checked);
      if (!names.length) message(ui("Keep at least one page.","請至少保留一頁。"),true);
      else message(ui("Review the page ranges before downloading.","請先核對各份頁碼範圍。"));
    } catch (e) {
      files.children[e.index]?.querySelector("input").setAttribute("aria-invalid","true");
      message(ui("File ","第 ")+(e.index+1)+(e.message==="duplicate" ? ui(" needs a unique name."," 份檔名重複。") :
        ui(" needs a valid name without path characters."," 份需要有效的檔名，請勿含路徑字元。")),true);
    }
    get("zip").disabled = get("map").disabled = !names.length;
    files.querySelectorAll("button").forEach(button=>button.disabled=!names.length);
  }

  async function task(action) {
    if (active) return;
    active = new AbortController();
    const signal = AbortSignal.any([active.signal,AbortSignal.timeout(300000)]);
    get("body").inert = get("config").inert = true;
    get("apply").disabled = get("close").disabled = true;
    get("map").hidden = get("zip").hidden = true;
    get("cancel").hidden = false;
    try {
      await action(signal);
    } catch (e) {
      const errors = {
        invalid:ui("Check the highlighted setting.","請檢查分件條件。"),
        qr:ui("Unable to read QR codes. Reload or try Patch T separators.","無法讀取 QR 碼，請重新載入或改用 Patch T 分隔頁。"),
        oversize:ui("Too large. Reduce the pages or compress first.","容量超出設定，請減少頁數或先壓縮。"),
        empty:ui("No matches. The previous plan is unchanged.","找不到符合條件的頁面，原分界未變更。"),
      };
      if (active.signal.aborted) message(ui("Cancelled","已取消"));
      else if (signal.aborted) message(ui("Timed out. Try fewer pages.","操作逾時，請減少頁數。"),true);
      else message((Number.isSafeInteger(e.index) ? ui("Page ","第 ")+(positions[e.index]+1)+ui(" · "," 頁 · ") : "")+
        (Object.hasOwn(errors,e.message) ? errors[e.message] : ui("Unable to process these pages. Check the file and retry.","無法處理這些頁面，請檢查檔案再試。")),true);
    } finally {
      active = null;
      get("body").inert = get("config").inert = false;
      get("apply").disabled = get("close").disabled = false;
      get("map").hidden = get("zip").hidden = false;
      get("cancel").hidden = true;
    }
  }
  get("cancel").onclick = ()=>active?.abort();
  dialog.oncancel = e=>{
    if (!active) return;
    e.preventDefault();
    active.abort();
  };
  get("close").onclick = ()=>dialog.close();
  dialog.onclose = ()=>{
    active?.abort();
    painter.reset();
    tiles.replaceChildren();
    files.replaceChildren();
    pages = []; sources = []; positions = [];
    cuts.clear(); renamed.clear(); separators.clear(); excluded.clear();
    groups = []; names = [];
    input("word").value = "";
    message("");
  };
  const createPdf = (indices,signal)=>composePdf(sources,indices.map(i=>pages[i]),"pages",signal);
  async function produce(i,signal) {
    const {indices} = groups[i];
    message(ui("Preparing file ","正在準備檔案 ")+(i+1)+" / "+groups.length);
    const output = await createPdf(indices,signal);
    signal.throwIfAborted();
    if (output.size>cap) throw Object.assign(new Error("oversize"),{index:indices[0]});
    return output;
  }
  const pageNumbers = indices=>indices.map(index=>positions[index]+1);
  function refresh() {
    groups = partition(pages.length,cuts,excluded);
    const kept = pages.length-excluded.size;
    const scope = originalCount>pages.length ? ui("Selection only · ","只限選頁 · ") : "";
    get("counts").textContent = scope+ui(kept+" of "+pages.length+" pages · "+groups.length+" files",
      "保留 "+kept+" / "+pages.length+" 頁 · "+groups.length+" 份");
    get("omit").hidden = ![...separators].some(i=>!excluded.has(i));
    const starts = new Map(groups.map((g,i)=>[g.start,i+1]));
    const assignments = new Map();
    groups.forEach((group,i)=>group.indices.forEach(index=>assignments.set(index,i+1)));
    [...tiles.children].forEach((tile,i)=>{
      const split = tile.querySelector(".pk-cut");
      split.setAttribute("aria-pressed",String(!i || cuts.has(i)));
      split.textContent = starts.has(i) ? ui("File ","第 ")+starts.get(i)+ui(""," 份") :
        !i || cuts.has(i) ? ui("Break","分界") : ui("Split here","從此分件");
      const number = ui("Page ","第 ")+(positions[i]+1)+ui(""," 頁");
      split.setAttribute("aria-label",number+" · "+split.textContent);
      tile.classList.toggle("pk-excluded",excluded.has(i));
      tile.classList.toggle("pk-divider",separators.has(i));
      const check = tile.querySelector("input");
      check.checked = !excluded.has(i);
      check.setAttribute("aria-label",ui("Keep ","保留 ")+number);
      const label = number+(separators.has(i) ? ui(" · marker"," · 分隔") : "");
      tile.querySelector("span").textContent = excluded.has(i) ? label+ui(" · excluded"," · 排除") : label;
      const thumb = tile.querySelector(".pk-thumb");
      thumb.setAttribute("aria-label",ui("Inspect ","放大 ")+label+(assignments.has(i) ?
        ui(" · file "," · 第 ")+assignments.get(i)+ui(""," 份") : ui(" · excluded"," · 排除")));
    });
    const defaults = namesFor(groups,new Map(),input("titles").checked);
    files.replaceChildren(...groups.map(({start,indices},i)=>{
      const row = element("div");
      const title = element("label",ui("File ","第 ")+(i+1)+ui(" · p. "," 份 · 第 ")+ranges(pageNumbers(indices))+ui(""," 頁"));
      const edit = /** @type {HTMLInputElement} */(element("input"));
      edit.className = "pk-name input";
      edit.autocomplete = "off";
      edit.id = "pk-file-"+i;
      title.setAttribute("for",edit.id);
      edit.dir = "auto";
      edit.value = renamed.get(start) ?? defaults[i].slice(0,-4);
      edit.oninput = ()=>{ renamed.set(start,edit.value); validate(); };
      const save = element("button","PDF ↓");
      save.setAttribute("aria-label",ui("Download file ","下載第 ")+(i+1)+ui(""," 份"));
      save.onclick = ()=>task(async signal=>{
        download(await produce(i,signal),names[i]);
        message(names[i]);
      });
      row.append(title,edit,save);
      return row;
    }));
    validate();
  }
  input("titles").onchange = refresh;
  get("omit").onclick = ()=>{
    const pending = [...separators].filter(i=>!excluded.has(i));
    if (!confirm(ui("Exclude these pages from the output? ","確認從輸出排除這些頁面？ ")+ranges(pageNumbers(pending)))) return;
    pending.forEach(i=>excluded.add(i));
    refresh();
  };

  get("sheet").onclick = ()=>task(async signal=>{
    const blob = await abortable(separatorSheet(),signal);
    signal.throwIfAborted();
    download(blob,"patch-t.pdf");
  });
  get("apply").onclick = ()=>task(async signal=>{
    const rule = get("rule").value;
    const text = input("word").value.trim();
    const keep = input("keep").checked;
    const next = keep ? new Map(cuts) : new Map();
    const markers = keep ? new Set(separators) : new Set();
    const checking = i=>message(ui("Checking ","正在檢查 ")+(i+1)+" / "+pages.length);
    let limit = keep ? cap : maxBytes;
    let found = 0;
    function cut(i,title="") {
      if (i<pages.length) next.set(i,title || next.get(i) || "");
      found++;
    }
    function number(id) {
      const control = input(id);
      if (!control.checkValidity() || !Number.isFinite(control.valueAsNumber)) throw new Error("invalid");
      return control.valueAsNumber;
    }
    if (rule==="count") {
      const step = number("count");
      for (let i=0;i<pages.length;i+=step) cut(i);
    } else if (rule==="size") {
      limit = Math.floor(number("limit")*1024*1024);
      const measured = await sizeCuts(pages.length,limit,async indices=>{
        checking(indices[0]);
        return (await createPdf(indices,signal)).size;
      },signal);
      measured.forEach((title,i)=>cut(i,title));
    } else if (rule==="bookmark") {
      const titles = await bookmarks(sources,pages,number("depth"),signal);
      titles.forEach((title,i)=>cut(i,title));
    } else {
      const keyword = rule==="keyword";
      if ((keyword || rule==="qr") && !text) throw new Error("invalid");
      const matches = keyword || rule==="blank" ?
        (await findPages(pages,(item,i)=>{
          checking(i);
          return inspectPage(sources,item,signal,keyword);
        },signal,keyword ? text : "")).filter(row=>keyword || row.blank).map(row=>row.index) :
        await markerPages(pages,sources,rule==="qr" ? text : "",signal,checking);
      for (const i of matches) {
        if (keyword) cut(i);
        else { markers.add(i); cut(i+1); }
      }
    }
    signal.throwIfAborted();
    if (!found) throw new Error("empty");
    cuts = next;
    separators = markers;
    cap = limit;
    if (!keep) renamed.clear();
    refresh();
  });

  get("map").onclick = ()=>{
    const map = {
      version:1,
      excluded:pageNumbers([...excluded].sort((a,b)=>a-b)),
      files:groups.map(({indices},i)=>({name:names[i],pages:pageNumbers(indices)})),
    };
    download(new Blob([JSON.stringify(map,null,2)],{type:"application/json"}),"page-map.json");
  };
  get("zip").onclick = ()=>task(async signal=>{
    const entries = await pack(names,cursor,i=>produce(i,signal),signal);
    const archive = await collectResults(entries,signal);
    signal.throwIfAborted();
    const last = cursor+entries.length;
    const name = "documents-"+(cursor+1)+"-"+last+".zip";
    download(archive,name);
    cursor = last<names.length ? last : 0;
    zipLabel();
    message(name+" · "+last+" / "+names.length);
  });
  document.getElementById("ps-split").onclick = ()=>{
    const current = source();
    sources = current.sources;
    positions = current.positions;
    originalCount = current.pages.length;
    pages = positions.map(i=>current.pages[i]);
    if (!pages.length) return;
    cap = maxBytes;
    get("rule").value = "count";
    input("count").value = "2";
    input("titles").checked = input("keep").checked = false;
    ruleChanged();
    tiles.replaceChildren(...pages.map((item,i)=>{
      if (i%2===0) cuts.set(i,"");
      const tile = element("div");
      tile.dataset.index = String(i);
      const cut = element("button");
      cut.className = "pk-cut";
      cut.toggleAttribute("disabled",!i);
      cut.onclick = ()=>{
        if (cuts.has(i)) cuts.delete(i);
        else cuts.set(i,"");
        refresh();
      };
      const thumb = element("button");
      thumb.className = "pk-thumb";
      thumb.append(element("canvas"));
      thumb.onclick = ()=>inspect(positions[i]);
      const label = element("label");
      const check = /** @type {HTMLInputElement} */(element("input"));
      check.type = "checkbox";
      check.onchange = ()=>{
        if (check.checked) excluded.delete(i);
        else excluded.add(i);
        refresh();
      };
      label.append(check,element("span"));
      tile.append(cut,thumb,label);
      painter.watch(tile);
      return tile;
    }));
    refresh();
    dialog.showModal();
    dialog.scrollTop = tiles.scrollTop = files.scrollTop = 0;
  };
  return dialog;
}
