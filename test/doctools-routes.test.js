"use strict";

const test = require("node:test");
const assert = require("node:assert");
const express = require("express");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createDoctoolsRouter } = require("../lib/doctools/routes");
const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");

let server;
let base;
let doctools;
let workDir;
let pdfBytes;
let pngBytes;
// Which account the next request belongs to; the fake gate reads this so a test
// can switch users without a real session.
let currentUser = "a@example.com";

test.before(async () => {
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-routes-"));
  const src = path.join(workDir, "src.pdf");
  await runWorker("pdf_probe.py", { op: "make", path: src, pages: 3, label: "p" }, { pyDir: fixturePy });
  pdfBytes = fs.readFileSync(src);
  const png = path.join(workDir, "image.png");
  await runWorker(
    "pdf_probe.py",
    { op: "make_image", path: png, width: 80, height: 60 },
    { pyDir: fixturePy }
  );
  pngBytes = fs.readFileSync(png);

  doctools = createDoctoolsRouter({
    gate: (req, res, next) => (currentUser ? next() : res.status(403).json({ error: "forbidden" })),
    userOf: () => currentUser,
    directory: path.join(workDir, "data"),
  });
  const app = express();
  app.use("/api/apps/doctools", doctools.router);
  server = app.listen(0);
  await new Promise((r) => server.once("listening", r));
  base = `http://127.0.0.1:${server.address().port}/api/apps/doctools`;
});

test.after(() => {
  doctools.queue.close();
  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });
});

const api = (p, init) => fetch(base + p, init);

async function upload(name = "doc.pdf", bytes = pdfBytes) {
  const res = await api(`/uploads?name=${encodeURIComponent(name)}`, {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: bytes,
  });
  // Read the body once: passing `await res.text()` as an assertion message
  // consumes it even when the assertion passes.
  const payload = await res.json();
  assert.strictEqual(res.status, 200, JSON.stringify(payload));
  return payload;
}

