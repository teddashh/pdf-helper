"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
let work;
let RICH; // text, two images, two attachments, one comment
let BLANK; // pages with no text layer, like a stack of scans

const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const extract = (payload) => runWorker("pdf_extract.py", payload);

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-extract-"));
  RICH = { path: path.join(work, "content.pdf"), name: "content.pdf" };
  BLANK = { path: path.join(work, "blank.pdf"), name: "blank.pdf" };
  await probe({ op: "make_content", path: RICH.path });
  await probe({ op: "make_empty_text", path: BLANK.path });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

function section(report, title) {
  const found = (report.sections || []).find((s) => s.title.en === title);
  assert.ok(found, `expected a "${title}" section, got ${(report.sections || []).map((s) => s.title.en)}`);
  return found;
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

const read = (file) => fs.readFileSync(file.path, "utf8").replace(/^\uFEFF/, "");

// --- text -------------------------------------------------------------------

test("text extraction writes one file holding every page", async () => {
  const { files } = await extract({
    op: "text",
    inputs: [RICH],
    outDir: outDir("text-one"),
    options: { outputName: "notes.pdf" },
  });
  assert.strictEqual(files.length, 1);
  assert.strictEqual(files[0].name, "notes.txt");
  const text = read(files[0]);
  assert.match(text, /Hello world/);
  assert.match(text, /second page/);
  assert.match(text, /--- page 1 ---/, "page markers were requested by default");
});

test("text extraction can leave the page markers out", async () => {
  const { files } = await extract({
    op: "text",
    inputs: [RICH],
    outDir: outDir("text-plain"),
    options: { pageMarkers: false },
  });
  assert.doesNotMatch(read(files[0]), /--- page/);
});

test("text extraction can write one file per page", async () => {
  const { files } = await extract({
    op: "text",
    inputs: [RICH],
    outDir: outDir("text-split"),
    options: { perPage: true },
  });
  assert.strictEqual(files.length, 2);
  assert.match(read(files[0]), /Hello world/);
  assert.match(read(files[1]), /second page/);
});

test("text extraction honours a page range", async () => {
  const { files, report } = await extract({
    op: "text",
    inputs: [RICH],
    outDir: outDir("text-range"),
    options: { pages: "2" },
  });
  assert.strictEqual(pair(report, "Result", "Pages read"), "1");
  assert.doesNotMatch(read(files[0]), /Hello world/);
});

test("text extraction says so when a page has no text layer", async () => {
  const { report } = await extract({
    op: "text",
    inputs: [BLANK],
    outDir: outDir("text-blank"),
    options: {},
  });
  const note = section(report, "No text on some pages");
  assert.match(note.text.en, /OCR/, "the note should point at OCR");
  assert.match(note.text.zh, /文字辨識/);
});

// --- images -----------------------------------------------------------------

test("image extraction saves the real image and skips the tiny one", async () => {
  const { files, report } = await extract({
    op: "images",
    inputs: [RICH],
    outDir: outDir("img"),
    options: {},
  });
  assert.strictEqual(files.length, 1, "the 8x8 image is below the default floor");
  assert.strictEqual(pair(report, "Result", "Skipped as too small"), "1");
  assert.ok(fs.statSync(files[0].path).size > 0);
  const row = section(report, "Images").rows[0];
  assert.strictEqual(cell(row[1]), "1", "it came off page 1");
  assert.strictEqual(cell(row[2]), "64×48");
});

test("image extraction takes everything when the floor is zero", async () => {
  const { files } = await extract({
    op: "images",
    inputs: [RICH],
    outDir: outDir("img-all"),
    options: { minSide: 0 },
  });
  assert.strictEqual(files.length, 2);
});

test("image extraction fails loudly on a file with no images", async () => {
  await assert.rejects(
    () => extract({ op: "images", inputs: [BLANK], outDir: outDir("img-none"), options: {} }),
    /no embedded images/
  );
});

// --- attachments ------------------------------------------------------------

test("attachments are listed without writing anything", async () => {
  const result = await extract({
    op: "attachments",
    inputs: [RICH],
    outDir: outDir("att-list"),
    options: { mode: "list" },
  });
  assert.ok(!result.files, "listing should not produce files");
  const names = section(result.report, "Attachments").rows.map((r) => cell(r[0]));
  assert.deepStrictEqual(names.sort(), ["data.csv", "notes.txt"]);
});

test("attachments can be saved with their original contents", async () => {
  const { files } = await extract({
    op: "attachments",
    inputs: [RICH],
    outDir: outDir("att-save"),
    options: { mode: "save" },
  });
  assert.strictEqual(files.length, 2);
  const notes = files.find((f) => f.name === "notes.txt");
  assert.strictEqual(fs.readFileSync(notes.path, "utf8"), "attached notes");
});

test("numbered attachments save or strip only the chosen entry and preserve the source", async () => {
  const run = (mode, attachmentNumbers = "", item = RICH) => extract({
    op: "attachments", inputs: [item], outDir: outDir("att-choice"), options: { mode, attachmentNumbers },
  });
  const list = section((await run("list")).report, "Attachments");
  assert.deepStrictEqual(list.rows.map(row => row.slice(1)), [
    ["14", "reviewer notes", "1"], ["8", "raw numbers", "2"],
  ]);
  const saved = await run("save", "2,2");
  assert.deepStrictEqual(saved.files.map(f => f.name), ["data.csv"]);
  assert.strictEqual(fs.readFileSync(saved.files[0].path, "utf8"), "a,b\n1,2\n");
  const stripped = await run("strip", "1");
  assert.strictEqual(pair(stripped.report, "Result", "Attachments removed"), "1");
  const kept = await run("save", "", stripped.files[0]);
  assert.deepStrictEqual(kept.files.map(f => f.name), ["data.csv"]);
  assert.deepStrictEqual(fs.readFileSync(kept.files[0].path), fs.readFileSync(saved.files[0].path));
  assert.strictEqual((await run("save", "2-1")).files.length, 2);
  assert.strictEqual((await run("save", " ")).files.length, 2);
  assert.match(section(stripped.report, "Scope").text.zh, /註解/);
});

test("attachment selection rejects malformed, ambiguous or out-of-range numbers before writing", async () => {
  const target = outDir("att-invalid");
  for (const attachmentNumbers of ["3", "0", "1,,2", "-1", "1-", [], "1".repeat(5000)]) {
    await assert.rejects(extract({
      op: "attachments", inputs: [RICH], outDir: target, options: { mode: "strip", attachmentNumbers },
    }), /attachment/i);
  }
  await assert.rejects(extract({
    op: "attachments", inputs: [RICH, RICH], outDir: target, options: { mode: "save", attachmentNumbers: "1" },
  }), /single PDF/);
  assert.deepStrictEqual(fs.readdirSync(target), []);
});

test("portable attachment names keep distinct bytes, links and bookmarks across removal", async () => {
  const source = { path: path.join(work, "linked.pdf"), name: "linked.pdf" };
  await probe({ op: "nav_sample", path: source.path,
    attachments: ["..\\folder\\表格.csv", "/tmp/表格.csv", "details\u202etxt.exe"] });
  const run = (mode, item, attachmentNumbers = "") => extract({
    op: "attachments", inputs: [item], outDir: outDir("att-filenames"), options: { mode, attachmentNumbers },
  });
  const original = await probe({ op: "nav_dump", path: source.path });
  assert.deepStrictEqual(original.links, [[1, 3]]);
  const all = await run("save", source);
  assert.deepStrictEqual(all.files.map(f => f.name), ["表格.csv", "表格 (2).csv", "details_txt.exe"]);
  assert.deepStrictEqual(all.files.map(f => fs.readFileSync(f.path, "utf8")), ["body-0", "body-1", "body-2"]);
  const stripped = await run("strip", source, "3,1");
  assert.deepStrictEqual(await probe({ op: "nav_dump", path: stripped.files[0].path }), original);
  const survivor = await run("save", stripped.files[0]);
  assert.deepStrictEqual(survivor.files.map(f => f.name), ["表格.csv"]);
  assert.strictEqual(fs.readFileSync(survivor.files[0].path, "utf8"), "body-1");
});

test("removal refuses associated, shared and ambiguous attachments without exposing a partial copy", async () => {
  for (const kind of ["catalog", "page", "shared", "duplicate", "alias"]) {
    const item = { path: path.join(work, kind + ".pdf"), name: kind + ".pdf" };
    await probe({ op: "associated_attachment", path: item.path, kind });
    const source = fs.readFileSync(item.path);
    const target = outDir("att-unsafe");
    await assert.rejects(extract({
      op: "attachments", inputs: [item], outDir: target,
      options: { mode: "strip", attachmentNumbers: kind === "catalog" ? "" : "1" },
    }), /image-only copy/, kind);
    assert.deepStrictEqual(fs.readdirSync(target), [], kind);
    assert.deepStrictEqual(fs.readFileSync(item.path), source, kind);
    const saved = await extract({
      op: "attachments", inputs: [item], outDir: target, options: { mode: "save", attachmentNumbers: "1" },
    });
    assert.strictEqual(fs.readFileSync(saved.files[0].path, "utf8"), "private invoice bytes", kind);
  }
});

test("stripping attachments leaves a PDF with none", async () => {
  const { files, report } = await extract({
    op: "attachments",
    inputs: [RICH],
    outDir: outDir("att-strip"),
    options: { mode: "strip", outputName: "cleaned.docx" },
  });
  assert.strictEqual(pair(report, "Result", "Attachments removed"), "2");
  assert.strictEqual(files[0].name, "cleaned.pdf");
  const after = await probe({ op: "attachments", path: files[0].path });
  assert.strictEqual(after.count, 0);
});

test("a PDF with no attachments says so rather than failing", async () => {
  const result = await extract({
    op: "attachments",
    inputs: [BLANK],
    outDir: outDir("att-empty"),
    options: { mode: "save" },
  });
  assert.ok(!result.files);
  assert.match(section(result.report, "No attachments").text.zh, /沒有內嵌檔案/);
});

// --- annotations ------------------------------------------------------------

test("the annotation report carries the comment and the text it marks", async () => {
  const { report } = await extract({
    op: "annotations",
    inputs: [RICH],
    outDir: outDir("annots"),
    options: {},
  });
  assert.strictEqual(pair(report, "Result", "Comments found"), "1");
  const [page, kind, author, , comment, quoted] = section(report, "Comments").rows[0];
  assert.strictEqual(cell(page), "1");
  assert.strictEqual(cell(kind), "Highlight");
  assert.strictEqual(cell(author), "Reviewer A");
  assert.strictEqual(cell(comment), "please reword");
  assert.match(cell(quoted), /MARKED PHRASE/);
});

test("the annotation list can also come out as a CSV", async () => {
  const { files } = await extract({
    op: "annotations",
    inputs: [RICH],
    outDir: outDir("annots-csv"),
    options: { saveCsv: true },
  });
  const csv = read(files[0]);
  assert.match(csv, /^Page,Type,Author/m);
  assert.match(csv, /Reviewer A/);
});

test("a PDF with no comments says so", async () => {
  const { report } = await extract({
    op: "annotations",
    inputs: [BLANK],
    outDir: outDir("annots-none"),
    options: {},
  });
  assert.match(section(report, "No comments").text.en, /no annotations/);
});

// --- word count -------------------------------------------------------------

test("word count breaks a PDF down page by page", async () => {
  const { report } = await extract({
    op: "wordcount",
    inputs: [RICH],
    outDir: outDir("wc"),
    options: {},
  });
  // "Hello world" + "MARKED PHRASE here" on page 1, "second page" on page 2.
  assert.strictEqual(pair(report, "Total", "Words (Western)"), "7");
  assert.strictEqual(section(report, "Per page").rows.length, 2);
});

test("word count counts CJK characters apart from Western words", async () => {
  const file = { path: path.join(work, "bilingual.txt"), name: "bilingual.txt" };
  fs.writeFileSync(file.path, "測試文件 Demo Files 中文字測試");
  const { report } = await extract({
    op: "wordcount",
    inputs: [file],
    outDir: outDir("wc-cjk"),
    options: {},
  });
  // 9 Han characters, and the two Latin words are not also counted as one.
  assert.strictEqual(pair(report, "Total", "Chinese / Japanese / Korean characters"), "9");
  assert.strictEqual(pair(report, "Total", "Words (Western)"), "2");
});

test("word count adds up across several files", async () => {
  const { report, files } = await extract({
    op: "wordcount",
    inputs: [RICH, RICH],
    outDir: outDir("wc-many"),
    options: { saveCsv: true },
  });
  assert.strictEqual(pair(report, "Total", "Words (Western)"), "14");
  assert.strictEqual(section(report, "Per page").rows.length, 4);
  assert.match(read(files[0]), /^File,Page,Characters/m);
});

// --- a pile of files at once --------------------------------------------------

test("text comes out of several PDFs at once, one file each", async () => {
  const second = { path: path.join(work, "second.pdf"), name: "second.pdf" };
  await probe({ op: "make_content", path: second.path });
  const result = await extract({
    op: "text",
    inputs: [RICH, second],
    outDir: outDir("text-batch"),
    options: {},
  });
  assert.deepStrictEqual(
    result.files.map((f) => f.name),
    ["content.txt", "second.txt"]
  );
  assert.strictEqual(pair(result.report, "Result", "Files read"), "2");
});

test("a batch says which file a page with no text belongs to", async () => {
  const result = await extract({
    op: "text",
    inputs: [RICH, BLANK],
    outDir: outDir("text-batch-empty"),
    options: {},
  });
  assert.match(section(result.report, "No text on some pages").text.en, /blank p1/);
});

test("attachments from several PDFs are listed against the file they came from", async () => {
  const second = { path: path.join(work, "more.pdf"), name: "more.pdf" };
  await probe({ op: "make_content", path: second.path });
  const result = await extract({
    op: "attachments",
    inputs: [RICH, second],
    outDir: outDir("attach-batch"),
    options: { mode: "save" },
  });
  const table = section(result.report, "Attachments");
  assert.strictEqual(cell(table.columns[0]), "File");
  assert.deepStrictEqual([...new Set(table.rows.map((r) => r[0]))], ["content.pdf", "more.pdf"]);
  // Both PDFs carry a notes.txt, so the saved copies must not collide.
  assert.strictEqual(new Set(result.files.map((f) => f.name)).size, result.files.length);
});

test("same-named source PDFs keep every extracted result", async (t) => {
  const inputs = [RICH, { ...RICH }].map((item) => ({ ...item, name: "report.pdf" }));
  const cases = [
    ["text", {}, 2],
    ["images", {}, 2],
    ["attachments", { mode: "save" }, 4],
    ["attachments", { mode: "strip" }, 2],
  ];
  for (const [op, options, expected] of cases) {
    await t.test(`${op}-${options.mode || "default"}`, async () => {
      const { files } = await extract({ op, inputs, outDir: outDir(`same-${op}`), options });
      assert.strictEqual(files.length, expected);
      assert.strictEqual(new Set(files.map((file) => file.name.toLowerCase())).size, files.length);
      assert.ok(files.every((file) => fs.existsSync(file.path)));
    });
  }
});

test("same-named PDFs remain attributable in an attachment report", async () => {
  const inputs = [RICH, { ...RICH }].map((item) => ({ ...item, name: "report.pdf" }));
  const { report } = await extract({
    op: "attachments",
    inputs,
    outDir: outDir("same-attachment-list"),
    options: { mode: "list" },
  });
  assert.deepStrictEqual(
    [...new Set(section(report, "Attachments").rows.map((row) => cell(row[0])))],
    ["report.pdf", "report (2).pdf"]
  );
});
