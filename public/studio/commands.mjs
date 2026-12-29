// Route actions through the same buttons so selection and busy guards still apply.
export function mountCommands(root,ui,selectPage) {
  const menu=/** @type {HTMLDialogElement} */(root.querySelector("#ps-menu"));
  const search=menu.querySelector("input");
  const list=menu.querySelector("section");
  const compact=document.getElementById("suite-compact");
  if(compact){
    const body=document.getElementById("suite-body");
    const set=value=>{
      compact.setAttribute("aria-pressed",String(value));
      body.classList.toggle("ps-compact",value);
    };
    try{set(localStorage.getItem("pdf-compact")==="true");}catch{set(false);}
    compact.onclick=()=>{
      const value=!body.classList.contains("ps-compact");
      set(value);
      try{localStorage.setItem("pdf-compact",String(value));}catch{ /* Session only. */ }
    };
  }
  function show(){
    const q=search.value.trim().toLowerCase();
    list.replaceChildren();
    const action=(name,run,hint="")=>{
      const b=document.createElement("button");
      b.textContent=name;
      if(hint){
        const note=document.createElement("small");
        note.textContent=hint;
        b.append(note);
      }
      b.onclick=()=>{menu.close();run();};
      list.append(b);
    };
    const n=Number(q);
    if(Number.isInteger(n)&&n>0&&n<=root.querySelectorAll(".sheet").length)
      action(ui("Page ","第 ")+n+ui(""," 頁"),()=>selectPage(n-1));
    for(const key of ["seal","ink","split","wf-open","audit","add","open","save","turn","copy","preview","undo","redo","all","export","search","send"]){
      const b=/** @type {HTMLButtonElement} */(root.querySelector(key==="wf-open"?"#wf-open":"#ps-"+key));
      if(!b||b.disabled||b.closest("[hidden]")) continue;
      const label=b.querySelector("[data-zh]")||b;
      if([key,label.getAttribute("data-en"),label.getAttribute("data-zh"),label.textContent].join(" ").toLowerCase().includes(q))
        action(b.textContent.trim(),()=>key==="search"?root.querySelector("#ps-find").focus():b.click());
    }
    const filter=/** @type {HTMLInputElement} */(document.getElementById("suite-q"));
    if(filter && q){
      action(ui("Search installed tools","搜尋已安裝工具"),()=>{
        filter.value=search.value.trim();
        filter.dispatchEvent(new Event("input"));
        filter.focus();filter.scrollIntoView({block:"center"});
      },q);
    }
    if(!list.childElementCount) list.textContent=ui("No matching actions for this selection.","目前選取範圍沒有相符的操作。");
  }
  const open=()=>{
    if(document.querySelector("dialog[open]")) return;
    search.value="";
    search.placeholder=ui("Find an action or enter a page number","搜尋操作或輸入頁碼");
    search.setAttribute("aria-label",search.placeholder);
    show();menu.showModal();search.focus();
  };
  root.querySelector("#ps-commands").onclick=open;
  menu.querySelector("button").onclick=()=>menu.close();
  search.oninput=show;
  menu.onkeydown=e=>{
    const buttons=[...list.querySelectorAll("button")];
    if(e.key==="Enter"&&e.target===search){e.preventDefault();buttons[0]?.click();}
    if(["ArrowDown","ArrowUp"].includes(e.key)){
      e.preventDefault();
      const at=buttons.findIndex(b=>b===e.target)+(e.key==="ArrowDown"?1:-1);
      (buttons[at]||search).focus();
    }
  };
  document.addEventListener("keydown",e=>{
    if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==="k"){
      e.preventDefault();open();
    }
  });
}
