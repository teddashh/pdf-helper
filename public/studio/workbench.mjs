import {mountCommands} from "./commands.mjs";
import {editPage} from "./ink.mjs";
import {mountPacket} from "./packet.mjs";
import {mountWorkflow} from "./workflow.mjs";
import {mountDrafts} from "./drafts.mjs";
import {findPages, inspectPage} from "./review.mjs";
import { sheetPlan, papers, handouts, PagePlan, maxPages, parseRange } from "./plan.mjs";
import { imageCopy, composePdf, openSource, drawPage, abortable, maxBytes } from "./engine.mjs";

import {saveProject, readProject} from "./project.mjs";

function download(blob, name) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

const root = document.getElementById("studio");
const get = id => /** @type {HTMLButtonElement} */ (document.getElementById("ps-" + id));
const ui = (en, zh) => document.documentElement.lang.startsWith("zh") ? zh : en;
const api = "/api/apps/doctools";
const icons = {
  seal:"M5 21h14M4 17h16v-4l-6-2 1-5a3 3 0 0 0-6 0l1 5-6 2z",
  ink:"M4 16 16 4l4 4L8 20H4zM13 7l4 4M12 20h9",
  add:"M12 4v16M4 12h16", check:"M4 12l5 5L20 6", prev:"M20 12H4m7-7-7 7 7 7",
  next:"M4 12h16m-7-7 7 7-7 7", turn:"M19 5v6h-6M19 11a8 8 0 1 0 0 5",
  undo:"M9 4 3 10l6 6M3 10h10a7 7 0 0 1 7 7v2",
  redo:"M15 4l6 6-6 6m6-6H11a7 7 0 0 0-7 7v2",
  preview:"M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6M7 10h6m-3-3v6",
  copy:"M9 9h12v12H9zM5 15H3V3h12v2", all:"M3 3h18v18H3zM7 12l3 3 7-7",
  export:"M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5", close:"M6 6l12 12M6 18 18 6",
  reverse:"M7 20V4L3 8m4-4 4 4m6-4v16l-4-4m4 4 4-4",
  delete:"M3 6h18M5 6l1 15h12l1-15M9 6V3h6v3m-5 4v7m4-7v7"
};

function notice(message, error = false) {
  get("status").textContent = message;
  get("status").classList.toggle("error", error);
}

function explain(error) {
  if (error.name === "AbortError") return notice(ui("Cancelled","已取消"));
  if (error.name === "TimeoutError") return notice(ui("Timed out. Try fewer pages.","操作逾時，請減少頁數後重試。"),true);
  const reasons = {
    layers:ui("This PDF has optional layers. Use Image-only copy to preserve their visibility.","這份 PDF 含有可切換圖層。請用純影像副本保留目前的顯示狀態。"),
    export:ui("Export failed. Try a smaller selection. Your layout is unchanged.","無法輸出，請減少選取的頁數。排版已保留。"),
    project:ui("Invalid or incomplete project. Your current layout is unchanged.","專案檔無效或不完整。原本的排版未變更。"),
    stacks:ui("Use equal stacks or one extra front. Check the page counts.","正反面頁數應相同，也可多一頁正面。請檢查頁數。"),
    range:ui("Enter existing pages, e.g. 1, 3-5","請輸入現有頁碼，例如 1, 3-5"),
    limit:ui("Limit reached. Clear to start over with up to 12 PDFs, 60 MiB and 500 pages.","已達上限。清空後可加入 12 份 PDF，合計 60 MiB、500 頁。"),
    form:ui("This PDF contains form fields. Flatten them in the form tool first.","這份 PDF 含表單欄位。請先使用填寫表單工具固定欄位。"),
    expired:ui("Result unavailable. Check job history or choose a local PDF.","結果已失效，請查看作業紀錄或選取本機 PDF。"),
    password:ui("Open an unlocked copy of the PDF.","請先準備已解鎖的 PDF 副本。"),
    page:ui("A page could not be previewed.","無法預覽其中一頁。"),
  };
  const key = error.name === "PasswordException" ? "password" : error.message;
  notice(Object.hasOwn(reasons,key) ? reasons[key] : ui("Cannot read this PDF. Check the file and try again.","無法讀取 PDF，請檢查檔案後重試。"), true);
}

