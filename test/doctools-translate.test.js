"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });

// The model is a paid outside service, so the tests answer for it. The stub
// records the whole request, because half of what this tool has to get right is
// what it asks for -- which passages, in which batches, in which language.
let asked = [];
let answer = (numbered) => Object.fromEntries(numbered.map(([n, text]) => [n, `TR:${text}`]));
let server;
let work;

function numbersOf(prompt) {
  return prompt
    .split("\n")
    .map((line) => line.match(/^(\d+)\. ([\s\S]*)$/))
    .filter(Boolean)
    .map((m) => [Number(m[1]), m[2]]);
}

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-translate-"));
  server = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const sent = JSON.parse(body);
      const system = sent.messages.find((m) => m.role === "system").content;
      const prompt = sent.messages.find((m) => m.role === "user").content;
      const numbered = numbersOf(prompt);
      asked.push({ system, prompt, numbered, model: sent.model, body: sent });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(answer(numbered, asked.length)) } }],
        })
      );
    });
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  process.env.LLM_BASE_OPENAI = `http://127.0.0.1:${server.address().port}`;
  process.env.OPENAI_API_KEY = "test-key";
  process.env.PPTX_ROLE_TRANSLATE = "openai:test-model";
});

test.after(() => {
  server.close();
  fs.rmSync(work, { recursive: true, force: true });
});

test.beforeEach(() => {
  asked = [];
  answer = (numbered) => Object.fromEntries(numbered.map(([n, text]) => [n, `TR:${text}`]));
});

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

async function textFile(lines, name = "notes.txt") {
  const file = path.join(outDir("src"), name);
  await probe({ op: "write_text", path: file, text: lines.join("\n") });
  return { path: file, name, kind: "txt" };
}

async function pdfFile(pages, name = "report.pdf") {
  const file = path.join(outDir("src"), name);
  await probe({ op: "make_lines", path: file, pages });
  return { path: file, name, kind: "pdf" };
}

function translate(item, options = {}) {
  const out = outDir("out");
  return runWorker("translate.py", { op: "translate", inputs: [item], outDir: out, options }).then(
    (result) => ({ ...result, out })
  );
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);
const zh = (v) => (v && typeof v === "object" ? v.zh : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section, got ${(report.sections || []).map((s) => cell(s.title))}`);
  return found;
}

function has(report, title) {
  return (report.sections || []).some((s) => cell(s.title) === title);
}

function pair(report, label) {
  const row = section(report, "Result").rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row`);
  return row[1];
}

// The batches in the order the document reads, not the order they came back:
// they are asked for concurrently, so arrival order says nothing. Each batch
// numbers its own passages from 1, so the caller says how to order them.
function batches(order = () => 0) {
  return asked.map((a) => a.numbered).sort((a, b) => order(a[0][1]) - order(b[0][1]));
}

async function rowsOf(result) {
  const file = path.join(result.out, result.files[0].name);
  const read = await probe({ op: "docx", path: file });
  return read.tables[0].rows;
}

test("refuses a document with nothing in it to translate", async () => {
  const empty = await textFile(["   "]);
  await assert.rejects(() => translate(empty), /no text in it to translate/);
});

test("refuses a language it does not translate into", async () => {
  const file = await textFile(["Hello."]);
  await assert.rejects(() => translate(file, { target: "klingon" }), /not a language this translates into/);
});

test("cuts a paragraph into sentences and asks for each one", async () => {
  await translate(await textFile(["First sentence. Second sentence. Third one."]));
  assert.deepStrictEqual(batches()[0], [
    [1, "First sentence."],
    [2, "Second sentence."],
    [3, "Third one."],
  ]);
});

test("puts a sentence broken across PDF lines back together first", async () => {
  await translate(await pdfFile([["The board approved the budget on", "12 May. The chair signed it."]]));
  assert.deepStrictEqual(
    batches()[0].map(([, text]) => text),
    ["The board approved the budget on 12 May.", "The chair signed it."]
  );
});

test("does not glue a PDF heading to the sentence underneath it", async () => {
  await translate(
    await pdfFile([
      [
        "Quarterly Safety Review",
        "The plant recorded no lost-time injuries in the third",
        "quarter, and the officer credits the new procedure.",
      ],
    ])
  );
  assert.deepStrictEqual(
    batches()[0].map(([, text]) => text),
    [
      "Quarterly Safety Review",
      "The plant recorded no lost-time injuries in the third quarter, and the officer credits the new procedure.",
    ]
  );
});

