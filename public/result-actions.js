"use strict";

// Job history refreshes while other jobs run. Keep one tool chooser outside
// the list so a progress update cannot dismiss it or reset the selection.
(function () {
  const t = key => window.I18N.t(key);
  const base = "/api/apps/doctools";
  const resultUrl = (id, name) => base + "/jobs/" + encodeURIComponent(id) + "/files/" + encodeURIComponent(name);

  function files(job, escape) {
    return (job.result?.files || []).map(({ name }) => {
      const download = `<a class="btn ghost sm" href="${resultUrl(job.id, name)}" download>⭳ ${escape(name)}</a>`;
      if (!/\.pdf$/i.test(name)) return download;
      const query = new URLSearchParams({ job: job.id, file: name });
      return `<span class="dt-result">${download}` +
        `<a class="dt-studio" href="/apps/pdf?${escape(query.toString())}">${escape(t("dt.studio"))}</a>` +
        `<button type="button" class="btn ghost sm" data-continue="${escape(job.id)}" data-file="${escape(name)}">` +
        `${escape(t("dt.continue"))} →</button></span>`;
    }).join("");
  }

  function wire(catalogue, studio = null) {
    const dialog = document.createElement("dialog");
    dialog.className = "card dt-next";
    dialog.setAttribute("aria-labelledby", "next-title");
    dialog.innerHTML = `<h2 id="next-title" data-i18n="dt.continue"></h2>
      <p class="dt-filename"></p>
      <div class="field"><label for="next-tool" data-i18n="dt.nextTool"></label>
      <select class="input" id="next-tool" autofocus></select></div>
      <p class="status-msg err" role="status"></p>
      <div class="toolbar"><button type="button" class="btn ghost" data-i18n="dt.cancel"></button>
      <button type="button" class="btn" id="next-run" data-i18n="dt.nextOpen"></button></div>`;
    document.body.append(dialog);
    window.I18N.applyStatic(dialog);
    const picker = dialog.querySelector("select");
    const message = dialog.querySelector("[role=status]");
    const run = dialog.querySelector("button#next-run");
    if (!(run instanceof HTMLButtonElement)) return;
    function localize() {
      const lang = window.I18N.getLang();
      const selected = picker.value;
      picker.replaceChildren();
      for (const category of catalogue.categories) {
        const group = document.createElement("optgroup");
        group.label = category[lang] || category.en;
        for (const tool of catalogue.tools) {
          if (tool.category !== category.id || !tool.ready || !tool.accepts.includes("pdf") ||
              tool.limits?.some(limit => limit.level === "blocked")) continue;
          group.append(new Option(tool[lang] || tool.en, tool.id));
        }
        if (group.children.length) picker.append(group);
      }
      if (selected) picker.value = selected;
    }
    localize();
    if (studio) window.addEventListener("pdf-language",localize);
    let endpoint;
    let request;
    const show = file => {
      request?.abort();
      request = null;
      dialog.querySelector(".dt-filename").textContent = file;
      message.textContent = "";
      picker.disabled = false;
      run.disabled = !picker.value;
      dialog.showModal();
    };
    if (studio) {
      studio.button.onclick = () => show(window.I18N.getLang() === "zh" ?
        "只將輸出 PDF 傳到此工具伺服器。接續處理後，瀏覽器中的編排紀錄會清除。" :
        "Only the output PDF goes to this tool server. Continuing clears the browser layout history.");
    } else document.getElementById("jobs").addEventListener("click", e => {
      const trigger = e.target instanceof Element && e.target.closest("button[data-continue]");
      if (!(trigger instanceof HTMLButtonElement)) return;
      const { continue: job, file } = trigger.dataset;
      endpoint = resultUrl(job, file) + "/stage";
      show(file);
    });
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.onclose = () => { if (!dialog.open) request?.abort(); };
    run.onclick = async () => {
      request?.abort();
      const current = new AbortController();
      request = current;
      const { signal } = current;
      const timer = setTimeout(() => current.abort(new DOMException("Timeout","TimeoutError")), 60000);
      run.disabled = picker.disabled = true;
      message.textContent = "";
      try {
        const body = studio ? await studio.compose() : undefined;
        signal.throwIfAborted();
        const res = await fetch(studio ? base + "/uploads?name=studio.pdf" : endpoint, {method:"POST", body, signal});
        if (res.status === 413) throw new Error(t("dt.nextLarge"));
        if (res.status === 410 || res.status === 404) throw new Error(t("dt.nextMissing"));
        if (!res.ok) throw new Error(t("dt.nextFailed"));
        const { id } = await res.json();
        signal.throwIfAborted();
        if (dialog.open && request === current) {
          studio?.leave();
          location.assign("/apps/doctools?upload=" + encodeURIComponent(id) + "#" + encodeURIComponent(picker.value));
        }
      } catch (error) {
        if (current !== request || !dialog.open) return;
        message.textContent = signal.aborted || !(error instanceof Error) ? t("dt.nextFailed") : error.message;
        run.disabled = picker.disabled = false;
      } finally {
        clearTimeout(timer);
        if (request === current) request = null;
      }
    };
  }

  // Preserve the order of separate drops, including a staged job result.
  // Changing tools discards queued reads and aborts the old network request.
  function wireUploads(consume, ready) {
    const picker = document.getElementById("picker");
    const drop = document.getElementById("drop");
    const run = document.getElementById("run");
    let controller = new AbortController();
    let queue = [];
    const update = () => { run.disabled = !!queue.length || !ready(); };
    async function enqueue(files, uploadId = "") {
      queue.push({ files, uploadId });
      if (queue.length > 1) return;
      const {signal} = controller;
      update();
      while (queue.length && !signal.aborted) {
        const item = queue[0];
        try {
          await consume(item.files,item.uploadId,signal);
        } catch {
          if (!signal.aborted) document.getElementById("msg").textContent = t("dt.nextFailed");
        }
        if (!signal.aborted) queue.shift();
      }
      if (!signal.aborted) update();
    }
    picker.onchange = () => {
      void enqueue([...picker.files]);
      picker.value = "";
    };
    drop.onclick = () => picker.click();
    drop.onkeydown = event => {
      if (event.key !== "Enter" && event.key !== " ") return;
      event.preventDefault();
      picker.click();
    };
    drop.ondragenter = drop.ondragover = event => {
      event.preventDefault();
      drop.classList.add("over");
    };
    drop.ondragleave = () => drop.classList.remove("over");
    drop.ondrop = event => {
      event.preventDefault();
      drop.classList.remove("over");
      if (event.dataTransfer?.files.length) void enqueue([...event.dataTransfer.files]);
    };
    return { enqueue, update, reset() {
      controller.abort();
      controller = new AbortController();
      queue = [];
    }};
  }

  window.DocResults = { files, wire, wireUploads };
})();