// Only render visible tiles. Keep at most two in flight, including cancelled paints.
function thumbnails(grid, pageAt, sources) {
  const pending = new Set();
  const active = new Map();
  function pump() {
    while (pending.size && active.size < 2) {
      const tile = [...pending].find(t => !active.has(t));
      if (!tile) break;
      pending.delete(tile);
      if (!tile.isConnected || tile.querySelector("canvas[data-painted]")) continue;
      const controller = new AbortController();
      active.set(tile, controller);
      const canvas = tile.querySelector("canvas");
      drawPage(sources(), pageAt(Number(tile.dataset.index)), canvas, 420, controller.signal)
        .then(() => { if (!controller.signal.aborted) canvas.dataset.painted = "yes"; })
        .catch(() => { if (!controller.signal.aborted) explain(new Error("page")); })
        .finally(() => { active.delete(tile); pump(); });
    }
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) pending.add(target);
      else {
        pending.delete(target);
        active.get(target)?.abort();
        const canvas = target.querySelector("canvas");
        if (canvas) { canvas.width = canvas.height = 0; delete canvas.dataset.painted; }
      }
    }
    pump();
  }, {root:grid, rootMargin:"120px"});
  return {
    reset() {
      observer.takeRecords();
      observer.disconnect();
      pending.clear();
      active.forEach(controller => controller.abort());
    },
    watch(tile) { observer.observe(tile); }
  };
}

