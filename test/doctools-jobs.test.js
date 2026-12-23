"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { JobQueue } = require("../lib/doctools/jobs");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "doctools-jobs-"));
}

// Resolves once `predicate()` holds, so tests never race the queue's async pump.
async function until(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = predicate();
    if (value) return value;
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 10));
  }
}

function deferred() {
  const d = {};
  d.promise = new Promise((resolve, reject) => {
    d.resolve = resolve;
    d.reject = reject;
  });
  return d;
}

test("runs a job to completion and records its result", async (t) => {
  const dir = tmpDir();
  const q = new JobQueue({ directory: dir, runner: async (job) => ({ doubled: job.params.n * 2 }) });
  t.after(() => q.close());

  const submitted = q.submit({ owner: "a@example.com", tool: "demo", params: { n: 21 } });
  // An idle lane starts the job during submit, so either state is correct here.
  assert.ok(["queued", "running"].includes(submitted.status), submitted.status);

  const done = await until(() => {
    const j = q.get(submitted.id, "a@example.com");
    return j.status === "done" ? j : null;
  });
  assert.deepStrictEqual(done.result, { doubled: 42 });
  assert.strictEqual(done.percent, 100);
  assert.ok(done.finishedAt >= done.startedAt);
});

test("runtime-only parameters reach the runner without entering job history", async (t) => {
  const dir = tmpDir();
  const gate = deferred();
  let received;
  const q = new JobQueue({
    directory: dir,
    runner: async (job) => {
      received = job.params;
      await gate.promise;
      return {};
    },
  });
  t.after(() => q.close());

  const job = q.submit({
    owner: "a@example.com",
    tool: "demo",
    params: { visible: "kept" },
    runtimeParams: { visible: "kept", password: "memory-only" },
  });
  await until(() => received);

  assert.deepStrictEqual(received, { visible: "kept", password: "memory-only" });
  assert.deepStrictEqual(q.get(job.id, "a@example.com").params, { visible: "kept" });
  const raw = q.db.prepare("SELECT params FROM jobs WHERE id = ?").get(job.id).params;
  assert.strictEqual(raw, JSON.stringify({ visible: "kept" }));
  gate.resolve();
  await until(() => q.get(job.id, "a@example.com").status === "done");
});

test("records progress reported by the runner", async (t) => {
  const dir = tmpDir();
  const gate = deferred();
  const q = new JobQueue({
    directory: dir,
    runner: async (job, ctx) => {
      ctx.onProgress({ percent: 55, message: "page 5/9" });
      await gate.promise;
      return {};
    },
  });
  t.after(() => q.close());

  const job = q.submit({ owner: "a@example.com", tool: "demo" });
  const seen = await until(() => {
    const j = q.get(job.id, "a@example.com");
    return j.percent === 55 ? j : null;
  });
  assert.strictEqual(seen.message, "page 5/9");
  gate.resolve();
});

test("a failing runner marks the job failed with its message", async (t) => {
  const dir = tmpDir();
  const q = new JobQueue({
    directory: dir,
    runner: async () => {
      throw new Error("the PDF is encrypted");
    },
  });
  t.after(() => q.close());

  const job = q.submit({ owner: "a@example.com", tool: "demo" });
  const failed = await until(() => {
    const j = q.get(job.id, "a@example.com");
    return j.status === "failed" ? j : null;
  });
  assert.strictEqual(failed.error, "the PDF is encrypted");
  assert.strictEqual(failed.result, null);
});

test("jobs are invisible to other accounts", async (t) => {
  const dir = tmpDir();
  const q = new JobQueue({ directory: dir, runner: async () => ({}) });
  t.after(() => q.close());

  const job = q.submit({ owner: "a@example.com", tool: "demo" });
  assert.throws(() => q.get(job.id, "b@example.com"), (e) => e.statusCode === 404);
  assert.throws(() => q.cancel(job.id, "b@example.com"), (e) => e.statusCode === 404);
  assert.deepStrictEqual(q.list("b@example.com"), []);
});

test("cancelling aborts the runner and settles as cancelled", async (t) => {
  const dir = tmpDir();
  let aborted = false;
  const q = new JobQueue({
    directory: dir,
    runner: (job, ctx) =>
      new Promise((resolve, reject) => {
        ctx.signal.addEventListener("abort", () => {
          aborted = true;
          reject(Object.assign(new Error("cancelled"), { code: "cancelled" }));
        });
      }),
  });
  t.after(() => q.close());

  const job = q.submit({ owner: "a@example.com", tool: "demo" });
  await until(() => q.get(job.id, "a@example.com").status === "running");

  const cancelled = q.cancel(job.id, "a@example.com");
  assert.strictEqual(cancelled.status, "cancelled");
  assert.ok(aborted, "the runner should have observed the abort");

  // A late rejection from the aborted runner must not rewrite the row.
  await new Promise((r) => setTimeout(r, 50));
  assert.strictEqual(q.get(job.id, "a@example.com").status, "cancelled");
});

