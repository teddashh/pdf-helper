"use strict";

// HTTP surface for the document toolbox, mounted at /api/apps/doctools.
//
// The flow is always: upload each file, then submit a job naming the tool and
// the uploads it should use, then poll the job and download what it produced.
// Nothing here trusts a client-supplied path — uploads and results are both
// addressed by opaque ids that are resolved server-side against the caller.

const { createHash } = require("node:crypto");
const express = require("express");
const fs = require("fs");
const path = require("path");

const capabilities = require("./capabilities");
const registry = require("./registry");
const { runWorker } = require("./python");
const { JobQueue, JobError } = require("./jobs");
const { UploadStore, UploadError } = require("./uploads");

// Parse once so HTTP uploads and server-side handoffs use the same byte ceiling.
function uploadLimit(value) {
  const match = /^(\d+(?:\.\d+)?)\s*([kmgtp]?)b?$/i.exec(value.trim());
  const bytes = match && Math.floor(Number(match[1]) * 1024 ** " kmgtp".indexOf(match[2].toLowerCase()));
  if (!Number.isSafeInteger(bytes)) throw new Error("Invalid DOCTOOLS_MAX_UPLOAD");
  return bytes;
}
const MAX_UPLOAD = uploadLimit(process.env.DOCTOOLS_MAX_UPLOAD || "60mb");
const MAX_INPUTS = 60;
const SAFE_OUT_NAME = /^[A-Za-z0-9._一-鿿-][A-Za-z0-9._ 一-鿿-]*$/;
const MAX_OUT_NAME_BYTES = 240;
// Passwords are needed by the worker, but never by job history.  They stay in
// the queue's process memory and are omitted from SQLite and every job API
// response.  Treat these names as sensitive even if a client sends one to a
// tool that does not currently use it.
const SECRET_OPTIONS = new Set(["userPassword", "ownerPassword", "password"]);

function matches(conditions, values) {
  return Object.entries(conditions || {}).every(([key, wanted]) =>
    (Array.isArray(wanted) ? wanted : [wanted]).some(
      (value) => String(values[key]) === String(value)
    )
  );
}

function visible(field, values) {
  if (field.showIf && !matches(field.showIf, values)) return false;
  if (field.hideIf && matches(field.hideIf, values)) return false;
  return !field.showIfAny || field.showIfAny.some((conditions) => matches(conditions, values));
}

function hasValue(value, field, nonZero = false) {
  if (Array.isArray(value)) return value.length > 0;
  if (field && field.type === "password") return typeof value === "string" && value.length > 0;
  if (nonZero) return Number.isFinite(Number(value)) && Number(value) !== 0;
  return value != null && String(value).trim() !== "";
}

function countOkay(rule, count) {
  return rule.count != null
    ? count === rule.count
    : count >= (rule.min == null ? 0 : rule.min) && count <= (rule.max == null ? MAX_INPUTS : rule.max);
}

function inputsSatisfied(rule, selected, options) {
  if (!rule) return true;
  if (Array.isArray(rule.groups)) {
    const groups = rule.groups.filter((group) => visible(group, options));
    return groups.every((group) =>
      countOkay(group, selected.filter((file) => group.kinds.includes(file.kind)).length)
    ) && selected.every((file) => groups.some((group) => group.kinds.includes(file.kind)));
  }
  if (Array.isArray(rule.alternatives)) {
    return rule.alternatives.some((choice) =>
      countOkay(choice, selected.filter((file) => choice.kinds.includes(file.kind)).length) &&
      selected.every((file) => choice.kinds.includes(file.kind))
    );
  }
  return true;
}

