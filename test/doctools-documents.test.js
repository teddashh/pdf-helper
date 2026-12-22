"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const documents = (payload) => runWorker("documents.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-documents-"));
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

let seq = 0;
function markdown(text, name = "notes.md") {
  const file = { path: path.join(work, `md-${seq++}-${name}`), name, kind: "md" };
  fs.writeFileSync(file.path, text, "utf8");
  return file;
}

async function render(files, options = {}) {
  const out = outDir("md");
  return documents({
    op: "from_markdown",
    outDir: out,
    inputs: Array.isArray(files) ? files : [files],
    options,
  });
}

async function fromPdf(file, options = {}) {
  return documents({ op: "from_pdf", outDir: outDir("doc"), inputs: [file], options });
}

const SAMPLE = `# 季度報告 Quarterly Report

第一段中文內容，
這裡有**粗體**、*斜體*和 [連結](https://example.com)。

## Revenue

Body text that was broken
across two source lines.

- 北區
- 南區
  - 高雄

1. First step
2. Second step

> a pull quote 引言

\`\`\`python
def total(rows):
    return sum(rows)
\`\`\`

| 區域 | 銷售 |
|---|---|
| 北區 | 120 |

---

Closing words.
`;

// --- Markdown to Word ---------------------------------------------------------

test("Markdown becomes a Word file with real Word styles", async () => {
  const { files } = await render(markdown(SAMPLE));
  assert.equal(files[0].name, "notes.docx");
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  const styled = paragraphs.filter((p) => p.text.trim()).map((p) => [p.style, p.text]);
  assert.deepEqual(styled[0], ["Heading 1", "季度報告 Quarterly Report"]);
  assert.ok(styled.some(([s, t]) => s === "Heading 2" && t === "Revenue"));
  assert.ok(styled.some(([s, t]) => s === "List Bullet" && t === "北區"));
  assert.ok(styled.some(([s, t]) => s === "List Bullet 2" && t === "高雄"));
  assert.ok(styled.some(([s, t]) => s === "List Number" && t === "First step"));
  assert.ok(styled.some(([s]) => s === "Quote"));
});

test("emphasis survives as formatting, not as asterisks", async () => {
  const { files } = await render(markdown(SAMPLE));
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  const runs = paragraphs.flatMap((p) => p.runs);
  assert.ok(runs.some((r) => r.text === "粗體" && r.bold), "expected a bold run");
  assert.ok(runs.some((r) => r.text === "斜體" && r.italic), "expected an italic run");
  assert.equal(
    paragraphs.some((p) => p.text.includes("**")),
    false,
    "the markup itself should not survive"
  );
});

test("a link becomes a Word hyperlink, not just blue text", async () => {
  const { files } = await render(markdown(SAMPLE));
  const { links, paragraphs } = await probe({ op: "docx", path: files[0].path });
  assert.deepEqual(links, ["https://example.com"]);
  assert.ok(
    paragraphs.some((p) => p.text.includes("連結")),
    "the link text should sit in the paragraph it came from"
  );
});

test("a fenced code block keeps its line breaks and a monospace face", async () => {
  const { files } = await render(markdown(SAMPLE));
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  const code = paragraphs.find((p) => p.text.includes("def total"));
  assert.ok(code, "expected the code block");
  assert.match(code.text, /def total\(rows\):\n\s+return sum\(rows\)/);
  assert.ok(code.runs.every((r) => r.font === "Consolas"));
});

test("a Markdown table becomes a Word table with a bold heading row", async () => {
  const { files, report } = await render(markdown(SAMPLE));
  const { tables } = await probe({ op: "docx", path: files[0].path });
  assert.equal(tables.length, 1);
  assert.equal(tables[0].style, "Table Grid");
  assert.deepEqual(tables[0].rows, [
    ["區域", "銷售"],
    ["北區", "120"],
  ]);
  assert.equal(pair(report, "Result", "Tables"), "1");
});

test("Word is told which font to use when the text turns out to be Chinese", async () => {
  const { files } = await render(markdown(SAMPLE));
  const { eastAsia } = await probe({ op: "docx", path: files[0].path });
  assert.equal(eastAsia, "Microsoft JhengHei");
});