async function mount() {
  const template = await fetch(new URL("panel.html",import.meta.url));
  if (!template.ok) throw new Error("panel");
  root.innerHTML = await template.text();
  const labels = root.querySelectorAll("[data-zh]");
  labels.forEach(el => el.setAttribute("data-en",el.textContent));
  for (const el of root.querySelectorAll("[data-icon]")) {
    const d = icons[el.getAttribute("data-icon")];
    el.insertAdjacentHTML("afterbegin",`<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${d}"/></svg>`);
  }
  const files = /** @type {HTMLInputElement} */ (document.getElementById("ps-files"));
  const range = /** @type {HTMLInputElement} */ (document.getElementById("ps-range"));
  const view = /** @type {HTMLDialogElement} */ (document.getElementById("ps-view"));
  const chapter = /** @type {HTMLInputElement} */ (document.getElementById("ps-chapter"));
  const grid = document.getElementById("ps-grid");
  let sources = [];
  let plan = new PagePlan();
  let sample = false;
  let busy = false;
  let workflow;
  const openFlow = /** @type {HTMLButtonElement} */(document.getElementById("wf-open"));
  let drafts;
  let previous = [];
  let wasBusy;
  let dirty = false;
  let savedProject;
  // Compare only when leaving. Selection and sheet settings are also saved.
  const snapshot = () => JSON.stringify([plan.pages,plan.selection,get("scope").value,get("layout").value]);
  const changed = () => savedProject === undefined ? dirty : savedProject !== snapshot();
  let anchor = 0;
  let reading;
  let zoom;
  let position;
  const tiles = thumbnails(grid, i => plan.pages[i], () => sources);

  const layouts = get("layout");
  for (const paper of Object.keys(papers)) {
    const group = document.createElement("optgroup");
    const label = paper.startsWith("a") ? paper.toUpperCase() : paper[0].toUpperCase()+paper.slice(1);
    group.label = label;
    for (const style of ["left","right",...Object.keys(handouts)]) {
      const option = document.createElement("option");
      option.value = paper+"-"+style;
      const side = style === "left" ? ["left","左裝訂"] : ["right","右裝訂"];
      const labels = Object.hasOwn(handouts,style) ?
        [style+" pages per sheet","每張 "+style+" 頁"] : ["booklet · "+side[0],"小冊 · "+side[1]];
      option.dataset.en = label+" "+labels[0];
      option.dataset.zh = label+" "+labels[1];
      group.append(option);
    }
    layouts.append(group);
  }

  // Sides reference positions, not source pages. Inspect resolves the current plan.
  let spreadKey;
  function spreads() {
    const layout = layouts.value;
    const selected = get("scope").value === "selection" ? plan.selection : null;
    const key = [locale,layout,selected ? "s"+selected.join(",") : plan.pages.length].join("/");
    if (key === spreadKey) return;
    spreadKey = key;
    const indices = selected ?? plan.pages.map((_,i)=>i);
    get("spreads").hidden = layout === "pages" || !indices.length;
    if (get("spreads").hidden) return;
    const spec = sheetPlan(indices.length,layout);
    const {slots:pairs,booklet,columns,rows} = spec;
    const sheets = booklet ? pairs.length/2 : pairs.length;
    const blanks = pairs.length*columns*rows - indices.length;
    get("binding").hidden = !booklet;
    get("handout").hidden = booklet;
    get("sheets").textContent = ui(`${sheets} sheet(s) · ${blanks} blank(s)`,`共 ${sheets} 張紙 · 補 ${blanks} 頁空白`);
    const positions = pairs.map(pair=>pair.map(index=>index == null ? null : indices[index]));
    get("pairs").replaceChildren(...positions.map((pair,i) => {
      const side = document.createElement("button");
      side.onclick = () => inspect(i,positions,spec);
      if (!booklet) side.append(ui("Sheet ","第 ")+(i+1)+ui(""," 張"));
      else side.append(String(1+Math.floor(i/2)),i%2 ? ui(" Back"," 背") : ui(" Front"," 正"));
      for (const index of pair) {
        const slot = document.createElement("b");
        slot.textContent = index == null ? ui("Blank","空白") : String(index+1);
        side.append(slot);
      }
      return side;
    }));
  }

  let highlighted = new Set();
  function highlight(i, chosen) {
    const tile = grid.children[i];
    tile.classList.toggle("chosen",chosen);
    tile.querySelector("input").checked = chosen;
    tile.querySelector("button").setAttribute("aria-pressed",String(chosen));
  }

  function controls() {
    spreads();
    const n = plan.pages.length;
    const s = plan.selection;
    const count = s.length;
    if (drafts && busy !== wasBusy) {
      drafts.setBusy(busy);
      wasBusy = busy;
    }
    if (drafts && !busy) {
      const state = [plan.pages,s,get("scope").value,layouts.value];
      if (state.some((v,i)=>v!==previous[i])) {
        workflow?.invalidate();
        drafts.changed();
      }
      previous = state;
    }
    const ids = plan.sourceIds;
    const name = ids.length === 1 ? sources[ids[0]].file.name : ui(ids.length+" PDFs",ids.length+" 份 PDF");
    get("title").textContent = n ? name : ui("Empty workspace","尚未加入檔案");
    get("sample").hidden = !sample;
    get("demo").hidden = !!n || busy;
    get("count").textContent = n ? ui(n+" pages",n+" 頁") : "";
    for (const id of ["turn","copy","preview","delete","prev","next"]) get(id).disabled = busy || !count;
    get("delete").disabled ||= count === n;
    get("prev").disabled ||= s[0] === 0;
    get("next").disabled ||= s.at(-1) === n-1;
    get("reverse").disabled = busy || count < 2;
    get("undo").disabled = busy || !plan.canUndo;
    get("redo").disabled = busy || !plan.canRedo;
    get("export").disabled = busy || !n || (!count && get("scope").value === "selection");
    for (const id of ["reset","all","select","scope","layout","search","audit","find"]) get(id).disabled = busy || !n;
    const title = count === 1 ? plan.pages[s[0]].chapter || "" : "";
    get("seal").disabled = busy;
    get("ink").disabled = chapter.disabled = get("mark").disabled = busy || count !== 1;
    get("unmark").disabled = chapter.disabled || !title;
    get("index").inert = busy;
    chapter.value = title;
    get("weave").disabled = busy;
    get("backs").disabled = busy;
    openFlow.disabled = busy || !workflow;
    get("share").disabled = get("split").disabled = get("send").disabled = get("export").disabled;
    get("add").disabled = get("open").disabled = busy;
    get("save").disabled = busy || !n;
    range.disabled = busy || !n;
    get("cancel").hidden = !reading;
    grid.inert = busy;
    const selected = new Set(s);
    for (const i of highlighted) if (!selected.has(i)) highlight(i,false);
    for (const i of selected) if (!highlighted.has(i)) highlight(i,true);
    highlighted = selected;
    if (!busy) notice(n ? ui(`${count} of ${n} selected`,`已選 ${count} / ${n} 頁`) : "");
  }

  function choose(i, toggle, shift) {
    if (shift) {
      const start = Math.min(anchor,i);
      plan.select(Array.from({length:Math.abs(i-anchor)+1},(_,k)=>start+k));
    } else {
      anchor = i;
      plan.select(!toggle ? [i] : plan.selection.includes(i) ? plan.selection.filter(x => x !== i) : [...plan.selection,i]);
    }
    controls();
  }

  // The plan replaces an item on rotation and retains its identity on moves.
  let canvases = new Map();
  function render() {
    tiles.reset();
    const retained = plan.retainedSources();
    sources.forEach((source,id) => {
      if (!retained.has(id)) {
        dispose(source);
        delete sources[id];
      }
    });
    const previous = canvases;
    canvases = new Map();
    get("proof").hidden = true;
    anchor = plan.selection[0] ?? 0;
    const ids = plan.sourceIds;
    get("stacks").hidden = ids.length !== 2;
    if (ids.length === 2) {
      get("order").textContent = ids.map((id,i) => (i ? ui("Backs · ","背面 · ") : ui("Fronts · ","正面 · ")) + sources[id].file.name).join("  /  ");
    }
    const items = plan.pages.map((page,i) => {
      const tile = document.createElement("div");
      tile.className = "sheet";
      tile.dataset.index = String(i);
      tile.draggable = true;
      tile.innerHTML = `<button class="ps-thumb" aria-pressed="false"><canvas></canvas></button><input type="checkbox" id="mark-${i}"><label for="mark-${i}"></label>`;
      const saved = previous.get(page);
      if (saved?.dataset.painted) tile.querySelector("canvas").replaceWith(saved);
      canvases.set(page,tile.querySelector("canvas"));
      const origin = sources[page.source].file.name + " · " + (page.index + 1);
      const text = ui("Page ","第 ") + (i+1) + ui(""," 頁") + (page.angle ? " ↻"+page.angle+"°" : "");
      tile.title = origin;
      tile.querySelector("label").textContent = text + (ids.length > 1 ? " · "+origin : "");
      const button = tile.querySelector("button");
      button.setAttribute("aria-label",text + " · " + origin);
      button.onclick = e => choose(i,e.metaKey || e.ctrlKey, e.shiftKey);
      button.ondblclick = () => inspect(i);
      button.onkeydown = event => {
        if (busy || event.altKey || event.metaKey || event.ctrlKey) return;
        const columns = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
        const end = plan.pages.length-1;
        const targets = {ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i-columns,ArrowDown:i+columns,Home:0,End:end};
        if (!Object.hasOwn(targets,event.key)) return;
        event.preventDefault();
        const next = Math.min(end,Math.max(0,targets[event.key]));
        choose(next,false,event.shiftKey);
        grid.children[next].querySelector("button").focus();
      };
      const checkbox = tile.querySelector("input");
      checkbox.setAttribute("aria-label",ui("Toggle ","勾選 ")+text+" · "+origin);
      checkbox.onclick = e => {
        choose(i,true,e.shiftKey);
        // Shift-click can keep the native checkbox in the same selection.
        if (e.shiftKey) checkbox.checked = plan.selection.includes(i);
      };
      tiles.watch(tile);
      return tile;
    });
    const chapters = [];
    plan.pages.forEach((page,i)=>{
      if (!page.chapter) return;
      const link = document.createElement("button");
      link.textContent = (i+1)+" · "+page.chapter;
      link.onclick = () => {
        anchor = i;
        plan.select([i]);
        controls();
        items[i].querySelector("button").focus();
      };
      chapters.push(link);
      items[i].classList.add("chapter");
      items[i].title = page.chapter+" · "+items[i].title;
    });
    get("marks").textContent = String(chapters.length);
    get("index").replaceChildren(...chapters);
    grid.replaceChildren(...items);
    highlighted.clear();
    controls();
  }

  const find = /** @type {HTMLInputElement} */ (document.getElementById("ps-find"));
  let proof;
  async function review(search) {
    const query = search ? find.value.trim() : "";
    if (search && !query) { find.focus(); return; }
    const controller = new AbortController();
    if (busy) return;
    proof = controller;
    const timeout = setTimeout(()=>controller.abort(new DOMException("Timeout","TimeoutError")),120000);
    busy = true;
    controls();
    get("proof").hidden = true;
    get("stop").hidden = false;
    const records = new Map();
    let matches;
    let failure;
    try {
      matches = await findPages(plan.pages, (item,i) => {
        notice(ui("Checking page ","正在檢查頁面 ")+(i+1)+" / "+plan.pages.length);
        const key = [item.source,item.index,item.angle,!!item.marks?.length].join("/");
        if (!records.has(key)) records.set(key, inspectPage(sources,item,controller.signal,search));
        return records.get(key);
      }, controller.signal,query);
    } catch (error) { failure = error; }
    finally {
      clearTimeout(timeout);
      proof = null;
      busy = false;
      get("stop").hidden = true;
      controls();
    }
    if (failure) return explain(failure);
    get("proof").hidden = false;
    get("proof-hint").textContent = search ? ui("Text matches. Run OCR first for scans.","文字搜尋結果。掃描頁請先做 OCR。") :
      ui("Review 720 px previews before removing pages. Annotated pages are skipped.","移除前請檢查 720 像素預覽的候選頁，含註解的頁面會略過。");
    const list = get("proof-list");
    list.replaceChildren();
    for (const {index,same,blank} of matches) {
      const button = document.createElement("button");
      button.textContent = ui("Page ","第 ")+(index+1)+ui(""," 頁");
      if (blank) button.textContent += ui(" · white"," · 全白");
      if (same !== undefined) {
        button.dataset.same = String(same);
        button.textContent += ui(" · like page "," · 同第 ")+(same+1)+ui(""," 頁");
      }
      button.onclick = () => same === undefined ? inspect(index) : inspect(0,[[same,index]]);
      list.append(button);
    }
    if (!matches.length) list.textContent = ui("No matches","沒有符合的頁面");
    get("pick").hidden = !matches.length;
    get("pick").onclick = () => {
      plan.select(matches.map(r => r.index));
      get("proof").hidden = true;
      controls();
    };
  }
  get("search").onclick = () => review(true);
  find.onkeydown = e => { if (e.key === "Enter") get("search").click(); };
  get("audit").onclick = () => review(false);
  get("stop").onclick = () => proof?.abort();
  get("dismiss").onclick = () => { get("proof").hidden = true; };

  let locale;
  function localize() {
    if (locale === document.documentElement.lang) return;
    locale = document.documentElement.lang;
    drafts?.localize();
    const focus = grid.contains(document.activeElement) ? document.activeElement.closest(".sheet") : null;
    layouts.querySelectorAll("option[data-en]").forEach(el=>el.textContent=el.getAttribute(ui("data-en","data-zh")));
    labels.forEach(el => el.textContent = el.getAttribute(ui("data-en","data-zh")));
    range.setAttribute("aria-label",ui("Page range","頁碼範圍"));
    get("scope").setAttribute("aria-label",ui("Pages to export","輸出範圍"));
    get("layout").setAttribute("aria-label",ui("Print layout and binding","列印方式與裝訂邊"));
    chapter.placeholder = ui("Chapter title","章節標題");
    chapter.setAttribute("aria-label",chapter.placeholder);
    find.placeholder = ui("Search page text","搜尋頁面文字");
    find.setAttribute("aria-label",find.placeholder);
    grid.setAttribute("aria-label",ui("Drop PDF files here","把 PDF 拖到這裡"));
    render();
    if (focus) grid.children[Number(focus.getAttribute("data-index"))]?.querySelector("button").focus();
  }
  new MutationObserver(localize).observe(document.documentElement,{attributes:true, attributeFilter:["lang"]});
  localize();
  mountCommands(root,ui,i=>{
    if(busy || !plan.pages[i]) return;
    choose(i,false,false);
    grid.children[i]?.querySelector("button").focus();
  });

  function edit(action) {
    if (busy) return;
    try {
      if (typeof action === "number") plan.move(action);
      else if (action === "undo" || action === "redo") plan.history(action === "undo" ? -1 : 1);
      else if (action === "mark" || action === "unmark") {
        if (action === "mark" && !chapter.value.trim()) return chapter.focus();
        plan.chapter(action === "mark" ? chapter.value : "");
      } else plan.edit(action);
      dirty = true;
      render();
    } catch (error) { explain(error); }
  }
  chapter.onkeydown = e => { if (e.key === "Enter") get("mark").click(); };
  for (const id of ["mark","unmark","turn","copy","reverse","delete","undo","redo"]) get(id).onclick = () => edit(id);
  const backs = /** @type {HTMLInputElement} */ (document.getElementById("ps-backs"));
  get("weave").onclick = () => edit(backs.checked ? "weave-reverse" : "weave");
  get("prev").onclick = () => edit(plan.selection[0]-1);
  get("next").onclick = () => edit(plan.selection.at(-1)+2);
  get("all").onclick = () => {
    plan.select(plan.selection.length === plan.pages.length ? [] : plan.pages.map((_,i) => i));
    controls();
  };
  get("select").onclick = () => {
    try {
      plan.select(parseRange(range.value, plan.pages.length));
      controls();
    } catch (error) { explain(error); }
  };
  range.onkeydown = e => { if (e.key === "Enter") get("select").click(); };
  get("scope").onchange = controls;
  get("layout").onchange = controls;
  let dropAt = -1;
  function unmark() {
    grid.querySelectorAll(".before,.after").forEach(el => el.classList.remove("before","after"));
    root.classList.remove("drag");
  }
  grid.ondragstart = e => {
    const tile = /** @type {Element} */ (e.target).closest(".sheet");
    if (!tile) return;
    const index = Number(tile.getAttribute("data-index"));
    if (!plan.selection.includes(index)) plan.select([index]);
    controls();
    e.dataTransfer.setData("application/x-page-move","move");
    e.dataTransfer.effectAllowed = "move";
  };
  root.ondragover = e => {
    e.preventDefault();
    unmark();
    dropAt = -1;
    if (busy) return;
    if (e.dataTransfer.types.includes("Files")) return root.classList.add("drag");
    const tile = /** @type {Element} */ (e.target).closest(".sheet");
    if (!tile || !e.dataTransfer.types.includes("application/x-page-move")) return;
    const rect = tile.getBoundingClientRect();
    const after = e.clientX > rect.left + rect.width/2;
    dropAt = Number(tile.getAttribute("data-index")) + Number(after);
    tile.classList.add(after ? "after" : "before");
  };
  root.ondragend = unmark;
  root.ondragleave = e => { if (!root.contains(/** @type {Node} */ (e.relatedTarget))) unmark(); };
  root.ondrop = e => {
    e.preventDefault();
    if (workflow?.dialog.open || packet.open) return;
    unmark();
    if (e.dataTransfer.files.length) void load([...e.dataTransfer.files]);
    else if (dropAt >= 0 && e.dataTransfer.types.includes("application/x-page-move")) edit(dropAt);
    dropAt = -1;
  };
  function dispose(source) {
    source.pdf.loadingTask.destroy().catch(() => notice(ui("PDF reader cleanup failed. Reload after saving.","讀取器釋放失敗，請儲存後重新整理。"),true));
  }

  function discard() {
    tiles.reset();
    sources.forEach(dispose);
    sources = [];
    find.value = "";
    get("proof-list").replaceChildren();
    get("pick").onclick = null;
    get("order").textContent = "";
    get("pairs").replaceChildren();
    spreadKey = undefined;
    plan = new PagePlan();
    sample = dirty = false;
    savedProject = undefined;
    backs.checked = false;
    range.value = "";
    get("scope").value = "all";
    get("layout").value = "pages";
  }

  async function load(incoming, url = null, filename = "", demo = false, append = false, authorize = null) {
    if (busy) return notice(ui("Finish the current operation before adding files.","請等目前操作完成再加入檔案。"),true);
    const project = incoming.length === 1 && /\.pdfstudio$/i.test(incoming[0].name);
    if (project && changed() && !confirm(ui("Replace the current layout and its history?","取代目前的排版與復原紀錄？"))) return;
    busy = true;
    reading = new AbortController();
    const {signal} = reading;
    const timer = setTimeout(() => reading?.abort(new DOMException("Timeout","TimeoutError")), 60000);
    const additions = [];
    let failure;
    controls();
    notice(ui("Opening PDFs…","正在開啟 PDF…"));
    try {
      if (url) {
        const response = await fetch(url,{signal});
        if (!response.ok || !response.headers.get("content-type")?.includes("application/pdf")) throw new Error("expired");
        if (Number(response.headers.get("content-length")) > maxBytes) {
          await response.body.cancel();
          throw new Error("limit");
        }
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        try {
          for (;;) {
            const {done,value} = await reader.read();
            if (done) break;
            size += value.byteLength;
            if (size > maxBytes) {
              await reader.cancel();
              throw new Error("limit");
            }
            chunks.push(value);
          }
        } finally {
          reader.releaseLock();
        }
        incoming = [new File(chunks,filename,{type:"application/pdf"})];
      }
      let manifest;
      if (project) {
        const saved = await abortable(readProject(incoming[0]),signal);
        manifest = saved.manifest;
        if (![...root.querySelectorAll("#ps-layout option")].some(o=>o.getAttribute("value") === manifest.layout)) throw new Error("project");
        incoming = saved.files;
      }
      const current = (sample && !append) || project ? [] : [...plan.retainedSources(false)].map(id => sources[id]);
      const total = [...current.map(item => item.file), ...incoming];
      if (total.length > 12 || total.reduce((n, f) => n + f.size, 0) > maxBytes) throw new Error("limit");
      let count = current.reduce((n,s) => n + s.pdf.numPages,0);
      for (const file of incoming) {
        const source = await openSource(file, signal);
        additions.push(source);
        count += source.pdf.numPages;
        if (count > maxPages) throw new Error("limit");
      }
      signal.throwIfAborted();
      const counts = additions.map(s => s.pdf.numPages);
      const restored = project ? PagePlan.restore(manifest,counts) : null;
      if (authorize) {
        await abortable(authorize(),signal);
        signal.throwIfAborted();
      }
      if ((sample && !append) || project) discard();
      if (restored) {
        plan = restored;
        get("scope").value = manifest.scope;
        get("layout").value = manifest.layout;
        savedProject = snapshot();
      } else plan.add(counts);
      sources.push(...additions);
      sample = demo;
      dirty = !demo && !project && (current.length > 0 || additions.length > 1);
      render();
      return true;
    } catch (error) {
      additions.forEach(dispose);
      failure = signal.aborted ? signal.reason : error;
    } finally {
      clearTimeout(timer);
      reading = null;
      busy = false;
      controls();
      if (failure) explain(failure);
    }
  }

  const packet = mountPacket({
    ui,download,inspect,thumbnails,
    source:()=>({
      sources,
      positions:get("scope").value==="selection" ? plan.selection : plan.pages.map((_,i)=>i),
      pages:plan.pages,
    }),
  });

  const installed = root.hasAttribute("data-local");
  const metadata = installed ? window.pdfCatalogue : Promise.resolve({draftScope:"pages:"+location.pathname.replace(/index[.]html$/, "")});
  metadata.then(data=>{
    const scope = data && "draftScope" in data ? data.draftScope : null;
    const authorize = installed ? async ()=>{
      if (typeof scope !== "string") throw new Error("scope");
      const response = await fetch(api+"/studio-scope",{
        headers:{"X-Studio-Scope":scope},cache:"no-store",mode:"same-origin",
        redirect:"error",signal:AbortSignal.timeout(5000)
      });
      if (response.status!==204) throw new Error("scope");
    } : null;
    drafts = mountDrafts(get("drafts"),{
      scope,authorize,
      save:()=>sample || !plan.pages.length ? null : saveProject(plan,sources,get("scope").value,layouts.value),
      restore:(file,check)=>load([file],null,"",false,false,check), ui, notice
    });
    wasBusy = busy;
    drafts.setBusy(busy);
    workflow = mountWorkflow({
      ui,server:installed && data,compose,download,
      canCompose:()=>!get("export").disabled,
      description:()=>[get("title").textContent,get("scope"),layouts].map(value=>
        typeof value==="string" ? value : value.querySelector("option:checked").textContent).join(" · "),
      append:file=>load([file],null,"",false,true)
    });
    openFlow.disabled = busy;
  });

  const projectFile = /** @type {HTMLInputElement} */ (document.getElementById("ps-project"));
  get("open").onclick = () => projectFile.click();
  projectFile.onchange = () => {
    if (projectFile.files.length) void load([...projectFile.files]);
    projectFile.value = "";
  };
  get("save").onclick = () => {
    if (!confirm(ui("Projects include full source PDFs, even pages removed from the layout. Keep the file private. Save project?",
      "專案包含使用中的完整原始 PDF，包含從排版移除的頁面。請妥善保管。儲存專案？"))) return;
    try {
      download(saveProject(plan,sources,get("scope").value,get("layout").value),"layout.pdfstudio");
      savedProject = snapshot();
      dirty = false;
    } catch (error) { explain(error); }
  };
  get("add").onclick = () => files.click();
  files.onchange = () => {
    if (files.files.length) void load([...files.files]);
    files.value = "";
  };
  get("cancel").onclick = () => reading?.abort();
  get("reset").onclick = () => {
    if (changed() && !confirm(ui("Clear this layout and its undo history?","清空工作台與復原紀錄？"))) return;
    discard();
    render();
  };
  const demo = () => load([], new URL("sample.pdf",import.meta.url), "Wild Coast.pdf", true);
  get("demo").onclick = demo;
  const params = new URLSearchParams(location.search);
  const job = params.get("job");
  const name = params.get("file");
  if (root.hasAttribute("data-local") && job && name) {
    history.replaceState(null,"",location.pathname);
    if (/^dj-[a-f0-9]{32}$/.test(job) && !/[/\\]/.test(name) && /\.pdf$/i.test(name)) {
      void load([],api+"/jobs/"+job+"/files/"+encodeURIComponent(name),name);
    } else explain(new Error("expired"));
  } else void demo();

  let proofPairs;
  let printSpec;
  async function inspect(i, pairs = null, spec = null) {
    printSpec = spec;
    const count = pairs ? pairs.length : plan.pages.length;
    if (i < 0 || i >= count) return;
    proofPairs = pairs;
    position = i;
    if (!view.open) view.showModal();
    get("back").disabled = !i;
    get("forward").disabled = i === count - 1;
    const indices = pairs ? pairs[i] : [i];
    get("page").textContent = pairs ?
      indices.map(n => n == null ? ui("Blank","空白") : n+1).join(" | ") : (i+1)+" / "+count;
    zoom?.abort();
    zoom = new AbortController();
    const {signal} = zoom;
    const stage = document.getElementById("ps-canvas");
    stage.classList.toggle("two",!!pairs && !spec);
    stage.replaceChildren();
    let target = stage;
    if (spec) {
      target = document.createElement("div");
      target.className = "ps-paper";
      target.style.aspectRatio = spec.width+" / "+spec.height;
      target.style.width = "min(100%, "+(70*spec.width/spec.height)+"vh)";
      target.style.gridTemplateColumns = "repeat("+spec.columns+",minmax(0,1fr))";
      target.style.gridTemplateRows = "repeat("+spec.rows+",minmax(0,1fr))";
      stage.append(target);
    }
    try {
      await Promise.all(indices.map(async index => {
        if (index == null) {
          const blank = document.createElement("span");
          blank.textContent = ui("Blank","空白");
          target.append(blank);
          return;
        }
        const canvas = document.createElement("canvas");
        target.append(canvas);
        await drawPage(sources,plan.pages[index],canvas,spec ? Math.round(1800/Math.max(spec.columns,spec.rows)) : pairs ? 1280 : 1800,signal,!!spec);
        if (!signal.aborted) canvas.dataset.painted = "yes";
      }));
    } catch {
      if (!signal.aborted) {
        zoom.abort();
        stage.textContent = ui("Preview failed","無法預覽");
      }
    }
  }
  function annotate(imprint=null) {
    const at=plan.selection[0],page=plan.pages[at];
    editPage(root,sources,page,at+1,ui,marks=>{
      if(plan.pages[at]!==page) throw new Error("changed");
      plan.markup(at,marks);
      dirty=true;
      render();
    },imprint).catch(explain);
  }
  get("ink").onclick = () => annotate();
  async function createMark(initial=null){
    try{
      const {openMaker}=await import("./maker.mjs");
      if(busy || root.querySelector("dialog[open]")) return;
      const destination=()=>({count:plan.pages.length,page:(plan.selection[0]??0)+1,sample});
      await openMaker(root,ui,download,destination(),(mark,at)=>{
        if(busy || !plan.pages[at]) return explain(Error("page"));
        choose(at,false,false);
        annotate(mark);
      },initial,{
        async load(file){
          if((!sample && plan.pages.length) || /\.pdfstudio$/i.test(file.name))
            throw Error(ui("Choose a PDF file.","請選擇 PDF 檔案。"));
          if(sample && changed() && !confirm(ui("Replace this edited sample?","取代編輯過的範例？")))
            throw Error(ui("Cancelled","已取消"));
          if(!await load([file])) throw Error(get("status").textContent);
          return destination();
        },
        cancel:()=>reading?.abort()
      });
    }catch{notice(ui("Could not load the seal editor. Reload and retry.","無法載入製章工具，請重新整理後重試。"),true);}
  }
  get("seal").onclick=()=>createMark();
  document.getElementById("custom-seal")?.addEventListener("click",()=>createMark({
    text:"春日平安",font:document.querySelector("select#seal-face option:checked").getAttribute("value"),
    shape:document.querySelector('input[name="seal-shape"]:checked').getAttribute("value")
  }));
  get("preview").onclick = () => inspect(plan.selection[0]);
  get("back").onclick = () => inspect(position-1,proofPairs,printSpec);
  get("forward").onclick = () => inspect(position+1,proofPairs,printSpec);
  get("zoom").onclick = () => get("canvas").classList.toggle("zoom");
  get("close").onclick = () => view.close();
  view.onclose = () => {
    zoom?.abort();
    printSpec = proofPairs = null;
    get("canvas").classList.remove("zoom");
    get("canvas").replaceChildren();
  };
  view.onkeydown = e => {
    if (e.key === "ArrowLeft") get("back").click();
    if (e.key === "ArrowRight") get("forward").click();
  };
  root.onkeydown = e => {
    if (root.querySelector("dialog[open]")) return;
    if (workflow?.dialog.open || packet.open || view.open || e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || busy) return;
    const command = e.metaKey || e.ctrlKey;
    if (command && e.key.toLowerCase() === "z") {
      e.preventDefault();
      get(e.shiftKey ? "redo" : "undo").click();
    }
    if (e.key === "Delete" && grid.contains(/** @type {Node} */ (e.target))) {
      get("delete").click();
      grid.children[plan.selection[0]]?.querySelector("button").focus();
    }
  };

  function exportPages() {
    return get("scope").value === "selection" ? plan.selection.map(i => plan.pages[i]) : plan.pages;
  }
  async function compose(signal) {
    return composePdf(sources,exportPages(),layouts.value,signal);
  }
  if (root.hasAttribute("data-local")) {
    const catalogue = window.pdfCatalogue;
    catalogue.then(data => {
      if (!data) return;
      const button = get("send");
      window.DocResults.wire(data, {button, compose, leave() { savedProject = undefined; dirty = false; }});
      button.hidden = false;
    });
  }
  get("export").onclick = () => exportDocument(false);
  get("share").onclick = () => exportDocument(true);
  async function exportDocument(imagesOnly) {
    if (busy || get("export").disabled) return;
    if (imagesOnly && !window.confirm(ui(
      "Download an image-only copy? This removes text search, links, attachments and signatures. Review visible content before sharing. Text can still be read by OCR.",
      "下載純影像副本？副本會移除文字搜尋、連結、附件與數位簽章。畫面上的文字仍可用 OCR 辨識，分享前請逐頁確認。"
    ))) return;
    const selection = get("scope").value === "selection";
    const controller = new AbortController();
    reading = controller;
    const timer = setTimeout(() => controller.abort(new DOMException("Timeout","TimeoutError")),120000);
    busy = true;
    controls();
    notice(ui("Preparing PDF…","正在輸出 PDF…"));
    let failure;
    try {
      if (imagesOnly) {
        const copy = await imageCopy(sources,exportPages(),layouts.value,controller.signal, (n,total) =>
          notice(ui(`Rendering page ${n} of ${total}…`,`正在輸出影像 ${n} / ${total}…`)));
        controller.signal.throwIfAborted();
        download(copy, "share.pdf");
        return;
      }
      download(await compose(controller.signal),layouts.value === "pages" ? "studio.pdf" : /-[0-9]$/.test(layouts.value) ? "handout.pdf" : "booklet.pdf");
      if (!selection && layouts.value === "pages") dirty = false;
    } catch (error) { failure = error; }
    finally {
      clearTimeout(timer);
      reading = null;
      busy = false;
      controls();
      if (failure) explain(failure);
    }
  }
  window.addEventListener("beforeunload", e => {
    if (workflow?.running || (!sample && changed())) { e.preventDefault(); e.returnValue = true; }
  });
}
mount().catch(() => {
  root.textContent = ui("Page Studio could not open. Reload to retry.","工作台未能載入，請重新整理。");
});
