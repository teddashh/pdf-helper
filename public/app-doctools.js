"use strict";

// Document Toolbox — runs the single tool named in location.hash, and lists
// this account's jobs. The portal is the catalogue: it links here as
// /apps/doctools#<tool-id>, so this page never shows a tool list of its own.
//
// The tool definition (including its option form) comes from the server, so
// adding a tool needs no change here: describe its options in
// lib/doctools/registry.js and the form renders itself.

(function () {
  const API = "/api/apps/doctools";
  const t = (k, p) => (window.I18N ? window.I18N.t(k, p) : k);
  const lang = () => (window.I18N && window.I18N.getLang() === "zh" ? "zh" : "en");
  const $ = (id) => document.getElementById(id);

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
    );
  }

  // Pick the field for the active language, falling back to English.
  const label = (o) => (o && (o[lang()] || o.en)) || "";

  function bytes(n) {
    if (!Number.isFinite(n)) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + " KB";
    return (n / 1024 / 1024).toFixed(1) + " MB";
  }

  // The server groups byte-identical aliases under one canonical kind.  File
  // choosers still need every familiar extension or they hide files that drag
  // and drop would accept just fine.
  const EXTENSIONS = {
    jpg: [".jpg", ".jpeg"],
    tif: [".tif", ".tiff"],
    docx: [".docx", ".docm"],
    xlsx: [".xlsx", ".xlsm"],
    pptx: [".pptx", ".pptm"],
  };
  const acceptList = (kinds) => kinds.flatMap((kind) => EXTENSIONS[kind] || ["." + kind]).join(",");

  let catalogue = { categories: [], tools: [] };
  let current = null; // the open tool
  let staged = []; // uploads for the open tool: { id, name, bytes }
  let pollTimer = null;
  const reportOpen = new Map(); // job id -> whether the user expanded its report

  // ---- option form -------------------------------------------------------

  // A field is shown only when every key in `showIf` currently has that value —
  // or, where a field suits more than one mode, any value in that key's list.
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

  function fieldHtml(option, values) {
    const id = "opt-" + option.key;
    const name = esc(label(option));
    let placeholder = option.placeholder || "";
    for (const [key, choices] of Object.entries(option.placeholderBy || {})) {
      const chosen = choices && choices[String(values[key])];
      if (chosen) placeholder = chosen;
    }
    if (staged.length && option.placeholderByKind) {
      const choices = staged.map((file) => option.placeholderByKind[file.kind]).filter(Boolean);
      if (choices.length === staged.length && choices.every((choice) => choice === choices[0])) {
        placeholder = choices[0];
      }
    }
    const ph = placeholder ? ` placeholder="${esc(placeholder)}"` : "";
    const required = option.required ? " required aria-required=\"true\"" : "";
    if (option.type === "checkbox") {
      return (
        `<div class="field"><label style="display:flex;gap:8px;align-items:center">` +
        `<input type="checkbox" id="${id}" data-key="${esc(option.key)}"${option.default ? " checked" : ""} />` +
        `<span>${name}</span></label></div>`
      );
    }
    if (option.type === "multi") {
      const chosen = (option.default || []).map(String);
      const boxes = (option.choices || [])
        .map(
          (c) =>
            `<label style="display:flex;gap:8px;align-items:center">` +
            `<input type="checkbox" data-key="${esc(option.key)}" data-value="${esc(c.value)}"` +
            `${chosen.includes(String(c.value)) ? " checked" : ""} />` +
            `<span>${esc(label(c))}</span></label>`
        )
        .join("");
      return (
        `<div class="field"><label>${name}</label>` +
        `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(170px,1fr));gap:6px">` +
        `${boxes}</div></div>`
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
      return `<div class="field"><label for="${id}">${name}</label>` +
        `<select class="input" id="${id}" data-key="${esc(option.key)}"${required}>${opts}</select></div>`;
    }
    if (option.type === "lines") {
      return `<div class="field"><label for="${id}">${name}</label>` +
        `<textarea class="input" id="${id}" rows="4" data-key="${esc(option.key)}"${ph}${required}></textarea></div>`;
    }
    const numeric = option.type === "number";
    const secret = option.type === "password";
    const attrs =
      (numeric ? ' type="number"' : secret ? ' type="password" autocomplete="off"' : ' type="text"') +
      (option.min != null ? ` min="${esc(option.min)}"` : "") +
      (option.max != null ? ` max="${esc(option.max)}"` : "") +
      (option.maxLength != null ? ` maxlength="${esc(option.maxLength)}"` : "");
    const value = option.default != null ? ` value="${esc(option.default)}"` : "";
    return `<div class="field"><label for="${id}">${name}</label>` +
      `<input class="input" id="${id}" data-key="${esc(option.key)}"${attrs}${value}${ph}${required} /></div>`;
  }

  function readOptions() {
    const values = {};
    for (const el of $("options").querySelectorAll("[data-key]")) {
      if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement || el instanceof HTMLTextAreaElement)) continue;
      const key = el.dataset.key;
      if (el.dataset.value !== undefined) {
        // A multi-choice field is many boxes under one key, and reads back as
        // the list of the values whose box is ticked.
        const picked = values[key] || (values[key] = []);
        if (el instanceof HTMLInputElement && el.checked) picked.push(el.dataset.value);
      } else if (el instanceof HTMLInputElement && el.type === "checkbox") values[key] = el.checked;
      else values[key] = el.value;
    }
    return values;
  }

  // What every field is set to, including the ones `showIf` is currently
  // hiding: on the first render nothing is on screen yet, so a condition that
  // matches its own default has to read the default rather than `undefined`.
  function currentValues(schema) {
    const shown = readOptions();
    const values = {};
    for (const option of schema) {
      values[option.key] = option.key in shown ? shown[option.key] : option.default;
    }
    return values;
  }

  function optionSchema() {
    const raw = readOptions();
    const values = {};
    for (const option of current.options || []) {
      values[option.key] = option.key in raw ? raw[option.key] : option.default;
    }
    return (current.options || [])
      .filter((option) => !option.multipleOnly || staged.length > 1)
      .filter((option) => {
        if (!option.singleOnly || staged.length <= 1) return true;
        if (option.batchIf && matches(option.batchIf, values)) return true;
        return option.batchKinds && staged.every((file) => option.batchKinds.includes(file.kind));
      });
  }

  function restoreOptions(keep) {
    for (const target of $("options").querySelectorAll("[data-key]")) {
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) continue;
      const was = keep[target.dataset.key];
      if (was === undefined) continue;
      if (target instanceof HTMLInputElement && target.dataset.value !== undefined) target.checked = was.includes(target.dataset.value);
      else if (target instanceof HTMLInputElement && target.type === "checkbox") target.checked = !!was;
      else target.value = was;
    }
  }

  function rerenderOptions() {
    const keep = readOptions();
    renderOptions();
    restoreOptions(keep);
  }

  function renderOptions() {
    const schema = optionSchema();
    if (!schema.length) {
      $("options").innerHTML = "";
      return;
    }
    const values = currentValues(schema);
    $("options").innerHTML = schema
      .filter((o) => visible(o, values))
      .map((option) => fieldHtml(option, values))
      .join("");
    // Re-render on change so showIf fields appear and disappear as chosen.
    for (const el of $("options").querySelectorAll("select, input[type=checkbox]")) {
      el.addEventListener("change", () => {
        const keep = readOptions();
        renderOptions();
        restoreOptions(keep);
      });
    }
  }

  function hasValue(value, option, nonZero) {
    if (Array.isArray(value)) return value.length > 0;
    if (option?.type === "password") return typeof value === "string" && value.length > 0;
    if (nonZero) return Number.isFinite(Number(value)) && Number(value) !== 0;
    return value != null && String(value).trim() !== "";
  }

  function optionError() {
    const schema = optionSchema();
    const values = currentValues(schema);
    for (const option of schema.filter((item) => visible(item, values))) {
      const value = values[option.key];
      if (option.required && !hasValue(value, option)) {
        return t("dt.required", { field: label(option) });
      }
      if (typeof value === "string" && option.maxLength != null && [...value].length > option.maxLength) {
        return t("dt.maxLength", { field: label(option), max: option.maxLength });
      }
      if (option.type === "number" && hasValue(value, option)) {
        const number = Number(value);
        if (!Number.isFinite(number)) return t("dt.number", { field: label(option) });
        if ((option.min != null && number < option.min) || (option.max != null && number > option.max)) {
          return t("dt.numberRange", {
            field: label(option),
            range: option.min != null && option.max != null
              ? `${option.min}–${option.max}`
              : option.min != null ? `≥ ${option.min}` : `≤ ${option.max}`,
          });
        }
      }
    }
    for (const rule of current.requirements || []) {
      if (!visible(rule, values)) continue;
      const okay = (rule.keys || []).some((key) => {
        const option = (current.options || []).find((item) => item.key === key);
        return hasValue(values[key], option, rule.nonZero);
      });
      if (!okay) return label(rule);
    }
    return "";
  }

  // Turn the form values into the payload the worker expects.
  function buildOptions() {
    const raw = readOptions();
    const out = {};
    for (const option of current.options || []) {
      if (!(option.key in raw)) continue;
      let value = raw[option.key];
      if (option.type === "number") {
        if (value === "") continue;
        value = Number(value);
        if (!Number.isFinite(value)) continue;
      } else if (option.type === "lines") {
        // A plain list is a set of items, so semicolons separate them too and
        // each is trimmed. A `verbatim` field is text as typed -- its leading
        // space carries meaning and a semicolon is just punctuation.
        const split = option.verbatim ? /\n/ : /[\n;]+/;
        const trim = option.verbatim ? (s) => s.replace(/\s+$/, "") : (s) => s.trim();
        value = String(value)
          .split(split)
          .map(trim)
          .filter((s) => s.trim());
        if (!value.length) continue;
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

  // ---- tool panel --------------------------------------------------------

  // Show whichever tool the URL names. A hash that matches nothing — a stale
  // bookmark, or a tool that isn't built yet — sends the reader back to the
  // portal rather than leaving them on an empty page.
  async function loadUpload(id) {
    const res = await fetch(API + "/uploads/" + encodeURIComponent(id));
    if (!res.ok) throw new Error(t(res.status === 404 ? "dt.nextMissing" : "dt.nextFailed"));
    return res.json();
  }

  function openFromHash(uploadId = "") {
    let id;
    try {
      id = decodeURIComponent(location.hash.replace(/^#/, ""));
    } catch {
      id = "invalid-bookmark";
    }
    current = catalogue.tools.find((x) => x.id === id && x.ready) || null;
    staged = [];
    // Defaults for the new tool must not be inferred from fields left in the
    // DOM by the old hash (several tools deliberately reuse keys like mode).
    $("options").innerHTML = "";
    // A tool may bring its own interface instead of the form-and-run panel.
    const custom = current && current.ui === "editor";
    if (window.DocEditor) {
      if (custom) window.DocEditor.open(current, uploadId ? loadUpload(uploadId) : undefined);
      else window.DocEditor.close();
    }
    $("panel").hidden = !current || custom;
    $("no-tool").hidden = !!current;

    if (!current) {
      document.title = t("dt.title") + " · " + t("brand.name");
      document.getElementById("back").href = "/";
      document.getElementById("back").textContent = t("dt.back");
      $("tool-name").textContent = t("dt.title");
      $("tool-desc").textContent = t("dt.intro");
      $("no-tool").textContent = t(id ? "dt.unknownTool" : "dt.pickTool");
      return;
    }
    document.title = label(current) + " · " + t("brand.name");
    const suite = catalogue.suites.find((item) => item.id === current.suite);
    document.getElementById("back").href = suite ? `/apps/${encodeURIComponent(suite.id)}` : "/";
    document.getElementById("back").textContent = suite ? `← ${label(suite)}` : t("dt.back");
    $("tool-name").textContent = label(current);
    $("tool-desc").textContent = label(current.desc);
    if (custom) return;
    // Anything the server cannot do goes above the drop zone; when nothing here
    // would work, there is no point offering the file picker or the button.
    const limits = current.limits || [];
    const stopped = limits.some((l) => l.level === "blocked");
    $("limits").hidden = !limits.length;
    $("limits").innerHTML = limits
      .map((l) => `<li class="${l.level === "blocked" ? "blocked" : ""}">${esc(label(l))}</li>`)
      .join("");
    document.getElementById("run").disabled = stopped;

    // Some tools work on text typed into the form and take no files at all,
    // so they get no drop zone to leave sitting there unusable.
    const takesFiles = current.accepts.length > 0 && !stopped;
    $("drop").hidden = !takesFiles;
    // A tool wanting a particular combination asks for it in words, because
    // "accepts PDF, PNG, JPG" reads as "any one of these will do".
    $("accepts").textContent = !takesFiles
      ? ""
      : current.inputs
        ? label(current.inputs)
        : t("dt.accepts", { list: current.accepts.join(", ").toUpperCase() });
    document.getElementById("picker").multiple = !!current.multiple;
    document.getElementById("picker").accept = acceptList(current.accepts);
    $("msg").textContent = "";
    renderFiles();
    renderOptions();
    if (uploadId && takesFiles) addFiles([], uploadId);
  }

  function renderFiles() {
    $("files").innerHTML = staged
      .map(
        (f, i) =>
          `<li class="dt-file"><span class="grow">${esc(f.name)}</span>` +
          `<small>${bytes(f.bytes)}</small>` +
          (current?.ordered && staged.length > 1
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

  async function addFiles(list, uploadId = "") {
    const input = staged;
    const incoming = uploadId ? [null] : [...list];
    const notices = [];
    const errors = [];
    if (!current.multiple && incoming.length > 1) {
      incoming.splice(1);
      notices.push(t("dt.oneFileOnly"));
    }
    for (const file of incoming) {
      $("msg").textContent = uploadId ? t("dt.nextLoading") : t("dt.uploading", { name: file.name });
      try {
        let body;
        if (uploadId) {
          body = await loadUpload(uploadId);
        } else {
          const res = await fetch(`${API}/uploads?name=${encodeURIComponent(file.name)}`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            body: file,
          });
          body = await res.json();
          if (!res.ok) throw new Error(body.error || res.statusText);
        }
        if (staged !== input) return;
        if (!current.accepts.includes(body.kind)) {
          // This message already identifies the file.  Keep it out of the
          // generic catch below, which prefixes upload/transport failures with
          // the filename and would otherwise say "notes.md: notes.md is …".
          errors.push(t("dt.notAccepted", { name: body.name, kind: body.kind.toUpperCase() }));
          continue;
        }
        if (!current.multiple) {
          if (staged.length) notices.push(t("dt.replaced", { name: body.name }));
          staged = [body];
        } else {
          staged.push(body);
        }
      } catch (e) {
        if (staged !== input) return;
        errors.push(uploadId ? e.message : `${file.name}: ${e.message}`);
      }
    }
    renderFiles();
    rerenderOptions();
    $("msg").textContent = [...errors, ...notices].join(" · ");
  }

  // True when the staged files are the combination the tool asked for. The
  // worker checks this too and is the authority; this only spares the user a
  // queued job that was never going to run.
  function inputsSatisfied() {
    const rule = current.inputs;
    if (!rule) return true;
    const okay = (group, count) => group.count != null
      ? count === group.count
      : count >= (group.min == null ? 0 : group.min) && count <= (group.max == null ? 60 : group.max);
    if (rule.groups) {
      return rule.groups.every((group) => okay(
        group, staged.filter((f) => group.kinds.includes(f.kind)).length
      )) && staged.every((file) => rule.groups.some((group) => group.kinds.includes(file.kind)));
    }
    if (rule.alternatives) {
      return rule.alternatives.some((choice) =>
        okay(choice, staged.filter((file) => choice.kinds.includes(file.kind)).length) &&
        staged.every((file) => choice.kinds.includes(file.kind))
      );
    }
    return true;
  }

  async function run() {
    if (!staged.length && current.accepts.length) {
      $("msg").textContent = t("dt.pickFirst");
      return;
    }
    if (!inputsSatisfied()) {
      $("msg").textContent = label(current.inputs);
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
          tool: current.id,
          uploadIds: staged.map((f) => f.id),
          options: buildOptions(),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error || res.statusText);
      // Keep the source in place: inspect→change and failed→retry are ordinary
      // two-step flows. Passwords are the exception and never remain in the DOM.
      for (const input of $("options").querySelectorAll('input[type="password"]')) if (input instanceof HTMLInputElement) input.value = "";
      $("msg").textContent = t("dt.queued");
      refreshJobs();
    } catch (e) {
      $("msg").textContent = e.message;
    } finally {
      document.getElementById("run").disabled = false;
    }
  }

  // ---- jobs --------------------------------------------------------------

  // Findings from tools that inspect rather than transform. The shape is
  // generic on purpose — see the header of lib/doctools/py/pdf_security.py.
  // A cell is a string, a {en,zh} pair, or — where a tool has something to
  // point at inside the text, as the comparisons do — a list of pieces each
  // marked as added, removed, or neither.
  function cell(value) {
    if (Array.isArray(value)) {
      return value
        .map((piece) => {
          const text = esc(piece && typeof piece === "object" ? piece.text : piece);
          if (piece && piece.mark === "in") return `<ins>${text}</ins>`;
          if (piece && piece.mark === "out") return `<del>${text}</del>`;
          return text;
        })
        .join("");
    }
    return esc(value && typeof value === "object" ? label(value) : value);
  }

  function sectionHtml(section) {
    const head = `<h4>${esc(label(section.title))}</h4>`;
    if (section.type === "note") return head + `<p>${esc(label(section.text))}</p>`;
    const rows = (section.rows || [])
      .map((row) => `<tr>${row.map((v) => `<td>${cell(v)}</td>`).join("")}</tr>`)
      .join("");
    const columns = section.columns
      ? `<tr>${section.columns.map((c) => `<th>${cell(c)}</th>`).join("")}</tr>`
      : "";
    return head + `<table>${columns}${rows}</table>`;
  }

  function reportHtml(job, hasFiles, primary) {
    const sections = (job.result.report && job.result.report.sections) || [];
    if (!sections.length) return "";
    // Open by default when the report is the whole result, but the job list
    // re-renders while other jobs run, so an explicit toggle has to survive it.
    const remembered = reportOpen.get(job.id);
    const open = remembered === undefined ? (!hasFiles || primary) : remembered;
    return (
      `<details class="dt-report" data-report="${esc(job.id)}"${open ? " open" : ""}>` +
      `<summary>${esc(t("dt.report"))}</summary>` +
      sections.map(sectionHtml).join("") +
      `</details>`
    );
  }

  function jobHtml(job) {
    const tool = catalogue.tools.find((x) => x.id === job.tool);
    const name = tool ? label(tool) : job.tool;
    const state = t("dt.status." + job.status);
    const busy = job.status === "queued" || job.status === "running";
    const files = window.DocResults.files(job, esc);
    return (
      `<div class="dt-job"><div class="grow">` +
      `<b>${esc(name)}</b>` +
      // The worker's last progress note only tells you anything while it runs;
      // once finished the status badge says it better.
      (busy && job.message ? ` <small class="hint">${esc(job.message)}</small>` : "") +
      (job.error ? `<div class="hint" style="color:#c4314b">${esc(job.error)}</div>` : "") +
      (busy ? `<div class="dt-bar"><i style="width:${job.percent || 0}%"></i></div>` : "") +
      (files ? `<div class="dt-out">${files}</div>` : "") +
      (job.result && job.result.report ? reportHtml(job, !!files, !!tool?.reportPrimary) : "") +
      `</div>` +
      `<span class="dt-st ${esc(job.status)}">${esc(state)}</span>` +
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
      jobs = (await res.json()).jobs || [];
    } catch {
      $("jobs").innerHTML = `<p class="empty">${esc(t("dt.jobsOffline"))}</p>`;
      clearTimeout(pollTimer);
      pollTimer = setTimeout(refreshJobs, 3000);
      return;
    }
    $("jobs").innerHTML = jobs.length
      ? jobs.map(jobHtml).join("")
      : `<p class="empty">${esc(t("dt.noJobs"))}</p>`;

    // Only poll while something is actually moving.
    const busy = jobs.some((j) => j.status === "queued" || j.status === "running");
    clearTimeout(pollTimer);
    if (busy) pollTimer = setTimeout(refreshJobs, 1200);
  }

  // ---- wiring ------------------------------------------------------------

  document.getElementById("run").addEventListener("click", run);
  window.addEventListener("hashchange", () => openFromHash());
  // A tool with its own interface submits its own jobs; the list below is
  // still where they show up.
  document.addEventListener("doctools:job", refreshJobs);

  $("files").addEventListener("click", (e) => {
    const mover = e.target instanceof Element && e.target.closest("[data-move]");
    if (mover instanceof HTMLButtonElement) {
      const from = Number(mover.dataset.move);
      const to = from + Number(mover.dataset.by);
      if (to >= 0 && to < staged.length) [staged[from], staged[to]] = [staged[to], staged[from]];
      renderFiles();
      return;
    }
    const button = e.target instanceof Element && e.target.closest("[data-drop]");
    if (!(button instanceof HTMLButtonElement)) return;
    staged.splice(Number(button.dataset.drop), 1);
    renderFiles();
    rerenderOptions();
  });

  // `toggle` does not bubble, so listen in the capture phase.
  $("jobs").addEventListener(
    "toggle",
    (e) => {
      if (!(e.target instanceof HTMLDetailsElement)) return;
      const id = e.target.dataset.report;
      if (id) reportOpen.set(id, e.target.open);
    },
    true
  );

  $("jobs").addEventListener("click", async (e) => {
    const button = e.target instanceof Element && e.target.closest("[data-cancel]");
    if (!(button instanceof HTMLButtonElement)) return;
    button.disabled = true;
    await fetch(`${API}/jobs/${encodeURIComponent(button.dataset.cancel)}/cancel`, { method: "POST" });
    refreshJobs();
  });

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
  for (const type of ["dragenter", "dragover"]) {
    $("drop").addEventListener(type, (e) => {
      e.preventDefault();
      $("drop").classList.add("over");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    $("drop").addEventListener(type, (e) => {
      e.preventDefault();
      $("drop").classList.remove("over");
    });
  }
  $("drop").addEventListener("drop", (e) => {
    if (e.dataTransfer && e.dataTransfer.files.length) addFiles([...e.dataTransfer.files]);
  });

  (async function start() {
    try {
      const res = await fetch(`${API}/catalogue`);
      if (!res.ok) throw new Error(String(res.status));
      catalogue = await res.json();
      window.DocResults.wire(catalogue);
    } catch {
      $("no-tool").hidden = false;
      $("no-tool").textContent = t("dt.loadError");
      return;
    }
    const url = new URL(location.href);
    const uploadId = url.searchParams.get("upload");
    if (uploadId !== null) {
      url.searchParams.delete("upload");
      history.replaceState(history.state, "", url);
    }
    openFromHash(uploadId || "");
    refreshJobs();
  })();
})();
