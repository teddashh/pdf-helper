"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const capabilities = require("../lib/doctools/capabilities");
const { get } = require("../lib/doctools/registry");
const { execFileSync } = require("node:child_process");
const { resolvePython, runWorker } = require("../lib/doctools/python");

// Some cases deliberately remove every command from PATH. Keep the worker
// interpreter available on CI even when it normally resolves as "python3".
test.before(() => {
  process.env.PYTHON = execFileSync(resolvePython(), ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
});

const probe = payload => runWorker("pdf_probe.py", payload, { pyDir: path.join(__dirname, "fixtures", "py") });
const tool = get("pdf-to-pdfa");

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pdfa test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const input = { path: path.join(dir, "upload"), name: "-%03d 送件.pdf", kind: "pdf" };
  await probe({ op: "make", pages: 2, path: input.path, label: "Archive " });
  const outDir = path.join(dir, "out");
  const run = (PATH = process.env.PATH) => runWorker(tool.worker.script,
    { op: tool.worker.op, outDir, inputs: [input] }, { env: { ...process.env, PATH } });
  const stub = (command, body) => fs.writeFileSync(path.join(dir, command), "#!/bin/sh\n" + body + "\n", { mode: 0o755 });
  return { dir, input, outDir, run, stub };
}

test("missing PDF/A dependencies are named before upload", async () => {
  const state = await capabilities.probe({ ...process.env, PATH: "/nonexistent" });
  const [limit] = capabilities.limitsFor(tool, state);
  assert.equal(limit.level, "blocked");
  for (const message of [limit.en, limit.zh]) assert.match(message, /Ghostscript.*veraPDF CLI.*Java/);
});

test("failed conversion, absent validator or bogus success never releases a PDF", async t => {
  const { dir, outDir, run, stub } = await fixture(t);
  stub("gs", "exit 1");
  await assert.rejects(run(dir), { code: "conversion_failed" });
  stub("gs", "/bin/cp source.pdf candidate.pdf");
  await assert.rejects(run(dir), { code: "missing_dependency" });
  stub("verapdf", "echo '{\"compliant\":true}'");
  await assert.rejects(run(dir), { code: "validation_error" });
  assert.deepEqual(fs.readdirSync(outDir), []);
});

test("real Ghostscript + veraPDF check the output, including a non-conforming candidate", async t => {
  const state = await capabilities.probe();
  if (!state.pdfa?.ok && !process.env.REQUIRE_PDFA) return t.skip("requires gs, java and verapdf");
  assert.equal(state.pdfa?.ok, true);
  const { dir, input, outDir, run, stub } = await fixture(t);
  const before = fs.readFileSync(input.path);
  stub("gs", "/bin/cp source.pdf candidate.pdf");
  await assert.rejects(run(dir + path.delimiter + process.env.PATH), { code: "non_compliant", message: /ISO 19005-2/ });
  assert.deepEqual(fs.readdirSync(outDir), []);
  const { files, report } = await run();
  assert.deepEqual(fs.readFileSync(input.path), before);
  assert.equal(files.length, 1);
  assert.match(files[0].name, /-pdfa-2b\.pdf$/);
  const dump = await probe({ op: "dump", path: files[0].path });
  assert.deepEqual(dump.pages.map(page => page.text), ["Archive 1", "Archive 2"]);
  assert.equal(report.profile, "PDF/A-2b");
  assert.equal(report.validator, "veraPDF");
  assert.equal(report.compliant, true);
  assert.ok(report.passedChecks > 0);
  assert.match(report.sections[0].title.zh, /驗證通過/);
  assert.match(report.sections[0].title.en, /validation passed/);
});
