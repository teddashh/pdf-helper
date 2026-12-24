import {abortable,composePdf,maxBytes,openSource} from "./engine.mjs";
import {handouts,papers,PagePlan} from "./plan.mjs";
import {validatePipeline} from "./pipeline.mjs";

const paper = {
  key:"paper",type:"select",en:"Sheet size",zh:"紙張尺寸",default:"a4",
  choices:Object.keys(papers).map(value=>{
    const label = value.startsWith("a") ? value.toUpperCase() : value[0].toUpperCase()+value.slice(1);
    return {value,en:label,zh:label};
  }),
};

export const browserCatalogue = {tools:[
  {id:"pdf-rotate",en:"Rotate",zh:"旋轉",options:[
    {key:"angle",type:"select",en:"Clockwise rotation",zh:"順時針旋轉",default:90,
      choices:[90,180,270].map(value=>({value,en:value+"°",zh:value+"°"}))},
  ]},
  {id:"pdf-booklet",en:"Print a booklet",zh:"騎馬釘小冊子",options:[
    {key:"binding",type:"select",en:"Binding edge",zh:"裝訂方向",default:"left",choices:[
      {value:"left",en:"Left",zh:"左側"},{value:"right",en:"Right",zh:"右側"},
    ]},
    paper,
  ]},
  {id:"pdf-nup",en:"N-up",zh:"多頁合併",options:[
    {key:"perSheet",type:"select",en:"Pages per sheet",zh:"每張紙頁數",default:4,
      choices:Object.keys(handouts).map(n=>({value:Number(n),en:n,zh:n}))},
    paper,
  ]},
].map(tool=>({...tool,ready:true,accepts:["pdf"]}))};

async function transform(file,{tool,options},signal) {
  const source = await openSource(file,signal);
  try {
    const plan = new PagePlan();
    plan.add([source.pdf.numPages]);
    const rotation = tool==="pdf-rotate";
    if (rotation) for (const page of plan.pages) page.angle = options.angle;
    const layout = rotation ? "pages" : options.paper+"-"+(options.binding ?? options.perSheet);
    const output = await composePdf([source],plan.pages,layout,signal);
    if (output.size>maxBytes) throw new RangeError("limit");
    const name = rotation ? "rotated.pdf" : tool==="pdf-booklet" ? "booklet.pdf" : "handout.pdf";
    return new File([output],name,{type:"application/pdf"});
  } finally {
    await abortable(source.pdf.loadingTask.destroy(),AbortSignal.timeout(5000));
  }
}

// Always revalidate against the local subset, including plans saved on a server.
export async function runBrowserPipeline(file,steps,config) {
  const {signal=new AbortController().signal,onProgress,review} = config;
  signal.throwIfAborted();
  const plan = validatePipeline(steps,browserCatalogue);
  for (const [index,step] of plan.entries()) {
    const info = {index,total:plan.length,tool:step.tool};
    signal.throwIfAborted();
    onProgress?.({...info,status:"running",percent:0});
    const deadline = AbortSignal.any([signal,AbortSignal.timeout(120000)]);
    try {
      file = await transform(file,step,deadline);
      deadline.throwIfAborted();
    } catch (error) {
      deadline.throwIfAborted();
      const code = ["limit","form","page","export"].includes(error.message) ? error.message : "file";
      throw Object.assign(new Error(code),{code,index});
    }
    if (review) {
      onProgress?.({...info,status:"review",percent:100});
      signal.throwIfAborted();
      const accepted = await abortable(review(file,info),signal);
      if (accepted!==true) throw new DOMException("Cancelled","AbortError");
      signal.throwIfAborted();
    }
    if (index===plan.length-1) onProgress?.({...info,status:"done",percent:100});
  }
  return file;
}
