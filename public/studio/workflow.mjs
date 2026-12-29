import {collectResults} from "./archive.mjs";
import {maxBytes,openSource,drawPage,abortable} from "./engine.mjs";
import {runPipeline,validatePipeline,pipelineChoices,pipelineFields,pipelineTools} from "./pipeline.mjs";
import {browserCatalogue,runBrowserPipeline} from "./browser-pipeline.mjs";

const get = id=>/** @type {HTMLButtonElement} */(document.getElementById("wf-"+id));
const input = id=>/** @type {HTMLInputElement} */(document.getElementById("wf-"+id));
const create = (tag,text="")=>Object.assign(document.createElement(tag),{textContent:text});

function setting(field,options,label) {
  const {key,type,choices} = field;
  const value = options[key] ?? field.default;
  if (type==="multi") {
    const group = document.createElement("fieldset");
    group.append(create("legend",label(field)));
    for (const choice of choices) {
      const item = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = value.includes(choice.value);
      box.onchange = ()=> {
        const selected = new Set(options[key] ?? value);
        if (box.checked) selected.add(choice.value);
        else selected.delete(choice.value);
        options[key] = [...selected];
      };
      item.append(box,label(choice));
      group.append(item);
    }
    return group;
  }
  const row = document.createElement("label");
  row.append(label(field));
  if (type==="select") {
    const select = document.createElement("select");
    select.className = "input";
    for (const choice of pipelineChoices(field)) select.add(new Option(label(choice),choice.value));
    select.value = value;
    select.onchange = ()=>{ options[key] = select.value; };
    row.append(select);
  } else {
    const control = document.createElement("input");
    control.type = type;
    if (type==="checkbox") {
      control.checked = value;
      control.onchange = ()=>{ options[key] = control.checked; };
      row.prepend(control);
    } else {
      control.className = "input";
      control.placeholder = field.placeholder || "";
      if (type==="number") {
        control.min = field.min;
        control.max = field.max;
        control.step = key==="width" ? "0.1" : "1";
      } else control.maxLength = field.maxLength ?? 1024;
      control.value = value ?? "";
      control.oninput = ()=>{ options[key] = type==="number" ? control.valueAsNumber : control.value; };
      row.append(control);
    }
  }
  return row;
}

function warning({report,tool}) {
  if (tool==="scan-repair") return true;
  if (tool==="submission-check") return report?.issues!==0;
  if (tool==="deident") {
    const scan = report?.privacy;
    return !scan || !!(scan.images || scan.remaining || scan.empty || scan.outside);
  }
  const ranges = report?.ocr?.[0]?.ranges;
  return tool==="pdf-ocr" && (!ranges || Object.keys(ranges).some(key=>!["recognized","existing"].includes(key)));
}

// Keep coverage and retry guidance attached to the exact PDF, even without a review pause.
function quality(details,ui) {
  const {tool,report,index} = details;
  const panel = document.createElement("details");
  panel.className = "wf-quality";
  const caption = {
    "scan-repair":ui("Scan repair","掃描修復"),
    "pdf-ocr":ui("OCR coverage","辨識覆蓋範圍"),
    "deident":ui("Redaction check","塗銷複核"),
    "submission-check":ui("Pre-submission check · PDF unchanged","送件前檢核 · 未變更檔案")
  }[tool];
  panel.open = warning(details);
  panel.classList.toggle("attention",panel.open);
  panel.append(create("summary",(index+1)+" · "+caption+(panel.open ? ui(" · Review required"," · 請複核") : "")));
  const label = value=>typeof value==="object" ? ui(value.en,value.zh) : String(value);
  const body = create("div");
  for (const section of report.sections) {
    if (section.type==="table" && tool!=="scan-repair" && !["What to fix","Pages to review","Text coverage"].includes(section.title.en)) continue;
    body.append(create("strong",label(section.title)));
    if (section.text) body.append(create("p",label(section.text)));
    for (const row of section.rows ?? []) {
      body.append(create("div",row.slice(section.type==="table" && tool!=="scan-repair" ? 1 : 0).map(label).join(" · ")));
    }
  }
  panel.append(body);
  return panel;
}

const hasReport = ({tool})=>["scan-repair","pdf-ocr","deident","submission-check"].includes(tool);