test("a paragraph broken across source lines is set as one paragraph", async () => {
  const { files } = await render(markdown(SAMPLE));
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  assert.ok(
    paragraphs.some((p) => p.text === "Body text that was broken across two source lines."),
    "English lines rejoin with the space the break stood for"
  );
  assert.ok(
    paragraphs.some((p) => p.text.startsWith("第一段中文內容，這裡有")),
    "Chinese wraps without a space, so rejoining must not add one"
  );
});

// --- Markdown to PDF ----------------------------------------------------------

test("Markdown becomes a laid-out PDF", async () => {
  const { files, report } = await render(markdown(SAMPLE), { target: "pdf" });
  assert.equal(files[0].name, "notes.pdf");
  assert.equal(pair(report, "Result", "New format"), "PDF");
  assert.equal(pair(report, "Result", "Pages"), "1");
  const { pages } = await probe({ op: "dump", path: files[0].path });
  assert.match(pages[0].text, /季度報告 Quarterly Report/);
  assert.match(pages[0].text, /1\. First step/, "a numbered list is numbered");
  assert.match(pages[0].text, /北區/);
});

test("text longer than a page flows onto the next one", async () => {
  const long = Array.from({ length: 120 }, (_, i) => `Paragraph number ${i + 1}.`).join("\n\n");
  const { report } = await render(markdown(long, "long.md"), { target: "pdf" });
  assert.ok(Number(pair(report, "Result", "Pages")) > 1, "expected more than one page");
});

test("the paper size is honoured", async () => {
  const { files } = await render(markdown("# Title\n\nBody.\n"), {
    target: "pdf",
    pageSize: "letter",
  });
  const { sizes } = await probe({ op: "page_sizes", path: files[0].path });
  assert.deepEqual(sizes[0].map(Math.round), [612, 792]);
});

test("an unknown paper size is refused", async () => {
  await assert.rejects(
    render(markdown("# x\n"), { target: "pdf", pageSize: "b7" }),
    /not a paper size/
  );
});

test("an unknown target format is refused", async () => {
  await assert.rejects(render(markdown("# x\n"), { target: "wordperfect" }), /choose Word or PDF/);
});

// --- more than one file -------------------------------------------------------

test("several Markdown files convert to several documents", async () => {
  const { files, report } = await render([
    markdown("# One\n", "one.md"),
    markdown("# Two\n", "two.md"),
  ]);
  assert.deepEqual(files.map((f) => f.name), ["one.docx", "two.docx"]);
  assert.equal(pair(report, "Result", "Files converted"), "2");
});

test("same-named Markdown files remain separate downloads", async () => {
  const { files } = await render([
    markdown("# Alpha\n", "report.md"),
    markdown("# Beta\n", "report.md"),
  ]);
  assert.deepEqual(files.map((file) => file.name), ["report.docx", "report (2).docx"]);
  const contents = await Promise.all(
    files.map(async (file) => (await probe({ op: "docx", path: file.path })).paragraphs[0].text)
  );
  assert.deepEqual(contents, ["Alpha", "Beta"]);
});

test("the output can be given a name when there is one file to name", async () => {
  const { files } = await render(markdown(SAMPLE), { outputName: "board-pack.docx" });
  assert.equal(files[0].name, "board-pack.docx");
});

test("the chosen document format wins over a misleading output extension", async () => {
  const word = await render(markdown("# Word\n"), { target: "docx", outputName: "notes.pdf" });
  assert.equal(word.files[0].name, "notes.docx");
  const pdf = await render(markdown("# PDF\n"), { target: "pdf", outputName: "notes.docx" });
  assert.equal(pdf.files[0].name, "notes.pdf");
  assert.equal(fs.readFileSync(pdf.files[0].path).subarray(0, 4).toString(), "%PDF");
});

test("an empty file says so rather than producing an empty document", async () => {
  await assert.rejects(render(markdown("   \n\n")), /nothing in it to convert/);
});

