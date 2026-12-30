import {typefaces,showCoverage} from "./typefaces.mjs";
import {renderImpression,loadFont} from "./impression.mjs";
import {makeRaster} from "./imprint.mjs";

const pad=n=>String(n).padStart(2,"0");
export function dateLabel(mode,format,value,now=new Date()){
  if(mode==="none") return "";
  const at=value?new Date(value+(mode==="date"?"T00:00":"")):now;
  const year=at.getFullYear(),month=pad(at.getMonth()+1),day=pad(at.getDate());
  const iso=String(year).padStart(4,"0")+"-"+month+"-"+day;
  const time=mode==="datetime"?"T"+pad(at.getHours())+":"+pad(at.getMinutes()):"";
  if(!year || year>9999 || (value && value!==iso+time)) throw Error("Invalid date mark / 請確認日期標記");
  if(format==="roc" && year<1912) throw Error("ROC dates start in 1912 / 民國日期請從西元 1912 年起算");
  return (format==="roc"?(year-1911)+"/"+month+"/"+day:iso)+time.replace("T"," ");
}

function dated(source,label,ratio,color){
  if(!label) return source;
  const canvas=document.createElement("canvas");
  const ctx=canvas.getContext("2d");
  const size=Math.round(source.width*ratio/100);
  const font="600 "+size+"px sans-serif";
  ctx.font=font;
  canvas.width=Math.max(source.width,Math.ceil(ctx.measureText(label).width+size*.6));
  canvas.height=source.height+Math.ceil(size*1.6);
  ctx.drawImage(source,(canvas.width-source.width)/2,0);
  ctx.font=font;
  ctx.textAlign="center";
  ctx.fillStyle=color;
  ctx.fillText(label,canvas.width/2,source.height+size*1.16);
  return canvas;
}

