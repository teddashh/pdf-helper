"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("node:fs");
const os = require("node:os");
const path = require("path");

const { runWorker, WorkerError } = require("../lib/doctools/python");

const pyDir = path.join(__dirname, "fixtures", "py");

test("returns the worker result and streams progress", async () => {
  const percents = [];
  const result = await runWorker(
    "probe.py",
    { msg: "hello 中文", x: 1 },
    { pyDir, onProgress: (p) => percents.push(p.percent) }
  );
  assert.deepStrictEqual(result, { echo: "hello 中文", keys: 2 });
  assert.deepStrictEqual(percents, [10, 90]);
});

test("surfaces an expected failure with its code", async () => {
  await assert.rejects(
    () => runWorker("probe.py", { mode: "expected" }, { pyDir }),
    (e) => {
      assert.ok(e instanceof WorkerError);
      assert.strictEqual(e.code, "bad_input");
      assert.strictEqual(e.message, "you asked for a clean failure");
      return true;
    }
  );
});

test("an unexpected crash is reported without leaking the traceback", async () => {
  await assert.rejects(
    () => runWorker("probe.py", { mode: "crash" }, { pyDir }),
    (e) => {
      assert.strictEqual(e.code, "internal");
      assert.doesNotMatch(e.message, /Traceback|ValueError|\.py/);
      return true;
    }
  );
});

test("a stray print on stdout does not corrupt the event stream", async () => {
  assert.deepStrictEqual(await runWorker("probe.py", { mode: "noisy" }, { pyDir }), { ok: true });
});

test("refuses to run anything outside the worker directory", async () => {
  for (const script of ["../../../etc/passwd", "/etc/passwd", "nope.py", "probe.PY", ""]) {
    await assert.rejects(
      () => runWorker(script, {}, { pyDir }),
      (e) => e.code === "bad_worker",
      `expected ${JSON.stringify(script)} to be rejected`
    );
  }
});

test("kills a worker that overruns its timeout", async () => {
  const started = Date.now();
  await assert.rejects(
    () => runWorker("probe.py", { mode: "hang" }, { pyDir, timeoutMs: 300 }),
    (e) => e.code === "timeout"
  );
  assert.ok(Date.now() - started < 10_000, "should not wait for the worker to finish sleeping");
});

test("an aborted signal cancels a running worker", async () => {
  const ac = new AbortController();
  setTimeout(() => ac.abort(), 100);
  await assert.rejects(
    () => runWorker("probe.py", { mode: "hang" }, { pyDir, signal: ac.signal }),
    (e) => e.code === "cancelled"
  );
});

test("cancellation resolves only after the worker has finished tearing down", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-python-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "closed.txt");
  const ac = new AbortController();
  await assert.rejects(
    () => runWorker("probe.py", { mode: "slow_term", marker }, { pyDir, signal: ac.signal, onProgress: () => ac.abort(), timeoutMs: 10000 }),
    (e) => e.code === "cancelled"
  );
  assert.strictEqual(fs.readFileSync(marker, "utf8"), "closed");
});

test("cancellation also stops nested OCR and office processes", { skip: process.platform === "win32" }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-tree-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "closed");
  const ac = new AbortController();
  await assert.rejects(
    runWorker("probe.py", { mode: "tree", marker }, {
      pyDir, signal: ac.signal, onProgress: () => ac.abort(), timeoutMs: 10000,
    }),
    { code: "cancelled" }
  );
  assert.equal(fs.readFileSync(marker, "utf8"), "stopped");
});

test("a worker that exits first cannot strand a resistant descendant", { skip: process.platform === "win32" }, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdf-group-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const marker = path.join(dir, "alive");
  const controller = new AbortController();
  let started;
  await assert.rejects(runWorker("probe.py", { mode: "resistant", marker }, {
    pyDir, signal: controller.signal, timeoutMs: 15000,
    onProgress: () => { started = Date.now(); controller.abort(); },
  }), { code: "cancelled" });
  const elapsed = Date.now() - started;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, 6000 - elapsed)));
  assert.equal(fs.existsSync(marker), false);
  assert.ok(elapsed >= 4900, "the lane must remain occupied until escalation");
});
