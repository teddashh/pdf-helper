"use strict";
// Run with Node 24 and default queue settings. Each database is disposable.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { JobQueue } = require("../lib/doctools/jobs");

function fixture(indexed) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "queue-bench-"));
  const queue = new JobQueue({ directory, runner: async () => ({}) });
  if (!indexed) queue.db.exec("DROP INDEX jobs_pending_owner; DROP INDEX jobs_queued_lane");
  queue.db.exec(`
    WITH RECURSIVE seq(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM seq WHERE i<2500)
    INSERT INTO jobs (id, owner, tool, status, created_at, result)
    SELECT 'archive-' || i, 'alex', 'pdf-merge', 'done', i, '{"files":[]}' FROM seq;
  `);
  // No event-loop yield before close, so one office job holds the lane.
  for (let i = 0; i < 100; i++) {
    queue.submit({ owner: "blair", tool: "office-convert", lane: "office" });
  }
  return queue;
}

function measure(queue) {
  const outputs = [];
  const start = performance.now();
  for (let i = 0; i < 40; i++) {
    const job = queue.submit({ owner: "alex", tool: "office-convert", lane: "office", params: { i } });
    outputs.push(job, queue.cancel(job.id, job.owner));
  }
  const elapsed = performance.now() - start;
  // Preserve every observable field except newly generated IDs and wall times.
  const rows = outputs.map(({ id, createdAt, finishedAt, ...row }) => {
    assert.match(id, /^dj-[a-f\d]{32}$/);
    assert.equal(finishedAt === null, row.status === "queued");
    assert(createdAt > 0);
    return row;
  });
  assert.equal(queue.list("blair", { limit: 100 }).filter(j => j.status === "queued").length, 99);
  return { elapsed, rows };
}

const before = fixture(false);
const after = fixture(true);
try {
  const samples = new Map([[before, []], [after, []]]);
  for (let round = 0; round <= 7; round++) {
    const pair = round % 2 ? [after, before] : [before, after];
    const results = pair.map(measure);
    assert.deepEqual(results[0].rows, results[1].rows);
    if (round) pair.forEach((queue, i) => samples.get(queue).push(results[i].elapsed));
  }
  for (const [queue, times] of samples) {
    const median = [...times].sort((a, b) => a - b)[3];
    console.log(queue === before ? "before" : "after", median.toFixed(2), "ms median", times.map(n => n.toFixed(2)));
  }
  console.log("40 submit/cancel pairs per sample, 7 alternating measured pairs, 0 mismatches");
} finally {
  for (const queue of [before, after]) {
    queue.close();
    fs.rmSync(queue.directory, { recursive: true, force: true });
  }
}
