"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const text = (payload) => runWorker("text_tools.py", payload);

let work;
let LIST;
let BIG5;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-text-"));
  LIST = { path: path.join(work, "names.txt"), name: "names.txt" };
  BIG5 = { path: path.join(work, "big5.txt"), name: "big5.txt" };
  fs.writeFileSync(LIST.path, "  陳大明  \nWang\n\n李四\nWang\n王小美\n", "utf8");
  // What a legacy Windows export in Taiwan actually looks like on disk.
  await probe({ op: "write_text", path: BIG5.path, text: "台北\n高雄\n", encoding: "big5" });
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

function outDir(name) {
  return fs.mkdtempSync(path.join(work, name + "-"));
}

const cell = (v) => (v && typeof v === "object" ? v.en : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

// The worker writes a BOM so Excel opens it as UTF-8; strip it when reading back.
const read = (file) => fs.readFileSync(file.path, "utf8").replace(/^\uFEFF/, "");

// --- list processing --------------------------------------------------------

test("blank lines go and the ends are trimmed by default", async () => {
  const { files, report } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list"),
    options: {},
  });
  assert.strictEqual(pair(report, "Result", "Lines read"), "6");
  assert.deepStrictEqual(read(files[0]).split("\n"), [
    "陳大明",
    "Wang",
    "李四",
    "Wang",
    "王小美",
  ]);
});

test("duplicates are removed and counted", async () => {
  const { files, report } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list-dedupe"),
    options: { dedupe: true },
  });
  assert.strictEqual(pair(report, "Result", "Duplicates removed"), "1");
  assert.strictEqual(read(files[0]).split("\n").filter((l) => l === "Wang").length, 1);
});

test("Chinese sorts by radical and strokes rather than at random", async () => {
  const { files } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list-sort"),
    options: { sort: "asc", dedupe: true, excludes: "Wang" },
  });
  // Radical order: 李 (木, 75) then 王 (玉, 96) then 陳 (阜, 170).
  assert.deepStrictEqual(read(files[0]).split("\n"), ["李四", "王小美", "陳大明"]);
});

test("a numeric sort reads the number out of the line", async () => {
  const file = { path: path.join(work, "qty.txt"), name: "qty.txt" };
  fs.writeFileSync(file.path, "item 10\nitem 9\nitem 100\nitem 2\n");
  const { files } = await text({
    op: "list",
    inputs: [file],
    outDir: outDir("list-num"),
    options: { sort: "numeric" },
  });
  assert.deepStrictEqual(read(files[0]).split("\n"), ["item 2", "item 9", "item 10", "item 100"]);
});

test("filters keep and drop by substring", async () => {
  const { files, report } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list-filter"),
    options: { excludes: "Wang" },
  });
  assert.strictEqual(pair(report, "Result", "Filtered out"), "2");
  assert.ok(!read(files[0]).includes("Wang"));
});

test("lines can be numbered, wrapped and reshaped in one pass", async () => {
  const { files } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list-shape"),
    options: { dedupe: true, excludes: "Wang", prefix: "<", suffix: ">", number: true, format: "json" },
  });
  assert.deepStrictEqual(JSON.parse(read(files[0])), [
    "1. <陳大明>",
    "2. <李四>",
    "3. <王小美>",
  ]);
});

test("a list output name follows the selected format", async () => {
  const { files } = await text({
    op: "list",
    inputs: [LIST],
    outDir: outDir("list-name"),
    options: { format: "json", outputName: "people.txt" },
  });
  assert.strictEqual(files[0].name, "people.json");
});

test("a Big5 export is read without turning into mojibake", async () => {
  const { files } = await text({
    op: "list",
    inputs: [BIG5],
    outDir: outDir("list-big5"),
    options: {},
  });
  assert.deepStrictEqual(read(files[0]).split("\n"), ["台北", "高雄"]);
});

test("a PDF can be used as the list source", async () => {
  const pdf = { path: path.join(work, "src.pdf"), name: "src.pdf" };
  await probe({ op: "make", path: pdf.path, pages: 3, label: "Row " });
  const { files } = await text({
    op: "list",
    inputs: [pdf],
    outDir: outDir("list-pdf"),
    options: { sort: "asc" },
  });
  assert.deepStrictEqual(read(files[0]).split("\n"), ["Row 1", "Row 2", "Row 3"]);
});

test("the output carries a BOM so Excel reads it as UTF-8", async () => {
  const { files } = await text({ op: "list", inputs: [LIST], outDir: outDir("list-bom"), options: {} });
  assert.strictEqual(fs.readFileSync(files[0].path)[0], 0xef, "starts with a UTF-8 BOM");
});

