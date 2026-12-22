"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { start } = require("../server");

test("loopback server restricts hosts, origins and upload ownership", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-test-"));
  const server = start(0, dir);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const home = await fetch(base);
  assert.equal(home.status, 200);
  const cookie = home.headers.get("set-cookie").split(";")[0];
  const url = base + "/api/apps/doctools/uploads";
  const options = { method: "POST", body: "%PDF-1.7\n", headers: { cookie } };
  assert.equal((await fetch(url, { ...options, headers: { origin: "https://example.org" } })).status, 403);
  const file = await (await fetch(url + "?name=test.pdf", options)).json();
  assert.ok(file.id);
  const remove = async headers => (await (await fetch(url + "/" + file.id, { method: "DELETE", headers })).json()).removed;
  assert.equal(await remove({}), false);
  assert.equal(await remove({ cookie }), true);
});

test("inherited provider credentials require an explicit translation opt-in", () => {
  const { configureTranslation } = require("../server");
  const credentials = { OPENAI_API_KEY: "test", GOOGLE_API_KEY: "test", ANTHROPIC_API_KEY: "test", PORT: "3000" };
  const disabled = { ...credentials };
  configureTranslation(disabled);
  assert.deepEqual(disabled, { PORT: "3000" });
  const enabled = { ...credentials, PDF_ENABLE_TRANSLATION: "1" };
  configureTranslation(enabled);
  assert.equal(enabled.OPENAI_API_KEY, "test");
});

test("workers can read staged files when the data root is relative", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-relative-"));
  const server = start(0, path.relative(process.cwd(), dir));
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const api = "http://127.0.0.1:" + server.address().port + "/api/apps/doctools";
  const res = await fetch(api + "/uploads?name=words.txt", { method: "POST", body: "two words" });
  const cookie = res.headers.get("set-cookie").split(";")[0];
  const upload = await res.json();
  let job = await (await fetch(api + "/jobs", {
    method: "POST", headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify({ tool: "pdf-wordcount", uploadIds: [upload.id] }),
  })).json();
  const end = Date.now() + 20000;
  while (["queued", "running"].includes(job.status) && Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, 100));
    job = await (await fetch(api + "/jobs/" + job.id, { headers: { cookie } })).json();
  }
  assert.equal(job.status, "done", job.error);
  assert.ok(job.result.report.sections.length);
});

test("imported servers isolate provider opt-in and support localized assets", async t => {
  const oldKey = process.env.OPENAI_API_KEY;
  const oldEnabled = process.env.PDF_ENABLE_TRANSLATION;
  process.env.OPENAI_API_KEY = "local-test";
  delete process.env.PDF_ENABLE_TRANSLATION;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-lang-"));
  const server = start(0, dir);
  t.after(async () => {
    if (oldKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = oldKey;
    if (oldEnabled !== undefined) process.env.PDF_ENABLE_TRANSLATION = oldEnabled;
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  assert.equal((await fetch(base + "/i18n.js")).status, 200);
  const { tools } = await (await fetch(base + "/api/apps/doctools/catalogue")).json();
  assert.ok(tools.find(t => t.id === "translate-doc").limits?.some(l => l.level === "blocked"));
  assert.equal(process.env.OPENAI_API_KEY, "local-test");
});

test("the app and browser engine share a loopback origin with no public job store", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-assets-"));
  const server = start(0, dir);
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  for (const name of ["pdf.min.mjs", "pdf.worker.min.mjs", "pdf-lib.min.mjs"]) {
    const r = await fetch(base + "/studio/vendor/" + name, {method:"HEAD"});
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /javascript/);
  }
  assert.equal((await fetch(base + "/studio/../doctools.sqlite")).status, 404);
});