export async function openMaker(root,ui,download,target,place,initial=null,openPdf=null){
  const faces=await typefaces();
  if(root.querySelector("dialog[open]")) return;
  const dialog=document.createElement("dialog");
  dialog.id="maker";
  dialog.setAttribute("aria-labelledby","mk-title");
  const choice=(id,en,zh,options)=>`<label><span>${ui(en,zh)}</span><select class="input" id="mk-${id}">${options.map(([value,e,z])=>`<option value="${value}">${ui(e,z)}</option>`).join("")}</select></label>`;
  dialog.innerHTML=`
    <header><strong id="mk-title">${ui("Seal & signature","製章與簽名")}</strong>
      <button id="mk-close">${ui("Close","關閉")} ×</button></header>
    <div class="mk-tabs">
      <button value="seal">${ui("Seal","印章")}</button><button value="type">${ui("Typed signature","字型簽名")}</button>
      <button value="draw">${ui("Handwritten","手寫簽名")}</button>
    </div>
    <div class="mk-body">
      <div class="mk-fields">
        <div id="mk-letters">
          <label><span id="mk-caption"></span><input id="mk-text" type="text" class="input" spellcheck="false" autocomplete="off" maxlength="64"></label>
          ${choice("font","Typeface","字型",faces.map(f=>[f.value,f.en,f.zh]))}
          <small id="mk-coverage" aria-live="polite" hidden></small>
        </div>
        <div id="mk-seal" class="mk-grid">
          ${choice("shape","Shape","形狀",[["square","Square","方章"],["round","Round","圓章"]])}
          ${choice("style","Carving","刻法",[["white","White cutouts","白文"],["red","Red lettering","朱文"]])}
          ${choice("order","Reading order","排列",[["columns","Right to left ↓","直排・右起"],["rows","Left to right →","橫排・左起"]])}
          ${choice("texture","Ink","印泥",[["fresh","Fresh","清晰"],["worn","Weathered","斑駁"]])}
        </div>
        <signature-pad hidden></signature-pad>
        ${choice("date","Date mark","日期標記",[["none","None","不加日期"],["date","Date","日期"],["datetime","Date and time","日期與時間"]])}
        <div id="mk-date-fields" hidden>
          <div class="mk-grid">
            ${choice("format","Calendar","曆法",[["gregorian","Gregorian","西元"],["roc","ROC","民國"]])}
            <label>${ui("Size","大小")}<input id="mk-size" type="range" min="3" max="10" value="6"></label>
          </div>
          <label>${ui("Leave blank for local time","留空採用本機時間")}<input class="input" id="mk-at" type="date"></label>
        </div>
      </div>
      <div class="mk-result">
        <div id="mk-proof"></div>
        <p id="mk-status" role="status"></p>
        <small>${ui("Only the selected font loads. Your text, strokes and PDF stay in this browser.","僅載入選用的字型。文字、筆跡和 PDF 都留在瀏覽器。")}</small>
      </div>
    </div>
    <footer>
      <input type="file" accept="application/pdf,.pdf" id="mk-file" hidden>
      <button id="mk-open" hidden>${ui("Open my PDF","開啟我的 PDF")}</button>
      <label hidden id="mk-destination">${ui("Page","頁碼")} <input class="input" type="number" required min="1" id="mk-page"></label>
      <button id="mk-save">${ui("Save transparent PNG","另存透明底 PNG")}</button>
      <button class="btn" id="mk-place"></button></footer>`;
  root.append(dialog);
  const get=id=>/** @type {HTMLInputElement} */(dialog.querySelector("#mk-"+id));
  const tabs=dialog.querySelectorAll(".mk-tabs button");
  const board=/** @type {HTMLElement} */(dialog.querySelector("signature-pad"));
  const padCanvas=board.querySelector("canvas");
  const label=get("status");
  const names={seal:"seal",type:"typed-signature",draw:"signature"};
  const texts={seal:initial?.text||"",type:""};
  let kind="seal",timer,request,source,loading=false,revision=0;
  const picker=get("file"),page=get("page");
  const destination=()=>{
    page.max=String(target.count);
    page.value=String(target.page);
    get("destination").hidden=!target.count;
    get("open").hidden=!openPdf || (target.count>0&&!target.sample);
    get("place").textContent=target.sample?ui("Try on sample","套用至範例"):ui("Position on PDF","定位用印");
  };
  destination();
  get("open").onclick=()=>picker.click();
  picker.onchange=async()=>{
    const file=picker.files[0];
    picker.value="";
    if(!file || loading) return;
    loading=true;
    get("open").disabled=true;
    get("place").disabled=true;
    label.textContent=ui("Opening PDF…","正在開啟 PDF…");
    try{
      target=await openPdf.load(file);
      destination();
      if(source) show();
      else label.textContent=ui("PDF ready. Create your mark.","PDF 已載入，請製作印章或簽名。");
    }catch(error){label.textContent=error.message;}
    finally{
      loading=false;
      get("open").disabled=false;
      enabled(!get("save").disabled);
    }
  };
  const color=()=>kind==="seal"?"#bc2417":"#1c2433";
  const artwork=()=>{
    if(get("at").validity.badInput) throw Error("Invalid date mark / 請確認日期標記");
    const stamp=dateLabel(get("date").value,get("format").value,get("at").value);
    return dated(source,stamp,+get("size").value,color());
  };
  function enabled(value){
    get("save").disabled=!value;
    get("place").disabled=!value || !target.count || loading;
  }
  function show(){
    enabled(false);
    get("proof").replaceChildren();
    if(!source) return;
    try{
      const image=artwork();
      const canvas=document.createElement("canvas");
      canvas.width=image.width;canvas.height=image.height;
      canvas.getContext("2d").drawImage(image,0,0);
      get("proof").append(canvas);
      label.textContent=image.width+" × "+image.height+" px · PNG";
      enabled(true);
    }catch(error){label.textContent=error.message;}
  }
  function update(){
    clearTimeout(timer);
    const ticket=++revision;
    const font=get("font").value;
    if(kind==="draw" || request?.font!==font){
      request?.controller.abort();
      request=null;
    }
    source=null;
    show();
    if(kind==="draw"){
      if(!padCanvas.hasAttribute("data-ink")) label.textContent=ui("Draw on the pad.","請在簽名板上書寫。");
      else {source=padCanvas;show();}
      return;
    }
    const text=get("text").value.trim();
    if(!text){
      label.textContent=ui("Type to preview your mark.","輸入文字即可預覽。");
      return;
    }
    label.textContent=ui("Preparing preview…","正在製作預覽…");
    timer=setTimeout(async()=>{
      // Do not restart a large download on each keystroke. Only the latest
      // revision is allowed to paint after the font becomes available.
      if(!request){
        const controller=new AbortController();
        const signal=AbortSignal.any([controller.signal,AbortSignal.timeout(60000)]);
        request={font,controller,ready:loadFont(font,signal)};
      }
      const current=request;
      try{
        await current.ready;
        if(ticket!==revision || !dialog.open) return;
        const image=await renderImpression({kind,text,font,
          shape:get("shape").value,style:get("style").value,order:get("order").value,texture:get("texture").value});
        if(ticket!==revision || !dialog.open) return;
        source=image;
        show();
      }catch(error){
        if(request===current) request=null;
        if(ticket===revision && dialog.open) label.textContent=error.name==="TimeoutError"?
          ui("Font timed out. Type again to retry.","字型載入逾時，請重新輸入。"):error.message;
      }
    },210);
  }
  const preferred={seal:initial?.font||"shuowen",type:"wenkai"};
  function switchTo(next){
    if(kind!=="draw") preferred[kind]=get("font").value;
    if(next!=="draw") get("font").value=preferred[next];
    if(kind!=="draw") texts[kind]=get("text").value;
    kind=next;
    for(const item of tabs) item.setAttribute("aria-pressed",String(item.getAttribute("value")===kind));
    get("seal").hidden=kind!=="seal";
    board.hidden=kind!=="draw";
    get("letters").hidden=!board.hidden;
    get("caption").textContent=kind==="seal"?ui("Seal text · 1–4 characters","印文・1 至 4 字"):ui("Name · typed, up to 32 characters","姓名・字型簽名，最多 32 字");
    get("text").placeholder=kind==="seal"?"春日平安":ui("Your name","請輸入姓名");
    get("text").value=texts[kind]||"";
    get("font").dispatchEvent(new Event("change"));
    update();
  }
  dialog.onclose=()=>{
    clearTimeout(timer);
    request?.controller.abort();
    if(loading) openPdf.cancel();
    dialog.remove();
  };
  get("close").onclick=()=>dialog.close();
  get("save").onclick=()=>{
    const name=names[kind]+".png";
    artwork().toBlob(blob=>{
      if(blob) download(blob,name);
      else label.textContent=ui("PNG export failed.","PNG 匯出失敗。");
    });
  };
  get("place").onclick=()=>{
    if(!page.reportValidity()) return;
    const raster=makeRaster(artwork());
    dialog.close();
    place({raster,color:color()},page.valueAsNumber-1);
  };
  for(const tab of tabs) tab.addEventListener("click",()=>switchTo(tab.getAttribute("value")));
  board.addEventListener("inkchange",update);
  dialog.oninput=event=>{
    const el=/** @type {HTMLElement} */(event.target);
    if(board.contains(el)||el===picker||el===page) return;
    if(el===get("date")){
      get("date-fields").hidden=get("date").value==="none";
      const at=get("at");
      const day=at.value.slice(0,10);
      at.type=get("date").value==="datetime"?"datetime-local":"date";
      if(day) at.value=day+(at.type==="date"?"":"T00:00");
    }
    if(el===get("date")||get("date-fields").contains(el)) show();
    else update();
  };
  if(initial){
    get("font").value=initial.font;
    get("shape").value=initial.shape;
    get("text").value=initial.text;
  }
  get("font").value=preferred.seal;
  void showCoverage(get("font"),get("text"),get("coverage"),ui);
  dialog.showModal();
  switchTo("seal");
  get("text").focus();
  get("text").select();
}