test("an unknown sort order is refused", async () => {
  await assert.rejects(
    () => text({ op: "list", inputs: [LIST], outDir: outDir("list-bad"), options: { sort: "vibes" } }),
    /unknown sort order/
  );
});

// --- comparison -------------------------------------------------------------

test("added, removed and changed lines are counted separately", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff"),
    options: {
      left: ["alpha", "beta", "gamma", "delta"],
      right: ["alpha", "BETA", "gamma", "delta", "epsilon"],
    },
  });
  assert.strictEqual(pair(report, "Result", "Lines changed"), "1");
  assert.strictEqual(pair(report, "Result", "Lines added"), "1");
  assert.strictEqual(pair(report, "Result", "Lines unchanged"), "3");
});

// A side of a change comes back as pieces, each marked or not; this is the
// whole line again, and the part of it that actually moved.
const whole = (pieces) => pieces.map((p) => p.text).join("");
const marked = (pieces) => pieces.filter((p) => p.mark).map((p) => p.text).join("");

test("the change table shows both sides with their line numbers", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-table"),
    options: { left: ["合約金額 100 萬"], right: ["合約金額 120 萬"] },
  });
  const rows = section(report, "What changed").rows;
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(cell(rows[0][0]), "Changed");
  assert.strictEqual(rows[0][1], "1");
  assert.strictEqual(whole(rows[0][2]), "合約金額 100 萬");
  assert.strictEqual(whole(rows[0][4]), "合約金額 120 萬");
});

test("only the characters that changed are marked, not the whole line", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-chars"),
    options: { left: ["合約金額 100 萬"], right: ["合約金額 120 萬"] },
  });
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(marked(row[2]), "0");
  assert.strictEqual(marked(row[4]), "2");
  assert.deepEqual(
    row[2].filter((p) => !p.mark).map((p) => p.text),
    ["合約金額 1", "0 萬"],
    "everything either side of the change is left unmarked"
  );
});

test("a line that was only added is marked whole, having nothing to compare to", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-added"),
    options: { left: ["one"], right: ["one", "two"] },
  });
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(cell(row[0]), "Added");
  assert.deepEqual(row[2], []);
  assert.strictEqual(marked(row[4]), "two");
});

test("identical text says so rather than showing an empty table", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-same"),
    options: { left: ["same"], right: ["same"] },
  });
  const found = section(report, "What changed");
  assert.strictEqual(found.type, "note");
  assert.match(cell(found.text), /identical/);
});

test("spacing is ignored by default but case is not", async () => {
  const spaced = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-space"),
    options: { left: ["hello   world"], right: ["hello world"] },
  });
  assert.strictEqual(pair(spaced.report, "Result", "Lines unchanged"), "1");
  const cased = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-case"),
    options: { left: ["Hello"], right: ["hello"] },
  });
  assert.strictEqual(pair(cased.report, "Result", "Lines changed"), "1");
});

test("case can be ignored too", async () => {
  const { report } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-nocase"),
    options: { left: ["Hello"], right: ["hello"], ignoreCase: true },
  });
  assert.strictEqual(pair(report, "Result", "Lines unchanged"), "1");
});

test("a unified diff is written out for keeping", async () => {
  const { files } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-file"),
    options: { left: ["one", "two"], right: ["one", "three"] },
  });
  const body = read(files[0]);
  assert.match(body, /^--- before$/m);
  assert.match(body, /^-two$/m);
  assert.match(body, /^\+three$/m);
});

test("a diff output cannot be given a misleading suffix", async () => {
  const { files } = await text({
    op: "diff",
    inputs: [],
    outDir: outDir("diff-name"),
    options: { left: ["one"], right: ["two"], outputName: "comparison.pdf" },
  });
  assert.strictEqual(files[0].name, "comparison.diff");
});

test("comparing nothing at all is refused", async () => {
  await assert.rejects(
    () => text({ op: "diff", inputs: [], outDir: outDir("diff-empty"), options: {} }),
    /paste the two versions/
  );
});

// --- comparing two documents --------------------------------------------------

let docSeq = 0;
async function office(kind, lines) {
  const file = {
    path: path.join(work, `cmp-${docSeq++}.${kind}`),
    name: `version.${kind}`,
    kind,
  };
  await probe({ op: "make_office", path: file.path, kind, lines });
  return file;
}

async function plain(name, body) {
  const file = { path: path.join(work, `cmp-${docSeq++}-${name}`), name, kind: "txt" };
  fs.writeFileSync(file.path, body, "utf8");
  return file;
}

async function compare(before, after, options = {}) {
  return text({
    op: "documents",
    inputs: [before, after],
    outDir: outDir("doccmp"),
    options,
  });
}

