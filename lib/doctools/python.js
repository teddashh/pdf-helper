"use strict";

// Runs a document-toolbox Python worker.
//
// Every tool that touches a PDF, an Office file or an image does the actual work
// in a Python worker under lib/doctools/py/ (PyMuPDF, pikepdf, python-pptx and
// friends); this module is the only way Node starts one.
//
// Protocol: the request is JSON on stdin, never argv — worker arguments include
// user-supplied filenames and page ranges, and keeping them off the command line
// removes both the argv length ceiling and any chance of shell interpretation.
// The worker replies with newline-delimited JSON on stdout:
//
//   {"type":"progress","percent":42,"message":"page 12/28"}
//   {"type":"result","result":{...}}          <- exactly one, last
//   {"type":"error","error":"...","code":"..."}
//
// stderr is captured for diagnostics only; a worker that writes a traceback and
// dies still produces a useful error instead of "non-JSON output".

const { spawn } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");

const PY_DIR = path.join(__dirname, "py");
const SAFE_SCRIPT_RE = /^[a-z0-9_]+\.py$/;
const DEFAULT_TIMEOUT_MS = Number(process.env.DOCTOOLS_WORKER_TIMEOUT_MS || 300_000);
// A wedged worker holding a file handle is worth killing, but SIGKILL leaves no
// chance to clean up a half-written output, so ask first and escalate.
const SIGKILL_GRACE_MS = 5_000;

class WorkerError extends Error {
  constructor(message, code) {
    super(message);
    this.name = "WorkerError";
    this.code = code || "worker_failed";
    this.statusCode = 500;
  }
}

function resolvePython() {
  if (process.env.PYTHON) return process.env.PYTHON;
  const venv = path.join(__dirname, "..", "..", ".venv", "bin", "python");
  if (fs.existsSync(venv)) return venv;
  return "python3";
}

// Worker scripts are addressed by bare filename and resolved inside a fixed
// directory, so a caller can never reach an interpreter argument or a script
// outside the tree. `dir` exists so tests can supply fixture workers without
// installing them next to the real ones; it is never caller-controlled.
function resolveScript(script, dir = PY_DIR) {
  if (typeof script !== "string" || !SAFE_SCRIPT_RE.test(script)) {
    throw new WorkerError(`invalid worker script: ${script}`, "bad_worker");
  }
  const full = path.join(dir, script);
  if (!fs.existsSync(full)) {
    throw new WorkerError(`worker not installed: ${script}`, "bad_worker");
  }
  return full;
}

// Run `script` with `payload`. Resolves the worker's result object, or rejects
// with a WorkerError. `onProgress({percent, message})` is optional; `signal` is
// an AbortSignal so the job queue can cancel a running tool.
function runWorker(script, payload, options = {}) {
  const { timeoutMs = DEFAULT_TIMEOUT_MS, onProgress, signal, pyDir = PY_DIR } = options;

  // Resolved inside the executor so a bad script name rejects the promise
  // instead of throwing synchronously — callers only ever handle one path.
  return new Promise((resolve, reject) => {
    const full = resolveScript(script, pyDir);
    if (signal?.aborted) return reject(new WorkerError("cancelled", "cancelled"));
    const grouped = process.platform !== "win32";
    const child = spawn(resolvePython(), [full], {
      cwd: pyDir,
      detached: grouped,
      stdio: ["pipe", "pipe", "pipe"],
      // Unbuffered stdout, or progress lines sit in the pipe until the worker
      // exits and the UI shows nothing for the whole run.
      env: { ...(options.env || process.env), PYTHONUNBUFFERED: "1", OMP_THREAD_LIMIT: process.env.OMP_THREAD_LIMIT || "1" },
    });

    let stderr = "";
    let result;
    let workerError;
    let forcedError;
    let settled = false;
    let killTimer;
    let stopping = false;
    let closed = false;
    let escalated = false;

    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
      fn(value);
    };

    // SIGTERM first so the worker can unlink its partial output, SIGKILL if it
    // ignores that.
    // A worker may have started Tesseract or LibreOffice. Signal the
    // dedicated POSIX process group so descendants cannot hold the pipes.
    const terminate = (sig) => {
      if (!child.pid) return;
      try {
        if (grouped) process.kill(-child.pid, sig);
        else child.kill(sig);
      } catch (e) {
        if (e.code !== "ESRCH") child.kill(sig);
      }
    };
    const stop = (error) => {
      if (!forcedError) forcedError = error;
      if (stopping) return;
      stopping = true;
      terminate("SIGTERM");
      killTimer = setTimeout(() => {
        escalated = true;
        terminate("SIGKILL");
        if (closed) finish(reject, forcedError);
      }, SIGKILL_GRACE_MS);
    };

    const timer = setTimeout(() => {
      stop(new WorkerError(`${script} timed out after ${timeoutMs}ms`, "timeout"));
    }, timeoutMs);

    const onAbort = () => {
      stop(new WorkerError("cancelled", "cancelled"));
    };
    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    readline.createInterface({ input: child.stdout }).on("line", (line) => {
      const text = line.trim();
      if (!text) return;
      let msg;
      try {
        msg = JSON.parse(text);
      } catch {
        // A stray print() in a worker shouldn't fail the job; keep it for the
        // error message and move on.
        stderr = (stderr + text + "\n").slice(-64_000);
        return;
      }
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "progress") {
        if (onProgress) {
          try {
            onProgress({ percent: msg.percent, message: msg.message });
          } catch {
            /* a failing progress sink must not kill the job */
          }
        }
      } else if (msg.type === "result") {
        result = msg.result;
      } else if (msg.type === "error") {
        workerError = new WorkerError(msg.error || "worker reported an error", msg.code);
      }
    });

    child.stderr.on("data", (d) => {
      stderr += d;
      if (stderr.length > 64_000) stderr = stderr.slice(-64_000);
    });

    child.on("error", (e) =>
      finish(reject, forcedError || new WorkerError(`could not run ${script}: ${e.message}`, "spawn_failed"))
    );

    child.on("close", (code) => {
      // Cancellation and timeout do not release the caller until the process is
      // truly gone. Otherwise a serialized lane can start a replacement while
      // LibreOffice is still tearing down, and clearing the escalation timer
      // here would leave a SIGTERM-resistant worker orphaned.
      closed = true;
      if (forcedError) {
        if (grouped && child.pid && !escalated) {
          try {
            // Descendants with redirected pipes can outlive the leader.
            process.kill(-child.pid, 0);
            return;
          } catch (error) {
            if (error.code !== "ESRCH") return;
          }
        }
        return finish(reject, forcedError);
      }
      if (workerError) return finish(reject, workerError);
      if (result !== undefined) return finish(resolve, result);
      const detail = stderr.trim().split("\n").slice(-3).join(" ").slice(0, 400);
      finish(
        reject,
        new WorkerError(
          detail || `${script} exited with code ${code} without producing a result`,
          "no_result"
        )
      );
    });

    child.stdin.on("error", () => {
      /* worker died before reading the payload; `close` reports the real cause */
    });
    if (signal && signal.aborted) onAbort();
    child.stdin.end(JSON.stringify(payload ?? {}));
  });
}

module.exports = { runWorker, resolvePython, WorkerError, PY_DIR };
