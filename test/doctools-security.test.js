"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
let work;
let RICH;
let OFFPAGE_LAUNCH;
let ACTION_EDGES;

// One fixture carries everything the security tools look for: metadata, a TOC,
// white-on-white text, two annotations by different authors, and a URI link.
test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-sec-"));
  RICH = { path: path.join(work, "rich.pdf"), name: "rich.pdf" };
  OFFPAGE_LAUNCH = { path: path.join(work, "offpage-launch.pdf"), name: "offpage-launch.pdf" };
  ACTION_EDGES = { path: path.join(work, "action-edges.pdf"), name: "action-edges.pdf" };
  await probe({ op: "make_rich", path: RICH.path });
  await probe({ op: "make_offpage_launch", path: OFFPAGE_LAUNCH.path });
  await probe({ op: "make_action_edges", path: ACTION_EDGES.path });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function probe(payload) {
  return runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
}

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const sec = (payload) => runWorker("pdf_security.py", payload);

// Sections are keyed by their English title so a test reads like the UI does.
function section(report, title) {
  const found = (report.sections || []).find((s) => s.title.en === title);
  assert.ok(found, `expected a "${title}" section, got ${(report.sections || []).map((s) => s.title.en)}`);
  return found;
}

// Cells are either a plain string from the document or a {en, zh} pair we wrote.
const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

test("metadata reports what the document carries", async () => {
  const { report } = await sec({
    op: "metadata",
    inputs: [RICH],
    outDir: outDir("meta-report"),
    options: { clearInfo: false, clearXmp: false },
  });
  assert.strictEqual(pair(report, "Document properties", "Title"), "Q3 Plan");
  assert.strictEqual(pair(report, "Document properties", "Author"), "Alex Doe");
  assert.strictEqual(pair(report, "Document properties", "Keywords"), "confidential");
  assert.strictEqual(pair(report, "Other embedded data", "Bookmarks"), "1");
});

test("metadata with nothing to clear inspects only", async () => {
  const result = await sec({
    op: "metadata",
    inputs: [RICH],
    outDir: outDir("meta-noop"),
    options: { clearInfo: false, clearXmp: false, clearBookmarks: false },
  });
  assert.ok(!result.files, "an inspection should not write a file");
});

test("metadata clears the properties it says it cleared", async () => {
  const { files, report } = await sec({
    op: "metadata",
    inputs: [RICH],
    outDir: outDir("meta-clean"),
    options: {
      clearInfo: true,
      clearXmp: true,
      clearBookmarks: true,
      outputName: "scrubbed.docx",
    },
  });
  assert.strictEqual(files.length, 1);
  assert.strictEqual(files[0].name, "scrubbed.pdf");
  assert.strictEqual(pair(report, "Removed", "Document properties"), "cleared");

  const after = await probe({ op: "inspect", path: files[0].path });
  assert.deepStrictEqual(Object.keys(after.metadata).filter((k) => k !== "format" && k !== "encryption"), []);
  assert.strictEqual(after.toc, 0);
});

test("clearing bookmarks is opt-in", async () => {
  const { files } = await sec({
    op: "metadata",
    inputs: [RICH],
    outDir: outDir("meta-keep-toc"),
    options: { clearInfo: true, clearXmp: true },
  });
  assert.strictEqual((await probe({ op: "inspect", path: files[0].path })).toc, 1);
});

test("document properties can be set, including a Chinese title", async () => {
  const { files, report } = await sec({
    op: "metadata-set",
    inputs: [RICH],
    outDir: outDir("meta-set"),
    options: {
      title: "董事會第三季計畫",
      author: "財務處",
      subject: "內部審閱",
      keywords: "預算, 第三季",
    },
  });
  assert.strictEqual(files[0].name, "rich_properties.pdf");
  assert.strictEqual(pair(report, "Document properties", "Title"), "Q3 Plan");
  assert.strictEqual(pair(report, "Set", "Title"), "董事會第三季計畫");

  const { metadata } = await probe({ op: "inspect", path: files[0].path });
  assert.deepStrictEqual(
    { title: metadata.title, author: metadata.author, subject: metadata.subject, keywords: metadata.keywords },
    {
      title: "董事會第三季計畫",
      author: "財務處",
      subject: "內部審閱",
      keywords: "預算, 第三季",
    }
  );
});