// Paint a fresh pair before accepting approval. Page counts can change at every step.
async function compare(before,after,signal,ui,details) {
  const sources = [];
  const proof = get("proof");
  const approve = get("approve");
  const previous = get("prev");
  const next = get("next");
  const timeout = ()=>AbortSignal.any([signal,AbortSignal.timeout(60000)]);
  try {
    for (const file of [before,after]) sources.push(await openSource(file,timeout()));
    const total = Math.max(...sources.map(source=>source.pdf.numPages));
    let position = 0;
    for (;;) {
      previous.disabled = next.disabled = approve.disabled = true;
      const pair = [];
      const draw = timeout();
      for (const [index,source] of sources.entries()) {
        const fig = document.createElement("figure");
        const count = source.pdf.numPages;
        fig.append(create("figcaption",(index ? ui("After","處理後") : ui("Before","處理前"))+" · "+count));
        if (position<count) {
          const canvas = document.createElement("canvas");
          await drawPage([source],{source:0,index:position,angle:0},canvas,1080,draw);
          fig.append(canvas);
        } else fig.append(ui("No corresponding page","無對應頁"));
        pair.push(fig);
      }
      if (hasReport(details)) pair.unshift(quality(details,ui));
      if (details.tool==="pdf-ocr") {
        const page = await abortable(sources[1].pdf.getPage(position+1),draw);
        const text = await abortable(page.getTextContent(),draw);
        const extracted = text.items.map(item=>item.str+(item.hasEOL ? "\n" : " ")).join("").trim();
        const confidence = details.report.ocr[0].confidence[position+1];
        const caption = ui("Searchable text","可搜尋文字")+(confidence!=null ? " · "+ui("Confidence ","信心 ")+confidence+"%" : "");
        const reading = document.createElement("details");
        reading.className = "wf-quality";
        reading.open = true;
        const content = create("pre",extracted || ui("No selectable text","無可選取文字"));
        content.className = "wf-extracted";
        reading.append(create("summary",caption),content);
        pair.push(reading);
      }
      const jump = document.createElement("input");
      const go = document.createElement("button");
      if (total>1) {
        const line = create("div");
        line.className = "wf-line wf-jump";
        jump.className = "input";
        jump.type = "number";
        jump.min = "1";
        jump.max = String(total);
        jump.required = true;
        jump.value = String(position+1);
        jump.setAttribute("aria-label",ui("Page number","頁碼"));
        go.textContent = ui("Go to page","跳頁");
        line.append(jump,go);
        pair.push(line);
      }
      proof.replaceChildren(...pair);
      get("reviewer").hidden = approve.hidden = false;
      get("page").textContent = (position+1)+" / "+total+" · "+ui("Output","輸出")+" "+Math.min(position+1,sources[1].pdf.numPages)+" / "+sources[1].pdf.numPages;
      previous.disabled = position===0;
      next.disabled = position===total-1;
      approve.disabled = false;
      const step = await abortable(new Promise(resolve=>{
        go.onclick = ()=>{
          const offset = jump.valueAsNumber-1-position;
          if (jump.reportValidity() && offset) resolve(offset);
        };
        previous.onclick = ()=>resolve(-1);
        next.onclick = ()=>resolve(1);
        approve.onclick = ()=>resolve(0);
      }),signal);
      if (!step) return true;
      position += step;
    }
  } finally {
    approve.hidden = get("reviewer").hidden = true;
    previous.onclick = next.onclick = approve.onclick = null;
    proof.replaceChildren();
    await Promise.allSettled(sources.map(source=>abortable(source.pdf.loadingTask.destroy(),AbortSignal.timeout(5000))));
  }
}

