"use strict";

// Background job queue for the document toolbox.
//
// Conversions, OCR and large merges take far longer than a request should live,
// so tools submit a job and poll it; the user can close the tab and come back.
// Job rows live in SQLite (not memory) so a service restart reports honest
// "interrupted" jobs instead of silently losing them.
//
// Concurrency is capped per *resource*, not globally: LibreOffice is the real
// serialization point (it wedges when several headless instances share a
// profile), so office conversions get their own small lane while pure-PDF work
// runs wider. A job waits until its lane has room.

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { DatabaseSync } = require("node:sqlite");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const DEFAULT_DIR = path.join(ROOT, "data", "doctools");
const SCHEMA_VERSION = 1;
const JOB_ID = /^dj-[a-f0-9]{32}$/;

// Terminal states never transition again; the sweeper only deletes these.
const TERMINAL = new Set(["done", "failed", "cancelled", "interrupted"]);

const LANE_LIMITS = {
  general: Number(process.env.DOCTOOLS_LANE_GENERAL || 3),
  // One at a time: concurrent headless LibreOffice runs on a shared user
  // profile deadlock rather than queue.
  office: Number(process.env.DOCTOOLS_LANE_OFFICE || 1),
  ocr: Number(process.env.DOCTOOLS_LANE_OCR || 1),
};

const JOB_TTL_MS = Number(process.env.DOCTOOLS_JOB_TTL_MS || 7 * 24 * 60 * 60 * 1000);
const MAX_JOBS_PER_OWNER = Number(process.env.DOCTOOLS_MAX_JOBS_PER_OWNER || 200);

class JobError extends Error {
  constructor(message, statusCode = 400, code = "job_error") {
    super(message);
    this.name = "JobError";
    this.statusCode = statusCode;
    this.code = code;
  }
}

function newId() {
  return "dj-" + crypto.randomBytes(16).toString("hex");
}

class JobQueue {
  // `runner(job, ctx)` does the work: ctx = { onProgress, signal, dir }.
  /** @param {{directory?: string, runner: (job: object, ctx: object) => Promise<unknown>}} config */
  constructor({ directory = DEFAULT_DIR, runner }) {
    if (typeof runner !== "function") throw new TypeError("runner is required");
    this.runner = runner;
    this.directory = directory;
    this.jobsDir = path.join(directory, "jobs");
    fs.mkdirSync(this.jobsDir, { recursive: true, mode: 0o700 });

    this.db = new DatabaseSync(path.join(directory, "doctools.sqlite"));
    this.db.exec("PRAGMA journal_mode = WAL");
    this.db.exec("PRAGMA foreign_keys = ON");
    this.#migrate();

    // Cancellation handles for jobs running right now, keyed by job id.
    this.running = new Map();
    this.closed = false;
    // Some tools need a secret only while they run (for example, the password
    // used to protect or open a PDF).  Those values must not be written into
    // the durable `params` column or returned by get()/list().  A queued job is
    // never resumed after a service restart, so keeping its runtime-only
    // parameters in this process is both sufficient and deliberately safer.
    this.runtimeParams = new Map();
    this.#markInterrupted();
  }