test("properties left blank stay as they were", async () => {
  const { files } = await sec({
    op: "metadata-set",
    inputs: [RICH],
    outDir: outDir("meta-set-one"),
    options: { title: "Revised plan", author: "" },
  });
  const { metadata } = await probe({ op: "inspect", path: files[0].path });
  assert.strictEqual(metadata.title, "Revised plan");
  assert.strictEqual(metadata.author, "Alex Doe");
});

test("setting no document properties is refused rather than writing an unchanged copy", async () => {
  await assert.rejects(
    () => sec({ op: "metadata-set", inputs: [RICH], outDir: outDir("meta-set-empty"), options: {} }),
    (e) => e.code === "bad_options" && /at least one/.test(e.message)
  );
});

test("encrypt sets an open password", async () => {
  const { files } = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("encrypt"),
    options: { userPassword: "s3cret" },
  });
  assert.strictEqual(files[0].name, "rich_protected.pdf");

  const locked = await probe({ op: "inspect", path: files[0].path });
  assert.strictEqual(locked.needsPassword, true);

  const opened = await probe({ op: "inspect", path: files[0].path, password: "s3cret" });
  assert.strictEqual(opened.pages, 2);
});

test("same-named PDFs in a password batch stay separate", async () => {
  const inputs = [RICH, { ...RICH }].map((item) => ({ ...item, name: "report.pdf" }));
  const locked = await sec({
    op: "encrypt",
    inputs,
    outDir: outDir("encrypt-same"),
    options: { userPassword: "batch-secret" },
  });
  assert.deepStrictEqual(
    locked.files.map((file) => file.name),
    ["report_protected.pdf", "report_protected (2).pdf"]
  );

  const opened = await sec({
    op: "decrypt",
    inputs: locked.files.map((file) => ({ ...file, name: "report.pdf" })),
    outDir: outDir("decrypt-same"),
    options: { password: "batch-secret" },
  });
  assert.deepStrictEqual(
    opened.files.map((file) => file.name),
    ["report_open.pdf", "report_open (2).pdf"]
  );
});

test("long multibyte output names stay filesystem-safe and collision-free", async () => {
  const name = "文".repeat(80) + ".pdf";
  const locked = await sec({
    op: "encrypt",
    inputs: [{ ...RICH, name }, { ...RICH, name }],
    outDir: outDir("long-name"),
    options: { userPassword: "batch-secret" },
  });
  assert.strictEqual(locked.files.length, 2);
  assert.notStrictEqual(locked.files[0].name, locked.files[1].name);
  assert.ok(locked.files.every((file) => Buffer.byteLength(file.name, "utf8") <= 240));
  assert.match(locked.files[1].name, / \(2\)\.pdf$/);
});

test("a long extension cannot erase the collision marker", async () => {
  const result = await probe({
    op: "unique_names",
    outDir: outDir("long-extension"),
    name: "a.x" + "文".repeat(79),
    count: 2,
  });
  assert.strictEqual(result.names.length, 2);
  assert.notStrictEqual(result.names[0], result.names[1]);
  assert.ok(result.names.every((name) => Buffer.byteLength(name, "utf8") <= 240));
  assert.match(result.names[1], / \(2\)/);
});

test("encryption denies everything except accessibility by default", async () => {
  const { files } = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("perm-default"),
    options: { userPassword: "pw" },
  });
  const { permissions } = await probe({ op: "inspect", path: files[0].path, password: "pw" });
  assert.strictEqual(permissions & 4, 0, "printing should be denied");
  assert.strictEqual(permissions & 16, 0, "copying should be denied");
  assert.notStrictEqual(permissions & 512, 0, "accessibility should stay allowed");
});

// Owner access overrides every restriction, so reusing the open password as the
// owner password would let anyone who can open the file ignore the limits.
test("the open password does not double as the owner password", async () => {
  const { files } = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("perm-owner"),
    options: { userPassword: "pw", ownerPassword: "" },
  });
  const { permissions } = await probe({ op: "inspect", path: files[0].path, password: "pw" });
  assert.strictEqual(permissions & 8, 0, "the open password must not grant owner rights");
});

test("encryption grants the permissions that were asked for", async () => {
  const { files } = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("perm-print"),
    options: { userPassword: "pw", allowPrint: true, allowCopy: true },
  });
  const { permissions } = await probe({ op: "inspect", path: files[0].path, password: "pw" });
  assert.notStrictEqual(permissions & 4, 0, "printing should be allowed");
  assert.notStrictEqual(permissions & 16, 0, "copying should be allowed");
});

