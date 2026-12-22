"use strict";

const test = require("node:test");
const assert = require("node:assert");

const capabilities = require("../lib/doctools/capabilities");
const registry = require("../lib/doctools/registry");

const cell = (v) => (v && typeof v === "object" ? v.en : v);

const SERVER = {
  full: {
    office: { ok: true, installed: true, modules: ["writer", "calc", "impress", "draw"], missing: [], unusable: [], legacy: [], packages: [] },
    ocr: { ok: true, installed: true, languages: ["chi_tra", "eng"], packages: [] },
    llm: { ok: true, keys: ["OPENAI_API_KEY"], missing: [] },
  },
  half: {
    office: {
      ok: true,
      installed: true,
      modules: ["impress", "draw"],
      missing: ["calc", "writer"],
      unusable: ["csv", "doc", "docx", "ods", "odt", "rtf", "txt", "xls", "xlsx"],
      legacy: ["doc", "rtf", "xls"],
      packages: ["libreoffice-calc", "libreoffice-writer"],
    },
    ocr: { ok: false, installed: false, languages: [], packages: ["tesseract-ocr"] },
    llm: { ok: false, keys: [], missing: ["OPENAI_API_KEY"] },
  },
  none: {
    office: { ok: false, installed: false, modules: [], missing: ["writer", "calc", "impress", "draw"], unusable: [], legacy: [], packages: [] },
    ocr: { ok: false, installed: false, languages: [], packages: ["tesseract-ocr"] },
    llm: { ok: false, keys: [], missing: [] },
  },
};

const tool = (id) => registry.catalogue().tools.find((x) => x.id === id);

// --- what a missing piece means for a tool -----------------------------------

test("says nothing when the server can do everything the tool needs", () => {
  for (const id of ["office-convert", "pdf-ocr", "translate-doc", "doc-diff"]) {
    assert.deepStrictEqual(capabilities.limitsFor(tool(id), SERVER.full), [], id);
  }
});

test("names the formats a missing LibreOffice module costs, not the module", () => {
  const [limit] = capabilities.limitsFor(tool("office-convert"), SERVER.half);
  assert.strictEqual(limit.level, "partial");
  assert.match(limit.en, /DOCX/);
  assert.match(limit.en, /XLSX/);
  assert.match(limit.en, /libreoffice-calc, libreoffice-writer/);
  assert.match(limit.zh, /請洽管理員/);
});

test("leaves a tool usable when only some of the kinds it takes are lost", () => {
  // Impress is installed, so slides still convert even though Word does not.
  const [limit] = capabilities.limitsFor(tool("office-convert"), SERVER.half);
  assert.strictEqual(limit.level, "partial");
  assert.ok(!/PPTX/.test(limit.en), `PPTX still works, so it must not be listed: ${limit.en}`);
});

test("blocks a tool when every kind it takes is lost", () => {
  const only = { ...tool("office-convert"), accepts: ["docx", "xlsx"] };
  assert.strictEqual(capabilities.limitsFor(only, SERVER.half)[0].level, "blocked");
});

test("blocks every office tool when LibreOffice is absent altogether", () => {
  const [limit] = capabilities.limitsFor(tool("office-convert"), SERVER.none);
  assert.strictEqual(limit.level, "blocked");
  assert.match(limit.en, /LibreOffice is not installed/);
});

test("blocks text recognition and says which package to install", () => {
  const [limit] = capabilities.limitsFor(tool("pdf-ocr"), SERVER.half);
  assert.strictEqual(limit.level, "blocked");
  assert.match(limit.en, /tesseract-ocr/);
});

test("blocks translation and names the key the server is missing", () => {
  const limits = capabilities.limitsFor(tool("translate-doc"), SERVER.half);
  const llm = limits.find((l) => /translation service/.test(l.en));
  assert.strictEqual(llm.level, "blocked");
  assert.match(llm.en, /OPENAI_API_KEY/);
});

test("reports every missing piece a tool needs, not just the first", () => {
  // translate-doc needs both an office reader and a model key.
  assert.strictEqual(capabilities.limitsFor(tool("translate-doc"), SERVER.half).length, 2);
});

// A tool that reads a document with Python only reaches for LibreOffice to
// modernise DOC, RTF, XLS and PPT, so it must not claim DOCX is out of reach.
test("a tool that reads for itself loses only the old binary formats", () => {
  const [limit] = capabilities.limitsFor(tool("doc-diff"), SERVER.half);
  assert.strictEqual(limit.level, "partial");
  // Only what it names as unreadable; the advice that follows names DOCX as the
  // way out, so the whole sentence is the wrong thing to search.
  const named = limit.en.slice(0, limit.en.indexOf(" files cannot"));
  assert.match(named, /DOC, RTF and XLS$/);
});

