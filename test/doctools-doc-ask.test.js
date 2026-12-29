"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const { once } = require("node:events");
const { runWorker } = require("../lib/doctools/python");
const { start } = require("../server");

const work = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-ask-"));
const requests = [];
let respond;
const mock = http.createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  requests.push({ body, url: req.url, authorization: req.headers.authorization });
  if (!body) return res.end();
  if (req.url === "/messages") {
    const text = JSON.stringify({ points: [point] });
    requests.at(-1).key = req.headers["x-api-key"];
    return res.end(JSON.stringify({ content: [{ type: "text", text }] }));
  }
  const messages = JSON.parse(body).messages;
  const prompt = JSON.parse(messages[1].content);
  const points = respond(prompt, res);
  if (!res.writableEnded) {
    const content = JSON.stringify({ points });
    res.end(JSON.stringify({ choices: [{ message: { content } }] }));
  }
});

let env, pdf;
async function make(name, pages) {
  const file = path.join(work, name);
  await runWorker("pdf_probe.py", { op: "make_lines", path: file, pages },
    { pyDir: path.join(__dirname, "fixtures", "py") });
  return { kind: "pdf", name, path: file };
}

const point = { page: 3, text: "The deadline is Friday.", quote: "Due Friday" };
test.before(async () => {
  mock.listen(0, "127.0.0.1");
  await once(mock, "listening");
  env = {
    ...process.env, PDF_ENABLE_DOC_ASK: "1", OPENAI_API_KEY: "stub-key",
    LLM_BASE_OPENAI: "http://127.0.0.1:" + mock.address().port,
    PPTX_ROLE_DOC_ASK: "openai:stub-model",
  };
  pdf = await make("private-name.pdf", [["Invoice"], [], ["Due Friday."]]);
});
test.after(() => {
  mock.close();
  fs.rmSync(work, { recursive: true, force: true });
});
test.beforeEach(() => {
  requests.length = 0;
  respond = () => [point];
});
function ask(options = {}, override = {}, item = pdf) {
  return runWorker("doc_ask.py", { op: "doc_ask", options, inputs: [item] },
    { env: { ...env, ...override } });
}

test("default off even with a key, translation enabled and forged options", async () => {
  await assert.rejects(ask({ enabled: true }, { PDF_ENABLE_DOC_ASK: "", PDF_ENABLE_TRANSLATION: "1" }), /disabled/);
  await assert.rejects(ask({}, { OPENAI_API_KEY: "" }), /no OPENAI_API_KEY/);
  await assert.rejects(ask({}, { PPTX_ROLE_DOC_ASK: "openai:" }), /provider:model/);
  await assert.rejects(ask({ mode: "ask", question: " " }), /Enter a question/);
  await assert.rejects(ask({ mode: "ask", question: "x".repeat(1001) }), /Enter a question/);
  await assert.rejects(ask({}, {}, await make("scan.pdf", [[]])), /OCR/);
  assert.deepEqual(requests, []);
});

test("translation opt-in alone cannot enable document Q&A via the HTTP API", async t => {
  const previous = process.env;
  process.env = { ...env, PDF_ENABLE_DOC_ASK: "0", PDF_ENABLE_TRANSLATION: "1" };
  let server;
  try {
    server = start(0, path.join(work, "api"));
  } finally {
    process.env = previous;
  }
  t.after(() => new Promise(resolve => server.close(resolve)));
  await once(server, "listening");
  const api = "http://127.0.0.1:" + server.address().port + "/api/apps/doctools";
  const { tools } = await (await fetch(api + "/catalogue")).json();
  assert.ok(tools.find(x => x.id === "doc-ask").limits.some(l => l.level === "blocked"));
  assert.ok(!tools.find(x => x.id === "translate-doc").limits?.some(l => l.level === "blocked"));
  const res = await fetch(api + "/jobs", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ tool: "doc-ask", options: { enabled: true } }),
  });
  assert.equal(res.status, 403);
  assert.deepEqual(requests, []);
});

