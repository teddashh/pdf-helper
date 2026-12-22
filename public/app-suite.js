"use strict";

// An assistant's menu page: the tools one suite gathers, grouped by what they
// do. Which suite is decided by the URL (/apps/<id>), and the membership and
// wording come from the server, so adding a tool to a suite needs no change
// here. Each entry opens the single-tool runner the whole toolbox shares.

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

  const suiteId = decodeURIComponent(location.pathname.split("/").filter(Boolean).pop() || "");
  let catalogue = { categories: [], suites: [], tools: [] };
  let query = "";

  function tools() {
    return catalogue.tools.filter((tool) => tool.suite === suiteId);
  }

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
    const suite = catalogue.suites.find((s) => s.id === suiteId);
    if (suite) {
      $("suite-name").textContent = label(suite);
      $("suite-desc").textContent = label(suite.desc);
      document.title = label(suite) + " · " + t("brand.name");
    }
    document.getElementById("suite-q").placeholder = t("suite.search");
    document.getElementById("suite-q").setAttribute("aria-label", t("suite.search"));

    const shown = tools().filter(matches);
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
      const res = await fetch(`${API}/catalogue`);
      if (!res.ok) throw new Error(res.statusText);
      catalogue = await res.json();
    } catch {
      $("suite-body").innerHTML = `<p class="suite-empty">${esc(t("dt.loadError"))}</p>`;
      return;
    }
    render();
  }

  document.getElementById("suite-q").addEventListener("input", (e) => {
    if (!(e.target instanceof HTMLInputElement)) return;
    query = e.target.value.trim().toLowerCase();
    render();
  });
  load();
})();