async function submit(body) {
  const res = await api("/jobs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}

// Poll until the job reaches a terminal state.
async function settle(id) {
  for (let i = 0; i < 300; i += 1) {
    const job = await (await api(`/jobs/${id}`)).json();
    if (["done", "failed", "cancelled", "interrupted"].includes(job.status)) return job;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("job never settled");
}

test("serves the full catalogue with ready flags", async () => {
  const cat = await (await api("/catalogue")).json();
  assert.strictEqual(cat.categories.length, 5);
  assert.deepStrictEqual(cat.tools.map(t => t.id), require("../lib/doctools/registry").TOOLS.map(t => t.id));
  assert.ok(cat.tools.every((t) => t.id && t.en && t.zh && t.desc.zh));
  // The catalogue must not leak how tools are wired up server-side.
  assert.ok(cat.tools.every((t) => !("worker" in t)));
  assert.strictEqual(cat.tools.find((t) => t.id === "pdf-merge").ordered, true);
  assert.strictEqual(cat.tools.find((t) => t.id === "pdf-fill").reportPrimary, true);
  assert.ok(cat.tools.find((t) => t.id === "pdf-metadata").requirements.length);
  assert.strictEqual(cat.tools.find((t) => t.id === "deident").inputs.groups[0].max, 12);
  assert.ok(!cat.tools.find((t) => t.id === "pdf-wordcount").inputs);
});

test("runs a merge end to end and downloads the result", async () => {
  const a = await upload("a.pdf");
  const b = await upload("b.pdf");
  const { status, body } = await submit({ tool: "pdf-merge", uploadIds: [a.id, b.id] });
  assert.strictEqual(status, 200);

  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  assert.strictEqual(job.result.files.length, 1);

  const name = job.result.files[0].name;
  const download = await api(`/jobs/${job.id}/files/${encodeURIComponent(name)}`);
  assert.strictEqual(download.status, 200);
  const bytes = Buffer.from(await download.arrayBuffer());
  assert.strictEqual(bytes.subarray(0, 4).toString(), "%PDF");

  // 3 pages + 3 pages
  const out = path.join(workDir, "merged.pdf");
  fs.writeFileSync(out, bytes);
  const dump = await runWorker("pdf_probe.py", { op: "dump", path: out }, { pyDir: fixturePy });
  assert.strictEqual(dump.count, 6);
});

test("splitting produces several downloadable results", async () => {
  const a = await upload("a.pdf");
  const { body } = await submit({
    tool: "pdf-pages",
    uploadIds: [a.id],
    options: { mode: "split", splitBy: "each" },
  });
  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  assert.strictEqual(job.result.files.length, 3);
  for (const file of job.result.files) {
    const res = await api(`/jobs/${job.id}/files/${encodeURIComponent(file.name)}`);
    assert.strictEqual(res.status, 200);
  }
});

// --- tools that offer several modes -----------------------------------------

test("the mode chosen decides which operation runs", async () => {
  const a = await upload("a.pdf");
  const { body } = await submit({
    tool: "pdf-pages",
    uploadIds: [a.id],
    options: { mode: "keep", pages: "3,1" },
  });
  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  const name = job.result.files[0].name;
  const download = await api(`/jobs/${job.id}/files/${encodeURIComponent(name)}`);
  const out = path.join(workDir, "kept.pdf");
  fs.writeFileSync(out, Buffer.from(await download.arrayBuffer()));
  const dump = await runWorker("pdf_probe.py", { op: "dump", path: out }, { pyDir: fixturePy });
  assert.strictEqual(dump.count, 2);
  assert.match(dump.pages[0].text, /p3/);
});

test("choosing no mode runs the one the form starts on", async () => {
  const a = await upload("a.pdf");
  const { body } = await submit({ tool: "pdf-pages", uploadIds: [a.id], options: { order: "2" } });
  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  assert.match(job.result.files[0].name, /_reordered\.pdf$/);
});

// The three annotation modes live in two different worker scripts, so a mode
// has to be able to move the job to another worker, not only another operation.
test("a mode can send the job to a different worker altogether", async () => {
  const a = await upload("a.pdf");
  const { body } = await submit({
    tool: "pdf-annotations",
    uploadIds: [a.id],
    options: { mode: "flatten" },
  });
  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  assert.strictEqual(job.result.files.length, 1);
});

test("a mode the tool does not offer is refused before the job starts", async () => {
  const a = await upload("a.pdf");
  const { status, body } = await submit({
    tool: "pdf-pages",
    uploadIds: [a.id],
    options: { mode: "shred" },
  });
  assert.strictEqual(status, 400);
  assert.match(body.error, /cannot do that/);
});

test("a tool that is still under development is refused", async () => {
  // Every tool in the catalogue is built, so the unbuilt one has to be borrowed
  // for the length of the request.
  const registry = require("../lib/doctools/registry");
  const real = registry.get;
  registry.get = (id) => (id === "half-built" ? { ...real("pdf-merge"), id, ready: false } : real(id));
  try {
    const a = await upload();
    const { status, body } = await submit({ tool: "half-built", uploadIds: [a.id] });
    assert.strictEqual(status, 409);
    assert.match(body.error, /under development/);
  } finally {
    registry.get = real;
  }
});

test("rejects unknown tools, empty selections and over-long file lists", async () => {
  const a = await upload();
  assert.strictEqual((await submit({ tool: "nope", uploadIds: [a.id] })).status, 404);
  assert.strictEqual((await submit({ tool: "pdf-merge", uploadIds: [] })).status, 400);
  assert.strictEqual(
    (await submit({ tool: "pdf-merge", uploadIds: Array(61).fill(a.id) })).status,
    400
  );
  // pdf-pages takes a single file.
  assert.strictEqual((await submit({ tool: "pdf-pages", uploadIds: [a.id, a.id] })).status, 400);
});

test("rejects an unusable upload id before the job is created", async () => {
  const { status, body } = await submit({ tool: "pdf-merge", uploadIds: ["deadbeef".repeat(4)] });
  assert.strictEqual(status, 404);
  assert.match(body.error, /no such upload/);
});

test("rejects an uploaded kind the chosen tool does not accept", async () => {
  const image = await upload("image.png", pngBytes);
  const { status, body } = await submit({ tool: "pdf-pages", uploadIds: [image.id] });
  assert.strictEqual(status, 400);
  assert.match(body.error, /PNG file/);
});

test("checks a tool's required file combination before queueing it", async () => {
  const pdf = await upload("agreement.pdf");
  const image = await upload("chop.png", pngBytes);

  for (const uploadIds of [[pdf.id], [image.id], [pdf.id, pdf.id]]) {
    const { status, body } = await submit({ tool: "pdf-stamp", uploadIds });
    assert.strictEqual(status, 400);
    assert.match(body.error, /1–12 PDFs and one stamp image/);
  }
});

test("accepts independent de-identification of PDFs and text", async () => {
  const pdf = await upload("private.pdf");
  const text = await upload("private.txt", Buffer.from("ID: A123456789", "utf8"));
  const { status, body } = await submit({ tool: "deident", uploadIds: [pdf.id, text.id] });
  assert.strictEqual(status, 200);
  const job = await settle(body.id);
  assert.deepStrictEqual(job.result.report.batch, {succeeded:2, failed:0});
  assert.equal(job.result.files[0].name, "masked.zip");
});

test("batch count and total bytes are enforced before queueing, including shared stamp bytes", async () => {
  const pdf = await upload();
  const image = await upload("chop.png", pngBytes);
  const large = await upload("large.pdf", Buffer.concat([pdfBytes, Buffer.alloc(5 * 1024 * 1024 - pdfBytes.length)]));
  const larger = await upload("larger.pdf", Buffer.concat([pdfBytes, Buffer.alloc(5 * 1024 * 1024)]));
  for (const tool of ["pdf-stamp", "pdf-compress", "deident"]) {
    const shared = tool === "pdf-stamp" ? [image.id] : [];
    const count = await submit({tool,uploadIds:[...shared,...Array(13).fill(pdf.id)]});
    assert.equal(count.status,400);
    assert.match(count.body.error,/12/);
    const ids = Array(12).fill(shared.length ? large.id : larger.id);
    const size = await submit({tool,uploadIds:[...shared,...ids]});
    assert.equal(size.status,400);
    assert.match(size.body.error,/60 MiB/);
  }
});

test("a merge requires at least two PDFs", async () => {
  const pdf = await upload("one.pdf");
  const { status, body } = await submit({ tool: "pdf-merge", uploadIds: [pdf.id] });
  assert.strictEqual(status, 400);
  assert.match(body.error, /at least two PDFs/);
});

test("rejects incomplete option combinations before queueing", async () => {
  const pdf = await upload("options.pdf");
  const cases = [
    ["pdf-watermark", {}, /Watermark text/],
    ["pdf-pages", {}, /Move these pages/],
    ["pdf-pages", { mode: "keep" }, /Which pages/],
    ["pdf-pages", { mode: "split", splitBy: "ranges", ranges: [] }, /One range/],
    ["pdf-rotate", { mode: "crop", top: 0, bottom: 0, left: 0, right: 0 }, /non-zero trim/],
    ["pdf-bookmark", { source: "typed", outline: [] }, /One per line/],
    ["pdf-ocr", { languages: [] }, /Languages to look for/],
    ["deident", { detect: [] }, /at least one kind of personal data/],
    ["pdf-password", { mode: "add" }, /open password or an owner password/],
    ["pdf-password", { mode: "remove" }, /Current password/],
    ["pdf-metadata", { mode: "set" }, /at least one document property/],
  ];
  for (const [tool, options, message] of cases) {
    const { status, body } = await submit({ tool, uploadIds: [pdf.id], options });
    assert.strictEqual(status, 400, `${tool} ${JSON.stringify(options)}`);
    assert.match(body.error, message);
  }

  const pasted = await submit({ tool: "text-diff", uploadIds: [], options: {} });
  assert.strictEqual(pasted.status, 400);
  assert.match(pasted.body.error, /Before.*required/);


});

test("rejects out-of-range and unknown option choices before queueing", async () => {
  const pdf = await upload("bounds.pdf");
  const tooLarge = await submit({
    tool: "pdf-to-image",
    uploadIds: [pdf.id],
    options: { dpi: 601 },
  });
  assert.strictEqual(tooLarge.status, 400);
  assert.match(tooLarge.body.error, /at most 600/);

  const unknown = await submit({
    tool: "pdf-to-image",
    uploadIds: [pdf.id],
    options: { format: "tiff" },
  });
  assert.strictEqual(unknown.status, 400);
  assert.match(unknown.body.error, /not a supported choice/);
});

test("rejects strings for checkboxes instead of treating 'false' as enabled", async () => {
  const pdf = await upload("permissions.pdf");
  const { status, body } = await submit({
    tool: "pdf-password",
    uploadIds: [pdf.id],
    options: { mode: "add", userPassword: "open-me", allowPrint: "false" },
  });
  assert.strictEqual(status, 400);
  assert.match(body.error, /Allow printing.*true or false/);
});

test("rejects a new PDF password longer than PyMuPDF can save", async () => {
  const pdf = await upload("long-password.pdf");
  const { status, body } = await submit({
    tool: "pdf-password",
    uploadIds: [pdf.id],
    options: { mode: "add", userPassword: "x".repeat(41) },
  });
  assert.strictEqual(status, 400);
  assert.match(body.error, /Password needed.*at most 40 characters/);
});

test("rejects malformed JSON option shapes before a worker is queued", async () => {
  const pdf = await upload("option-shapes.pdf");
  const cases = [
    ["pdf-nup", [], /options must be an object/],
    ["pdf-nup", { perSheet: [4] }, /Pages per sheet.*one choice/],
    ["pdf-pages", { mode: "split", splitBy: "ranges", ranges: "1-2" }, /list of text lines/],
    ["pdf-watermark", { text: "DRAFT", layout: "diagonal", size: "large" }, /Text size.*number/],
    ["pdf-password", { mode: "add", userPassword: ["pw"] }, /Password needed.*text/],
  ];
  for (const [tool, options, message] of cases) {
    const { status, body } = await submit({ tool, uploadIds: [pdf.id], options });
    assert.strictEqual(status, 400, `${tool} ${JSON.stringify(options)}`);
    assert.match(body.error, message);
  }
});

test("checks the page editor's file combination for each operation", async () => {
  const pdf = await upload("edit.pdf");
  const image = await upload("signature.png", pngBytes);

  assert.strictEqual(
    (await submit({ tool: "pdf-editor", op: "open", uploadIds: [image.id] })).status,
    400
  );
  assert.strictEqual(
    (await submit({ tool: "pdf-editor", op: "open", uploadIds: [pdf.id, image.id] })).status,
    400
  );
  const emptyApply = await submit({ tool: "pdf-editor", op: "apply", uploadIds: [pdf.id], options: {} });
  assert.strictEqual(emptyApply.status, 400);
  assert.match(emptyApply.body.error, /at least one edit/);
  const opened = await submit({ tool: "pdf-editor", op: "open", uploadIds: [pdf.id] });
  assert.strictEqual(opened.status, 200);
  assert.strictEqual((await settle(opened.body.id)).status, "done");
});

test("refuses a file that is not a document", async () => {
  const res = await api("/uploads?name=tool.exe", {
    method: "POST",
    headers: { "content-type": "application/octet-stream" },
    body: Buffer.from("MZ\x90\x00not a document", "latin1"),
  });
  assert.strictEqual(res.status, 415);
});

test("rejects an output name that could escape or confuse the filesystem", async () => {
  const a = await upload();
  for (const outputName of [
    "../escape.pdf",
    "a/b.pdf",
    "",
    ".",
    "..",
    "x".repeat(300),
    "文".repeat(80) + ".pdf",
  ]) {
    const { status } = await submit({
      tool: "pdf-pages",
      uploadIds: [a.id],
      options: { outputName },
    });
    assert.strictEqual(status, 400, `expected ${JSON.stringify(outputName)} to be rejected`);
  }
});

test("one account cannot see or fetch another account's job", async () => {
  const a = await upload();
  const { body } = await submit({ tool: "pdf-pages", uploadIds: [a.id], options: { mode: "split", splitBy: "each" } });
  const job = await settle(body.id);
  const name = job.result.files[0].name;

  currentUser = "b@example.com";
  try {
    assert.strictEqual((await api(`/jobs/${job.id}`)).status, 404);
    assert.strictEqual((await api(`/jobs/${job.id}/files/${name}`)).status, 404);
    assert.strictEqual((await api(`/jobs/${job.id}/cancel`, { method: "POST" })).status, 404);
    const mine = await (await api("/jobs")).json();
    assert.ok(mine.jobs.every((j) => j.id !== job.id));
  } finally {
    currentUser = "a@example.com";
  }
});

test("a download name the job never produced is not served", async () => {
  const a = await upload();
  const { body } = await submit({ tool: "pdf-pages", uploadIds: [a.id], options: { mode: "split", splitBy: "each" } });
  const job = await settle(body.id);
  for (const name of ["../../../etc/passwd", "..%2f..%2fdoctools.sqlite", "nope.pdf"]) {
    const res = await api(`/jobs/${job.id}/files/${encodeURIComponent(name)}`);
    assert.strictEqual(res.status, 404, `expected ${name} to be refused`);
  }
});

test("a failing tool reports the reason on the job", async () => {
  const a = await upload();
  const { body } = await submit({
    tool: "pdf-pages",
    uploadIds: [a.id],
    options: { mode: "split", splitBy: "ranges", ranges: ["99"] },
  });
  const job = await settle(body.id);
  assert.strictEqual(job.status, "failed");
  assert.match(job.error, /out of range/);
});

test("PDF passwords reach the worker but never job history or SQLite", async () => {
  const a = await upload("private.pdf");
  const password = " route-only-secret-9G! ";
  const { status, body } = await submit({
    tool: "pdf-password",
    uploadIds: [a.id],
    options: { mode: "add", userPassword: password, allowPrint: true },
  });
  assert.strictEqual(status, 200);
  assert.deepStrictEqual(body.params.options, { mode: "add", allowPrint: true });

  const raw = doctools.queue.db.prepare("SELECT params FROM jobs WHERE id = ?").get(body.id).params;
  assert.doesNotMatch(raw, /route-only-secret/);
  assert.deepStrictEqual(JSON.parse(raw).options, { mode: "add", allowPrint: true });

  const job = await settle(body.id);
  assert.strictEqual(job.status, "done", job.error);
  assert.deepStrictEqual(job.params.options, { mode: "add", allowPrint: true });
  const listed = await (await api("/jobs")).json();
  assert.ok(!JSON.stringify(listed).includes(password));

  const name = job.result.files[0].name;
  const download = await api(`/jobs/${job.id}/files/${encodeURIComponent(name)}`);
  const out = path.join(workDir, "protected-by-route.pdf");
  fs.writeFileSync(out, Buffer.from(await download.arrayBuffer()));
  const inspected = await runWorker(
    "pdf_probe.py",
    { op: "inspect", path: out, password },
    { pyDir: fixturePy }
  );
  assert.strictEqual(inspected.needsPassword, true);
  assert.strictEqual(inspected.readable, true);
});

test("the gate blocks accounts without access to the app", async () => {
  const saved = currentUser;
  currentUser = "";
  try {
    assert.strictEqual((await api("/catalogue")).status, 403);
  } finally {
    currentUser = saved;
  }
});

test("image watermarks require one owner-scoped logo and accept several PDFs in either order", async () => {
  const pdf = await upload();
  const other = await upload("report.pdf");
  const logo = await upload("brand.pdf", pngBytes); // type is sniffed, never trust a file name
  const stamp = (uploadIds, options = {}) => submit({
    tool: "pdf-watermark", uploadIds, options: { mode: "image", ...options },
  });
  for (const ids of [[pdf.id], [logo.id], [logo.id, pdf.id, logo.id]]) {
    const refused = await stamp(ids, { path: "logo.png", asset_id: logo.id });
    assert.equal(refused.status, 400);
    assert.match(refused.body.error, /one image/i);
  }
  const savedUser = currentUser;
  currentUser = "b@example.com";
  try {
    const own = await upload("own.pdf");
    assert.equal((await stamp([own.id, logo.id])).status, 404);
  } finally {
    currentUser = savedUser;
  }
  const ids = [logo.id, pdf.id];
  for (const options of [{ mode: "text", text: "COPY" }, { size_mm: 9 }, { gap_mm: 201 }, { gap_mm: "2" }]) {
    assert.equal((await stamp(ids, options)).status, 400);
  }
  const submitted = await stamp([pdf.id, logo.id, other.id], {
    layout: "tiled", size_mm: 50.8, gap_mm: 12.7, angle: 0, pages: "2",
  });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.body));
  const job = await settle(submitted.body.id);
  assert.equal(job.status, "done", JSON.stringify(job));
  assert.deepEqual(job.result.files.map(file => file.name), ["doc_watermark.pdf", "report_watermark.pdf"]);
  for (const file of job.result.files) {
    const result = await api(`/jobs/${job.id}/files/${file.name}`);
    assert.equal(result.status, 200);
    const dest = path.join(workDir, file.name);
    fs.writeFileSync(dest, Buffer.from(await result.arrayBuffer()));
    const { pages } = await runWorker("pdf_probe.py", { op: "page_images", path: dest }, { pyDir: fixturePy });
    assert.deepEqual([pages[0], pages[2]], [[], []]);
    const [first, second] = pages[1];
    assert.equal(first[2] - first[0], 144); // 50.8 mm at 72 points / inch
    assert.equal(first[3] - first[1], 108);
    assert.equal(second[0] - first[2], 36);
  }
});