test("encryption refuses passwords it cannot write and non-Boolean permissions", async () => {
  await assert.rejects(
    sec({
      op: "encrypt",
      inputs: [RICH],
      outDir: outDir("password-too-long"),
      options: { userPassword: "x".repeat(41) },
    }),
    (error) => error.code === "password_too_long"
  );
  await assert.rejects(
    sec({
      op: "encrypt",
      inputs: [RICH],
      outDir: outDir("permission-not-boolean"),
      options: { userPassword: "pw", allowPrint: "false" },
    }),
    (error) => error.code === "bad_options"
  );
});

test("decrypt round-trips an encrypted file back to open", async () => {
  const locked = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("rt-lock"),
    options: { userPassword: "open-me" },
  });
  const { files } = await sec({
    op: "decrypt",
    inputs: [{ path: locked.files[0].path, name: "rich.pdf" }],
    outDir: outDir("rt-open"),
    options: { password: "open-me" },
  });
  assert.strictEqual(files[0].name, "rich_open.pdf");
  const after = await probe({ op: "inspect", path: files[0].path });
  assert.strictEqual(after.needsPassword, false);
  assert.strictEqual(after.pages, 2);
});

test("decrypt keeps the files it could open and reports the ones it could not", async () => {
  const locked = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("mixed-lock"),
    options: { userPassword: "right" },
  });
  const other = { path: path.join(work, "wrong.pdf"), name: "wrong.pdf" };
  await probe({ op: "make_rich", path: other.path });
  const otherLocked = await sec({
    op: "encrypt",
    inputs: [other],
    outDir: outDir("mixed-lock2"),
    options: { userPassword: "different" },
  });

  const { files, report } = await sec({
    op: "decrypt",
    inputs: [
      { path: locked.files[0].path, name: "rich.pdf" },
      { path: otherLocked.files[0].path, name: "wrong.pdf" },
    ],
    outDir: outDir("mixed-open"),
    options: { password: "right" },
  });
  assert.deepStrictEqual(files.map((f) => f.name), ["rich_open.pdf"]);
  assert.deepStrictEqual(section(report, "Could not be opened").rows.map((r) => r[0]), ["wrong.pdf"]);
});

test("decrypt fails when nothing could be opened", async () => {
  const locked = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("bad-lock"),
    options: { userPassword: "right" },
  });
  await assert.rejects(
    () =>
      sec({
        op: "decrypt",
        inputs: [{ path: locked.files[0].path, name: "rich.pdf" }],
        outDir: outDir("bad-open"),
        options: { password: "wrong" },
      }),
    (e) => e.code === "encrypted"
  );
});

test("annotation stripping removes every comment by default", async () => {
  const { files, report } = await sec({
    op: "annotations-strip",
    inputs: [RICH],
    outDir: outDir("strip-all"),
  });
  assert.strictEqual(pair(report, "Result", "Annotations removed"), "2");
  assert.strictEqual((await probe({ op: "inspect", path: files[0].path })).annots, 0);
});

test("annotation stripping honours the type filter", async () => {
  const { files, report } = await sec({
    op: "annotations-strip",
    inputs: [RICH],
    outDir: outDir("strip-type"),
    options: { types: "Highlight" },
  });
  assert.strictEqual(pair(report, "Result", "Annotations removed"), "1");
  assert.strictEqual((await probe({ op: "inspect", path: files[0].path })).annots, 1);
});

test("annotation stripping honours the author filter", async () => {
  const { report } = await sec({
    op: "annotations-strip",
    inputs: [RICH],
    outDir: outDir("strip-author"),
    options: { authors: "Reviewer A" },
  });
  assert.strictEqual(pair(report, "Result", "Annotations removed"), "1");
});

test("an author nobody wrote under removes nothing", async () => {
  const { files, report } = await sec({
    op: "annotations-strip",
    inputs: [RICH],
    outDir: outDir("strip-none"),
    options: { authors: "Nobody" },
  });
  assert.strictEqual(pair(report, "Result", "Annotations removed"), "0");
  assert.strictEqual((await probe({ op: "inspect", path: files[0].path })).annots, 2);
});

test("flattening bakes the annotations away", async () => {
  const { files, report } = await sec({
    op: "annotations-flatten",
    inputs: [RICH],
    outDir: outDir("flatten"),
  });
  assert.strictEqual(files[0].name, "rich_flat.pdf");
  assert.strictEqual(pair(report, "Result", "Annotations flattened"), "2");
  assert.strictEqual((await probe({ op: "inspect", path: files[0].path })).annots, 0);
});