// Reject form states the catalogue says cannot mean anything before they take
// a queue slot. Workers keep their own validation as the final authority; this
// is the shared HTTP contract for browser and non-browser clients.
function validateOptions(tool, options) {
  const schema = tool.options || [];
  const values = {};
  for (const field of schema) {
    values[field.key] = Object.hasOwn(options, field.key) ? options[field.key] : field.default;
    const value = values[field.key];
    if (value === undefined) continue;

    // JSON API clients do not have browser form controls enforcing these
    // shapes. Validate every supplied value, including currently hidden ones:
    // workers still receive hidden fields and may act on them. In particular,
    // Boolean("false") is true in Python and str(["pw"]) is a different
    // password, so permissive coercion can grant rights or lock a caller out.
    if (field.type === "checkbox" && typeof value !== "boolean") {
      return `'${field.en}' must be true or false`;
    }
    if ((field.type === "text" || field.type === "password") && typeof value !== "string") {
      return `'${field.en}' must be text`;
    }
    if (typeof value === "string" && field.maxLength != null && [...value].length > field.maxLength) {
      return `'${field.en}' must be at most ${field.maxLength} characters`;
    }
    if (field.type === "lines" && (!Array.isArray(value) || value.some((line) => typeof line !== "string"))) {
      return `'${field.en}' must be a list of text lines`;
    }
    if (field.type === "number") {
      if (typeof value !== "number" || !Number.isFinite(value)) return `'${field.en}' must be a number`;
      if (field.min != null && value < field.min) return `'${field.en}' must be at least ${field.min}`;
      if (field.max != null && value > field.max) return `'${field.en}' must be at most ${field.max}`;
    }
    if (field.type === "select") {
      if (typeof value !== "string" && typeof value !== "number") {
        return `'${field.en}' must be one choice`;
      }
      const allowed = (field.choices || []).some((choice) => String(choice.value) === String(value));
      if (!allowed) return `'${field.en}' is not a supported choice`;
    }
    if (field.type === "multi") {
      if (!Array.isArray(value) || value.some((choice) => typeof choice !== "string")) {
        return `'${field.en}' must be a list of choices`;
      }
      const allowed = new Set((field.choices || []).map((choice) => String(choice.value)));
      if (value.some((choice) => !allowed.has(choice))) {
        return `'${field.en}' contains an unsupported choice`;
      }
    }
  }

  for (const field of schema.filter((item) => visible(item, values))) {
    if (field.required && !hasValue(values[field.key], field)) return `'${field.en}' is required`;
  }

  for (const rule of tool.requirements || []) {
    if (!visible(rule, values)) continue;
    if (!(rule.keys || []).some((key) => {
      const field = schema.find((item) => item.key === key);
      return hasValue(values[key], field, !!rule.nonZero);
    })) return rule.en;
  }
  return null;
}

// Turn a job row into the worker call the tool needs. Kept here rather than in
// the queue so the queue stays a generic scheduler.
function makeRunner(uploads, workerEnv, docAskEnv) {
  return async function runTool(job, ctx) {
    const tool = registry.get(job.tool);
    if (!tool || !tool.worker) throw new Error(`tool ${job.tool} is not available`);

    // Upload ids are resolved now, against the job's owner, so a job cannot be
    // pointed at another account's files even if its params were tampered with.
    // `kind` comes from sniffing the magic bytes at upload time, so a tool that
    // takes two sorts of file (a document plus a chop image, say) can tell them
    // apart without trusting the filename.
    const inputs = (job.params.uploadIds || []).map((id) => {
      const file = uploads.get(job.owner, id);
      return { path: file.path, name: file.name, kind: file.kind };
    });

    const outDir = path.join(ctx.dir, "out");
    const options = job.params.options || {};
    // A tool that offers several modes resolves to a different worker call for
    // each; one that carries an explicit `op` asked for that operation by name
    // and had it checked against the tool's own list when the job was submitted.
    const chosen = registry.call(tool, options);
    const env = tool.id === "doc-ask" ? docAskEnv : workerEnv;
    const result = await runWorker(
      chosen.script,
      { op: job.params.op || chosen.op, inputs, outDir, options },
      // A tool that spends its time waiting on an outside service needs longer
      // than one that only reads a file; undefined leaves the usual limit.
      { env, onProgress: ctx.onProgress, signal: ctx.signal, timeoutMs: tool.worker.timeoutMs }
    ).catch(async error => {
      // A terminated worker cannot run its TemporaryDirectory cleanup.
      if (tool.inputs?.batchBytes) await fs.promises.rm(outDir, { recursive: true, force: true });
      throw error;
    });

    // Only the basenames go back to the browser; the download route rebuilds
    // the path from the job directory. `report` carries the findings of tools
    // that inspect rather than transform (metadata, hidden-content scan).
    return {
      files: (result.files || []).map((f) => ({ name: f.name, bytes: f.bytes })),
      ...(result.report ? { report: result.report } : {}),
    };
  };
}

