"use strict";

// Page editor — the interface for tools whose UI is the page itself, which so
// far is pdf-editor. app-doctools.js hands over to this when the tool the URL
// names declares `ui: "editor"`.
//
// The document is laid out server-side: the `open` operation renders a picture
// of each page and lists where every piece of text on it sits, and this page
// drags things onto that. Nothing is drawn in the browser — what the reader
// places is a list of items in PDF points, which the `apply` operation draws
// for real. Screen pixels never leave this file.
//
// Editing text that is already there is a redaction plus a new text box, made
// as a pair when a reader clicks a line: a PDF has no paragraph to reflow, and
// covering words with a white box would leave them in the file.

(function () {
  const API = "/api/apps/doctools";
  const t = (k, p) => (window.I18N ? window.I18N.t(k, p) : k);
  const $ = (id) => document.getElementById(id);

  // What each tool draws with, and whether it takes a colour and a size.
  const TOOLS = [
    { id: "select", icon: "⬚" },
    { id: "text", icon: "T" },
    { id: "highlight", icon: "▬" },
    { id: "rect", icon: "▭" },
    { id: "ellipse", icon: "◯" },
    { id: "line", icon: "╱" },
    { id: "erase", icon: "⌫" },
    { id: "image", icon: "🖉" },
  ];
  const ZOOM = [0.4, 0.55, 0.75, 1, 1.25, 1.5, 2, 3];
  const IMAGE_KINDS = new Set(["png", "jpg", "gif", "bmp", "tif", "webp"]);
  const DEFAULT_TEXT = { w: 160, h: 22 };
  // A drag shorter than this was a click, so a box tool gets a default box
  // rather than something too small to see.
  const CLICK_PX = 5;
  // Redaction removes text whose box falls inside the rectangle, so a span is
  // erased with a little room around it or stray specks are left behind.
  const ERASE_PAD = 1;

  let tool = null; // the registry entry
  let pdf = null; // { id, name }
  let images = []; // uploads placed on the page, in the order apply gets them
  let layout = null; // { pages: [...], pageCount }
  let jobId = null; // the `open` job, which holds the page pictures
  let items = [];
  let at = 0; // which page is on screen
  let zoom = 3; // index into ZOOM
  let mode = "select";
  let selected = null;
  let nextId = 1;
  let documentEpoch = 0;
  let imageEpoch = 0;
  let opening;
  let imageUpload;
  let cancelDrag;
  const past = [];
  const future = [];

  function updateHistory() {
    $("ed-undo").toggleAttribute("disabled",!past.length);
    $("ed-redo").toggleAttribute("disabled",!future.length);
  }

  function remember(before) {
    past.push(before);
    if (past.length > 50) past.shift();
    future.length = 0;
    updateHistory();
  }

  function step(redo) {
    const from = redo ? future : past;
    if (!from.length || cancelDrag) return;
    (redo ? past : future).push(snapshot());
    restore(from.pop());
  }

  function invalidate() {
    cancelDrag?.();
    opening?.abort();
    imageUpload?.abort();
    $("ed-stop").hidden = true;
    documentEpoch++;
    imageEpoch++;
  }

  const page = () => layout.pages[at];
  const scale = () => fitScale() * ZOOM[zoom];

  function fitScale() {
    const stage = $("ed-stage");
    const room = Math.max(320, stage.clientWidth - 34);
    return room / (page().width || 595);
  }

  function say(message) {
    $("ed-msg").textContent = message || "";
  }

  function forgetImages() {
    for (const image of images) URL.revokeObjectURL(image.url);
    images = [];
  }

  // ---- talking to the job queue -------------------------------------------

  async function submit(body, signal = AbortSignal.timeout(30000)) {
    const res = await fetch(`${API}/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal, body: JSON.stringify(body),
    });
    const job = await res.json();
    if (!res.ok) throw new Error(job.error || res.statusText);
    document.dispatchEvent(new CustomEvent("doctools:job"));
    return job;
  }

  async function waitForLayout(id, signal) {
    for (;;) {
      signal.throwIfAborted();
      await new Promise((resolve,reject) => {
        const timer = setTimeout(() => {
          signal.removeEventListener("abort",cancel);
          resolve(undefined);
        },700);
        const cancel = () => { clearTimeout(timer); reject(signal.reason); };
        signal.addEventListener("abort",cancel,{once:true});
      });
      const res = await fetch(`${API}/jobs/${encodeURIComponent(id)}`, {
        signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])
      });
      const job = await res.json();
      signal.throwIfAborted();
      if (!res.ok) throw new Error(job.error || res.statusText);
      if (job.status === "done") return job;
      if (job.status !== "queued" && job.status !== "running") {
        throw new Error(job.error || t("dt.status." + job.status));
      }
      say(t("ed.opening") + (job.message ? ` (${job.message})` : ""));
    }
  }

  async function upload(file, signal) {
    const res = await fetch(`${API}/uploads?name=${encodeURIComponent(file.name)}`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      signal:AbortSignal.any([signal,AbortSignal.timeout(60000)]), body: file,
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error || res.statusText);
    return body;
  }

  async function openDocument(file, incoming = null) {
    invalidate();
    const epoch = documentEpoch;
    const controller = new AbortController();
    opening = controller;
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(330000)]);
    $("ed-stop").hidden = false;
    let pending;
    try {
      say(incoming ? t("dt.nextLoading") : t("dt.uploading", { name: file.name }));
      const uploaded = await (incoming || upload(file,signal));
      signal.throwIfAborted();
      if (epoch !== documentEpoch) return;
      if (uploaded.kind !== "pdf") throw new Error(t("ed.pdfOnly"));
      say(t("ed.opening"));
      const job = await submit({ tool: tool.id, op: "open", uploadIds: [uploaded.id] },
        AbortSignal.any([signal,AbortSignal.timeout(30000)]));
      pending = job.id;
      const done = await waitForLayout(job.id,signal);
      pending = null;
      if (epoch !== documentEpoch) return;
      const res = await fetch(`${API}/jobs/${encodeURIComponent(done.id)}/files/layout.json`, {signal:AbortSignal.any([signal,AbortSignal.timeout(30000)])});
      if (!res.ok) throw new Error(t("ed.openFailed"));
      const nextLayout = await res.json();
      if (epoch !== documentEpoch) return;
      // Opening is transactional: a bad replacement must not leave the old
      // page on screen but point Apply at the failed upload/job.
      pdf = uploaded;
      jobId = done.id;
      layout = nextLayout;
      items = [];
      past.length = future.length = 0;
      forgetImages();
      at = 0;
      zoom = 3;
      selected = null;
      document.getElementById("ed-name").value = uploaded.name.replace(/\.pdf$/i, "") + "_edited.pdf";
      say("");
      $("ed-open").hidden = true;
      $("ed-work").hidden = false;
      draw();
    } catch (e) {
      if (epoch === documentEpoch) say(controller.signal.aborted ? t("dt.status.cancelled") : e.message);
      if (pending && (signal.aborted || e.name === "TimeoutError")) {
        try {
          const response = await fetch(API+"/jobs/"+encodeURIComponent(pending)+"/cancel",{
            method:"POST",signal:AbortSignal.timeout(30000)
          });
          if (!response.ok) throw new Error("cancel");
        } catch {
          if (epoch === documentEpoch) say(t("dt.cancelFailed"));
        } finally {
          document.dispatchEvent(new CustomEvent("doctools:job"));
        }
      }
    } finally {
      if (opening === controller) {
        opening = null;
        $("ed-stop").hidden = true;
      }
    }
  }

  // ---- what gets sent back ------------------------------------------------

  function wire(item) {
    const out = { type: item.type, page: item.page };
    if (item.type === "line") {
      Object.assign(out, {
        x: item.x, y: item.y, x2: item.x2, y2: item.y2,
        colour: item.colour, width: item.size,
      });
      return out;
    }
    Object.assign(out, { x: item.x, y: item.y, w: item.w, h: item.h });
    if (item.type === "text") {
      Object.assign(out, { text: item.text || "", size: item.size, colour: item.colour, align: "left" });
    } else if (item.type === "highlight") {
      out.colour = item.colour;
    } else if (item.type === "rect" || item.type === "ellipse") {
      Object.assign(out, { colour: item.colour, width: item.size });
    } else if (item.type === "image") {
      out.image = item.image;
    }
    return out;
  }

  async function apply() {
    // An erase with nothing else is still an edit, so the only empty case is
    // genuinely nothing placed.
    const ready = items.filter((i) => i.type !== "text" || (i.text || "").trim());
    if (!ready.length) {
      say(t("ed.nothing"));
      return;
    }
    const epoch = documentEpoch;
    document.getElementById("ed-apply").disabled = true;
    say(t("dt.submitting"));
    try {
      const name = document.getElementById("ed-name").value.trim();
      await submit({
        tool: tool.id,
        op: "apply",
        uploadIds: [pdf.id, ...images.map((i) => i.id)],
        options: { items: ready.map(wire), ...(name ? { outputName: name } : {}) },
      });
      if (epoch === documentEpoch) say(t("dt.queued"));
    } catch (e) {
      if (epoch === documentEpoch) say(e.message);
    } finally {
      document.getElementById("ed-apply").disabled = false;
    }
  }

  // ---- drawing the page ---------------------------------------------------

  function styleOf(item, s) {
    if (item.type === "line") {
      const dx = (item.x2 - item.x) * s;
      const dy = (item.y2 - item.y) * s;
      const thick = Math.max(2, item.size * s);
      return (
        `left:${item.x * s}px;top:${item.y * s - thick / 2}px;` +
        `width:${Math.hypot(dx, dy)}px;height:${thick}px;` +
        `transform-origin:0 50%;transform:rotate(${Math.atan2(dy, dx)}rad);` +
        `background:${item.colour}`
      );
    }
    const box = `left:${item.x * s}px;top:${item.y * s}px;width:${item.w * s}px;height:${item.h * s}px;`;
    if (item.type === "highlight") return box + `background:${item.colour};opacity:.35`;
    if (item.type === "rect") return box + `border:${Math.max(1, item.size * s)}px solid ${item.colour}`;
    if (item.type === "ellipse")
      return box + `border:${Math.max(1, item.size * s)}px solid ${item.colour};border-radius:50%`;
    if (item.type === "image") return box + `background:url(${item.url}) center/contain no-repeat`;
    return box;
  }

  function itemNode(item, s) {
    const node = document.createElement("div");
    node.className = "ed-item" + (item.type === "erase" ? " ed-erase" : "") +
      (item.type === "text" ? " ed-text" : "") + (selected === item.id ? " sel" : "");
    node.dataset.item = item.id;
    node.style.cssText = styleOf(item, s);
    if (item.type === "text") {
      const box = document.createElement("textarea");
      box.value = item.text || "";
      box.style.fontSize = item.size * s + "px";
      box.style.color = item.colour;
      box.spellcheck = false;
      // Native textarea undo handles individual keystrokes. Keep one document
      // edit per subsequent focus session, grouped with creation on first focus.
      let editing = false;
      let revisited = false;
      box.addEventListener("blur", () => { editing = false; revisited = true; });
      box.addEventListener("input", () => {
        if (!editing && (revisited || !past.length || past.at(-1).items.some(row=>row.id===item.id) || future.length)) {
          remember(snapshot());
        }
        editing = true;
        item.text = box.value;
      });
      // Typing must not be read as dragging the box around.
      box.addEventListener("pointerdown", (e) => e.stopPropagation());
      node.appendChild(box);
    }
    if (selected === item.id) {
      if (item.type === "line") {
        for (const end of ["a", "b"]) {
          const grip = document.createElement("i");
          grip.className = "ed-grip " + end;
          grip.dataset.grip = end;
          node.appendChild(grip);
        }
      } else {
        const grip = document.createElement("i");
        grip.className = "ed-grip br";
        grip.dataset.grip = "br";
        node.appendChild(grip);
      }
    }
    return node;
  }

  function draw() {
    updateHistory();
    const sheet = page();
    const s = scale();
    const stage = $("ed-stage");
    const holder = document.createElement("div");
    holder.className = "ed-page";
    holder.id = "ed-sheet";
    holder.style.width = sheet.width * s + "px";
    holder.style.height = sheet.height * s + "px";

    const picture = document.createElement("img");
    picture.src = `${API}/jobs/${encodeURIComponent(jobId)}/files/${encodeURIComponent(sheet.image)}`;
    picture.alt = "";
    holder.appendChild(picture);

    // The text already on the page is only reachable with the select tool —
    // otherwise it would swallow every drag meant for the page itself.
    if (mode === "select") {
      for (const [index,span] of sheet.text.entries()) {
        const hit = document.createElement("div");
        hit.className = "ed-span";
        hit.style.cssText =
          `left:${span.x * s}px;top:${span.y * s}px;width:${span.w * s}px;height:${span.h * s}px`;
        hit.title = t("ed.replaceHint");
        hit.dataset.span = String(index);
        holder.appendChild(hit);
      }
    }
    for (const item of items) {
      if (item.page === sheet.number) holder.appendChild(itemNode(item, s));
    }

    stage.innerHTML = "";
    stage.appendChild(holder);
    $("ed-pageno").textContent = t("ed.page", { n: sheet.number, total: layout.pageCount });
    $("ed-zoom").textContent = Math.round(ZOOM[zoom] * 100) + "%";
    document.getElementById("ed-prev").disabled = at === 0;
    document.getElementById("ed-next").disabled = at >= layout.pages.length - 1;
    $("ed-help").textContent = t("ed.help." + mode);
    for (const button of $("ed-tools").children) {
      button.classList.toggle("on", button.getAttribute("data-tool") === mode);
    }
  }

  // ---- placing and moving things -----------------------------------------

  function at_(event) {
    const box = $("ed-sheet").getBoundingClientRect();
    const s = scale();
    return { x: (event.clientX - box.left) / s, y: (event.clientY - box.top) / s };
  }

  function find(id) {
    return items.find((i) => i.id === id) || null;
  }

  // One item moved on screen, without rebuilding the page: a full redraw during
  // a drag would blow away the very node being dragged, and the text box being
  // typed into along with it.
  function restyle(item) {
    const node = $("ed-stage").querySelector(`[data-item="${item.id}"]`);
    if (node instanceof HTMLElement) node.style.cssText = styleOf(item, scale());
    else draw();
  }

  function add(item) {
    item.id = nextId++;
    items.push(item);
    return item;
  }

  function remove(item) {
    // A replacement is a pair: the erased area goes with the text that took
    // its place, or deleting the text would leave a hole nobody asked for.
    items = items.filter((i) => i !== item && i.id !== item.erase);
    if (selected === item.id) selected = null;
  }

  function startDraw(start) {
    const colour = document.getElementById("ed-colour").value;
    const size = Number(document.getElementById("ed-size").value) || 12;
    const sheet = page().number;
    if (mode === "line") {
      return add({ type: "line", page: sheet, x: start.x, y: start.y, x2: start.x, y2: start.y, colour, size });
    }
    const type = mode === "image" ? "image" : mode;
    const item = add({
      type, page: sheet, x: start.x, y: start.y, w: 0, h: 0, colour,
      size: type === "text" ? size : Math.max(0.5, size / 8),
    });
    if (type === "text") item.text = "";
    if (type === "image") {
      item.image = images.length - 1;
      item.url = images[item.image].url;
    }
    return item;
  }

  function sizeTo(item, start, now) {
    if (item.type === "line") {
      item.x2 = now.x;
      item.y2 = now.y;
      return;
    }
    item.x = Math.min(start.x, now.x);
    item.y = Math.min(start.y, now.y);
    item.w = Math.abs(now.x - start.x);
    item.h = Math.abs(now.y - start.y);
  }

  function replaceSpan(index) {
    remember(snapshot());
    const span = page().text[index];
    const erased = add({
      type: "erase", page: page().number,
      x: span.x - ERASE_PAD, y: span.y - ERASE_PAD,
      w: span.w + ERASE_PAD * 2, h: span.h + ERASE_PAD * 2,
    });
    const written = add({
      type: "text", page: page().number,
      x: span.x, y: span.y, w: Math.max(span.w, 24), h: Math.max(span.h * 1.35, 12),
      text: span.text, size: span.size || 12, colour: span.colour || "#000000",
      erase: erased.id,
    });
    selected = written.id;
    draw();
    const box = $("ed-stage").querySelector(`[data-item="${written.id}"] textarea`);
    if (box instanceof HTMLTextAreaElement) {
      box.focus();
      box.select();
    }
  }

  function snapshot() {
    return {items:items.map(item=>({...item})),at,selected};
  }

  function restore(state) {
    ({items,at,selected} = state);
    mode = "select";
    draw();
  }

  function onDown(event) {
    if (cancelDrag || event.button !== 0 || !event.isPrimary) return;
    const sheet = $("ed-sheet");
    if (!sheet || !sheet.contains(event.target)) return;

    const grip = event.target.closest("[data-grip]");
    const node = event.target.closest("[data-item]");
    const span = event.target.closest("[data-span]");

    if (mode === "select" && span) {
      replaceSpan(Number(span.dataset.span));
      return;
    }

    const before = snapshot();
    let item = null;
    let kind = null;
    let start = at_(event);
    let origin = null;

    if (grip && node) {
      item = find(Number(node.dataset.item));
      kind = "grip:" + grip.dataset.grip;
    } else if (node && mode === "select") {
      item = find(Number(node.dataset.item));
      kind = "move";
      origin = { x: item.x, y: item.y, x2: item.x2, y2: item.y2 };
      selected = item.id;
      draw();
    } else if (mode !== "select") {
      if (mode === "image" && !images.length) {
        document.getElementById("ed-image-picker").click();
        return;
      }
      item = startDraw(start);
      kind = "draw";
      selected = item.id;
    } else {
      selected = null;
      draw();
      return;
    }
    if (!item) return;

    event.preventDefault();
    // The drag is followed on the window, not on the page: redrawing replaces
    // the page element, so listeners left on it would be thrown away with it
    // after the very first movement.
    const drag = new AbortController();
    const options = { signal:drag.signal };
    function finish() {
      drag.abort();
      cancelDrag = null;
    }
    cancelDrag = () => {
      finish();
      restore(before);
    };
    const move = (e) => {
      if (event.pointerId !== e.pointerId) return;
      const now = at_(e);
      if (kind === "draw") sizeTo(item, start, now);
      else if (kind === "move") {
        const dx = now.x - start.x;
        const dy = now.y - start.y;
        item.x = origin.x + dx;
        item.y = origin.y + dy;
        if (item.type === "line") {
          item.x2 = origin.x2 + dx;
          item.y2 = origin.y2 + dy;
        }
      } else if (kind === "grip:br" && item.type !== "line") {
        item.w = Math.max(4, now.x - item.x);
        item.h = Math.max(4, now.y - item.y);
      } else if (kind === "grip:a") {
        item.x = now.x;
        item.y = now.y;
      } else if (kind === "grip:b") {
        item.x2 = now.x;
        item.y2 = now.y;
      }
      restyle(item);
    };

    const up = (e) => {
      if (event.pointerId !== e.pointerId) return;
      finish();
      const now = at_(e);
      const s = scale();
      if (kind === "draw" && Math.hypot(now.x - start.x, now.y - start.y) * s < CLICK_PX) {
        // A click rather than a drag: a text box gets a usable default, and
        // anything else was a slip and is dropped.
        if (item.type === "text") {
          item.w = DEFAULT_TEXT.w;
          item.h = DEFAULT_TEXT.h;
        } else {
          remove(item);
        }
      }
      const prior = before.items.find(row=>row.id===item.id);
      if (items.includes(item) && (!prior || Object.keys(prior).some(k=>prior[k]!==item[k]))) remember(before);
      if (kind === "draw" && mode !== "select") mode = "select";
      draw();
      if (item.type === "text" && items.includes(item)) {
        const box = $("ed-stage").querySelector(`[data-item="${item.id}"] textarea`);
        if (box instanceof HTMLTextAreaElement) box.focus();
      }
    };

    window.addEventListener("pointermove", move, options);
    window.addEventListener("pointerup", up, options);
    window.addEventListener("pointercancel", e=>{
      if (event.pointerId === e.pointerId) cancelDrag?.();
    },options);
    window.addEventListener("blur",cancelDrag,options);
  }

  // ---- wiring -------------------------------------------------------------

  function buildTools() {
    $("ed-tools").innerHTML = TOOLS.map(
      (x) =>
        `<button type="button" class="btn ghost sm" data-tool="${x.id}" title="${t("ed.tool." + x.id)}">` +
        `${x.icon} <span>${t("ed.tool." + x.id)}</span></button>`
    ).join("");
  }

  function open(entry, incoming = null) {
    tool = entry;
    buildTools();
    $("editor").hidden = false;
    // A second visit to the same tool keeps the document that is already open.
    if (!layout) {
      $("ed-open").hidden = false;
      $("ed-work").hidden = true;
      say("");
      if (incoming) openDocument(null, incoming);
    } else {
      // buildTools() replaced every toolbar button, so redraw even though the
      // document itself survived the visit.  This restores the active tool and
      // clears any transient upload status invalidated while the editor was
      // closed.
      $("ed-open").hidden = true;
      $("ed-work").hidden = false;
      say("");
      draw();
    }
  }

  function close() {
    invalidate();
    say("");
    $("editor").hidden = true;
  }

  function reset() {
    invalidate();
    pdf = null;
    layout = null;
    jobId = null;
    items = [];
    past.length = future.length = 0;
    forgetImages();
    selected = null;
    mode = "select";
    $("ed-work").hidden = true;
    $("ed-open").hidden = false;
    $("ed-stage").innerHTML = "";
    say("");
  }

  document.addEventListener("DOMContentLoaded", function wire_() {
    $("ed-stop").onclick = () => opening?.abort();
    $("ed-drop").addEventListener("click", () => document.getElementById("ed-picker").click());
    $("ed-drop").addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      e.preventDefault();
      document.getElementById("ed-picker").click();
    });
    document.getElementById("ed-picker").addEventListener("change", (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      if (e.target.files[0]) openDocument(e.target.files[0]);
      e.target.value = "";
    });
    for (const type of ["dragenter", "dragover"]) {
      $("ed-drop").addEventListener(type, (e) => {
        e.preventDefault();
        $("ed-drop").classList.add("over");
      });
    }
    for (const type of ["dragleave", "drop"]) {
      $("ed-drop").addEventListener(type, (e) => {
        e.preventDefault();
        $("ed-drop").classList.remove("over");
      });
    }
    $("ed-drop").addEventListener("drop", (e) => {
      const file = e.dataTransfer && e.dataTransfer.files[0];
      if (file) openDocument(file);
    });

    document.getElementById("ed-image-picker").addEventListener("change", async (e) => {
      if (!(e.target instanceof HTMLInputElement)) return;
      const file = e.target.files[0];
      e.target.value = "";
      if (!file) return;
      imageUpload?.abort();
      imageUpload = new AbortController();
      const epoch = ++imageEpoch;
      const document = documentEpoch;
      try {
        say(t("dt.uploading", { name: file.name }));
        const up = await upload(file,imageUpload.signal);
        if (epoch !== imageEpoch || document !== documentEpoch || !layout) return;
        if (!IMAGE_KINDS.has(up.kind)) throw new Error(t("ed.imageOnly"));
        images.push({ ...up, url: URL.createObjectURL(file) });
        mode = "image";
        selected = null;
        say(t("ed.placePicture"));
        draw();
      } catch (err) {
        if (epoch === imageEpoch && document === documentEpoch) say(err.message);
      }
    });

    $("ed-tools").addEventListener("click", (e) => {
      const button = e.target instanceof Element && e.target.closest("[data-tool]");
      if (!(button instanceof HTMLButtonElement)) return;
      const nextMode = button.dataset.tool;
      if (imageUpload) {
        imageUpload.abort();
        imageUpload = null;
        imageEpoch++;
        say("");
      }
      selected = null;
      // Every visit to Picture may mean a different signature, chop or logo.
      // Ask which image to use now; the uploaded one becomes the picture placed
      // by the next drag instead of silently reusing the first image forever.
      if (nextMode === "image") {
        // Stay in a harmless mode until the newly chosen upload has finished;
        // a quick drag or a cancelled picker must not reuse an older picture.
        mode = "select";
        imageEpoch += 1;
        draw();
        document.getElementById("ed-image-picker").click();
        return;
      }
      mode = nextMode;
      draw();
    });

    $("ed-stage").addEventListener("pointerdown", onDown);
    document.getElementById("ed-prev").addEventListener("click", () => {
      at = Math.max(0, at - 1);
      selected = null;
      draw();
    });
    document.getElementById("ed-next").addEventListener("click", () => {
      at = Math.min(layout.pages.length - 1, at + 1);
      selected = null;
      draw();
    });
    $("ed-in").addEventListener("click", () => {
      zoom = Math.min(ZOOM.length - 1, zoom + 1);
      draw();
    });
    $("ed-out").addEventListener("click", () => {
      zoom = Math.max(0, zoom - 1);
      draw();
    });
    $("ed-undo").onclick = () => step(false);
    $("ed-redo").onclick = () => step(true);
    $("ed-delete").addEventListener("click", () => {
      const item = find(selected);
      if (item) { remember(snapshot()); remove(item); }
      draw();
    });
    $("ed-close").addEventListener("click", reset);
    document.getElementById("ed-apply").addEventListener("click", apply);

    document.addEventListener("keydown", (e) => {
      if ($("editor").hidden || !layout) return;
      if (cancelDrag) {
        if (e.key === "Escape") cancelDrag();
        return;
      }
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
      if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "z") {
        e.preventDefault();
        step(e.shiftKey);
      } else if ((e.key === "Delete" || e.key === "Backspace") && selected != null && !typing) {
        e.preventDefault();
        const item = find(selected);
        if (item) { remember(snapshot()); remove(item); }
        draw();
      } else if (e.key === "Escape") {
        selected = null;
        mode = "select";
        draw();
      }
    });

    window.addEventListener("resize", () => {
      if (layout && !$("editor").hidden) draw();
    });
  });

  window.DocEditor = { open, close };
})();
