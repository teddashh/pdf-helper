"use strict";

// The conversion assistant: drop a file, and the page offers what that file can
// become. Which of the toolbox's converters runs is a detail nobody should have
// to know — the reader picks an output format, not a program.
//
// The option form under each format is the tool's own, taken from the server, so
// a converter that gains a setting gains it here too.

(function () {
  const API = "/api/apps/doctools";
  const t = (k, p) => (window.I18N ? window.I18N.t(k, p) : k);
  const lang = () => (window.I18N && window.I18N.getLang() === "zh" ? "zh" : "en");
  const $ = (id) => document.getElementById(id);
  const label = (o) => (o && (o[lang()] || o.en)) || "";

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  function bytes(n) {
    if (!Number.isFinite(n)) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  const EXTENSIONS = {
    jpg: [".jpg", ".jpeg"],
    tif: [".tif", ".tiff"],
    docx: [".docx", ".docm"],
    xlsx: [".xlsx", ".xlsm"],
    pptx: [".pptx", ".pptm"],
  };
  const acceptList = (kinds) => kinds.flatMap((kind) => EXTENSIONS[kind] || ["." + kind]).join(",");

  // What a file can turn into depends on what sort of document it is, not on
  // its exact bytes: every image goes into a PDF the same way, and a .doc is
  // offered the same outputs as a .odt.
  const FAMILY = {
    pdf: "pdf",
    png: "image", jpg: "image", gif: "image", bmp: "image", tif: "image", webp: "image",
    doc: "word", docx: "word", odt: "word", rtf: "word",
    xls: "sheet", xlsx: "sheet", ods: "sheet", csv: "sheet",
    ppt: "slides", pptx: "slides", odp: "slides",
    txt: "text", md: "text",
  };

  // Every conversion the toolbox can do, as the reader sees it: from this sort
  // of document, to that format. `set` is what the tool is told; whatever else
  // the tool offers becomes the settings under the chosen format.
  const ROUTES = {
    pdf: [
      { to: "docx", tool: "pdf-to-doc", set: { target: "docx" } },
      { to: "pptx", tool: "pdf-to-doc", set: { target: "pptx" } },
      { to: "md", tool: "pdf-to-doc", set: { target: "md" } },
      { to: "png", tool: "pdf-to-image", set: { format: "png" } },
      { to: "jpg", tool: "pdf-to-image", set: { format: "jpg" } },
    ],
    image: [{ to: "pdf", tool: "image-to-pdf", set: {} }],
    word: [
      { to: "pdf", tool: "office-convert", set: { target: "pdf" } },
      { to: "docx", tool: "office-convert", set: { target: "docx" } },
      { to: "odt", tool: "office-convert", set: { target: "odt" } },
      { to: "rtf", tool: "office-convert", set: { target: "rtf" } },
    ],
    sheet: [
      { to: "pdf", tool: "office-convert", set: { target: "pdf" } },
      { to: "xlsx", tool: "office-convert", set: { target: "xlsx" } },
      { to: "ods", tool: "office-convert", set: { target: "ods" } },
    ],
    slides: [
      { to: "pdf", tool: "office-convert", set: { target: "pdf" } },
      { to: "pptx", tool: "office-convert", set: { target: "pptx" } },
      { to: "odp", tool: "office-convert", set: { target: "odp" } },
    ],
    // Markdown and plain text could go through the office converter too, but
    // the Markdown path sets headings and lists rather than printing them.
    text: [
      { to: "docx", tool: "markdown-to-doc", set: { target: "docx" } },
      { to: "pdf", tool: "markdown-to-doc", set: { target: "pdf" } },
    ],
  };

  const GLYPHS = {
    pdf: "📕", docx: "📘", odt: "📄", rtf: "📄", xlsx: "📗",
    ods: "📊", pptx: "📙", odp: "📽️", md: "📝", png: "🖼️", jpg: "🖼️",
  };

  const CONVERTERS = new Set(Object.values(ROUTES).flat().map((r) => r.tool));

  let catalogue = { suites: [], tools: [] };
  let staged = []; // uploads: { id, name, kind, bytes }
  let chosen = ""; // the output format, once picked
  let pollTimer = null;

  const toolOf = (route) => catalogue.tools.find((x) => x.id === route.tool);
  const family = () => (staged.length ? FAMILY[staged[0].kind] : "");
  const routes = () => ROUTES[family()] || [];
  const route = () => routes().find((r) => r.to === chosen) || null;
  const blocked = (tool) => (tool?.limits || []).find((l) => l.level === "blocked");

  function unavailable(r) {
    const tool = toolOf(r);
    const stopped = blocked(tool);
    if (stopped) return stopped;
    const kind = staged[0]?.kind;
    if (!kind || tool?.accepts?.includes(kind)) return null;
    return (tool?.limits || []).find((limit) => (limit.formats || []).includes(kind)) || {
      en: "This server cannot convert that file format.",
      zh: "本伺服器無法轉換這種檔案格式。",
    };
  }

  // A whole family is single-file when any of its converters is, because the
  // format is chosen after the files and either choice has to stay open.
  const takesMany = () => routes().length > 0 && routes().every((r) => toolOf(r)?.multiple);
  const orderMatters = () => routes().some((r) => toolOf(r)?.ordered);

  // ---- settings under the chosen format ----------------------------------

  // A setting is shown only when every key in `showIf` holds that value — or,
  // where it suits more than one mode, any value in that key's list.
  function matches(conditions, values) {
    return Object.entries(conditions || {}).every(([k, v]) =>
      (Array.isArray(v) ? v : [v]).some((one) => String(values[k]) === String(one))
    );
  }


  function visible(option, values) {
    if (option.showIf && !matches(option.showIf, values)) return false;
    if (option.hideIf && matches(option.hideIf, values)) return false;
    return !option.showIfAny || option.showIfAny.some((conditions) => matches(conditions, values));
  }

  function fieldHtml(option) {
    const id = "opt-" + option.key;
    const name = esc(label(option));
    const key = esc(option.key);
    let placeholder = option.placeholder || "";
    if (option.key === "outputName" && route()) {
      const stem = String(staged[0]?.name || "output").replace(/\.[^.]*$/, "") || "output";
      placeholder = `${stem}.${route().to}`;
    }
    const ph = placeholder ? ` placeholder="${esc(placeholder)}"` : "";
    if (option.type === "checkbox") {
      return (
        `<div class="field"><label style="display:flex;gap:8px;align-items:center">` +
        `<input type="checkbox" id="${id}" data-key="${key}"${option.default ? " checked" : ""} />` +
        `<span>${name}</span></label></div>`
      );
    }
    if (option.type === "select") {
      const opts = (option.choices || [])
        .map(
          (c) =>
            `<option value="${esc(c.value)}"${String(c.value) === String(option.default) ? " selected" : ""}>` +
            `${esc(label(c))}</option>`
        )
        .join("");
      return (
        `<div class="field"><label for="${id}">${name}</label>` +
        `<select class="input" id="${id}" data-key="${key}">${opts}</select></div>`
      );
    }
    const attrs =
      (option.type === "number"
        ? ' type="number"'
        : option.type === "password"
          ? ' type="password" autocomplete="off"'
          : ' type="text"') +
      (option.min != null ? ` min="${esc(option.min)}"` : "") +
      (option.max != null ? ` max="${esc(option.max)}"` : "");
    const value = option.default != null ? ` value="${esc(option.default)}"` : "";
    return (
      `<div class="field"><label for="${id}">${name}</label>` +
      `<input class="input" id="${id}" data-key="${key}"${attrs}${value}${ph} /></div>`
    );
  }

  function readOptions() {
    const values = {};
    for (const el of $("options").querySelectorAll("[data-key]")) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) continue;
      values[el.dataset.key] = el instanceof HTMLInputElement && el.type === "checkbox" ? el.checked : el.value;
    }
    return values;
  }

  // The settings the chosen format leaves open: the tool's own, minus the ones
  // the format already decided.
  function openOptions() {
    const chosenRoute = route();
    if (!chosenRoute) return [];
    const schema = toolOf(chosenRoute)?.options || [];
    const raw = readOptions();
    const values = { ...chosenRoute.set };
    for (const option of schema) values[option.key] = option.key in raw ? raw[option.key] : option.default;
    return schema.filter((option) => {
      if (option.key in chosenRoute.set) return false;
      if (option.multipleOnly && staged.length <= 1) return false;
      return !(option.singleOnly && staged.length > 1 &&
        !(option.batchIf && matches(option.batchIf, values)));
    });
  }

  function renderOptions() {
    const schema = openOptions();
    if (!schema.length) {
      $("options").innerHTML = "";
      return;
    }
    // A condition may name a key the format fixed, or one no field has been
    // drawn for yet, so both the format's choices and the defaults count.
    const shown = readOptions();
    const values = { ...route().set };
    for (const option of schema) {
      values[option.key] = option.key in shown ? shown[option.key] : option.default;
    }
    $("options").innerHTML = schema.filter((o) => visible(o, values)).map(fieldHtml).join("");
    for (const el of $("options").querySelectorAll("select, input[type=checkbox]")) {
      el.addEventListener("change", () => {
        const keep = readOptions();
        renderOptions();
        for (const target of $("options").querySelectorAll("[data-key]")) {
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) continue;
          const was = keep[target.dataset.key];
          if (was === undefined) continue;
          if (target instanceof HTMLInputElement && target.type === "checkbox") target.checked = !!was;
          else target.value = was;
        }
      });
    }
  }

  function buildOptions() {
    const raw = readOptions();
    const out = { ...route().set };
    for (const option of openOptions()) {
      if (!(option.key in raw)) continue;
      let value = raw[option.key];
      if (option.type === "number") {
        if (value === "") continue;
        value = Number(value);
        if (!Number.isFinite(value)) continue;
      } else if (option.type === "password") {
        value = String(value);
        if (!value) continue;
      } else if (option.type === "text") {
        value = String(value).trim();
        if (!value) continue;
      }
      out[option.key] = value;
    }
    return out;
  }

  function optionError() {
    for (const option of openOptions()) {
      if (option.type !== "number") continue;
      const input = $("options").querySelector(`[data-key="${option.key}"]`);
      if (!(input instanceof HTMLInputElement) || input.value === "") continue;
      const number = Number(input.value);
      if (!Number.isFinite(number)) return t("dt.number", { field: label(option) });
      if ((option.min != null && number < option.min) || (option.max != null && number > option.max)) {
        const range = option.min != null && option.max != null
          ? `${option.min}–${option.max}`
          : option.min != null ? `≥ ${option.min}` : `≤ ${option.max}`;
        return t("dt.numberRange", { field: label(option), range });
      }
    }
    return "";
  }

  // ---- the page ----------------------------------------------------------

  function renderFiles() {
    $("files").innerHTML = staged
      .map(
        (f, i) =>
          `<li class="dt-file"><span class="cv-kind">${esc(f.kind)}</span>` +
          `<span class="grow">${esc(f.name)}</span><small>${bytes(f.bytes)}</small>` +
          (staged.length > 1 && orderMatters()
            ? `<button type="button" class="btn ghost sm" data-move="${i}" data-by="-1"` +
              ` aria-label="${esc(t("dt.moveUp"))}"${i === 0 ? " disabled" : ""}>↑</button>` +
              `<button type="button" class="btn ghost sm" data-move="${i}" data-by="1"` +
              ` aria-label="${esc(t("dt.moveDown"))}"${i === staged.length - 1 ? " disabled" : ""}>↓</button>`
            : "") +
          `<button type="button" class="btn ghost sm" data-drop="${i}"` +
          ` aria-label="${esc(t("dt.removeFile", { name: f.name }))}">✕</button></li>`
      )
      .join("");
  }

  function formatCard(r) {
    const stopped = unavailable(r);
    const on = r.to === chosen && !stopped;
    return (
      `<button type="button" class="cv-fmt${on ? " on" : ""}${stopped ? " blocked" : ""}"` +
      `${stopped ? " disabled" : ""} data-to="${esc(r.to)}" aria-pressed="${on}">` +
      `<span class="glyph" aria-hidden="true">${GLYPHS[r.to] || "📄"}</span>` +
      `<b>${esc(t("conv.fmt." + r.to))}</b>` +
      `<small>${stopped ? esc(label(stopped)) :
        family() === "pdf" && r.to === "pptx" ? esc(t("conv.pagePictures")) : "." + esc(r.to)}</small></button>`
    );
  }

  function render() {
    renderFiles();
    const available = routes();
    document.getElementById("picker").multiple = !staged.length || takesMany();
    $("step2").hidden = !staged.length;
    if (!staged.length) {
      $("options").innerHTML = "";
      return;
    }
    if (!available.length) {
      $("formats").innerHTML = `<p class="empty">${esc(t("conv.noRoute"))}</p>`;
      $("options").innerHTML = "";
      document.getElementById("run").disabled = true;
      return;
    }
    $("formats").innerHTML = available.map(formatCard).join("");
    document.getElementById("run").disabled = !route();
    renderOptions();
  }

  async function addFiles(list) {
    const incoming = [...list];
    if (!catalogue.tools.length) {
      $("msg").textContent = t("dt.nextLoading");
      await (loading ??= load());
      if (!catalogue.tools.length) return;
    }
    const notices = [];
    const errors = [];
    for (const file of incoming) {
      $("msg").textContent = t("dt.uploading", { name: file.name });
      let upload;
      try {
        const res = await fetch(`${API}/uploads?name=${encodeURIComponent(file.name)}`, {
          method: "POST",
          headers: { "content-type": "application/octet-stream" },
          body: file,
        });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || res.statusText);
        upload = body;
      } catch (e) {
        errors.push(`${file.name}: ${e.message}`);
        continue;
      }
      if (!FAMILY[upload.kind]) {
        errors.push(`${file.name}: ${t("conv.noRoute")}`);
        continue;
      }
      const possible = ROUTES[FAMILY[upload.kind]] || [];
      if (!possible.some((candidate) => toolOf(candidate)?.accepts?.includes(upload.kind))) {
        const limit = possible
          .flatMap((candidate) => toolOf(candidate)?.limits || [])
          .find((item) => (item.formats || []).includes(upload.kind));
        errors.push(`${file.name}: ${limit ? label(limit) : t("conv.noRoute")}`);
        continue;
      }
      if (staged.length && FAMILY[upload.kind] !== family()) {
        notices.push(t("conv.sameKind", { name: file.name }));
        continue;
      }
      if (staged.length && !takesMany()) {
        notices.push(t("conv.oneFileOnly", { name: file.name }));
        continue;
      }
      staged.push(upload);
    }
    render();
    $("msg").textContent = [...errors, ...notices].join(" · ");
  }

  async function run() {
    if (!staged.length) {
      $("msg").textContent = t("dt.pickFirst");
      return;
    }
    if (!route()) {
      $("msg").textContent = t("conv.pickFormat");
      return;
    }
    const invalid = optionError();
    if (invalid) {
      $("msg").textContent = invalid;
      return;
    }
    document.getElementById("run").disabled = true;
    $("msg").textContent = t("dt.submitting");
    try {
      const res = await fetch(`${API}/jobs`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tool: route().tool,
          uploadIds: staged.map((f) => f.id),
          options: buildOptions(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || res.statusText);
      // The files stay staged: wanting the same document in a second format is
      // the ordinary next thought, and re-uploading it to ask would be silly.
      for (const input of $("options").querySelectorAll('input[type="password"]')) if (input instanceof HTMLInputElement) input.value = "";
      $("msg").textContent = t("dt.queued");
      refreshJobs();
    } catch (e) {
      $("msg").textContent = e.message;
    } finally {
      document.getElementById("run").disabled = false;
    }
  }

  // ---- conversions --------------------------------------------------------

  function jobHtml(job) {
    const tool = catalogue.tools.find((x) => x.id === job.tool);
    const busy = job.status === "queued" || job.status === "running";
    const files = window.DocResults.files(job, esc);
    return (
      `<div class="dt-job"><div class="grow">` +
      `<b>${esc(tool ? label(tool) : job.tool)}</b>` +
      (busy && job.message ? ` <small class="hint">${esc(job.message)}</small>` : "") +
      (job.error ? `<div class="hint" style="color:#c4314b">${esc(job.error)}</div>` : "") +
      (busy ? `<div class="dt-bar"><i style="width:${job.percent || 0}%"></i></div>` : "") +
      (files ? `<div class="dt-out">${files}</div>` : "") +
      `</div>` +
      `<span class="dt-st ${esc(job.status)}">${esc(t("dt.status." + job.status))}</span>` +
      (busy
        ? `<button type="button" class="btn ghost sm" data-cancel="${esc(job.id)}">${esc(t("dt.cancel"))}</button>`
        : "") +
      `</div>`
    );
  }

  async function refreshJobs() {
    let jobs = [];
    try {
      const res = await fetch(`${API}/jobs`);
      if (!res.ok) throw new Error(String(res.status));
      // Only conversions: this page is not the toolbox's job list, and a PDF
      // being stamped somewhere else is nothing to do with what is asked here.
      jobs = ((await res.json()).jobs || []).filter((j) => CONVERTERS.has(j.tool));
    } catch {
      $("jobs").innerHTML = `<p class="empty">${esc(t("dt.jobsOffline"))}</p>`;
      clearTimeout(pollTimer);
      pollTimer = setTimeout(refreshJobs, 3000);
      return;
    }
    $("jobs").innerHTML = jobs.length
      ? jobs.map(jobHtml).join("")
      : `<p class="empty">${esc(t("dt.noJobs"))}</p>`;

    const busy = jobs.some((j) => j.status === "queued" || j.status === "running");
    clearTimeout(pollTimer);
    if (busy) pollTimer = setTimeout(refreshJobs, 1200);
  }

  // ---- wiring -------------------------------------------------------------

  $("drop").addEventListener("click", () => document.getElementById("picker").click());
  $("drop").addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    e.preventDefault();
    document.getElementById("picker").click();
  });
  document.getElementById("picker").addEventListener("change", (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    addFiles([...e.target.files]);
    e.target.value = "";
  });
  for (const name of ["dragenter", "dragover"]) {
    $("drop").addEventListener(name, (e) => {
      e.preventDefault();
      $("drop").classList.add("over");
    });
  }
  for (const name of ["dragleave", "drop"]) {
    $("drop").addEventListener(name, () => $("drop").classList.remove("over"));
  }
  $("drop").addEventListener("drop", (e) => {
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });

  $("files").addEventListener("click", (e) => {
    const mover = e.target instanceof Element && e.target.closest("[data-move]");
    if (mover instanceof HTMLButtonElement) {
      const from = Number(mover.dataset.move);
      const to = from + Number(mover.dataset.by);
      if (to >= 0 && to < staged.length) [staged[from], staged[to]] = [staged[to], staged[from]];
      render();
      return;
    }
    const button = e.target instanceof Element && e.target.closest("[data-drop]");
    if (!(button instanceof HTMLButtonElement)) return;
    staged.splice(Number(button.dataset.drop), 1);
    if (!staged.length) chosen = "";
    $("msg").textContent = "";
    render();
  });

  $("formats").addEventListener("click", (e) => {
    const button = e.target instanceof Element && e.target.closest("[data-to]");
    if (!(button instanceof HTMLButtonElement)) return;
    chosen = button.dataset.to;
    $("msg").textContent = "";
    render();
  });

  document.getElementById("run").addEventListener("click", run);
  $("jobs").addEventListener("click", async (e) => {
    const button = e.target instanceof Element && e.target.closest("[data-cancel]");
    if (!(button instanceof HTMLButtonElement)) return;
    await fetch(`${API}/jobs/${encodeURIComponent(button.dataset.cancel)}/cancel`, { method: "POST" });
    refreshJobs();
  });

  async function load() {
    try {
      const res = await fetch(`${API}/catalogue`, { signal: AbortSignal.timeout(30000) });
      if (!res.ok) throw new Error(res.statusText);
      catalogue = await res.json();
      window.DocResults.wire(catalogue);
    } catch {
      loading = null;
      $("msg").textContent = t("dt.loadError");
      return;
    }
    const suite = catalogue.suites.find((s) => s.id === "convert");
    if (suite) {
      $("suite-name").textContent = label(suite);
      $("suite-desc").textContent = label(suite.desc);
      document.title = label(suite) + " · " + t("brand.name");
    }
    const converterIds = new Set(
      catalogue.tools.filter((tool) => tool.suite === "convert").map((tool) => tool.id)
    );
    const accepted = new Set(
      catalogue.tools
        .filter((tool) => converterIds.has(tool.id))
        .flatMap((tool) => tool.accepts || [])
    );
    document.getElementById("picker").accept = acceptList([...accepted]);
    render();
    refreshJobs();
  }

  let loading;
  loading = load();
})();