test("an immediate cancellation does not start the deferred runner", async (t) => {
  const dir = tmpDir();
  let ran = 0;
  const q = new JobQueue({
    directory: dir,
    runner: async () => {
      ran += 1;
      return {};
    },
  });
  t.after(() => q.close());
  const job = q.submit({ owner: "a@example.com", tool: "demo", lane: "office" });
  q.cancel(job.id, "a@example.com");
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(ran, 0);
  assert.strictEqual(q.get(job.id, "a@example.com").status, "cancelled");
});

test("the office lane runs one job at a time", async (t) => {
  const dir = tmpDir();
  let concurrent = 0;
  let peak = 0;
  const gates = [];
  const q = new JobQueue({
    directory: dir,
    runner: async () => {
      concurrent += 1;
      peak = Math.max(peak, concurrent);
      const gate = deferred();
      gates.push(gate);
      await gate.promise;
      concurrent -= 1;
      return {};
    },
  });
  t.after(() => q.close());

  const ids = [1, 2, 3].map(() => q.submit({ owner: "a@example.com", tool: "convert", lane: "office" }).id);
  await until(() => gates.length === 1);

  assert.strictEqual(peak, 1, "office conversions must not overlap");
  assert.strictEqual(q.list("a@example.com").filter((j) => j.status === "queued").length, 2);

  for (let i = 0; i < ids.length; i += 1) {
    await until(() => gates.length === i + 1);
    gates[i].resolve();
  }
  await until(() => q.list("a@example.com").every((j) => j.status === "done"));
  assert.strictEqual(peak, 1);
});

test("a cancelled lane stays occupied until its runner has torn down", async (t) => {
  const dir = tmpDir();
  let active = 0;
  let peak = 0;
  let started = 0;
  const q = new JobQueue({
    directory: dir,
    runner: async (_job, ctx) => {
      active += 1;
      peak = Math.max(peak, active);
      started += 1;
      try {
        if (started === 1) {
          await new Promise((_resolve, reject) => {
            ctx.signal.addEventListener("abort", () => {
              setTimeout(() => reject(Object.assign(new Error("cancelled"), { code: "cancelled" })), 75);
            });
          });
        }
        return {};
      } finally {
        active -= 1;
      }
    },
  });
  t.after(() => q.close());

  const first = q.submit({ owner: "a@example.com", tool: "convert", lane: "office" });
  const second = q.submit({ owner: "a@example.com", tool: "convert", lane: "office" });
  await until(() => started === 1);
  q.cancel(first.id, "a@example.com");
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.strictEqual(q.get(second.id, "a@example.com").status, "queued");
  await until(() => q.get(second.id, "a@example.com").status === "done");
  assert.strictEqual(peak, 1);
});

test("closing a queue makes delayed runner rejection harmless", async () => {
  const dir = tmpDir();
  let started = false;
  const q = new JobQueue({
    directory: dir,
    runner: (_job, ctx) => new Promise((_resolve, reject) => {
      started = true;
      ctx.signal.addEventListener("abort", () => {
        setTimeout(() => reject(Object.assign(new Error("cancelled"), { code: "cancelled" })), 25);
      });
    }),
  });
  q.submit({ owner: "a@example.com", tool: "demo" });
  await until(() => started);
  q.close();
  await new Promise((resolve) => setTimeout(resolve, 75));
});

test("an immediate close does not start the deferred runner", async () => {
  const dir = tmpDir();
  let ran = 0;
  const q = new JobQueue({
    directory: dir,
    runner: async () => {
      ran += 1;
      return {};
    },
  });
  q.submit({ owner: "a@example.com", tool: "demo" });
  q.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(ran, 0);
});

test("jobs still running at shutdown come back as interrupted", async (t) => {
  const dir = tmpDir();
  const first = new JobQueue({ directory: dir, runner: () => new Promise(() => {}) });
  const job = first.submit({ owner: "a@example.com", tool: "demo" });
  await until(() => first.get(job.id, "a@example.com").status === "running");
  first.close();

  const second = new JobQueue({ directory: dir, runner: async () => ({}) });
  t.after(() => second.close());
  const recovered = second.get(job.id, "a@example.com");
  assert.strictEqual(recovered.status, "interrupted");
  assert.match(recovered.error, /restarted/);
});