/** @param {{gate: import("express").RequestHandler, userOf: (req: import("express").Request) => string, directory?: string, workerEnv?: NodeJS.ProcessEnv, docAskEnv?: NodeJS.ProcessEnv}} config */
function createDoctoolsRouter({ gate, userOf, directory, workerEnv, docAskEnv = workerEnv || process.env }) {
  if (typeof gate !== "function") throw new TypeError("gate middleware is required");
  if (typeof userOf !== "function") throw new TypeError("userOf is required");

  const uploads = new UploadStore(directory ? { directory: path.join(directory, "uploads") } : undefined);
  const queue = new JobQueue({
    ...(directory ? { directory } : {}),
    runner: makeRunner(uploads, workerEnv, docAskEnv),
  });

  const router = express.Router();
  router.use(gate);
  const scopeFor = req => createHash("sha256").update("pdf-studio\0" + userOf(req)).digest("hex");
  // A batch started in another tab can outlive its login. Check before reading
  // the body. Normal access control and ownership checks still apply to all calls.
  router.use((req, res, next) => {
    const expected = req.get("X-Studio-Scope");
    if (expected !== undefined && expected !== scopeFor(req)) {
      return res.status(403).json({ error: "Session changed. Reload before sending another file." });
    }
    next();
  });

  const fail = (res, err) => {
    if (err instanceof UploadError || err instanceof JobError || err instanceof registry.ToolModeError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    res.status(500).json({ error: "request failed" });
  };

  // The scope header is checked above, after authentication. No draft contents
  // or document metadata enter this request.
  router.get("/studio-scope", (req, res) => {
    res.set("Cache-Control", "private, no-store").sendStatus(req.get("X-Studio-Scope") ? 204 : 400);
  });

  // The catalogue carries what this particular server can do, so a tool needing
  // something that is not installed says so above the drop zone rather than
  // after the upload.
  router.get("/catalogue", async (req, res) => {
    try {
      const draftScope = scopeFor(req);
      res.set("Cache-Control", "private, no-store").json({ ...await capabilities.annotate(registry.catalogue(), workerEnv, docAskEnv), draftScope });
    } catch (e) {
      fail(res, e);
    }
  });

  router.post("/uploads", express.raw({ type: () => true, limit: MAX_UPLOAD }), (req, res) => {
    try {
      res.json(uploads.put(userOf(req), req.body, req.query.name));
    } catch (e) {
      fail(res, e);
    }
  });

  router.get("/uploads/:id", (req, res) => {
    try {
      const { id, name, kind, bytes } = uploads.get(userOf(req), req.params.id);
      res.set("Cache-Control", "private, no-store").json({ id, name, kind, bytes });
    } catch (e) {
      fail(res, e);
    }
  });

  router.delete("/uploads/:id", (req, res) => {
    try {
      res.json({ removed: uploads.remove(userOf(req), req.params.id) });
    } catch (e) {
      fail(res, e);
    }
  });

  router.post("/jobs", express.json({ limit: "256kb" }), (req, res) => {
    try {
      const body = req.body || {};
      const tool = registry.get(body.tool);
      if (!tool) return res.status(404).json({ error: "unknown tool" });
      if (tool.id === "doc-ask" && docAskEnv.PDF_ENABLE_DOC_ASK !== "1") {
        return res.status(403).json({ error: "Document Q&A is disabled / 文件問答與摘要未啟用" });
      }
      if (!tool.ready || !tool.worker) {
        return res.status(409).json({ error: "this tool is still under development" });
      }

      // Most tools do one thing. The page editor lays a document out and then
      // draws on it, so a job may name which of the tool's operations it wants
      // — and only ever one the tool itself declares.
      const op = body.op == null ? null : String(body.op);
      if (op && !(tool.worker.ops || []).includes(op)) {
        return res.status(400).json({ error: "this tool cannot do that" });
      }

      const uploadIds = Array.isArray(body.uploadIds) ? body.uploadIds : [];
      // A tool that accepts no file kinds works on typed text alone, so for
      // those an empty selection is the normal case rather than a mistake.
      if (!uploadIds.length && tool.accepts.length) {
        return res.status(400).json({ error: "no files selected" });
      }
      if (uploadIds.length && !tool.accepts.length) {
        return res.status(400).json({ error: "this tool does not take files" });
      }
      if (tool.inputs?.batchBytes && uploadIds.length > tool.inputs.groups.reduce((n, g) => n + (g.count ?? g.max), 0)) {
        return res.status(400).json({ error: tool.inputs.en });
      }
      if (uploadIds.length > MAX_INPUTS) {
        return res.status(400).json({ error: `at most ${MAX_INPUTS} files at a time` });
      }
      if (!tool.multiple && uploadIds.length > 1) {
        return res.status(400).json({ error: "this tool takes one file at a time" });
      }

      const owner = userOf(req);
      // Resolve every upload up front so a bad id or wrong file kind fails the
      // request rather than becoming a queued job that could never run.
      const selected = uploadIds.map((id) => uploads.get(owner, id));
      if (tool.inputs?.batchBytes && selected.reduce((n, file) => n + file.bytes, 0) > tool.inputs.batchBytes) {
        return res.status(400).json({ error: "Batch exceeds 60 MiB. 每批檔案合計上限為 60 MiB。" });
      }
      const wrong = selected.find((file) => !tool.accepts.includes(file.kind));
      if (wrong) {
        return res.status(400).json({
          error: `'${wrong.name}' is a ${wrong.kind.toUpperCase()} file, which this tool does not accept`,
        });
      }
      if (body.options != null && (typeof body.options !== "object" || Array.isArray(body.options))) {
        return res.status(400).json({ error: "options must be an object" });
      }
      const options = body.options || {};
      const optionList = tool.worker.optionLists && tool.worker.optionLists[op];
      if (optionList) {
        const list = options[optionList.key];
        if (
          !Array.isArray(list) ||
          list.length < (optionList.min == null ? 0 : optionList.min) ||
          list.length > (optionList.max == null ? MAX_INPUTS : optionList.max)
        ) {
          return res.status(400).json({ error: optionList.en });
        }
      }
      if (options.outputName != null) {
        const outputName = String(options.outputName).trim();
        if (
          !SAFE_OUT_NAME.test(outputName) ||
          outputName === "." ||
          outputName === ".." ||
          Buffer.byteLength(outputName, "utf8") > MAX_OUT_NAME_BYTES
        ) {
          return res.status(400).json({ error: "that output name is not allowed" });
        }
      }
      // Resolving the call now means a mode the tool does not offer is refused
      // here, rather than surfacing later as a job that failed for no clear
      // reason.
      registry.call(tool, options);
      const invalid = validateOptions(tool, options);
      if (invalid) return res.status(400).json({ error: invalid });

      const inputRule = (tool.worker.inputs && tool.worker.inputs[op || tool.worker.op]) || tool.inputs;
      if (!inputsSatisfied(inputRule, selected, options)) {
        return res.status(400).json({ error: inputRule.en });
      }

      const savedOptions = { ...options };
      let hasSecrets = false;
      const sensitive = tool.id === "sign-type" || tool.id === "seal-generate"
        ? [...SECRET_OPTIONS, "text"] : SECRET_OPTIONS;
      for (const key of sensitive) {
        if (!Object.hasOwn(savedOptions, key)) continue;
        delete savedOptions[key];
        hasSecrets = true;
      }
      const params = { uploadIds, options: savedOptions, ...(op ? { op } : {}) };
      res.json(
        queue.submit({
          owner,
          tool: tool.id,
          lane: tool.lane || "general",
          params,
          // The complete options reach the worker, but never the database or a
          // response.  With no secrets there is no second object to retain.
          ...(hasSecrets
            ? { runtimeParams: { uploadIds, options, ...(op ? { op } : {}) } }
            : {}),
        })
      );
    } catch (e) {
      fail(res, e);
    }
  });

  router.get("/jobs", (req, res) => {
    try {
      res.json({ jobs: queue.list(userOf(req)) });
    } catch (e) {
      fail(res, e);
    }
  });

  router.get("/jobs/:id", (req, res) => {
    try {
      res.json(queue.get(req.params.id, userOf(req)));
    } catch (e) {
      fail(res, e);
    }
  });

  router.post("/jobs/:id/cancel", (req, res) => {
    try {
      res.json(queue.cancel(req.params.id, userOf(req)));
    } catch (e) {
      fail(res, e);
    }
  });

  // Results are addressed by job id + basename. The job must belong to the
  // caller, and the name must match a file the job actually reported, so a
  // crafted name can neither escape the directory nor reach another job.
  function resultFile(req, res, next) {
    try {
      const owner = userOf(req);
      const job = queue.get(req.params.id, owner);
      const name = req.params.name;
      if (job.status !== "done" || !job.result?.files?.some(file => file.name === name) ||
          name !== path.basename(name) || (name.includes("\\") || name.includes("\0")) || name === ".." || name === ".") {
        return res.status(404).json({ error: "no such file" });
      }
      const dir = path.join(queue.jobDir(job.id), "out");
      const full = path.join(dir, name);
      const output = fs.lstatSync(dir, { throwIfNoEntry: false });
      const file = output?.isDirectory() && fs.lstatSync(full, { throwIfNoEntry: false });
      if (!file) return res.status(410).json({ error: "this result has expired" });
      if (!file.isFile()) return res.status(404).json({ error: "no such file" });
      res.locals.resultFile = { owner, full, name, tool: job.tool };
      next();
    } catch (e) {
      fail(res, e);
    }
  }

  router.get("/jobs/:id/files/:name", resultFile, (_req, res) => {
    const { full, name } = res.locals.resultFile;
    res.download(full, name);
  });

  router.post("/jobs/:id/files/:name/stage", resultFile, async (_req, res) => {
    const { owner, full, name } = res.locals.resultFile;
    try {
      const png = ["seal-generate", "sign-type", "sign-draw"].includes(res.locals.resultFile.tool);
      res.json(await uploads.stagePdf(owner, full, name, MAX_UPLOAD, png ? "png" : "pdf"));
    } catch (e) {
      if (e.statusCode) return fail(res, e);
      if (e.code === "ENOENT") return res.status(410).json({ error: "this result has expired" });
      res.status(500).json({ error: "could not stage result" });
    }
  });

  return { router, queue, uploads };
}

module.exports = { createDoctoolsRouter };