test("summary sends only text with physical page numbers and omits stale questions", async () => {
  const { report } = await ask({ question: "hidden", provider: "google", language: "en" });
  assert.equal(requests.length, 1);
  const req = requests[0];
  assert.equal(req.url, "/chat/completions");
  assert.equal(req.authorization, "Bearer stub-key");
  assert.doesNotMatch(req.body, /private-name|hidden|stub-key|%PDF/);
  const { messages, model } = JSON.parse(req.body);
  assert.equal(model, "stub-model");
  assert.match(messages[0].content, /Summarize.*English/s);
  assert.deepEqual(JSON.parse(messages[1].content), {
    sources: [{ page: 1, text: "Invoice" }, { page: 3, text: "Due Friday." }],
  });
  assert.deepEqual(report.sections[0].rows, [[point.text, "3", point.quote]]);
  assert.match(report.sections[1].text.zh, /2/);
});

test("uses the selected provider and its own key, independently of translation", async () => {
  const { report } = await ask({}, {
    PPTX_ROLE_DOC_ASK: "anthropic:other-model", PPTX_ROLE_TRANSLATE: "openai:unused",
    LLM_BASE_ANTHROPIC: env.LLM_BASE_OPENAI, ANTHROPIC_API_KEY: "other-stub-key",
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "/messages");
  assert.equal(requests[0].key, "other-stub-key");
  assert.equal(requests[0].authorization, undefined);
  assert.equal(JSON.parse(requests[0].body).model, "other-model");
  assert.doesNotMatch(JSON.stringify(report), /stub-key/);
});

test("unanswered questions have no invented answer or citation", async () => {
  respond = () => [];
  const question = "What is the price?";
  const { report } = await ask({ mode: "ask", question });
  assert.equal(report.sections[0].text.en, question);
  assert.match(report.sections[1].text.en, /No supporting/);
  assert.match(JSON.parse(requests[0].body).messages[0].content, /Traditional Chinese/);
  await assert.rejects(ask(), /Invalid model/);
});

test("rejects a blank, unrelated, invented or malformed citation", async () => {
  for (const change of [{ page: 2 }, { page: 1 }, { page: 999 }, { page: true }, { quote: "Tuesday" }, { quote: "" }]) {
    respond = () => [{ ...point, ...change }];
    await assert.rejects(ask(), { code: "bad_citation" });
  }
});

test("no redirect or provider diagnostic carrying private text reaches job history", async () => {
  for (const status of [302, 429]) {
    respond = (_, res) => {
      res.writeHead(status, { location: env.LLM_BASE_OPENAI + "/other" });
      res.end("private stub-key");
    };
    await assert.rejects(ask(), e => e.code === "llm_failed" && e.message.includes(status) && !/private|stub-key/.test(e.message));
  }
  assert.equal(requests.length, 2);
});

test("long PDF uses all pages and combines only verified findings", async () => {
  const pages = Array.from({ length: 26 }, (_, i) => Array(24).fill("A line of text on physical page " + (i + 1)));
  const item = await make("long.pdf", pages);
  const seen = [];
  respond = ({ sources }) => {
    if (sources[0].quote) return sources;
    seen.push(...sources.map(s => s.page));
    const last = sources.at(-1);
    return [{ text: "Last", page: last.page, quote: pages[last.page - 1][0] }];
  };
  const result = await ask({}, {}, item);
  assert.deepEqual(seen, pages.map((_, i) => i + 1));
  assert.equal(result.report.sections[0].rows.at(-1)[1], "26");
  assert.ok(requests.length >= 3);
  assert.match(JSON.parse(requests.at(-1).body).messages[0].content, /Synthesize/);
  const valid = respond;
  respond = prompt => prompt.sources[0].quote ? [point] : valid(prompt);
  await assert.rejects(ask({}, {}, item), { code: "bad_citation" });
});

test("oversized documents fail locally before any paid batches", async () => {
  const pages = Array.from({ length: 310 }, () => Array(26).fill("A".repeat(50)));
  const item = await make("oversized.pdf", pages);
  await assert.rejects(ask({}, {}, item), { code: "too_long" });
  assert.deepEqual(requests, []);
});