test("does not end a sentence at an abbreviation", async () => {
  await translate(await textFile(["Mr. Chen approved it. He signed on Friday."]));
  assert.deepStrictEqual(
    batches()[0].map(([, text]) => text),
    ["Mr. Chen approved it.", "He signed on Friday."]
  );
});

test("ends a Chinese sentence at the full stop, which carries no space", async () => {
  await translate(await textFile(["本案已於五月核定。請於月底前完成付款。"]));
  assert.deepStrictEqual(
    batches()[0].map(([, text]) => text),
    ["本案已於五月核定。", "請於月底前完成付款。"]
  );
});

test("does not make a passage out of stray punctuation", async () => {
  await translate(await textFile(["結案。。。後續由財務部處理。"]));
  assert.deepStrictEqual(
    batches()[0].map(([, text]) => text),
    ["結案。。。", "後續由財務部處理。"]
  );
});

test("writes each translation beside the original it came from", async () => {
  const result = await translate(await textFile(["Alpha. Beta."]));
  const rows = await rowsOf(result);
  assert.deepStrictEqual(rows[1].slice(1), ["Alpha.", "TR:Alpha."]);
  assert.deepStrictEqual(rows[2].slice(1), ["Beta.", "TR:Beta."]);
});

test("keeps the spot each passage came from so a row can be traced back", async () => {
  const result = await translate(await pdfFile([["Alpha."], ["Beta."]]));
  const rows = await rowsOf(result);
  assert.deepStrictEqual(rows[0], ["出處 (Where)", "原文 (Original)", "譯文 (繁體中文)"]);
  assert.strictEqual(rows[1][0], "第 1 頁");
  assert.strictEqual(rows[2][0], "第 2 頁");
});

test("asks in batches rather than putting a whole document in one request", async () => {
  const lines = Array.from({ length: 45 }, (_, i) => `Line ${i + 1}.`);
  await translate(await textFile(lines));
  const inOrder = batches((text) => Number(text.match(/\d+/)[0]));
  assert.deepStrictEqual(inOrder.map((b) => b.length), [20, 20, 5]);
  assert.strictEqual(inOrder[1][0][1], "Line 21.");
});

test("asks again for a passage the model skipped", async () => {
  let first = true;
  answer = (numbered) => {
    const out = Object.fromEntries(numbered.map(([n, text]) => [n, `TR:${text}`]));
    if (first) {
      first = false;
      delete out[2];
    }
    return out;
  };
  const result = await translate(await textFile(["Alpha. Beta. Gamma."]));
  const rows = await rowsOf(result);
  assert.deepStrictEqual(rows[2].slice(1), ["Beta.", "TR:Beta."]);
  assert.deepStrictEqual(asked[1].numbered, [[2, "Beta."]], "only the missing one is asked again");
});

test("does not ask again when the whole batch came back", async () => {
  await translate(await textFile(["Alpha. Beta."]));
  assert.strictEqual(asked.length, 1);
});

test("leaves the row blank and says so when a passage never comes back", async () => {
  answer = (numbered) => {
    const out = Object.fromEntries(numbered.map(([n, text]) => [n, `TR:${text}`]));
    delete out[2];
    return out;
  };
  const result = await translate(await textFile(["Alpha. Beta. Gamma."]));
  const rows = await rowsOf(result);
  assert.deepStrictEqual(rows[2].slice(1), ["Beta.", ""]);
  assert.match(cell(section(result.report, "Some passages came back empty").text), /1 of 3 passages/);
});

test("tries a second time when the model service fails once", async () => {
  let failed = false;
  const broken = http.createServer((req, res) => {
    if (!failed) {
      failed = true;
      res.writeHead(503, { "content-type": "application/json" });
      return res.end('{"error":"overloaded"}');
    }
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      const numbered = numbersOf(JSON.parse(body).messages.find((m) => m.role === "user").content);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify(Object.fromEntries(numbered.map(([n, t]) => [n, `TR:${t}`]))) } }],
        })
      );
    });
  });
  await new Promise((done) => broken.listen(0, "127.0.0.1", done));
  const good = process.env.LLM_BASE_OPENAI;
  process.env.LLM_BASE_OPENAI = `http://127.0.0.1:${broken.address().port}`;
  try {
    const result = await translate(await textFile(["Alpha."]));
    assert.deepStrictEqual((await rowsOf(result))[1].slice(1), ["Alpha.", "TR:Alpha."]);
  } finally {
    process.env.LLM_BASE_OPENAI = good;
    broken.close();
  }
});

