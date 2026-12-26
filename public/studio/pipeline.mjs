import {abortable, maxBytes} from "./engine.mjs";

// Each step transforms one PDF or audits the final output without changing its bytes.
// Keep passwords, arbitrary outputs and actions with side effects out of recipes.
export const pipelineFields = {
  "scan-repair":["pages","perspective","deskew","whiten","trimEdges"],
  "pdf-ocr":["languages","skipPagesWithText","pages"],
  "deident":["detect","style","blackBars","clearProperties"],
  "submission-check":["pageSize","detect"],
  "pdf-rotate":["angle"],
  "pdf-page-size":["paper","orientation","fit"],
  "pdf-border":["style","colour","width"],
  "pdf-watermark":["text","colour","opacity"],
  "pdf-pageno":["footerCenter","startAt","skipFirst"],
  "pdf-compress":["imageDpi","quality","grayscale"],
  "pdf-nup":["perSheet","paper"],
  "pdf-booklet":["binding","paper"],
};
export const pipelineTools = Object.keys(pipelineFields);

function problem(code,index,detail="",field="") {
  return Object.assign(new Error(typeof detail==="string" && detail || code),{code,index,field});
}

// Shared recipes cannot carry coordinates specific to one photograph.
export function pipelineChoices(field) {
  return field.key==="perspective" ? field.choices.filter(item=>["off","auto"].includes(item.value)) : field.choices;
}

function setting(field,value,index) {
  const {type,key,choices,min,max} = field;
  if (type==="checkbox" && typeof value==="boolean") return value;
  if (type==="number" && Number.isFinite(value) &&
    (key==="width" || Number.isSafeInteger(value)) &&
    !(value<min || value>max)) return value;
  if (type==="text" && typeof value==="string" && value.trim() && value.length<=(field.maxLength ?? 1024)) return value;
  if (type==="select" && (typeof value==="string" || typeof value==="number")) {
    const choice = pipelineChoices(field).find(item=>String(item.value)===String(value));
    if (choice) return choice.value;
  }
  if (type==="multi" && Array.isArray(value) && value.length && value.length<=choices.length &&
    new Set(value).size===value.length && value.every(v=>choices.some(item=>item.value===v))) return [...value];
  throw problem("option",index,"",key);
}

export function validatePipeline(steps,catalogue) {
  if (!Array.isArray(steps) || !steps.length || steps.length>8) throw problem("plan",0);
  return Array.from(steps,(step,index)=>{
    const tool = step?.tool;
    const spec = catalogue?.tools?.find(item=>item.id===tool);
    const blocked = spec?.limits?.find(limit=>limit.level==="blocked");
    if (!pipelineTools.includes(tool) || !spec?.ready || !spec.accepts.includes("pdf") || blocked) {
      const lang = globalThis.document?.documentElement.lang.startsWith("zh") ? "zh" : "en";
      throw problem("unavailable",index,blocked?.[lang]);
    }
    if (tool==="submission-check" && index!==steps.length-1) throw problem("terminal",index);
    const supplied = step.options === undefined ? {} : step.options;
    const keys = pipelineFields[tool];
    if (!supplied || typeof supplied!=="object" || Array.isArray(supplied) ||
      Object.keys(supplied).some(key=>!keys.includes(key))) throw problem("option",index);
    const options = {};
    for (const key of keys) {
      const field = spec.options.find(entry=>entry.key===key);
      if (!field) throw problem("unavailable",index);
      options[key] = setting(field,Object.hasOwn(supplied,key) ? supplied[key] : field.default,index);
    }
    return {tool,options};
  });
}

const root = "/api/apps/doctools";
const uploadId = id=>typeof id==="string" && /^[a-f0-9]{32}$/.test(id);
const jobId = id=>typeof id==="string" && /^dj-[a-f0-9]{32}$/.test(id);

async function request(path,index,init,output=null) {
  try {
    const response = await fetch(root+path,{...init,redirect:"error",cache:"no-store",mode:"same-origin"});
    const file = response.ok && output;
    const limit = file ? file.bytes : 1024*1024;
    const reader = response.body?.getReader();
    if (!reader) throw problem("result",index);
    const parts = [];
    let size = 0;
    while (true) {
      const {done,value} = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size>limit) {
        void reader.cancel().catch(()=>{});
        throw problem("limit",index);
      }
      parts.push(value);
    }
    if (file) {
      const pdf = new File(parts,file.name,{type:"application/pdf"});
      if (size!==file.bytes || await pdf.slice(0,5).text()!=="%PDF-") throw problem("result",index);
      return pdf;
    }
    let data;
    try { data = JSON.parse(await new Blob(parts).text()); }
    catch { if (response.ok) throw problem("result",index); }
    if (!response.ok) {
      const code = {400:"option",401:"auth",403:"auth",404:"expired",410:"expired",413:"limit",415:"file"};
      throw problem(code[response.status] || "failed",index,data?.error);
    }
    return data;
  } catch (error) {
    init.signal.throwIfAborted();
    if (error.index===index) throw error;
    throw problem("network",index);
  }
}

// A cancelled worker may still be winding down. Its inputs remain protected by
// the server lease until safe to expire. Reclaim completed inputs immediately.
async function cleanup(path,method) {
  try {
    await request(path,0,{method,signal:AbortSignal.timeout(5000)});
  } catch (error) {
    console.warn("Pipeline cleanup failed",error.code || error.name);
  }
}

