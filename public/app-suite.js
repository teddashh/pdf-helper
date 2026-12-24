"use strict";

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

  // One glyph per category, so a card says something about its job before the
  // name is read.
  const GLYPHS = {
    form: "✍️",
    edit: "✂️",
    content: "📄",
    convert: "🔄",
    security: "🔒",
  };

  let catalogue = { categories: [], tools: [] };
  let query = "";


  function matches(tool) {
    if (!query) return true;
    const hay = [tool.id, tool.en, tool.zh, tool.desc && tool.desc.en, tool.desc && tool.desc.zh]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return hay.includes(query);
  }

  function card(tool) {
    const blocked = (tool.limits || []).some((l) => l.level === "blocked");
    const limit = (tool.limits || []).find((item) => item.level === "blocked") || (tool.limits || [])[0];
    const warn = limit
      ? `<span class="warn">${esc(label(limit))}</span>`
      : "";
    return (
      `<a class="suite-card${blocked ? " blocked" : ""}" href="/apps/doctools#${esc(tool.id)}">` +
      `<span class="glyph" aria-hidden="true">${GLYPHS[tool.category] || "🧩"}</span>` +
      `<span class="grow"><b>${esc(label(tool))}</b>` +
      `<small>${esc(label(tool.desc))}</small>${warn}</span></a>`
    );
  }

  function render() {
    $("suite-name").textContent = t("suite.title");
    $("suite-desc").textContent = t("suite.description");
    document.getElementById("suite-q").placeholder = t("suite.search");
    document.getElementById("suite-q").setAttribute("aria-label", t("suite.search"));

    const shown = catalogue.tools.filter(matches);
    if (!shown.length) {
      $("suite-body").innerHTML = `<p class="suite-empty">${esc(t("suite.none"))}</p>`;
      return;
    }
    // Categories in the order the server declares them, so the menu reads the
    // same way every time rather than in whatever order the tools arrived.
    $("suite-body").innerHTML = catalogue.categories
      .map((category) => {
        const group = shown.filter((tool) => tool.category === category.id);
        if (!group.length) return "";
        return (
          `<section class="suite-group"><h2>${esc(label(category))}` +
          `<span class="suite-count">${group.length}</span></h2>` +
          `<div class="suite-grid">${group.map(card).join("")}</div></section>`
        );
      })
      .join("");
  }

  async function load() {
    try {
      const res = await fetch(`${API}/catalogue`, { signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw new Error(res.statusText);
      catalogue = await res.json();
    } catch {
      $("suite-body").innerHTML = `<p class="suite-empty">${esc(t("dt.loadError"))}</p>`;
      return;
    }
    render();
    window.addEventListener("pdf-language", render);
    return catalogue;
  }

  document.getElementById("suite-q").addEventListener("input", (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    query = e.target.value.trim().toLowerCase();
    render();
  });
  window.pdfCatalogue = load();
})();
