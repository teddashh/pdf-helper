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
  const repairFiles = new WeakMap();
  let repairController;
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
    if (option.key === "dateValue") {
      const type = values.dateMark === "date" ? "date" : "datetime-local";
      return `<div class="field"><label for="${id}">${name}</label>` +
        `<input class="input" type="${type}" id="${id}" data-key="dateValue"></div>`;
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
        const rule = current.inputs;
        return rule?.batchBytes && staged.filter(file => rule.groups[0].kinds.includes(file.kind)).length <= 1;
      });
  }

  function restoreOptions(keep) {
    for (const target of $("options").querySelectorAll("[data-key]")) {
      if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) continue;
      const was = keep[target.dataset.key];
      if (was === undefined) continue;
      if (target instanceof HTMLInputElement && target.dataset.value !== undefined) target.checked = was.includes(target.dataset.value);
      else if (target instanceof HTMLInputElement && target.type === "checkbox") target.checked = !!was;
      else if (target.dataset.key === "dateValue" && was && target instanceof HTMLInputElement) {
        target.value = target.type === "date" ? was.slice(0,10) : was.length === 10 ? was + "T00:00" : was;
      } else target.value = was;
    }
  }

  function rerenderOptions() {
    const keep = readOptions();
    renderOptions();
    restoreOptions(keep);
  }

  function renderOptions() {
    $("attachment-picker")?.remove();
    repairController?.abort();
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
    if (["seal-generate", "sign-type"].includes(current?.id)) {
      const picker=$("opt-font"), text=$("opt-text");
      const hint=document.createElement("small");
      hint.className="hint";
      hint.id="font-coverage";
      hint.setAttribute("aria-live","polite");
      picker.after(hint);
      const moduleUrl="/studio/typefaces.mjs";
      import(moduleUrl).then(({showCoverage})=>showCoverage(picker,text,hint,(en,zh)=>lang()==="zh"?zh:en))
        .catch(()=>{hint.textContent=lang()==="zh"?"製作時會逐字檢查。":"Coverage will be checked when rendering.";});
    }
    const date = $("opt-dateMark");
    if (date) {
      const hint = document.createElement("small");
      hint.className = "hint";
      hint.textContent = t("ink.caption");
      date.after(hint);
    }
    const corners = $("opt-corners");
    if (current.id === "scan-repair" && corners instanceof HTMLInputElement && staged.length) {
      const file = repairFiles.get(staged[0]);
      repairController = new AbortController();
      const { signal } = repairController;
      const source = "/studio/repair.mjs";
      import(source).then(module=>module.preview(file,staged[0]?.kind,corners,lang()==="zh",signal)).catch(()=>{
        if (signal.aborted) return;
        repairController.abort();
        const fallback = corners.nextElementSibling || document.createElement("p");
        fallback.className = "hint";
        fallback.textContent = lang()==="zh"
          ? "無法在此預覽。請輸入百分比座標或重新選擇本機檔案。"
          : "Preview unavailable. Enter percentages or select a local file.";
        corners.after(fallback);
      });
    }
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
    if (out.dateMark && out.dateMark !== "none" && !out.dateValue) {
      // Wall clock on the user's device, including for a remote private installation.
      const now = new Date();
      const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
      out.dateValue = local.toISOString().slice(0, out.dateMark === "date" ? 10 : 16);
    }
    return out;
  }

  // ---- tool panel --------------------------------------------------------

  // Show whichever tool the URL names. A hash that matches nothing — a stale
  // bookmark, or a tool that isn't built yet — sends the reader back to the
  // portal rather than leaving them on an empty page.
  async function loadUpload(id, signal = AbortSignal.timeout(30000)) {
    const res = await fetch(API + "/uploads/" + encodeURIComponent(id), {signal});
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
    repairController?.abort();
    uploads.reset();
    document.querySelector("signature-pad")?.remove();
    document.querySelector(".dt-ink-links")?.remove();
    staged = [];
    $("attachment-picker")?.remove();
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
    if (current.id === "doc-ask" || current.id === "translate-doc") {
      $("tool-desc").append(" ", t("suite.description"));
    }
    if (current.id === "pdf-to-pdfa" || current.id === "submission-check") {
      const checkFirst = current.id === "pdf-to-pdfa";
      const link = document.createElement("a");
      link.href = checkFirst ? "#submission-check" : "#pdf-to-pdfa";
      link.textContent = t(checkFirst ? "dt.checkFirst" : "dt.archive");
      $("tool-desc").append(" ", link);
    }
    if (custom) return;
    // Anything the server cannot do goes above the drop zone; when nothing here
    // would work, there is no point offering the file picker or the button.
    const limits = current.limits || [];
    const stopped = limits.some((l) => l.level === "blocked");
    $("limits").hidden = !limits.length;
    $("limits").innerHTML = limits
      .map((l) => `<li class="${l.level === "blocked" ? "blocked" : ""}">${esc(label(l))}</li>`)
      .join("");
    uploads.update();

    // Some tools work on text typed into the form and take no files at all,
    // so they get no drop zone to leave sitting there unusable.
    const drawing = current.id === "sign-draw";
    const making = drawing || current.id === "seal-generate" || current.id === "sign-type";
    $("run").textContent = t(making ? "ink.make" : "dt.run");
    if (drawing && !stopped) $("options").before(document.createElement("signature-pad"));
    if (current.id === "pdf-stamp" || current.id === "pdf-seam-stamp") {
      const links = document.createElement("nav");
      links.className = "dt-ink-links";
      for (const tool of catalogue.tools.filter(row => ["seal-generate", "sign-type", "sign-draw"].includes(row.id))) {
        const link = document.createElement("a");
        link.href = "#" + tool.id;
        link.textContent = label(tool);
        links.append(link);
      }
      $("drop").before(links);
    }
    const takesFiles = current.accepts.length > 0 && !stopped && !drawing;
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
    if (uploadId && takesFiles) uploads.enqueue([], uploadId);
  }

  function renderFiles() {
    // A number belongs to one upload, even when its replacement has the same name.
    const numbers = $("opt-attachmentNumbers");
    if (numbers instanceof HTMLInputElement) numbers.value = "";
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

  const uploads = window.DocResults.wireUploads(addFiles, () =>
    current && !current.limits?.some(limit => limit.level === "blocked"));

  async function addFiles(list, uploadId, signal) {
    if (!current) return;
    const input = staged;
    const incoming = uploadId ? [null] : [...list];
    const notices = [];
    const errors = [];
    const rule = current.inputs;
    if (rule?.batchBytes && !uploadId) {
      const max = rule.groups.reduce((n, group) => n + (group.count ?? group.max), 0);
      const size = staged.reduce((n, file) => n + file.bytes, 0) + incoming.reduce((n, file) => n + file.size, 0);
      if (staged.length + incoming.length > max || size > rule.batchBytes) {
        $("msg").textContent = (lang() === "zh" ? "超過批次上限，未加入新檔案。" : "Batch limit exceeded. No files added. ") + label(rule);
        return;
      }
    }
    if (!current.multiple && incoming.length > 1) {
      incoming.splice(1);
      notices.push(t("dt.oneFileOnly"));
    }
    for (const [i,file] of incoming.entries()) {
      const count = incoming.length > 1 ? (i + 1) + " / " + incoming.length + " · " : "";
      $("msg").textContent = uploadId ? t("dt.nextLoading") : count + t("dt.uploading", { name: file.name });
      try {
        let body;
        if (uploadId) {
          body = await loadUpload(uploadId, AbortSignal.any([signal, AbortSignal.timeout(30000)]));
        } else {
          const res = await fetch(`${API}/uploads?name=${encodeURIComponent(file.name)}`, {
            method: "POST",
            headers: { "content-type": "application/octet-stream" },
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]),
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
          if (current.id === "scan-repair" && file) {
            repairFiles.set(body,file);
            const corners = $("opt-corners");
            if (corners instanceof HTMLInputElement) corners.value = "";
          }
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
    if (rule?.batchBytes && staged.filter(file=>rule.groups[0].kinds.includes(file.kind)).length > rule.groups[0].max) {
      errors.push(label(rule));
    }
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
      const values = currentValues(current.options || []);
      const groups = rule.groups.filter((group) => visible(group, values));
      return groups.every((group) => okay(
        group, staged.filter((f) => group.kinds.includes(f.kind)).length
      )) && staged.every((file) => groups.some((group) => group.kinds.includes(file.kind)));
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
    if (document.getElementById("run").disabled) return;
    const pad = document.querySelector("signature-pad canvas");
    if (pad && !pad.hasAttribute("data-ink")) {
      $("msg").textContent = t("ink.missing");
      return;
    }
    const date = $("opt-dateValue");
    if (date instanceof HTMLInputElement && !date.validity.valid) {
      $("msg").textContent = t("ink.date");
      return;
    }
    if (!staged.length && current.accepts.length && !pad) {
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
    await uploads.submit({
      tool: current.id,
      uploadIds: staged.map(file=>file.id),
      options: buildOptions(),
    }, refreshJobs, pad instanceof HTMLCanvasElement ? pad : undefined);
  }

  // ---- jobs --------------------------------------------------------------

  // Findings from tools that inspect rather than transform. The shape is
  // generic on purpose — see the header of lib/doctools/py/pdf_security.py.
  // A cell is a string, a {en,zh} pair, or — where a tool has something to
  // point at inside the text, as the comparisons do — a list of pieces each
  // marked as added, removed, or neither.
  function cell(value) {
    if (typeof value?.thumbnail==="string" && /^data:image\/png;base64,[a-zA-Z0-9+/=]{1,65536}$/.test(value.thumbnail)) {
      return `<img width="96" loading="lazy" alt="" src="${value.thumbnail}">`;
    }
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

  // Keep the choices outside the polling job list so a refresh cannot
  // discard checked rows or move focus. Match the immutable upload id.
  function offerAttachments(job) {
    const source = job.params?.uploadIds;
    if (current?.id !== "pdf-extract" || job.tool !== current.id || job.status !== "done" ||
        job.params?.options?.take !== "attachments" || job.params.options.mode !== "list" ||
        source?.length !== 1 || staged.length !== 1 || source[0] !== staged[0].id ||
        $("attachment-picker")) return;
    const {take,mode} = readOptions();
    if (take !== "attachments" || mode !== "list") return;
    const [table,scope] = job.result?.report?.sections || [];
    if (table?.type !== "table" || !table.rows.length || table.rows.length > 500 ||
        !table.rows.every((row,index) => row[3] === String(index + 1))) return;

    const picker = document.createElement("fieldset");
    picker.id = "attachment-picker";
    const zh = lang() === "zh";
    picker.innerHTML = `
      <legend>${zh ? "選擇要處理的附件" : "Choose attachments"}</legend>
      <p class="hint">${esc(label(scope?.text))}</p>
      <div class="dt-choices">${table.rows.map(([name,size,desc,num]) => `
        <label><input type="checkbox" value="${esc(num)}">
          <span>${esc(num)} · <bdi>${esc(name)}</bdi>
          <small class="hint">${esc(bytes(Number(size)))} ${esc(desc)}</small></span>
        </label>`).join("")}</div>
      <div class="dt-out">
        <button class="btn sm" data-action="save" type="button" disabled>${zh ? "另存所選附件" : "Save selected"}</button>
        <button class="btn ghost sm" data-action="strip" type="button" disabled>${zh ? "從副本移除所選附件" : "Remove selected from a copy"}</button>
      </div>`;
    const buttons = picker.querySelectorAll("button");
    picker.onchange = () => {
      for (const button of buttons) button.disabled = !picker.querySelector(":checked");
    };
    for (const button of buttons) {
      button.onclick = async () => {
        if (!picker.isConnected || staged.length !== 1 || source[0] !== staged[0].id) return;
        const selected = [...picker.querySelectorAll("input")].filter(box=>box.checked);
        if (!selected.length) return;
        picker.disabled = true;
        try {
          await uploads.submit({
            tool: current.id, uploadIds: source,
            options: {take, mode: button.dataset.action, attachmentNumbers: selected.map(box=>box.value).join(",")},
          }, refreshJobs);
        } finally {
          picker.disabled = false;
        }
      };
    }
    $("options").after(picker);
  }

  function jobHtml(job) {
    offerAttachments(job);
    const tool = catalogue.tools.find((x) => x.id === job.tool);
    const name = tool ? label(tool) : job.tool;
    const batch = job.result?.report?.batch;
    const state = batch?.failed ? (batch.succeeded ? (lang() === "zh" ? "部分失敗" : "Partial") : t("dt.status.failed"))
      : t("dt.status." + job.status);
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
      (job.result && job.result.report ? reportHtml(job, !!files, !!batch || !!tool?.reportPrimary) : "") +
      `</div>` +
      `<span class="dt-st ${esc(batch?.failed ? "failed" : job.status)}">${esc(state)}</span>` +
      (busy
        ? `<button type="button" class="btn ghost sm" data-cancel="${esc(job.id)}">${esc(t("dt.cancel"))}</button>`
        : "") +
      `</div>`
    );
  }

  const refreshJobs = window.DocResults.watchJobs(jobHtml);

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
    if (current.inputs?.batchBytes) $("msg").textContent = "";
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


  (async function start() {
    try {
      const res = await fetch(`${API}/catalogue`, {signal:AbortSignal.timeout(30000)});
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