  #migrate() {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS jobs (
        id          TEXT PRIMARY KEY,
        owner       TEXT NOT NULL,
        tool        TEXT NOT NULL,
        lane        TEXT NOT NULL DEFAULT 'general',
        status      TEXT NOT NULL,
        percent     INTEGER NOT NULL DEFAULT 0,
        message     TEXT NOT NULL DEFAULT '',
        params      TEXT NOT NULL DEFAULT '{}',
        result      TEXT,
        error       TEXT,
        created_at  INTEGER NOT NULL,
        started_at  INTEGER,
        finished_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS jobs_owner_created ON jobs (owner, created_at DESC);
      CREATE INDEX IF NOT EXISTS jobs_status ON jobs (status);
      CREATE INDEX IF NOT EXISTS jobs_pending_owner ON jobs (owner)
        WHERE status IN ('queued','running');
      CREATE INDEX IF NOT EXISTS jobs_queued_lane ON jobs (lane, created_at)
        WHERE status = 'queued';
    `);
    this.db
      .prepare("INSERT OR REPLACE INTO schema_meta (key, value) VALUES ('version', ?)")
      .run(String(SCHEMA_VERSION));
  }

  // A job marked running in the database with no process behind it can only be
  // the remains of a crash or restart. Say so rather than leaving it spinning.
  #markInterrupted() {
    this.db
      .prepare(
        `UPDATE jobs SET status = 'interrupted', error = 'the service restarted while this job was running',
         finished_at = ? WHERE status IN ('running', 'queued')`
      )
      .run(Date.now());
    // A process may have stopped after recording cancellation but before
    // its subprocesses closed. Only successful rows can own published files.
    for (const { id } of this.db.prepare(
      "SELECT id FROM jobs WHERE status IN ('interrupted', 'cancelled', 'failed')"
    ).iterate()) this.#discard(id);
  }

  #discard(id) {
    if (typeof id !== "string" || !JOB_ID.test(id)) return;
    try {
      fs.rmSync(this.jobDir(id), { recursive: true, force: true });
    } catch (error) {
      // Keep the history row. A restart or the normal expiry sweep retries.
      console.error("Could not discard document scratch files", error.code);
    }
  }

  jobDir(id) {
    if (!JOB_ID.test(id)) throw new JobError("no such job", 404, "not_found");
    return path.join(this.jobsDir, id);
  }

  /** @param {{owner: string, tool: string, lane?: string, params?: object, runtimeParams?: object}} request */
  submit({ owner, tool, lane = "general", params = {}, runtimeParams }) {
    if (!owner) throw new JobError("sign-in required", 401, "no_owner");
    if (!tool) throw new JobError("tool is required");
    if (!Object.hasOwn(LANE_LIMITS, lane)) throw new JobError(`unknown lane: ${lane}`);

    const pending = this.db
      .prepare("SELECT COUNT(*) AS n FROM jobs WHERE owner = ? AND status IN ('queued','running')")
      .get(owner).n;
    if (Number(pending) >= MAX_JOBS_PER_OWNER) {
      throw new JobError("you already have too many jobs in flight", 429, "too_many_jobs");
    }

    const payload = JSON.stringify(params);
    const id = newId();
    const dir = this.jobDir(id);
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      this.db.prepare(
        `INSERT INTO jobs (id, owner, tool, lane, status, params, created_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?)`
      ).run(id, owner, tool, lane, payload, Date.now());
    } catch (error) {
      // No runner has seen this ID. Only remove the empty directory we created.
      fs.rmdirSync(dir);
      throw error;
    }

    if (runtimeParams !== undefined) this.runtimeParams.set(id, runtimeParams);

    this.#pump();
    return this.get(id, owner);
  }

  // Start whatever the lane limits allow. Called after every state change.
  #pump() {
    if (this.closed) return;
    for (const [lane, limit] of Object.entries(LANE_LIMITS)) {
      // A cancelled row becomes terminal immediately for the caller, but its
      // process may still be handling SIGTERM. Count actual runner promises so
      // a serialized lane stays occupied until teardown has completed.
      const active = [...this.running.values()].filter((entry) => entry.lane === lane).length;
      const free = limit - active;
      if (free <= 0) continue;
      const next = this.db
        .prepare("SELECT * FROM jobs WHERE lane = ? AND status = 'queued' ORDER BY created_at LIMIT ?")
        .all(lane, free);
      for (const row of next) this.#start(row);
    }
  }

  #start(row) {
    const controller = new AbortController();
    this.running.set(row.id, { controller, lane: row.lane });
    this.db
      .prepare("UPDATE jobs SET status = 'running', started_at = ?, percent = 0 WHERE id = ?")
      .run(Date.now(), row.id);

    const job = this.#hydrate({ ...row, status: "running" });
    if (this.runtimeParams.has(row.id)) {
      job.params = this.runtimeParams.get(row.id);
      // The runner now owns the in-memory object.  Do not keep a second copy
      // around for the rest of the job's lifetime.
      this.runtimeParams.delete(row.id);
    }
    const onProgress = ({ percent = undefined, message = undefined } = {}) => {
      // A cancelled job's late progress must not resurrect its row.
      const active = this.running.get(row.id);
      if (!active || active.cancelled) return;
      this.db
        .prepare("UPDATE jobs SET percent = COALESCE(?, percent), message = COALESCE(?, message) WHERE id = ?")
        .run(
          Number.isFinite(percent) ? Math.max(0, Math.min(100, Math.round(percent))) : null,
          message == null ? null : String(message).slice(0, 200),
          row.id
        );
    };

    Promise.resolve()
      .then(() => {
        // submit() starts the lane synchronously but invokes user work in a
        // microtask. cancel()/close() can happen between those two moments; do
        // not spawn a worker merely to send it SIGTERM immediately.
        if (controller.signal.aborted || this.closed) {
          throw Object.assign(new Error("cancelled"), { code: "cancelled" });
        }
        return this.runner(job, { onProgress, signal: controller.signal, dir: this.jobDir(row.id) });
      })
      .then(
        (result) => this.#settle(row.id, "done", { result }),
        (err) => {
          const cancelled = err && (err.code === "cancelled" || controller.signal.aborted);
          this.#settle(row.id, cancelled ? "cancelled" : "failed", {
            error: cancelled ? "cancelled" : (err && err.message) || "the job failed",
          });
        }
      );
  }

  #settle(id, status, { result = undefined, error = undefined } = {}) {
    this.running.delete(id);
    // close() intentionally does not wait for arbitrary third-party runners;
    // their late promises must not touch the SQLite handle it has closed.
    if (this.closed) return this.#discard(id);
    const current = this.db.prepare("SELECT status FROM jobs WHERE id = ?").get(id);
    // cancel() already wrote the terminal row; don't overwrite it.
    if (!current || TERMINAL.has(String(current.status))) {
      if (current?.status !== "done") this.#discard(id);
      this.#pump();
      return;
    }
    let encoded = null;
    if (result !== undefined) {
      try {
        encoded = JSON.stringify(result);
      } catch {
        // Keep worker exceptions and their contents out of the public job row.
      }
      if (encoded === undefined || encoded === null) {
        encoded = null;
        status = "failed";
        error = "could not serialize worker result";
      }
    }
    this.db
      .prepare(
        `UPDATE jobs SET status = ?, result = ?, error = ?, finished_at = ?,
         percent = CASE WHEN ? = 'done' THEN 100 ELSE percent END WHERE id = ?`
      )
      .run(
        status,
        encoded,
        error == null ? null : String(error).slice(0, 2000),
        Date.now(),
        status,
        id
      );
    if (status !== "done") this.#discard(id);
    this.#pump();
  }

  #hydrate(row) {
    if (!row) return null;
    let params = {};
    let result = null;
    try {
      params = JSON.parse(row.params);
    } catch {
      /* a corrupt row still deserves to be listable */
    }
    if (row.result) {
      try {
        result = JSON.parse(row.result);
      } catch {
        result = null;
      }
    }
    return {
      id: row.id,
      owner: row.owner,
      tool: row.tool,
      lane: row.lane,
      status: row.status,
      percent: row.percent,
      message: row.message,
      params,
      result,
      error: row.error || null,
      createdAt: row.created_at,
      startedAt: row.started_at,
      finishedAt: row.finished_at,
    };
  }

  // Ownership is enforced here, not by the caller: every read and mutation goes
  // through a query scoped to the signed-in account, so a guessed job id from
  // another user is indistinguishable from one that does not exist.
  get(id, owner) {
    const row = this.db.prepare("SELECT * FROM jobs WHERE id = ? AND owner = ?").get(id, owner);
    if (!row) throw new JobError("no such job", 404, "not_found");
    return this.#hydrate(row);
  }

  list(owner, { limit = 50 } = {}) {
    return this.db
      .prepare("SELECT * FROM jobs WHERE owner = ? ORDER BY created_at DESC LIMIT ?")
      .all(owner, Math.max(1, Math.min(200, limit)))
      .map((r) => this.#hydrate(r));
  }

  cancel(id, owner) {
    const job = this.get(id, owner);
    if (TERMINAL.has(job.status)) return job;
    this.db
      .prepare("UPDATE jobs SET status = 'cancelled', error = 'cancelled', finished_at = ? WHERE id = ?")
      .run(Date.now(), id);
    this.runtimeParams.delete(id);
    const active = this.running.get(id);
    if (active) {
      active.cancelled = true;
      active.controller.abort();
    } else {
      // A queued cancellation frees no process slot and can pump immediately.
      this.#discard(id);
      this.#pump();
    }
    return this.get(id, owner);
  }

  // A cancelled row can still have a worker reading its inputs during teardown.
  activeInputs() {
    const rows = this.db.prepare(
      "SELECT owner, params FROM jobs WHERE status IN ('queued','running')"
    ).all();
    for (const [id, entry] of this.running) {
      if (entry.cancelled) {
        const row = this.db.prepare("SELECT owner, params FROM jobs WHERE id = ?").get(id);
        if (row) rows.push(row);
      }
    }
    return rows.map(row => {
      const { owner, params } = this.#hydrate(row);
      return { owner, uploadIds: Array.isArray(params?.uploadIds) ? params.uploadIds : [] };
    });
  }

  // Drop finished jobs past their TTL, with their working directories.
  sweep(now = Date.now()) {
    const stale = this.db
      .prepare("SELECT id FROM jobs WHERE finished_at IS NOT NULL AND finished_at < ?")
      .all(now - JOB_TTL_MS);
    let removed = 0;
    const drop = this.db.prepare("DELETE FROM jobs WHERE id = ?");
    for (const { id } of stale) {
      // Cancellation is immediately visible, but a worker may still be closing files.
      if (this.running.has(id)) continue;
      // Purge corrupt history rows without using a malformed ID as a path.
      if (typeof id === "string" && JOB_ID.test(id)) {
        fs.rmSync(this.jobDir(id), { recursive: true, force: true });
      }
      drop.run(id);
      removed++;
    }
    return removed;
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    for (const { controller } of this.running.values()) controller.abort();
    this.running.clear();
    this.runtimeParams.clear();
    try {
      this.db.close();
    } catch {
      /* already closed */
    }
  }
}

module.exports = { JobQueue, JobError, LANE_LIMITS };