test("names the language it wants in the instructions it sends", async () => {
  await translate(await textFile(["Alpha."]), { target: "vi" });
  assert.match(asked[0].system, /Vietnamese/);
  assert.match(asked[0].system, /JSON object/);
});

test("asks for the language the option names, not the one it defaults to", async () => {
  const result = await translate(await textFile(["Alpha."]), { target: "ja" });
  assert.strictEqual(zh(pair(result.report, "Translated into")), "日文");
  assert.match(asked[0].system, /Japanese/);
});

test("says which model did the translating", async () => {
  const result = await translate(await textFile(["Alpha."]));
  assert.strictEqual(cell(pair(result.report, "Translated by")), "openai test-model");
  assert.strictEqual(asked[0].model, "test-model");
});

test("uses the model the shipped configuration names when nothing overrides it", async () => {
  const override = process.env.PPTX_ROLE_TRANSLATE;
  delete process.env.PPTX_ROLE_TRANSLATE;
  try {
    const result = await translate(await textFile(["Alpha."]));
    assert.match(pair(result.report, "Translated by"), /^openai \S+/);
  } finally {
    process.env.PPTX_ROLE_TRANSLATE = override;
  }
});

test("names the file after the document and the language", async () => {
  const result = await translate(await textFile(["Alpha."], "budget.txt"));
  assert.strictEqual(result.files[0].name, "budget-zh-Hant.docx");
});

test("honours the output name, and makes sure it is a Word file", async () => {
  const result = await translate(await textFile(["Alpha."]), { outputName: "對照本.pdf" });
  assert.strictEqual(result.files[0].name, "對照本.docx");
});

test("says the document is a machine translation, in the file as well as the report", async () => {
  const result = await translate(await textFile(["Alpha."]));
  assert.ok(has(result.report, "Machine translation"));
  const read = await probe({ op: "docx", path: path.join(result.out, result.files[0].name) });
  assert.ok(
    read.paragraphs.some((p) => /機器翻譯/.test(p.text)),
    "the warning has to travel with the file, which is what gets forwarded"
  );
});

test("says so when the server has no key for the model", async () => {
  const file = await textFile(["Alpha."]);
  const key = process.env.OPENAI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  try {
    await assert.rejects(() => translate(file), /no OPENAI_API_KEY set/);
  } finally {
    process.env.OPENAI_API_KEY = key;
  }
  assert.deepStrictEqual(asked, [], "nothing should have gone over the wire");
});

test("says the model service could not be reached when nothing answers", async () => {
  const file = await textFile(["Alpha."]);
  const good = process.env.LLM_BASE_OPENAI;
  process.env.LLM_BASE_OPENAI = "http://127.0.0.1:1";
  try {
    await assert.rejects(() => translate(file), /could not be reached/);
  } finally {
    process.env.LLM_BASE_OPENAI = good;
  }
});

test("passes on what the model service said when it turns the request away", async () => {
  const file = await textFile(["Alpha."]);
  const angry = http.createServer((req, res) => {
    req.resume();
    res.writeHead(429, { "content-type": "application/json" });
    res.end('{"error":{"message":"rate limit reached"}}');
  });
  await new Promise((done) => angry.listen(0, "127.0.0.1", done));
  const good = process.env.LLM_BASE_OPENAI;
  process.env.LLM_BASE_OPENAI = `http://127.0.0.1:${angry.address().port}`;
  try {
    await assert.rejects(() => translate(file), /rate limit reached/);
  } finally {
    process.env.LLM_BASE_OPENAI = good;
    angry.close();
  }
});

test("translates the first part of a very long document and says it stopped", async () => {
  const lines = Array.from({ length: 1600 }, (_, i) => `Line ${i + 1}.`);
  const result = await translate(await textFile(lines));
  assert.strictEqual(cell(pair(result.report, "Passages")), "1500");
  assert.match(cell(section(result.report, "Only the first part was translated").text), /1500 passages/);
});