test("sweep deletes expired jobs and their working directories", async (t) => {
  const dir = tmpDir();
  const q = new JobQueue({ directory: dir, runner: async () => ({}) });
  t.after(() => q.close());

  const job = q.submit({ owner: "a@example.com", tool: "demo" });
  await until(() => q.get(job.id, "a@example.com").status === "done");
  const jobDir = q.jobDir(job.id);
  assert.ok(fs.existsSync(jobDir));

  assert.strictEqual(q.sweep(Date.now()), 0, "a fresh job must survive");
  assert.strictEqual(q.sweep(Date.now() + 8 * 24 * 60 * 60 * 1000), 1);
  assert.ok(!fs.existsSync(jobDir));
  assert.throws(() => q.get(job.id, "a@example.com"), (e) => e.statusCode === 404);
});

test("rejects an unknown lane and an anonymous submitter", async (t) => {
  const dir = tmpDir();
  const q = new JobQueue({ directory: dir, runner: async () => ({}) });
  t.after(() => q.close());

  assert.throws(() => q.submit({ owner: "a@example.com", tool: "demo", lane: "gpu" }), /unknown lane/);
  assert.throws(() => q.submit({ owner: "", tool: "demo" }), (e) => e.statusCode === 401);
});

test("reopening existing history indexes pending counts and ordered lane picks without changing rows", t => {
  const directory = tmpDir();
  const runner = async () => ({});
  const first = new JobQueue({ directory, runner });
  first.db.exec(`
    DROP INDEX IF EXISTS jobs_pending_owner;
    DROP INDEX IF EXISTS jobs_queued_lane;
    INSERT INTO jobs (id, owner, tool, status, created_at, result)
    VALUES ('archive', 'alex', 'pdf-merge', 'done', 1, '{"files":[]}');
  `);
  const archived = first.list("alex");
  first.close();

  const q = new JobQueue({ directory, runner });
  t.after(() => {
    q.close();
    fs.rmSync(directory, { recursive: true });
  });
  assert.deepStrictEqual(q.list("alex"), archived);
  const plan = sql => q.db.prepare("EXPLAIN QUERY PLAN " + sql).all().map(r => r.detail).join(" ");
  const admission = plan("SELECT COUNT(*) FROM jobs WHERE owner = ? AND status IN ('queued','running')");
  const pick = plan("SELECT * FROM jobs WHERE lane = ? AND status = 'queued' ORDER BY created_at LIMIT ?");
  assert.match(admission, /jobs_pending_owner/);
  assert.match(pick, /jobs_queued_lane/);
  assert.doesNotMatch(pick, /TEMP B-TREE/);
});

test("expiry waits for a cancelled worker to release its job directory", async t => {
  const directory = tmpDir();
  const teardown = deferred();
  const started = deferred();
  const q = new JobQueue({ directory, runner: () => {
    started.resolve();
    return teardown.promise;
  } });
  t.after(() => {
    teardown.resolve();
    q.close();
    fs.rmSync(directory, { recursive: true });
  });
  const { id } = q.submit({ owner: "alex", tool: "demo" });
  await started.promise;
  q.cancel(id, "alex");
  const expired = Date.now() + 8 * 86400000;
  assert.strictEqual(q.sweep(expired), 0);
  assert.ok(fs.existsSync(q.jobDir(id)));
  assert.strictEqual(q.get(id, "alex").status, "cancelled");
  teardown.resolve();
  await until(() => !q.running.has(id));
  assert.strictEqual(q.sweep(expired), 1);
  assert.ok(!fs.existsSync(q.jobDir(id)));
});

test("a malformed expired row cannot select another directory for cleanup", t => {
  const directory = tmpDir();
  const q = new JobQueue({ directory, runner: async () => ({}) });
  t.after(() => {
    q.close();
    fs.rmSync(directory, { recursive: true });
  });
  const unrelated = path.join(directory, "uploads");
  fs.mkdirSync(unrelated);
  q.db.prepare("INSERT INTO jobs (id, owner, tool, status, created_at, finished_at) VALUES (?, ?, ?, 'done', 1, 2)")
    .run("../uploads", "alex", "demo");
  assert.strictEqual(q.sweep(), 1);
  assert.ok(fs.existsSync(unrelated));
  assert.deepStrictEqual(q.list("alex"), []);
  assert.throws(() => q.jobDir("../uploads"), err => err.statusCode === 404);
});
