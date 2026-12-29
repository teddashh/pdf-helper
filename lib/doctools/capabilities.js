"use strict";

// What this server can actually do, and what that means for each tool.
//
// A tool that needs LibreOffice, Tesseract or a model key looks exactly like any
// other one in the catalogue, so on a machine missing one the person picks the
// tool, chooses a file, waits, and only then reads that it was never going to
// work. Probing up front turns that into a sentence above the drop zone.
//
// The probe is a Python worker rather than the same checks rewritten here: which
// LibreOffice module opens which format is already written down once, in
// _office.py, and two copies of that list would drift.

const { runWorker } = require("./python");

// Long enough that a burst of catalogue requests costs one probe, short enough
// that installing a package takes effect without restarting the server.
const TTL_MS = 60_000;
const TIMEOUT_MS = 30_000;

// Nothing is claimed to be missing when the probe itself fails: a tool that
// would have worked must not be hidden because a check went wrong.
const UNKNOWN = {
  office: { ok: true, installed: true, modules: [], missing: [], unusable: [], legacy: [], packages: [] },
  ocr: { ok: true, installed: true, languages: [], packages: [] },
  pdfa: { ok: true, missing: [] },
  llm: { ok: true, keys: [], missing: [] },
};

// An embedded server can use a different set of translation providers.
let probes = new WeakMap();

function probe(env = process.env) {
  const cached = probes.get(env);
  if (cached && Date.now() < cached.expires) return cached.promise;
  const entry = {
    expires: Infinity,
    promise: runWorker("capabilities.py", {}, { env, timeoutMs: TIMEOUT_MS })
      .catch(() => UNKNOWN)
      .finally(() => { entry.expires = Date.now() + TTL_MS; }),
  };
  probes.set(env, entry);
  return entry.promise;
}

function forget() {
  probes = new WeakMap();
}

const list = (items) => items.join(", ");
const formats = (items) => items.map((e) => e.toUpperCase()).join(", ");

// "DOC, RTF and XLS" — for a sentence rather than a set.
function spoken(items) {
  const names = items.map((e) => e.toUpperCase());
  if (names.length < 2) return names.join("");
  return names.slice(0, -1).join(", ") + " and " + names[names.length - 1];
}

