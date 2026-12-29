import {drawPage} from "./engine.mjs";
import {paintMarks,validateMarks} from "./marks.mjs";

const tools={
  ink:["Sign / pen","簽名筆"],highlight:["Highlight","螢光筆"],text:["Text","文字"],
  box:["Rectangle","方框"],ellipse:["Ellipse","橢圓"],line:["Line","直線"],move:["Move layer","移動圖層"]
};

export async function editPage(root,sources,page,number,ui,apply,imprint=null) {
  const dialog=document.createElement("dialog");
  const controller=new AbortController();
  const {signal}=controller;
  dialog.id="ink-dialog";
  dialog.setAttribute("aria-labelledby","ink-title");
  dialog.innerHTML=`
    <header><strong id="ink-title">${ui("Annotate & sign","標註與簽名")} · ${number}</strong>
    <button id="ink-cancel">${ui("Cancel","取消")}</button>
    <button id="ink-apply" class="btn" disabled>${ui("Apply","套用")}</button></header>
    <div class="ink-bar" id="ink-tools"></div>
    <div class="ink-bar">
      <input type="color" id="ink-color" value="#2744af" aria-label="${ui("Color","顏色")}">
      <label>${ui("Size","大小")} <input type="range" min="1" max="10" value="3" id="ink-size"></label>
      <input id="ink-text" class="input" hidden maxlength="250" placeholder="${ui("Type here, then tap the page","輸入文字，再點一下頁面")}" aria-label="${ui("Insert text","插入文字")}">
      <select id="ink-layer" class="input" aria-label="${ui("Layer","圖層")}"></select>
      <label id="ink-scale" hidden>${ui("Width","寬度")} <input type="range" min="4" max="90" id="ink-width"><output id="ink-percent"></output></label>
      <button id="ink-remove">${ui("Delete","刪除")}</button>
      <button id="ink-back">${ui("Undo","復原")}</button>
      <button id="ink-next">${ui("Redo","重做")}</button>
      <button id="ink-zoom" aria-pressed="false">${ui("Zoom","放大")}</button>
    </div>
    <section><div id="ink-paper"><canvas></canvas><canvas id="ink-draw"></canvas></div></section>
    <footer role="status">${ui("Rendering…","正在載入…")}</footer>`;
  root.append(dialog);
  const get=id=>/** @type {HTMLButtonElement} */(dialog.querySelector("#ink-"+id));
  const input=id=>/** @type {HTMLInputElement} */(dialog.querySelector("#ink-"+id));
  const sheet=dialog.querySelector("section");
  const paper=get("paper");
  const canvas=/** @type {HTMLCanvasElement} */(dialog.querySelector("#ink-draw"));
  const footer=dialog.querySelector("footer");
  const layer=/** @type {HTMLSelectElement} */(dialog.querySelector("#ink-layer"));
  const bg=dialog.querySelector("canvas");
  const text=input("text"), color=input("color"),size=input("size");
  dialog.onclose=()=>{controller.abort();dialog.remove();};
  get("cancel").onclick=()=>dialog.close();
  dialog.showModal();
  try {
    await drawPage(sources,{...page,marks:[]},bg,2000,signal);
  } catch(error) {
    if(signal.aborted) return;
    dialog.close();
    throw error;
  }
  if(signal.aborted || !dialog.open) return;
  canvas.width=bg.width;
  canvas.height=bg.height;
  let zoom=1;
  function fit(){
    const scale=Math.min((sheet.clientWidth-24)/bg.width,(sheet.clientHeight-24)/bg.height);
    paper.style.width=Math.max(1,Math.floor(bg.width*scale*zoom))+"px";
  }
  const resize=new ResizeObserver(fit);
  resize.observe(sheet);
  signal.addEventListener("abort",()=>resize.disconnect(),{once:true});
  get("zoom").onclick=()=>{
    zoom=zoom===1?2:1;
    get("zoom").setAttribute("aria-pressed",String(zoom>1));
    fit();
  };
  fit();
  const history=[page.marks||[]];
  let index=0,tool="ink",active=null;
  const current=()=>history[index];
  const draw=marks=>{
    canvas.getContext("2d").clearRect(0,0,canvas.width,canvas.height);
    paintMarks(canvas,marks,page.angle);
  };
  function selection(){
    const m=current()[layer.selectedIndex];
    const ink=m?.tool==="imprint";
    get("scale").hidden=!ink;
    if(ink){
      const width=Math.round(100*(m.points[2]-m.points[0]));
      input("width").value=String(width);
      get("percent").textContent=width+"%";
    }
    if(tool==="move") footer.textContent=ui("Drag anywhere to move the selected layer.","在頁面任意位置拖曳即可移動選取的圖層。");
  }
  layer.onchange=()=>{selection();if(current()[layer.selectedIndex]?.tool==="imprint") choose("move");};
  function scaled(m,width){
    const [x,y,x2,y2]=m.points;
    const ratio=m.raster.height/m.raster.width*((page.angle-m.angle)%180?canvas.height/canvas.width:canvas.width/canvas.height);
    const w=Math.min(width,.96/ratio),h=w*ratio;
    const left=Math.max(0,Math.min(1-w,(x+x2-w)/2));
    const top=Math.max(0,Math.min(1-h,(y+y2-h)/2));
    return {...m,points:[left,top,left+w,top+h]};
  }
  input("width").oninput=()=>{
    const i=layer.selectedIndex,marks=current().slice();
    marks[i]=scaled(marks[i],+input("width").value/100);
    get("percent").textContent=Math.round(100*(marks[i].points[2]-marks[i].points[0]))+"%";
    draw(marks);
  };
  input("width").onchange=()=>{
    const i=layer.selectedIndex,marks=current().slice();
    marks[i]=scaled(marks[i],+input("width").value/100);
    commit(marks);
    layer.selectedIndex=i;
    selection();
  };
  function refresh(){
    active=null;
    const marks=current();
    draw(marks);
    layer.replaceChildren(...marks.map((m,i)=>new Option((i+1)+" · "+(m.text||(m.tool==="imprint"?ui("Seal / signature","印章或簽名"):ui(...tools[m.tool]))).slice(0,24),String(i))));
    if(!marks.length) layer.add(new Option(ui("No layers","尚無圖層")));
    layer.selectedIndex=Math.max(0,marks.length-1);
    layer.disabled=get("remove").disabled=!marks.length;
    get("back").disabled=index===0;
    get("next").disabled=index===history.length-1;
    get("apply").disabled=false;
    footer.textContent=ui("Visual marks only. Save a project to edit later. Use Redact for private data.","僅供視覺標註。儲存專案即可再編輯。移除敏感資訊請用永久遮蔽。");
    selection();
  }
  function commit(marks){
    try { validateMarks(marks); }
    catch{
      refresh();
      footer.textContent=ui("Layer limit reached. Remove a layer to continue.","已達標註上限，請先移除圖層。");
      return;
    }
    history.splice(index+1,history.length,marks);
    if(history.length>50) history.shift();
    index=history.length-1;
    refresh();
  }
  function choose(id){
    if(tool==="highlight" && color.value==="#ffce16") color.value="#2744af";
    tool=id;
    if(id==="highlight") color.value="#ffce16";
    for(const b of get("tools").querySelectorAll("button")) b.setAttribute("aria-pressed",String(b.value===id));
    text.hidden=id!=="text";
    if(!text.hidden) text.focus();
    canvas.style.cursor=id==="move"?"move":"crosshair";
    if(id==="move") footer.textContent=ui("Choose a layer and drag anywhere on the page.","選取圖層，在頁面任意位置拖曳即可移動。");
  }
  for(const [id,label] of Object.entries(tools)){
    const button=document.createElement("button");
    button.value=id;
    button.textContent=ui(...label);
    button.onclick=()=>choose(id);
    get("tools").append(button);
  }
  choose("ink");
  refresh();
  if(imprint){
    const mark=scaled({...imprint,tool:"imprint",angle:page.angle,size:1,points:[.5,.5,.5,.5]},
      imprint.raster.width>imprint.raster.height*1.4?.34:.21);
    choose("move");
    commit([...current(),mark]);
  }
  get("remove").onclick=()=>commit(current().filter((_,i)=>i!==layer.selectedIndex));
  get("back").onclick=()=>{index--;refresh();};
  get("next").onclick=()=>{index++;refresh();};
  get("apply").onclick=()=>{
    try { apply(current());dialog.close(); }
    catch { footer.textContent=ui("Project limit reached. Reduce the number of layers.","已達專案上限，請減少圖層。"); }
  };
  dialog.onkeydown=e=>{
    if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==="z" && e.target!==text){
      e.preventDefault();get(e.shiftKey?"next":"back").click();
    }
  };
  const clamp=x=>Math.round(Math.min(1,Math.max(0,x))*10000)/10000;
  function point(e){
    const box=canvas.getBoundingClientRect();
    return [clamp((e.clientX-box.left)/box.width),clamp((e.clientY-box.top)/box.height)];
  }
  canvas.onpointerdown=e=>{
    if(active||e.button!==0||!e.isPrimary) return;
    if(tool==="text"&&!text.value.trim()) return text.focus();
    const points=point(e);
    if(tool==="text") return commit([...current(),{tool,angle:page.angle,color:color.value,size:+size.value,points,text:text.value.trim()}]);
    const pos=tool==="move"?layer.selectedIndex:current().length;
    if(tool==="move"&&!current()[pos]) return;
    canvas.setPointerCapture(e.pointerId);
    active={pos,id:e.pointerId,start:points,marks:current().slice()};
    active.marks[pos]=tool==="move"?current()[pos]:{tool,angle:page.angle,color:color.value,size:+size.value,points};
  };
  canvas.onpointermove=e=>{
    if(!active||active.id!==e.pointerId) return;
    const {pos,start,marks}=active;
    const [x,y]=point(e);
    if(tool==="move"){
      const old=current()[pos];
      let dx=x-start[0],dy=y-start[1];
      for(let a=(page.angle-old.angle+360)%360;a>0;a-=90) [dx,dy]=[dy,-dx];
      const shift=[dx,dy];
      old.points.forEach((n,i)=>{shift[i%2]=Math.max(-n,Math.min(1-n,shift[i%2]));});
      marks[pos]={...old,points:old.points.map((n,i)=>Math.min(1,Math.max(0,n+shift[i%2])))};
    }else if(tool==="ink"){
      const path=marks[pos].points;
      if(path.length<16000) path.push(x,y);
    }else marks[pos].points=[...start,x,y];
    draw(marks);
  };
  canvas.onpointerup=e=>{
    if(!active||active.id!==e.pointerId) return;
    canvas.onpointermove(e);
    const {marks,pos}=active;
    commit(marks);
    if(pos<current().length) layer.selectedIndex=pos;
    selection();
  };
  canvas.onlostpointercapture=()=>{if(active)refresh();};
  canvas.dataset.ready="true";
}