const CLAUSE = ["第一條 合約金額 100 萬", "第二條 履約期限 30 日", "第三條 保固一年"];

test("two Word files are compared down to the character", async () => {
  const { report } = await compare(
    await office("docx", CLAUSE),
    await office("docx", ["第一條 合約金額 120 萬", ...CLAUSE.slice(1)])
  );
  assert.strictEqual(pair(report, "Result", "Passages changed"), "1");
  assert.strictEqual(pair(report, "Result", "Passages unchanged"), "2");
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(marked(row[2]), "0");
  assert.strictEqual(marked(row[4]), "2");
});

test("a change is reported where a reader would look for it, not by line number", async () => {
  const { report } = await compare(
    await office("pptx", ["Agenda", "營收檢討", "Next steps"]),
    await office("pptx", ["Agenda", "營收與成本檢討", "Next steps"])
  );
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(cell(row[1]), "slide 2");
  assert.strictEqual(cell(row[3]), "slide 2");
});

test("a spreadsheet change is reported by its cell", async () => {
  const { report } = await compare(
    await office("xlsx", ["北區", "120"]),
    await office("xlsx", ["北區", "150"])
  );
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(cell(row[1]), "Sheet!A2");
  assert.strictEqual(whole(row[4]), "150");
});

test("a PDF is compared by page", async () => {
  const before = { path: path.join(work, "v1.pdf"), name: "v1.pdf", kind: "pdf" };
  const after = { path: path.join(work, "v2.pdf"), name: "v2.pdf", kind: "pdf" };
  await probe({ op: "make_lines", path: before.path, pages: [["clause one"], ["clause two"]] });
  await probe({ op: "make_lines", path: after.path, pages: [["clause one"], ["clause three"]] });
  const { report } = await compare(before, after);
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(cell(row[1]), "page 2");
});

test("an OpenDocument file is read without needing LibreOffice", async () => {
  const { report } = await compare(
    await office("odt", ["第一段", "第二段"]),
    await office("odt", ["第一段", "第二段改過"])
  );
  assert.strictEqual(pair(report, "Result", "Passages changed"), "1");
  const [row] = section(report, "What changed").rows;
  assert.strictEqual(cell(row[1]), "paragraph 2");
});

test("two different formats can be compared against each other", async () => {
  const { report } = await compare(
    await office("docx", ["合約金額 100 萬"]),
    await plain("v2.txt", "合約金額 120 萬\n")
  );
  assert.strictEqual(pair(report, "Result", "Passages changed"), "1");
  assert.strictEqual(marked(section(report, "What changed").rows[0][4]), "2");
});

test("the report names the two documents so the direction is not in doubt", async () => {
  const { report } = await compare(
    await office("docx", ["a"]),
    await office("docx", ["b"])
  );
  assert.strictEqual(pair(report, "The two documents", "Before"), "version.docx");
  assert.strictEqual(pair(report, "The two documents", "After"), "version.docx");
});

test("identical documents say so", async () => {
  const { report } = await compare(await office("docx", CLAUSE), await office("docx", CLAUSE));
  const found = section(report, "What changed");
  assert.strictEqual(found.type, "note");
  assert.match(cell(found.text), /identical/);
});

test("a unified diff of the two documents is written out", async () => {
  const { files } = await compare(
    await office("docx", ["one", "two"]),
    await office("docx", ["one", "three"])
  );
  const body = read(files[0]);
  assert.match(body, /^-two$/m);
  assert.match(body, /^\+three$/m);
});

test("comparing one document against nothing is refused", async () => {
  const only = await office("docx", ["x"]);
  await assert.rejects(
    () => text({ op: "documents", inputs: [only], outDir: outDir("one"), options: {} }),
    /exactly two documents/
  );
});

test("a format that cannot be read is named rather than silently skipped", async () => {
  const odd = { path: path.join(work, "thing.xyz"), name: "thing.xyz", kind: "xyz" };
  fs.writeFileSync(odd.path, "hello");
  await assert.rejects(
    compare(odd, await office("docx", ["x"])),
    /not a kind of document this can read/
  );
});

test("two documents with no text in them say to run OCR", async () => {
  const blank1 = { path: path.join(work, "b1.pdf"), name: "b1.pdf", kind: "pdf" };
  const blank2 = { path: path.join(work, "b2.pdf"), name: "b2.pdf", kind: "pdf" };
  await probe({ op: "make_blank", path: blank1.path, pages: 1 });
  await probe({ op: "make_blank", path: blank2.path, pages: 1 });
  await assert.rejects(compare(blank1, blank2), /run them through OCR/);
});
