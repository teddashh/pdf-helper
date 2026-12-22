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