test("a file saved as Big5 is read rather than refused", async () => {
  // Plenty of Taiwanese office files are still Big5, and Node has no encoder
  // for it, so the fixture is written on the Python side.
  const file = { path: path.join(work, "big5.md"), name: "big5.md", kind: "md" };
  await probe({ op: "write_text", path: file.path, text: "# 台北市政府\n", encoding: "big5" });
  const { files } = await render(file);
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  assert.equal(paragraphs[0].text, "台北市政府");
});

// --- PDF to Word --------------------------------------------------------------

async function report() {
  const file = { path: path.join(work, `rep-${seq++}.pdf`), name: "report.pdf", kind: "pdf" };
  await probe({
    op: "make_report",
    path: file.path,
    body: ["Body text runs at twelve point and wraps onto", "a second line of one paragraph."],
  });
  return file;
}

test("a PDF becomes a Word file with the headings it can see", async () => {
  const { files, report: found } = await fromPdf(await report());
  assert.equal(files[0].name, "report.docx");
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  const styled = paragraphs.filter((p) => p.text.trim()).map((p) => [p.style, p.text]);
  assert.deepEqual(styled[0], ["Heading 1", "Quarterly Report"]);
  assert.deepEqual(styled[1], ["Heading 2", "Revenue"]);
  assert.equal(pair(found, "Result", "Body text size"), "12 pt");
});

test("the headings it guessed at are listed so they can be checked", async () => {
  const { report: found } = await fromPdf(await report());
  assert.deepEqual(section(found, "The headings it found").rows, [
    ["1", "Quarterly Report"],
    ["2", "Revenue"],
  ]);
  assert.match(cell(section(found, "What to check").text), /records type, not structure/);
});

test("a ruled table comes back as an editable Word table", async () => {
  const { files, report: found } = await fromPdf(await report());
  const { tables } = await probe({ op: "docx", path: files[0].path });
  assert.equal(tables.length, 1);
  assert.deepEqual(tables[0].rows, [
    ["Region", "Sales"],
    ["North", "120"],
    ["South", "95"],
  ]);
  assert.equal(pair(found, "Result", "Tables found"), "1");
});

test("table detection can be turned off and the cells come through as prose", async () => {
  const { files, report: found } = await fromPdf(await report(), { tables: false });
  const { tables, paragraphs } = await probe({ op: "docx", path: files[0].path });
  assert.equal(tables.length, 0);
  assert.equal(pair(found, "Result", "Tables found"), "0");
  assert.ok(paragraphs.some((p) => p.text.includes("North")));
});

test("a wrapped paragraph is one paragraph, not a line per row", async () => {
  const { files } = await fromPdf(await report());
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  assert.ok(
    paragraphs.some(
      (p) => p.text === "Body text runs at twelve point and wraps onto a second line of one paragraph."
    )
  );
});

test("a PDF with no text in it says to run OCR rather than writing an empty file", async () => {
  const blank = { path: path.join(work, "blank.pdf"), name: "blank.pdf", kind: "pdf" };
  await probe({ op: "make_blank", path: blank.path, pages: 1 });
  await assert.rejects(fromPdf(blank), /no text in this PDF/);
});

test("only the pages asked for are converted", async () => {
  const many = { path: path.join(work, "many.pdf"), name: "many.pdf", kind: "pdf" };
  await probe({ op: "make", path: many.path, pages: 4, label: "page " });
  const { report: found } = await fromPdf(many, { pages: "2-3" });
  assert.equal(pair(found, "Result", "Pages read"), "2");
  const { files } = await fromPdf(many, { pages: "2-3" });
  const { paragraphs } = await probe({ op: "docx", path: files[0].path });
  const text = paragraphs.map((p) => p.text).join(" ");
  assert.match(text, /page 2/);
  assert.doesNotMatch(text, /page 1/);
});

test("the Word file can be given a name", async () => {
  const { files } = await fromPdf(await report(), { outputName: "editable.docx" });
  assert.equal(files[0].name, "editable.docx");
});

test("PDF-to-Word corrects a misleading output extension", async () => {
  const { files } = await fromPdf(await report(), { outputName: "editable.pdf" });
  assert.equal(files[0].name, "editable.docx");
});