test("tells the reader what they can do themselves, not only what to ask for", () => {
  const [limit] = capabilities.limitsFor(tool("doc-diff"), SERVER.half);
  assert.match(limit.en, /save it as DOCX/);
  assert.ok(!/administrator/.test(limit.en), "there is nothing to ask an administrator for");
  assert.match(limit.zh, /另存為 DOCX/);
});

test("says nothing to a reader when the old formats still open", () => {
  const halfElsewhere = {
    ...SERVER.half,
    office: { ...SERVER.half.office, legacy: [], unusable: ["odg"], packages: ["libreoffice-draw"] },
  };
  assert.deepStrictEqual(capabilities.limitsFor(tool("doc-diff"), halfElsewhere), []);
});

test("says nothing about a tool that needs nothing outside Python", () => {
  assert.deepStrictEqual(capabilities.limitsFor(tool("pdf-merge"), SERVER.half), []);
  assert.deepStrictEqual(capabilities.limitsFor(tool("pdf-editor"), SERVER.none), []);
});



// --- the probe ---------------------------------------------------------------

test("asks the server what it has, and answers in the shape the rules expect", async () => {
  capabilities.forget();
  const state = await capabilities.probe();
  for (const part of ["office", "ocr", "llm"]) {
    assert.ok(state[part] && typeof state[part].ok === "boolean", `${part} must report ok`);
  }
  assert.ok(Array.isArray(state.office.unusable));
  assert.ok(Array.isArray(state.office.packages));
  assert.ok(Array.isArray(state.ocr.packages));
  // The old formats are a subset of what cannot be opened, never a separate list.
  assert.ok(state.office.legacy.every((ext) => state.office.unusable.includes(ext)));
});

test("probes once for a burst of callers rather than once each", async () => {
  capabilities.forget();
  const [a, b, c] = await Promise.all([capabilities.probe(), capabilities.probe(), capabilities.probe()]);
  assert.strictEqual(a, b);
  assert.strictEqual(b, c);
  assert.strictEqual(await capabilities.probe(), a, "and again from the cache");
});

test("a missing LibreOffice module is discovered, not assumed", async () => {
  capabilities.forget();
  const state = await capabilities.probe();
  // Whatever this machine has, the two lists have to agree with each other.
  for (const name of state.office.missing) {
    assert.ok(!state.office.modules.includes(name), `${name} cannot be both`);
  }
  assert.strictEqual(state.office.packages.length, state.office.missing.length);
});

// --- the catalogue the browser gets ------------------------------------------

test("hangs the limits on the tools that have them and leaves the rest alone", async () => {
  const annotated = await capabilities.annotate(registry.catalogue());
  const plain = registry.catalogue();
  assert.strictEqual(annotated.tools.length, plain.tools.length);
  assert.deepStrictEqual(
    annotated.categories.map((c) => c.id),
    plain.categories.map((c) => c.id)
  );
  for (const t of annotated.tools) {
    if (!t.limits) continue;
    assert.ok(t.limits.every((l) => ["blocked", "partial"].includes(l.level)));
    assert.ok(t.limits.every((l) => cell(l) && l.zh), `${t.id} must be readable in both languages`);
  }
});

test("only ever limits a tool that asked for something outside Python", async () => {
  for (const t of (await capabilities.annotate(registry.catalogue())).tools) {
    if (t.limits) assert.ok(t.needs.length, `${t.id} declares no needs`);
  }
});

// The drop zone lists what it takes. Offering DOCX directly under a note saying
// DOCX cannot be opened here invites exactly the upload that will fail.
test("stops offering the file kinds it has just said will not work", async () => {
  const annotated = await capabilities.annotate(registry.catalogue());
  for (const t of annotated.tools) {
    for (const limit of t.limits || []) {
      for (const ext of limit.formats || []) {
        assert.ok(!t.accepts.includes(ext), `${t.id} still offers ${ext}`);
      }
    }
  }
});

test("narrows what a tool takes without touching the registry", async () => {
  const before = registry.get("doc-diff").accepts.slice();
  await capabilities.annotate(registry.catalogue());
  assert.deepStrictEqual(registry.get("doc-diff").accepts, before);
});