// What stands between a tool and working here, as something a person can read.
// "blocked" means it cannot run at all; "partial" means some of the file kinds
// it advertises will be refused. Both name the package to install, because the
// only useful thing a reader can do with this is forward it to an administrator.
function limitsFor(tool, state) {
  const needs = tool.needs || [];
  const accepts = tool.accepts || [];
  const out = [];

  const office = state.office || UNKNOWN.office;

  if (needs.includes("office") && !office.installed) {
    out.push({
      level: "blocked",
      en: "LibreOffice is not installed on this server, so office files cannot be converted. Ask an administrator for 'libreoffice'.",
      zh: "本伺服器未安裝 LibreOffice，無法轉換 Office 檔案。請洽管理員安裝 libreoffice。",
    });
  } else if (needs.includes("office")) {
    const stuck = (office.unusable || []).filter((ext) => accepts.includes(ext));
    if (stuck.length) {
      out.push({
        level: stuck.length === accepts.length ? "blocked" : "partial",
        formats: stuck,
        en: `This server cannot open ${formats(stuck)} — the LibreOffice module for them is not installed. Ask an administrator for ${list(office.packages)}.`,
        zh: `本伺服器無法開啟 ${formats(stuck)}，因為對應的 LibreOffice 模組未安裝。請洽管理員安裝 ${list(office.packages)}。`,
      });
    }
  }

  // A tool that reads a document itself only needs LibreOffice to modernise the
  // old binary formats, so it loses those and nothing else — and saying so is
  // worth more than an install instruction, because saving the file as DOCX is
  // something the reader can do without waiting for anyone.
  if (needs.includes("office-legacy")) {
    const stuck = (office.legacy || []).filter((ext) => accepts.includes(ext));
    if (stuck.length) {
      out.push({
        level: "partial",
        formats: stuck,
        en: `Older ${spoken(stuck)} files cannot be read on this server. Open one in Word or Excel and save it as DOCX or XLSX first.`,
        zh: `本伺服器無法讀取舊版 ${formats(stuck)} 檔。請先用 Word 或 Excel 開啟並另存為 DOCX 或 XLSX。`,
      });
    }
  }

  if (needs.includes("pdfa") && state.pdfa?.ok === false) {
    const missing = list(state.pdfa.missing);
    out.push({
      level: "blocked",
      en: `PDF/A-2b conversion and validation require ${missing}. Ask an administrator to install the missing software.`,
      zh: `PDF/A-2b 轉檔與驗證缺少 ${missing}，請洽管理員安裝。`,
    });
  }

  if (needs.includes("ocr")) {
    const ocr = state.ocr || UNKNOWN.ocr;
    if (!ocr.ok) {
      out.push({
        level: "blocked",
        en: `Text recognition is not installed on this server. Ask an administrator for ${list(ocr.packages)}.`,
        zh: `本伺服器未安裝文字辨識元件。請洽管理員安裝 ${list(ocr.packages)}。`,
      });
    }
  }

  if (needs.includes("llm")) {
    const llm = state.llm || UNKNOWN.llm;
    if (!llm.ok) {
      const missing = list(llm.missing.length ? llm.missing : ["an API key"]);
      out.push({
        level: "blocked",
        en: `This server has no key for the translation service. Ask an administrator to set ${missing}.`,
        zh: `本伺服器未設定翻譯服務金鑰。請洽管理員設定 ${missing}。`,
      });
    }
  }

  return out;
}

// This tool has its own opt-in and provider. The translation probe may
// intentionally have no keys even when document Q&A is enabled.
function annotateAsk(tool, env) {
  const { roles, providers } = require("../ai/agents.config.json");
  const role = roles.doc_ask;
  const target = env.PPTX_ROLE_DOC_ASK || (role && role.provider + ":" + role.model);
  const [provider, ...model] = (target || "").split(":");
  const key = providers[provider]?.api_key_env;
  const blocked = (en, zh) => ({ ...tool, limits: [{ level: "blocked", en, zh }] });
  if (!key || !model.join(":").trim()) {
    return blocked("Check PPTX_ROLE_DOC_ASK (provider:model).", "請確認 PPTX_ROLE_DOC_ASK（供應商:模型）。");
  }
  if (env.PDF_ENABLE_DOC_ASK !== "1" || !env[key]?.trim()) {
    return blocked(
      `Off. To enable, set PDF_ENABLE_DOC_ASK=1 and your own ${key}, then restart. No text is sent while off.`,
      `未啟用，不會傳送文字。若要使用，請設定 PDF_ENABLE_DOC_ASK=1 和自己的 ${key} 後重新啟動。`
    );
  }
  return {
    ...tool,
    desc: { en: tool.desc.en + " Provider: " + target, zh: tool.desc.zh + " 服務與模型：" + target },
  };
}

// The catalogue with each tool told what, if anything, stops it working here.
// `accepts` is narrowed to what this server can really take, so the drop zone
// never invites a file the note above it has just ruled out.
async function annotate(catalogue, env = process.env, docAskEnv = env) {
  const state = await probe(env);
  return {
    ...catalogue,
    tools: catalogue.tools.map((tool) => {
      if (tool.id === "doc-ask") return annotateAsk(tool, docAskEnv);
      const limits = limitsFor(tool, state);
      if (!limits.length) return tool;
      const lost = new Set(limits.flatMap((l) => l.formats || []));
      return { ...tool, limits, accepts: tool.accepts.filter((ext) => !lost.has(ext)) };
    }),
  };
}

module.exports = { probe, forget, annotate, limitsFor, TTL_MS, UNKNOWN };