export function mountWorkflow({ui,server,compose,append,download,canCompose,description}) {
  const dialog = /** @type {HTMLDialogElement} */(document.getElementById("wf-dialog"));
  const preset = /** @type {HTMLSelectElement} */(document.getElementById("wf-preset"));
  const execution = /** @type {HTMLFieldSetElement} */(document.getElementById("wf-execution"));
  execution.hidden = !server;
  const preference = "pdf-studio.browserOnly";
  let catalogue = server || browserCatalogue;
  try {
    if (server && sessionStorage.getItem(preference)==="1") catalogue = browserCatalogue;
  } catch { /* Storage is optional. The choice still lasts until the page closes. */ }
  const local = ()=>catalogue===browserCatalogue;
  const spec = id=>catalogue.tools.find(tool=>tool.id===id);
  const tools = ()=>pipelineTools.filter(id=>spec(id)?.ready && spec(id).accepts.includes("pdf") &&
    !spec(id).limits?.some(limit=>limit.level==="blocked"));
  let available = tools();
  const label = item=>ui(item.en,item.zh);
  const presets = [
    ["privacy","Redact & check","去識別化與送檢",["deident","submission-check"]],
    ["repair","Repair scans & recognize text","掃描修復與文字辨識",["scan-repair","pdf-ocr"]],
    ["scan","Searchable scans","掃描件辨識與編頁",["pdf-ocr","pdf-page-size","pdf-pageno"]],
    ["share","Number & compress","編頁並壓縮",["pdf-pageno","pdf-compress"]],
    ["fold","Rotate & bind","旋轉後裝訂",["pdf-rotate","pdf-booklet"]],
    ["handout","Handouts","列印講義",["pdf-nup"]],
  ];
  const supported = ()=>presets.filter(item=>/** @type {string[]} */(item[3]).every(id=>available.includes(id)));
  const make = tool=>({tool,options:tool==="deident" ? {clearProperties:true,style:"remove"} : {}});
  const notices = new WeakMap();
  const needsReview = file=>notices.get(file)?.reports.some(warning);
  const reviewMessage = ui("Review required. Check the reports before sharing.","請先複核報告，再分享檔案。");
  const recipe = id=>/** @type {string[]} */(supported().find(row=>row[0]===id)?.[3] ?? [available[0]]).map(make);
  const initial = ()=>recipe(local() ? "fold" : "share");
  const drafts = new Map();
  let steps = initial();
  let running;
  let batch = [];
  let batchPlan;
  let current;
  let discarded = 0;
  function status(text,error=false) {
    get("status").textContent = text;
    get("status").classList.toggle("error",error);
  }
  function explain(e) {
    const cause = e.name==="AbortError" ? ui("Cancelled","已取消") :
      e.name==="TimeoutError" ? (local() ? ui("Timed out. Try a smaller PDF.","已逾時，請嘗試較小的 PDF。") :
        ui("Timed out. Check recent jobs before retrying.","已逾時，重試前請檢查作業紀錄。")) :
      ({
        terminal:ui("Place the pre-submission check last","送件前檢核必須是最後一步"),
        option:ui("Check this setting","請檢查設定"),unavailable:ui("Unavailable step","步驟無法在此執行"),
        plan:ui("Invalid workflow settings","流程設定無效"),file:ui("Cannot read this PDF","無法讀取這份 PDF"),
        limit:ui("File or page limit exceeded","超過檔案或頁數上限"),network:ui("Connection lost","連線中斷"),
        unconfirmed:ui("Check job history before retrying","無法確認送出結果，重試前請查看作業紀錄"),
        auth:ui("Sign in again","請重新登入"),form:ui("Flatten forms first","請先固定表單欄位"),
        result:ui("Invalid output","輸出檔無效"),expired:ui("Result expired","結果已到期"),
        failed:e.message
      }[e.code || e.message] || ui("Could not process PDF","無法處理 PDF"));
    return (Number.isInteger(e.index) ? ui("Step ","步驟 ")+(e.index+1)+" · " : "")+cause+(e.field ? " · "+e.field : "");
  }
  function render() {
    get("steps").replaceChildren(...steps.map(({tool,options},i)=>{
      const row = document.createElement("li");
      const line = create("div");
      line.className = "wf-line";
      const select = document.createElement("select");
      select.className = "wf-tool input";
      select.setAttribute("aria-label",ui("Step ","步驟 ")+(i+1));
      for (const id of available) select.add(new Option(label(spec(id)),id));
      select.value = tool;
      select.onchange = ()=>{ steps[i] = make(select.value); render(); };
      line.append(select);
      for (const [move,delta,caption] of /** @type {[string,number,string][]} */([
        ["up",-1,ui("↑ Up","↑ 上移")],["down",1,ui("↓ Down","↓ 下移")],["remove",0,ui("Remove","移除")]
      ])) {
        const action = document.createElement("button");
        action.textContent = caption;
        action.dataset.move = move;
        action.disabled = delta ? !steps[i+delta] : steps.length===1;
        action.onclick = ()=>{
          const [entry] = steps.splice(i,1);
          if (delta) steps.splice(i+delta,0,entry);
          render();
        };
        line.append(action);
      }
      const fields = create("div");
      fields.className = "wf-fields";
      for (const key of pipelineFields[tool]) fields.append(setting(spec(tool).options.find(f=>f.key===key),options,label));
      row.append(line,fields);
      return row;
    }));
    get("add").disabled = steps.length>=8;
    preset.value = "";
  }
  function showPlan() {
    input("browser").checked = local();
    input("server").checked = !local();
    preset.replaceChildren(new Option(ui("Choose a preset…","選擇範本…"),""));
    preset.options[0].disabled = true;
    for (const [id,en,zh] of supported()) preset.add(new Option(ui(en,zh),String(id)));
    refresh();
    render();
  }

  // Keep edits separate. An 8-up server plan, for example, has no browser equivalent.
  function switchTo(target) {
    if (target===catalogue || running || batchPlan) return;
    drafts.set(catalogue,steps);
    catalogue = target;
    available = tools();
    if (drafts.has(target)) steps = drafts.get(target);
    else {
      try { steps = validatePipeline(steps,target); }
      catch (e) {
        if (!e.code) throw e;
        steps = initial();
      }
    }
    try {
      if (local()) sessionStorage.setItem(preference,"1");
      else sessionStorage.removeItem(preference);
    } catch { /* The in-memory runner remains authoritative. */ }
  }
  execution.onchange = ()=>{
    if (!server || execution.disabled) return;
    switchTo(input("browser").checked ? browserCatalogue : server);
    showPlan();
    status(ui("Review the steps for this mode. Switch back to resume the other settings.",
      "請確認此模式的步驟。切回原模式即可繼續使用原設定。"));
  };
  preset.onchange = ()=>{ steps = recipe(preset.value); render(); };
  get("add").onclick = ()=>{
    steps.push(make(available[0]));
    render();
    get("steps").lastElementChild.querySelector("select").focus();
  };
  get("save").onclick = ()=>{
    try {
      const plan = validatePipeline(steps,catalogue);
      const data = {version:1,steps:plan,browserOnly:local() || undefined};
      download(new Blob([JSON.stringify(data,null,2)],{type:"application/json"}),"pdf-workflow.json");
      status(local() ? ui("Browser-only settings saved.","已儲存僅限瀏覽器的設定。") :
        ui("Settings include any watermark and footer text.","設定檔包含浮水印及頁尾文字。"));
    } catch(e) { status(explain(e),true); }
  };
  get("import").onclick = ()=>input("settings").click();
  input("settings").onchange = async ()=>{
    const file = input("settings").files[0];
    if (!file) return;
    input("settings").value = "";
    if (running || batchPlan || get("config").inert) return;
    execution.disabled = get("config").inert = true;
    try {
      if (file.size>65536) throw new Error("plan");
      const data = JSON.parse(await file.text());
      if (data?.version!==1 || (data.browserOnly!==undefined && typeof data.browserOnly!=="boolean")) throw new Error("plan");
      // A settings file can tighten privacy, never authorize an upload.
      const target = data.browserOnly ? browserCatalogue : catalogue;
      const imported = validatePipeline(data.steps,target);
      switchTo(target);
      steps = imported;
      showPlan();
      status(ui("Settings loaded. Review before running.","已讀取設定，執行前請確認。"));
    } catch(e) {
      const note = local() && (e.code==="unavailable" || e.code==="option") ?
        ui(" · Not supported in this browser. Settings unchanged."," · 瀏覽器不支援此設定，保留原步驟。") : "";
      status(explain(e.code ? e : new Error("plan"))+note,true);
    }
    finally { execution.disabled = get("config").inert = false; }
  };
  function showResult(file,name,entry=null) {
    const row = create("div");
    row.className = "wf-line";
    const save = document.createElement("button");
    save.className = "wf-download";
    save.textContent = ui("Download","下載");
    save.onclick = ()=>download(file,name);
    const add = document.createElement("button");
    add.className = "wf-append";
    add.textContent = ui("Append to Studio","附加至工作台");
    add.onclick = async ()=>{
      dialog.close();
      await append(new File([file],name,{type:"application/pdf"}));
    };
    const {reports,browserOnly} = notices.get(file);
    row.append(create("strong",name+" · "+Math.ceil(file.size/1024)+" KiB"));
    // A previously downloaded result can outlive a change of runner.
    if (server) row.append(create("small",browserOnly ? ui("Browser only","僅限瀏覽器") : ui("This server","此主機")));
    row.append(save,add);
    if (entry) {
      const remove = document.createElement("button");
      remove.textContent = ui("Release","釋放");
      remove.onclick = ()=>{
        if (!confirm(ui("Discard this output from memory?","從記憶體釋放這份結果？"))) return;
        batch.splice(batch.indexOf(entry),1);
        discarded++;
        refresh();
      };
      row.append(remove);
    }
    get("results").append(row);
    for (const details of reports) get("results").append(quality(details,ui));
  }
  function pending(entry) {
    const row = create("div");
    row.className = "wf-line";
    row.append(create("strong",entry.file.name),entry.error || ui("Waiting","等待中"));
    if (entry.error) {
      const replace = document.createElement("input");
      replace.type = "file";
      replace.accept = "application/pdf,.pdf";
      replace.className = "wf-replace";
      replace.hidden = true;
      const change = document.createElement("button");
      change.textContent = ui("Replace file","更換檔案");
      change.onclick = ()=>replace.click();
      replace.onchange = ()=>{
        const replacement = replace.files[0];
        replace.value = "";
        if (!replacement || running) return;
        if (batch.reduce((sum,item)=>sum+(item===entry ? replacement.size : (item.file?.size || 0)),0)>maxBytes) {
          return status(explain(new Error("limit")),true);
        }
        entry.file = replacement;
        entry.error = "";
        refresh();
      };
      row.append(change,replace);
    }
    get("results").append(row);
  }
  function refresh() {
    const from = batch.length ? ui("Separate files, original pages","各檔獨立處理，使用原頁面") : description();
    get("mode").textContent = from+" · "+(local() ?
      ui("Processed in this browser. No uploads or server jobs. Printing removes annotations and links.",
        "完全在瀏覽器內處理，不上傳或建立主機作業。列印排版會移除註解與連結。") :
      ui("Run sends the PDF to this server. Intermediate results appear in job history.","執行時會將 PDF 送至此主機，中間結果會留在作業紀錄。"));
    execution.disabled = !!running || !!batchPlan || get("config").inert;
    get("results").replaceChildren();
    if (current) showResult(current,"studio-result.pdf");
    const done = batch.filter(entry=>entry.output).length;
    get("count").textContent = batch.length ? ui("Processed ","已處理 ")+done+" / "+batch.length : ui("12 files · 60 MiB","12 份 · 60 MiB");
    get("zip").hidden = !done;
    get("clear").hidden = !current && !batch.length && !batchPlan;
    get("choose").disabled = !!batchPlan;
    get("run").disabled = !batch.length && !canCompose();
    get("config").hidden = get("run").hidden = !!running || !!batchPlan;
    get("retry").hidden = !!running || !batchPlan || batch.length===done;
    for (const entry of batch) {
      if (entry.output) showResult(entry.output,entry.name,entry);
      else pending(entry);
    }
  }
  function clear() {
    batch = [];
    batchPlan = null;
    current = null;
    discarded = 0;
    status("");
    refresh();
  }
  get("clear").onclick = clear;
  get("choose").onclick = ()=>input("batch").click();
  input("batch").onchange = ()=>{
    const files = [...input("batch").files];
    input("batch").value = "";
    if (!files.length || running || batchPlan) return;
    if (files.length>12 || files.reduce((n,f)=>n+f.size,0)>maxBytes) {
      return status(ui("Choose up to 12 PDFs and 60 MiB in total.","最多選擇 12 份 PDF，合計 60 MiB。"),true);
    }
    clear();
    batch = files.map((file,index)=>({file,index}));
    refresh();
  };
  async function execute(file,plan,signal,prefix="") {
    let before = file;
    const reports = [];
    const run = local() ? runBrowserPipeline : runPipeline;
    const output = await run(file,plan,{catalogue,signal,
      onReport:details=>{ if (hasReport(details)) reports.push(details); },
      onProgress:({index,total,status:phase,tool,percent})=>{
        const verb = {
          running:ui("Processing","處理中"),queued:ui("Queued","等待中"),review:ui("Review","請比對"),
          uploading:ui("Sending PDF","傳送中"),staging:ui("Preparing","準備中"),done:ui("Done","已完成")
        }[phase];
        status(prefix+(index+1)+" / "+total+" · "+label(spec(tool))+" · "+verb+(Number.isFinite(percent) ? " "+percent+"%" : ""));
      },
      review:input("review").checked ? async (current,details)=>{
        const accepted = await compare(before,current,signal,ui,details);
        before = current;
        return accepted;
      } : undefined,
    });
    notices.set(output,{reports,browserOnly:local()});
    return output;
  }
  function lock(active) {
    execution.disabled = active || !!batchPlan;
    get("source").hidden = active;
    get("retry").hidden = get("run").hidden = get("config").hidden = active;
    get("results").inert = active;
    get("cancel").hidden = !active;
    get("close").disabled = active;
  }
  function invalidate() {
    if (!current) return;
    current = null;
    get("results").replaceChildren();
  }
  async function start() {
    if (running || get("config").inert) return;
    running = new AbortController();
    const {signal} = running;
    invalidate();
    lock(true);
    try {
      const plan = batchPlan ?? validatePipeline(steps,catalogue);
      status(ui("Preparing PDF…","準備 PDF…"));
      if (!batch.length) {
        const file = await compose(AbortSignal.any([signal,AbortSignal.timeout(120000)]));
        current = await execute(file,plan,signal);
        if (needsReview(current)) status(reviewMessage,true);
        return;
      }
      batchPlan = plan;
      let bytes = batch.reduce((sum,item)=>sum+(item.output?.size || 0),0);
      for (const item of batch) {
        if (item.output) continue;
        signal.throwIfAborted();
        const prefix = (item.index+1)+"/"+(batch.length+discarded)+" · "+item.file.name+" · ";
        try {
          const output = await execute(item.file,plan,signal,prefix);
          if (bytes+output.size>maxBytes) {
            item.error = ui("Download and release finished files to free space.","請先下載並釋放完成的檔案以騰出空間。");
            continue;
          }
          item.output = output;
          item.name = (item.index+1)+"-"+item.file.name.replace(/[.]pdf$/i,"")+"-result.pdf";
          bytes += output.size;
          item.file = null;
        } catch(error) {
          if (signal.aborted || error.name==="AbortError") throw error;
          item.error = explain(error);
          if (["unconfirmed","auth","network"].includes(error.code)) break;
        } finally { refresh(); }
      }
      const incomplete = batch.some(entry=>!entry.output);
      if (incomplete) status(ui("Review unfinished files below.","請檢查未完成的檔案。"),true);
      else if (batch.some(entry=>needsReview(entry.output))) status(reviewMessage,true);
      else status(ui("All PDFs ready","所有 PDF 已完成"));
    } catch (error) { status(explain(error),error.name!=="AbortError"); }
    finally { running = null; lock(false); refresh(); }
  }
  get("run").onclick = get("retry").onclick = start;
  get("zip").onclick = async ()=>{
    if (running) return;
    running = new AbortController();
    lock(true);
    status(ui("Preparing archive…","正在製作壓縮檔…"));
    try {
      const files = batch.filter(entry=>entry.output);
      const zip = await collectResults(files,AbortSignal.any([running.signal,AbortSignal.timeout(120000)]));
      download(zip,"studio-pdfs.zip");
      status(ui("PDFs in archive: ","已打包 PDF 份數：")+files.length);
    } catch(error) { status(explain(error),error.name!=="AbortError"); }
    finally { running = null; lock(false); refresh(); }
  };
  get("cancel").onclick = ()=>running?.abort();
  dialog.oncancel = event=>{ if (running) { event.preventDefault(); running.abort(); } };
  get("close").onclick = ()=>dialog.close();
  get("open").onclick = ()=>{
    showPlan();
    status("");
    dialog.showModal();
    dialog.scrollTop = 0;
  };
  return {dialog,invalidate,get running(){return Boolean(running);}};
}