test("the hidden-content scan finds what a reader cannot see", async () => {
  const { report, files } = await sec({ op: "hidden-scan", inputs: [RICH], outDir: outDir("scan") });
  assert.ok(!files, "a scan should not write a file");
  assert.strictEqual(pair(report, "Summary", "External links"), "1");
  assert.strictEqual(pair(report, "Summary", "Invisible text"), "1");
  assert.strictEqual(pair(report, "Summary", "Annotations"), "2");

  const hidden = section(report, "Invisible text");
  assert.deepStrictEqual(hidden.rows[0].slice(1).map(cell), ["white text", "INVISIBLE WHITE"]);
  assert.strictEqual(section(report, "External links").rows[0][1], "https://example.com/x");
  assert.deepStrictEqual(
    section(report, "Annotations").rows.map((r) => r[2]).sort(),
    ["Reviewer A", "Reviewer B"]
  );
});

test("the hidden-content scan finds wholly off-page text and raw launch actions", async () => {
  const { report } = await sec({
    op: "hidden-scan",
    inputs: [OFFPAGE_LAUNCH],
    outDir: outDir("scan-offpage-launch"),
  });
  assert.strictEqual(pair(report, "Summary", "Invisible text"), "1");
  assert.strictEqual(pair(report, "Summary", "Launch actions"), "1");
  assert.deepStrictEqual(
    section(report, "Invisible text").rows[0].slice(1).map(cell),
    ["positioned outside the page", "OFFPAGE SECRET"]
  );
  assert.strictEqual(section(report, "Launch actions").rows[0][1], "payload.exe");
  assert.throws(() => section(report, "Nothing found"), /expected a "Nothing found" section/);
});

test("the hidden-content scan resolves action references without matching harmless text", async () => {
  const { report } = await sec({
    op: "hidden-scan",
    inputs: [ACTION_EDGES],
    outDir: outDir("scan-action-edges"),
  });
  assert.strictEqual(pair(report, "Summary", "Launch actions"), "4");
  assert.deepStrictEqual(
    section(report, "Launch actions").rows.map((row) => row[1]).sort(),
    ["indirect.exe", "inline.exe", "next.exe", "uri-next.exe"]
  );
  assert.strictEqual(pair(report, "Summary", "External links"), "1");
});

test("a clean document scans clean", async () => {
  const plain = { path: path.join(work, "plain.pdf"), name: "plain.pdf" };
  await probe({ op: "make", path: plain.path, pages: 1, label: "p" });
  const { report } = await sec({ op: "hidden-scan", inputs: [plain], outDir: outDir("scan-clean") });
  assert.strictEqual(pair(report, "Summary", "Invisible text"), "0");
  assert.strictEqual(section(report, "Nothing found").type, "note");
});

test("rejects bad input with an actionable message", async () => {
  const dir = outDir("bad");
  const cases = [
    [{ op: "metadata", inputs: [], outDir: dir }, "no_input"],
    [{ op: "nope", inputs: [RICH], outDir: dir }, "bad_op"],
    [{ op: "metadata", inputs: [RICH] }, "bad_request"],
    [{ op: "encrypt", inputs: [RICH], outDir: dir, options: {} }, "no_password"],
    [{ op: "encrypt", inputs: [RICH], outDir: dir, options: { userPassword: "x", algorithm: "rot13" } }, "bad_options"],
    [{ op: "hidden-scan", inputs: [{ path: "/nope/missing.pdf", name: "x.pdf" }], outDir: dir }, "missing_input"],
  ];
  for (const [payload, code] of cases) {
    await assert.rejects(
      () => sec(payload),
      (e) => e.code === code,
      `expected ${code} for ${payload.op} ${JSON.stringify(payload.options || {})}`
    );
  }
});

test("an encrypted input is refused rather than silently skipped", async () => {
  const locked = await sec({
    op: "encrypt",
    inputs: [RICH],
    outDir: outDir("locked-in"),
    options: { userPassword: "pw" },
  });
  await assert.rejects(
    () => sec({ op: "hidden-scan", inputs: [{ path: locked.files[0].path, name: "x.pdf" }], outDir: outDir("locked-scan") }),
    (e) => e.code === "encrypted"
  );
});
