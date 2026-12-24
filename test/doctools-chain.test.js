"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const express = require("express");

process.env.DOCTOOLS_MAX_UPLOAD = "1kb";
const { createDoctoolsRouter } = require("../lib/doctools/routes");

async function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-chain-"));
  const { router, queue, uploads } = createDoctoolsRouter({
    directory,
    gate: (req, res, next) => req.get("x-user") ? next() : res.sendStatus(403),
    userOf: req => req.get("x-user"),
  });
  const app = express();
  app.use(router);
  const server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    queue.close();
    fs.rmSync(directory, { recursive: true, force: true });
  });
  const api = (route, method = "GET", owner = "a") => fetch(
    "http://127.0.0.1:" + server.address().port + route, { method, headers: { "x-user": owner } }
  );
  // Use real SQLite and filesystem stages. The fake worker also reports names
  // for outputs that should never be trusted, including a non-PDF and a link.
  const content = Buffer.from("%PDF-1.7\nexample");
  const name = "折頁 兩面.pdf";
  queue.runner = (_job, { dir }) => {
    const out = path.join(dir, "out");
    fs.mkdirSync(out);
    fs.writeFileSync(path.join(out, name), content);
    fs.writeFileSync(path.join(out, "wrong.pdf"), "plain text");
    fs.writeFileSync(path.join(out, "huge.pdf"), Buffer.concat([content, Buffer.alloc(1024)]));
    fs.writeFileSync(path.join(out, "boundary.pdf"), Buffer.concat([content], 1024));
    fs.writeFileSync(path.join(out, "unlisted.pdf"), content);
    fs.symlinkSync(name, path.join(out, "linked.pdf"));
    return { files: [name, "wrong.pdf", "huge.pdf", "boundary.pdf", "linked.pdf", "gone.pdf", "../wrong.pdf"]
      .map(file => ({ name: file, bytes: 1 })) };
  };
  const job = queue.submit({ owner: "a", tool: "pdf-booklet" });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(queue.get(job.id, "a").status, "done");
  const result = file => "/jobs/" + job.id + "/files/" + encodeURIComponent(file);
  const stage = (file = name, owner = "a") => api(result(file) + "/stage", "POST", owner);
  return { api, stage, name, content, uploads, queue };
}

test("a result becomes a separately owned upload and survives job expiry", async t => {
  const { api, stage, content, name, uploads, queue } = await fixture(t);
  const response = await stage();
  assert.equal(response.status, 200);
  const file = await response.json();
  assert.match(file.id, /^[0-9a-f]{32}$/);
  assert.deepEqual(file, { id: file.id, kind: "pdf", name, bytes: content.length });
  assert.deepEqual(await (await api("/uploads/" + file.id)).json(), file);
  assert.equal((await api("/uploads/" + file.id, "GET", "b")).status, 404);
  assert.equal((await api("/uploads/" + file.id, "GET", "")).status, 403);
  assert.equal((await api("/uploads/%2Fetc%2Fpasswd")).status, 404);
  const second = await (await stage()).json();
  assert.notEqual(file.id, second.id);
  uploads.remove("a", second.id);
  assert.equal((await api("/uploads/" + second.id)).status, 404);
  queue.sweep(Date.now() + 8 * 86400000);
  assert.deepEqual(fs.readFileSync(uploads.get("a", file.id).path), content);
});

test("stage is scoped to the account, output manifest and actual PDF size", async t => {
  const { stage, uploads, name } = await fixture(t);
  for (const [file, owner, status] of [
    [name, "", 403], [name, "b", 404], ["unlisted.pdf", "a", 404],
    ["gone.pdf", "a", 410], ["huge.pdf", "a", 413], ["wrong.pdf", "a", 415],
    ["linked.pdf", "a", 404], ["../wrong.pdf", "a", 404],
  ]) {
    const response = await stage(file, owner);
    assert.equal(response.status, status, file);
    assert.doesNotMatch(await response.text(), /pdf-chain-|\.bin/);
  }
  assert.deepEqual(fs.readdirSync(uploads.directory, { recursive: true }), []);
  const response = await stage("boundary.pdf");
  assert.equal(response.status, 200);
  assert.equal((await response.json()).bytes, 1024);
});

test("unexpected store and queue errors never expose the local path or a stack", async t => {
  const {api, uploads, queue} = await fixture(t);
  function unavailable() {
    throw Object.assign(new Error("read failed at /host/private/jobs"), {code:"EIO"});
  }
  t.mock.method(uploads, "get", unavailable);
  t.mock.method(uploads, "remove", unavailable);
  t.mock.method(queue, "list", unavailable);
  for (const [url, method] of [["/uploads/file","GET"],["/uploads/file","DELETE"],["/jobs","GET"]]) {
    const response = await api(url, method);
    assert.equal(response.status, 500);
    assert.deepEqual(await response.json(), {error:"request failed"});
  }
});

test("the Studio draft namespace is stable, private and isolated per owner", async t => {
  const { api } = await fixture(t);
  async function scope(owner) {
    const response = await api("/catalogue", "GET", owner);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") || "", /private, no-store/);
    const { draftScope } = await response.json();
    assert.match(draftScope, /^[a-f0-9]{64}$/);
    return draftScope;
  }
  const first = await scope("account-one");
  assert.equal(await scope("account-one"), first);
  assert.notEqual(await scope("account-two"), first);
});
