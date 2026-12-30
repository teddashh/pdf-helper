// The browser and installed worker share a manifest. The small, local glyph
// index can suggest a different face without fetching ten complete fonts.
let catalogue;
export function typefaces(){
  if(!catalogue){
    catalogue=fetch(new URL("./fonts/faces.json",import.meta.url),{mode:"same-origin",signal:AbortSignal.timeout(12000)})
      .then(r=>r.ok?r.json():Promise.reject())
      .catch(()=>{catalogue=null;throw Error("Reload the typefaces / 請重新載入字型清單");});
  }
  return catalogue;
}

let blocks;
export async function showCoverage(select,field,hint,ui){
  try{
    blocks??=fetch(new URL("./fonts/coverage.json",import.meta.url),{mode:"same-origin",signal:AbortSignal.timeout(12000)})
      .then(r=>r.ok?r.json():Promise.reject());
    const index=await blocks;
    if(!select.isConnected) return;
    const choices=Array.from(select.options,option=>({option,label:option.textContent}));
    function update(){
      const chars=[...new Set(Array.from(field.value.trim().slice(0,64)))];
      let count=0;
      for(const {option,label} of choices){
        const missing=chars.filter(char=>{
          const cp=char.codePointAt(0);
          const bits=index[option.value]?.[cp>>8];
          return !bits || !(atob(bits).charCodeAt((cp&255)>>3)&(1<<(cp&7)));
        });
        if(!missing.length) count++;
        option.textContent=label+(missing.length?ui(" · missing ","・缺 ")+missing.slice(0,4).map(c=>/\p{C}/u.test(c)?"U+"+c.codePointAt(0).toString(16).toUpperCase().padStart(4,"0"):c).join("")+(missing.length>4?"…":""):"");
      }
      const status=chars.length?ui(count+" of "+choices.length+" fonts cover this text",count+" / "+choices.length+" 款字型可完整顯示"):"";
      const note=select.value==="shuowen"?ui("Check historical glyphs before stamping.","古今字形有別，請核對印文。"):"";
      hint.textContent=[status,note].filter(Boolean).join(" · ");
      hint.hidden=!hint.textContent;
    }
    field.addEventListener("input",update);
    select.addEventListener("change",update);
    update();
  }catch{
    blocks=null;
    // This index is advisory. The actual font is checked again at render time.
    hint.textContent=ui("Coverage will be checked when rendering.","製作時會逐字檢查。");
    hint.hidden=false;
  }
}
