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
      if (["seal-generate", "sign-type", "sign-draw"].includes(job.tool) && /\.png$/i.test(name)) {
        const action = (target, key) => `<button type="button" class="btn ghost sm" data-mark="${target}" ` +
          `data-job="${escape(job.id)}" data-file="${escape(name)}">${escape(t(key))} →</button>`;
        return `<div class="dt-ink"><img loading="lazy" src="${resultUrl(job.id,name)}" alt="${escape(t("ink.media"))}">` +
          download + action("pdf-stamp","ink.stamp") + action("pdf-seam-stamp","ink.seam") + "</div>";
      }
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
    } else document.getElementById("jobs").addEventListener("click", async e => {
      const mark = e.target instanceof Element && e.target.closest("button[data-mark]");
      if (mark instanceof HTMLButtonElement) {
        request?.abort();
        const current = new AbortController();
        request = current;
        const cancel = () => current.abort();
        window.addEventListener("hashchange", cancel, { once: true });
        mark.disabled = true;
        const { job, file, mark: target } = mark.dataset;
        try {
          const res = await fetch(resultUrl(job, file) + "/stage", {
            method: "POST", signal: AbortSignal.any([current.signal, AbortSignal.timeout(30000)])
          });
          if (!res.ok) throw new Error();
          const { id } = await res.json();
          if (!current.signal.aborted) location.assign("/apps/doctools?upload=" + encodeURIComponent(id) + "#" + target);
        } catch {
          if (!current.signal.aborted) document.getElementById("job-alert").textContent = t("dt.nextFailed");
        } finally {
          window.removeEventListener("hashchange", cancel);
          if (request === current) request = null;
          mark.disabled = false;
        }
        return;
      }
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
        const body = studio ? await studio.compose(signal).catch(() => { throw new Error(t("dt.nextFailed")); }) : undefined;
        signal.throwIfAborted();
        const headers = catalogue.draftScope ? {"X-Studio-Scope":catalogue.draftScope} : undefined;
        const res = await fetch(studio ? base + "/uploads?name=studio.pdf" : endpoint, {method:"POST", body, headers, signal});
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
    let submitting = false;
    const update = () => { run.disabled = submitting || !!queue.length || !ready(); };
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
    // A tool switch owns a new queue and new controls. An old completion
    // must never clear credentials or unlock a request in the new form.
    async function submit(payload, refreshJobs, pad = null) {
      if (submitting || queue.length || !ready()) return;
      const owner = controller;
      const message = document.getElementById("msg");
      const passwords = new Map([...document.querySelectorAll('#options input[type="password"]')]
        .filter(input=>input instanceof HTMLInputElement).map(input=>[input,input.value]));
      const signal = AbortSignal.any([owner.signal,AbortSignal.timeout(30000)]);
      submitting = true;
      update();
      message.textContent = t("dt.submitting");
      try {
        if (pad) {
          const png = await new Promise(resolve => pad.toBlob(resolve, "image/png"));
          if (!png || signal.aborted) throw new Error();
          const upload = await fetch(base + "/uploads?name=signature.png", { method: "POST", body: png, signal });
          const file = await upload.json();
          if (owner !== controller) return;
          if (!upload.ok) {
            message.textContent = file.error || t("dt.nextFailed");
            return;
          }
          payload.uploadIds = [file.id];
        }
        const res = await fetch(base+"/jobs",{
          method:"POST", headers:{"content-type":"application/json"},
          signal, body:JSON.stringify(payload)
        });
        const body = await res.json();
        if (owner !== controller) return;
        if (!res.ok) {
          message.textContent = body.error || res.statusText;
          return;
        }
        for (const [input,value] of passwords) {
          if (input.value === value) input.value = "";
        }
        if (!queue.length) message.textContent = t("dt.queued");
      } catch {
        if (owner === controller) message.textContent = t("dt.submitUnknown");
      } finally {
        if (owner === controller) {
          submitting = false;
          update();
        }
        void refreshJobs();
      }
    }
    return { enqueue, submit, update, reset() {
      submitting = false;
      controller.abort();
      controller = new AbortController();
      queue = [];
    }};
  }

  /** @param {(job: {tool: string}) => boolean} [include] */
  function watchJobs(jobHtml, include = () => true) {
    const list = document.getElementById("jobs");
    const alert = document.createElement("p");
    alert.id = "job-alert";
    alert.className = "status-msg err";
    alert.setAttribute("role","status");
    const retry = document.createElement("button");
    retry.id = "job-retry";
    retry.className = "btn ghost sm";
    retry.type = "button";
    retry.hidden = true;
    retry.textContent = t("dt.retryJobs");
    retry.onclick = refresh;
    list.before(alert,retry);
    let delay = 3000;
    let latest;
    let timer;
    const cancelling = new Set();
    function stop() {
      clearTimeout(timer);
      latest?.abort();
    }
    document.addEventListener("visibilitychange", () => document.hidden ? stop() : refresh());
    window.addEventListener("pagehide",stop);
    window.addEventListener("pageshow",e=>{ if (e.persisted) void refresh(); });
    window.addEventListener("online",refresh);

    async function refresh() {
      stop();
      if (document.hidden) return;
      retry.disabled = true;
      const current = new AbortController();
      latest = current;
      try {
        const res = await fetch(base + "/jobs", {
          signal: AbortSignal.any([current.signal, AbortSignal.timeout(30000)])
        });
        if (!res.ok) throw new Error(res.statusText);
        const jobs = (await res.json()).jobs.filter(include);
        if (current.signal.aborted) return;
        retry.hidden = true;
        delay = 3000;
        if (jobs.length) {
          list.innerHTML = jobs.map(jobHtml).join("");
          for (const button of list.querySelectorAll("button[data-cancel]")) {
            if (button instanceof HTMLButtonElement) button.disabled = cancelling.has(button.dataset.cancel);
          }
        } else list.textContent = t("dt.noJobs");
        if (jobs.some(job => job.status === "queued" || job.status === "running")) {
          timer = setTimeout(refresh,1200);
        }
      } catch {
        if (current.signal.aborted) return;
        list.textContent = t("dt.jobsOffline");
        retry.disabled = false;
        retry.hidden = false;
        timer = setTimeout(refresh,delay);
        delay = Math.min(delay*2,30000);
      }
    }
    list.addEventListener("click", async e => {
      const button = e.target instanceof Element && e.target.closest("[data-cancel]");
      if (!(button instanceof HTMLButtonElement)) return;
      const id = button.dataset.cancel;
      if (cancelling.has(id)) return;
      cancelling.add(id);
      button.disabled = true;
      alert.textContent = "";
      try {
        const res = await fetch(base+"/jobs/"+encodeURIComponent(id)+"/cancel",{
          method:"POST",signal:AbortSignal.timeout(30000)
        });
        if (!res.ok) throw new Error(res.statusText);
      } catch {
        alert.textContent = t("dt.cancelFailed");
      } finally {
        cancelling.delete(id);
        void refresh();
      }
    });
    return refresh;
  }

  window.DocResults = { files, wire, wireUploads, watchJobs };
})();
