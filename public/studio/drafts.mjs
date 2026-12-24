// Only an explicit click may start writing. A revision check in the same
// transaction as every write stops a stale tab from undoing a deletion.
const durations = [1,24,168];

export function nextDraft(row, revision, blob, hours, now = Date.now()) {
  if ((row?.expires > now ? row.revision : null) !== revision) throw new Error("conflict");
  if (blob === null) return null;
  if (!(blob instanceof Blob) || !blob.size || !durations.includes(hours)) throw new RangeError("draft");
  return {blob, hours, expires:now+hours*3600000, revision:crypto.randomUUID()};
}

function openDatabase() {
  return new Promise((resolve,reject)=>{
    const request = indexedDB.open("pdf-helper-recovery",1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("drafts").createIndex("expires","expires");
    };
    request.onerror = () => reject(request.error);
    let blocked = false;
    request.onblocked = () => {
      blocked = true;
      reject(new Error("blocked"));
    };
    request.onsuccess = () => {
      const db = request.result;
      if (blocked) return db.close();
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

// Read committed data only. Purge expired entries across accounts by key,
// without loading anyone else's documents or retaining copies in the UI.
function transact(db, scope, change = null) {
  return new Promise((resolve,reject)=>{
    const tx = db.transaction("drafts","readwrite");
    const store = tx.objectStore("drafts");
    let result;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(tx.error ?? new Error("aborted"));
    if (!change) {
      const expired = store.index("expires").getAllKeys(IDBKeyRange.upperBound(Date.now()));
      expired.onsuccess = () => expired.result.forEach(key=>store.delete(key));
    }
    const read = store.get(scope);
    read.onsuccess = () => {
      const current = read.result;
      result = current?.expires > Date.now() ? current : null;
      if (!change) return;
      try {
        result = nextDraft(result,change.revision,change.blob,change.hours);
        if (result) store.put(result,scope);
        else store.delete(scope);
      } catch (error) {
        reject(error);
        tx.abort();
      }
    };
  });
}

function size(bytes) {
  return bytes < 1048576 ? Math.ceil(bytes/1024)+" KiB" : (bytes/1048576).toFixed(1)+" MiB";
}

export function mountDrafts(root,{scope,authorize,save,restore,ui,notice}) {
  root.innerHTML = `<details><summary><b></b> <span id="ps-draft-status" role="status"></span></summary>
    <p></p>
    <div class="ps-tools">
      <label for="ps-draft-hours"></label>
      <select id="ps-draft-hours" class="input">
        <option value="1"></option><option value="24" selected></option><option value="168"></option>
      </select>
      <button id="ps-draft-enable" type="button" class="btn"></button>
      <button id="ps-draft-restore" type="button" class="btn"></button>
      <button id="ps-draft-clear" type="button"></button>
    </div>
    <div id="ps-draft-capacity"></div>
    <small role="alert"></small>
  </details>`;
  const details = root.querySelector("details");
  const hours = root.querySelector("select");
  const enable = root.querySelector("#ps-draft-enable");
  const recover = root.querySelector("#ps-draft-restore");
  const clear = root.querySelector("#ps-draft-clear");
  const status = root.querySelector("#ps-draft-status");
  let db, row, timer, expiry, available;
  let busy = false;
  let active = false;
  let revoked = false;

  async function check() {
    if (!authorize) return;
    if (!revoked) {
      try {
        await authorize();
        if (!revoked) return;
      } catch {
        revoked = true;
      }
    }
    pause();
    adopt(null);
    db?.close();
    db = null;
    problem = ui("Session unavailable. Reload and sign in before accessing drafts.",
      "無法確認登入狀態。請重新載入並登入後再使用草稿。");
    render();
    throw new Error("scope");
  }
  let working = false;
  let pending = false;
  let problem = "";

  function render() {
    const locked = busy || working || !db;
    hours.disabled = locked || (!!row && !active);
    enable.hidden = !!row && !active;
    enable.disabled = locked;
    recover.hidden = active || !row;
    clear.hidden = !row;
    recover.disabled = clear.disabled = locked;
    const state = !db ? "unavailable" : pending ? "waiting" : active ? "saved" : row ? "available" : "off";
    root.dataset.state = state;
    const text = {
      unavailable:ui("Unavailable","無法使用"),
      waiting:ui("Saving…","儲存中…"),
      saved:ui("Saved","已儲存"),
      available:ui("Draft available","有可還原的草稿"),
      off:ui("Off","未啟用"),
    };
    status.textContent = text[state] + (row ? " · "+size(row.size)+" · "+
      ui("Expires ","到期時間 ")+new Date(row.expires).toLocaleString(ui("en","zh-TW")) : "");
    enable.textContent = active ? ui("Pause autosave","暫停自動儲存") : ui("Enable autosave","啟用自動儲存");
    root.querySelector("#ps-draft-capacity").textContent = available == null ? "" :
      ui("Estimated browser space left: ","瀏覽器估計可用空間：")+size(available);
    root.querySelector("small").textContent = problem;
  }

  function localize() {
    root.querySelector("summary b").textContent = ui("Local recovery","本機草稿");
    root.querySelector("p").textContent = ui(
      "One draft per browser profile and account. Includes complete source PDFs, even removed pages. Avoid shared devices. Expired drafts are removed while Studio is open or on the next visit.",
      "每個瀏覽器設定檔與帳號保留一份草稿，包含完整來源 PDF 與移除的頁面。共用裝置請勿啟用。到期時若工作台已關閉，會在下次開啟時清除。");
    root.querySelector("label").textContent = ui("Keep after last edit","最後編輯後保留");
    [ui("1 hour","1 小時"),ui("24 hours","24 小時"),ui("7 days","7 天")].forEach((label,i)=>{
      hours.options[i].textContent = label;
    });
    recover.textContent = ui("Restore & resume autosave","還原並續存");
    clear.textContent = ui("Delete draft","刪除草稿");
    render();
  }

  function pause() {
    clearTimeout(timer);
    pending = active = false;
  }

  async function capacity() {
    if (!details.open || !navigator.storage?.estimate) return;
    try {
      const {quota,usage} = await navigator.storage.estimate();
      if (Number.isFinite(quota-usage)) available = Math.max(0,quota-usage);
    } catch { available = undefined; }
    render();
  }
  details.ontoggle = capacity;

  function adopt(record) {
    row = record && {hours:record.hours,revision:record.revision,expires:record.expires,size:record.blob.size};
    void capacity();
    clearTimeout(expiry);
    if (!row) return;
    hours.value = String(row.hours);
    expiry = setTimeout(refresh,Math.max(0,row.expires-Date.now()));
  }

  async function failed(error) {
    pause();
    details.open = true;
    if (revoked) return;
    if (error.message === "conflict") await refresh();
    problem = error.message === "conflict" ?
      ui("Draft changed in another tab or expired. Autosave paused.","草稿已到期或在其他分頁變更，已暫停自動儲存。") :
      ui("Could not access local storage. Check free space or save a project file.","無法存取本機儲存空間，請檢查剩餘容量或手動儲存專案。");
    notice(problem,true);
  }

  async function refresh() {
    try {
      await check();
      if (!scope || typeof scope !== "string") throw new Error("scope");
      db ??= await openDatabase();
      if (revoked) return;
      const current = await transact(db,scope);
      if (revoked) return;
      if (row?.revision !== current?.revision) pause();
      adopt(current);
      if (row && !active) details.open = true;
    } catch {
      if (revoked) return;
      db?.close();
      db = null;
      pause();
      problem = ui("Local recovery needs browser storage. You can still save a project file.","本機草稿需要瀏覽器儲存空間，仍可手動儲存專案。");
    }
    render();
  }

  async function flush() {
    clearTimeout(timer);
    if (!pending || !active || busy || working) return;
    pending = false;
    working = true;
    try {
      await check();
      if (!active || busy) { pending = active; return; }
      const blob = save();
      if (!blob) {
        pause();
        problem = ui("Add a PDF before enabling autosave.","請先加入 PDF 再啟用自動儲存。");
        return;
      }
      const record = await transact(db,scope,{revision:row?.revision ?? null,blob,hours:Number(hours.value)});
      adopt(record);
      problem = "";
    } catch (error) { await failed(error); }
    finally {
      working = false;
      render();
      if (pending) changed();
    }
  }

  function changed() {
    if (!active) return;
    clearTimeout(timer);
    pending = true;
    timer = setTimeout(flush,600);
    render();
  }

  enable.onclick = () => {
    if (active) {
      pause();
      render();
    } else {
      active = true;
      changed();
      void flush();
    }
  };
  hours.onchange = changed;
  clear.onclick = async () => {
    if (!confirm(ui("Delete this browser draft and stop autosave? Your open layout stays intact.",
      "刪除瀏覽器草稿並停用自動儲存？目前開啟的排版不受影響。"))) return;
    pause();
    working = true;
    render();
    try {
      await check();
      await transact(db,scope,{revision:row.revision,blob:null});
      adopt(null);
      problem = "";
    } catch (error) { await failed(error); }
    finally { working = false; render(); }
  };
  recover.onclick = async () => {
    working = true;
    render();
    try {
      await check();
      const current = await transact(db,scope);
      if (!current || current.revision !== row.revision) throw new Error("conflict");
      if (await restore(new File([current.blob],"recovery.pdfstudio"),check)) {
        active = row?.revision === current.revision && row.expires > Date.now();
        problem = "";
      }
    } catch (error) { await failed(error); }
    finally { working = false; render(); }
  };
  localize();
  void refresh();
  window.addEventListener("pageshow",event=>{ if (event.persisted) void refresh(); });
  document.addEventListener("visibilitychange",()=>{
    if (document.hidden) void flush();
    else if (db && !working && !pending) void refresh();
  });
  return {changed,localize,setBusy(value){
    busy = value;
    if (!busy && active && pending && !working) changed();
    else render();
  }};
}