function cancel(id) {
  if (jobId(id)) return cleanup("/jobs/"+id+"/cancel","POST");
}

async function execute(step,upload,index,signal,notify) {
  const deadline = AbortSignal.any([signal,AbortSignal.timeout(35*60*1000)]);
  deadline.throwIfAborted();
  // Never resubmit a job whose acknowledgement was lost. If the user cancels
  // during admission, keep listening for the ID so we can cancel that job too.
  const admission = request("/jobs",index,{
    method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...step,uploadIds:[upload.id]}),signal:AbortSignal.timeout(30000),
  });
  let job;
  try { job = await abortable(admission,deadline); }
  catch (error) {
    if (deadline.aborted) {
      void admission.then(late=>cancel(late?.id),()=>{});
      throw deadline.reason;
    }
    if (error.name==="TimeoutError" || ["network","result"].includes(error.code)) throw problem("unconfirmed",index);
    await cleanup("/uploads/"+upload.id,"DELETE");
    throw error;
  }
  const id = job?.id;
  if (!jobId(id)) throw problem("unconfirmed",index);
  let delay = 150;
  try {
    while (true) {
      deadline.throwIfAborted();
      if (job?.id!==id || job.tool!==step.tool) throw problem("result",index);
      if (["done","failed","interrupted","cancelled"].includes(job.status)) break;
      if (job.status!=="queued" && job.status!=="running") throw problem("result",index);
      notify(job.status,job);
      let timer;
      try { await abortable(new Promise(resolve=>{timer=setTimeout(resolve,delay);}),deadline); }
      finally { clearTimeout(timer); }
      delay = Math.min(1500,delay*1.5);
      job = await request("/jobs/"+id,index,{signal:AbortSignal.any([deadline,AbortSignal.timeout(30000)])});
    }
  } catch (error) {
    await cancel(id);
    throw error;
  }
  await cleanup("/uploads/"+upload.id,"DELETE");
  signal.throwIfAborted();
  if (job.status==="cancelled") throw new DOMException("Cancelled","AbortError");
  if (job.status!=="done") throw problem("failed",index,job.error);
  return job;
}

/** Run an immutable plan. Optional review must explicitly accept every preview. */
export async function runPipeline(file,steps,config) {
  const {catalogue,signal=new AbortController().signal,onProgress,review} = config;
  signal.throwIfAborted();
  const plan = validatePipeline(steps,catalogue);
  if (!(file instanceof Blob)) throw problem("file",0);
  if (file.size>maxBytes) throw problem("limit",0);
  if (await abortable(file.slice(0,5).text(),signal)!=="%PDF-") throw problem("file",0);
  let source = "/uploads?name="+encodeURIComponent(file instanceof File ? file.name : "studio.pdf");
  let bytes = file.size;
  let pdf = file;
  const headers = catalogue.draftScope ? {"X-Studio-Scope":catalogue.draftScope} : undefined;
  for (const [index,step] of plan.entries()) {
    const info = {index,total:plan.length,tool:step.tool};
    const notify = (status,job=null)=>onProgress?.({...info,status,jobId:job?.id,percent:job?.percent,message:job?.message});
    const transfer = ()=>AbortSignal.any([signal,AbortSignal.timeout(120000)]);
    signal.throwIfAborted();
    notify(index ? "staging" : "uploading");
    const upload = await request(source,index,{method:"POST",headers,body:index ? undefined : file,signal:transfer()});
    if (!uploadId(upload?.id) || upload.kind!=="pdf" || upload.bytes!==bytes) throw problem("result",index);
    const job = await execute(step,upload,index,signal,notify);
    const report = job.result?.report;
    if ((step.tool==="scan-repair" && !report?.sections) ||
      (step.tool==="deident" && !report?.privacy) ||
      (step.tool==="pdf-ocr" && !report?.ocr?.[0]?.ranges)) throw problem("result",index);
    const details = {...info,jobId:job.id,report};
    const final = index===plan.length-1;
    const audit = step.tool==="submission-check";
    if (audit) {
      if (!Number.isSafeInteger(report?.issues) || report.issues<0) throw problem("result",index);
    } else {
      const files = job.result?.files;
      const output = files?.[0];
      if (!Array.isArray(files) || files.length!==1 || typeof output?.name!=="string" ||
        !/^[^/\\]+\.pdf$/i.test(output.name) || !Number.isSafeInteger(output.bytes) || output.bytes<=0) throw problem("result",index);
      if (output.bytes>maxBytes) throw problem("limit",index);
      const path = "/jobs/"+job.id+"/files/"+encodeURIComponent(output.name);
      if (review || final || plan[index+1]?.tool==="submission-check") pdf = await request(path,index,{signal:transfer()},output);
      source = path+"/stage";
      bytes = output.bytes;
    }
    signal.throwIfAborted();
    if (report) config.onReport?.(details);
    if (review || final) {
      signal.throwIfAborted();
      if (review) {
        notify("review",job);
        signal.throwIfAborted();
        const accepted = await abortable(review(pdf,details),signal);
        if (accepted!==true) throw new DOMException("Cancelled","AbortError");
      }
      signal.throwIfAborted();
      if (final) {
        notify("done",job);
        return pdf;
      }
    }
  }
}
