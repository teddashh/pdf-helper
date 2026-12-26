// A local view over the same percentage coordinates accepted by scan-repair.
// Keep the text entry available for staged PDFs and unsupported photo codecs.
import {openSource,drawPage} from "./engine.mjs";

function button(text,className) {
  const el = document.createElement("button");
  el.type = "button";
  el.className = className;
  el.textContent = text;
  return el;
}

function controls(sheet,input,ui,signal) {
  const region = document.createElement("div");
  region.className = "repair-region";
  sheet.append(region);
  const points = [0,0,100,0,100,100,0,100];
  const buttons = [];
  const names = [ui("Top left","左上"),ui("Top right","右上"),ui("Bottom right","右下"),ui("Bottom left","左下")];

  function draw(save) {
    const pairs = buttons.map((item,i)=>{
      const x = points[2*i], y = points[2*i+1];
      item.style.left = x+"%";
      item.style.top = y+"%";
      item.setAttribute("aria-label",names[i]+" · "+x+"%, "+y+"%");
      return x+"% "+y+"%";
    });
    region.style.clipPath = "polygon("+pairs.join(",")+")";
    if (save) input.value = pairs.map(x=>x.replace("% ",",").replace("%","")).join(" ");
  }

  const clamp = n=>Math.round(Math.max(0,Math.min(100,n))*10)/10;
  names.forEach((name,i)=>{
    const btn = button(String(i+1),"repair-corner");
    buttons.push(btn);
    sheet.append(btn);
    btn.title = name;
    const j = 2*i;
    let drag = null;
    btn.onpointerdown = e=>{
      if (!e.isPrimary || e.button!==0) return;
      btn.setPointerCapture(e.pointerId);
      drag = {pointer:e.pointerId,x:e.clientX,y:e.clientY,initialX:points[j],initialY:points[j+1]};
    };
    btn.onpointermove = e=>{
      if (drag?.pointer!==e.pointerId) return;
      const box = sheet.getBoundingClientRect();
      points[j] = clamp(drag.initialX+(e.clientX-drag.x)*100/box.width);
      points[j+1] = clamp(drag.initialY+(e.clientY-drag.y)*100/box.height);
      draw(true);
    };
    btn.onpointerup = e=>{ if (drag?.pointer===e.pointerId) drag = null; };
    btn.onlostpointercapture = e=>{
      if (drag?.pointer!==e.pointerId) return;
      points[j] = drag.initialX;
      points[j+1] = drag.initialY;
      drag = null;
      draw(true);
    };
    btn.onkeydown = e=>{
      const delta = {ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if (!delta) return;
      e.preventDefault();
      const step = e.shiftKey ? 1 : 0.1;
      points[j] = clamp(points[j]+delta[0]*step);
      points[j+1] = clamp(points[j+1]+delta[1]*step);
      draw(true);
    };
  });
  function read() {
    const values = input.value.trim().split(/[,，\s]+/).map(Number);
    if (values.length===8 && values.every(x=>x>=0 && x<=100)) {
      points.splice(0,8,...values);
    }
    draw(false);
  }
  if (input.value) read();
  else draw(true);
  input.addEventListener("input",read,{signal});
}

export async function preview(file,kind,input,zh,signal) {
  signal.throwIfAborted();
  const ui = (en,cn)=>zh ? cn : en;
  const hint = document.createElement("p");
  hint.className = "hint";
  hint.setAttribute("role","status");
  hint.textContent = ui("Loading corner preview…","正在載入四角預覽…");
  input.after(hint);
  const sheet = document.createElement("div");
  sheet.className = "repair-sheet";
  const canvas = document.createElement("canvas");
  sheet.append(canvas);
  const fit = ()=>{ sheet.style.width = Math.min(660,510*canvas.width/canvas.height)+"px"; };
  if (kind==="pdf") {
    const source = await openSource(file,signal);
    signal.throwIfAborted();
    const last = source.pdf.numPages;
    const prev = button("‹","btn ghost sm repair-prev");
    const next = button("›","btn ghost sm repair-next");
    prev.setAttribute("aria-label",ui("Previous preview","上一頁預覽"));
    next.setAttribute("aria-label",ui("Next preview","下一頁預覽"));
    const count = document.createElement("span");
    count.className = "repair-page";
    count.setAttribute("aria-live","polite");
    let page = 0;
    async function show(index) {
      prev.disabled = next.disabled = true;
      await drawPage([source],{source:0,index,angle:0},canvas,1200,signal);
      signal.throwIfAborted();
      fit();
      page = index;
      count.textContent = (page+1)+" / "+last;
      prev.disabled = page===0;
      next.disabled = page===last-1;
    }
    await show(0);
    if (last>1) {
      const bar = document.createElement("div");
      bar.className = "repair-pager";
      bar.append(prev,count,next);
      hint.before(bar);
      const flip = delta=>show(page+delta).catch(()=>{
        if (!signal.aborted) hint.textContent = ui("Cannot preview this page.","此頁無法預覽。");
      });
      prev.onclick = ()=>flip(-1);
      next.onclick = ()=>flip(1);
    }
  } else {
    const image = await createImageBitmap(file);
    try {
      signal.throwIfAborted();
      const scale = Math.min(1,1200/Math.max(image.width,image.height));
      canvas.width = Math.max(1,Math.round(image.width*scale));
      canvas.height = Math.max(1,Math.round(image.height*scale));
      canvas.getContext("2d").drawImage(image,0,0,canvas.width,canvas.height);
      fit();
    } finally {
      image.close();
    }
  }
  hint.textContent = ui("Drag the four points or use arrow keys. These corners apply to every selected page.",
    "拖曳四個控制點或使用方向鍵微調。同一組四角會套用至所有選定頁面。");
  hint.after(sheet);
  controls(sheet,input,ui,signal);
}
