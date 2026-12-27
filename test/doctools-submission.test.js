"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const submission = (payload) => runWorker("submission.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-submission-"));
});

test.after(() => fs.rmSync(work, { recursive: true, force: true }));

const cell = (v) => (v && typeof v === "object" ? v.en : v);
const zh = (v) => (v && typeof v === "object" ? v.zh : v);

function section(report, title) {
  const found = (report.sections || []).find((s) => cell(s.title) === title);
  assert.ok(found, `expected a "${title}" section`);
  return found;
}

function has(report, title) {
  return (report.sections || []).some((s) => cell(s.title) === title);
}

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

function checklist(result) {
  return section(result.report, "Checklist").rows.map((r) => r.map(cell));
}

function problems(result) {
  return section(result.report, "What to fix").rows.map((r) => r.map(cell));
}

/** Every problem raised against one file, joined so a test can match on it. */
function about(result, name) {
  return problems(result)
    .filter((r) => r[0] === name)
    .map((r) => `${r[1]}: ${r[2]}`)
    .join(" | ");
}

let seq = 0;
function named(ext) {
  const name = `file-${seq++}.${ext}`;
  return { path: path.join(work, name), name, kind: ext };
}

async function paper(pages, text) {
  const spec = named("pdf");
  await probe({ op: "make_paper", path: spec.path, pages, text });
  return spec;
}

function check(inputs, options = {}) {
  return submission({ op: "check", inputs, outDir: work, options });
}

test("passes a bundle with nothing wrong with it", async () => {
  const result = await check([await paper(["a4", "a4"]), await paper(["a4"])]);
  assert.strictEqual(pair(result.report, "Result", "Things to fix"), "0");
  assert.ok(has(result.report, "Nothing to fix"));
  assert.strictEqual(has(result.report, "What to fix"), false);
  assert.deepStrictEqual(checklist(result)[0].slice(1), ["OK", "OK", "no form", "OK"]);
});

test("names the four checks it runs", async () => {
  const result = await check([await paper(["a4"])]);
  assert.deepStrictEqual(section(result.report, "Checklist").columns.map(cell), [
    "File",
    "Page size",
    "Fonts",
    "Fields",
    "Leftover data",
  ]);
});

test("takes the paper of the first file as what the bundle should be", async () => {
  const a4 = await paper(["a4"]);
  const letter = await paper(["letter"]);
  const result = await check([a4, letter]);
  assert.match(pair(result.report, "Result", "Page size expected"), /^A4/);
  assert.match(about(result, letter.name), /Page size: the bundle is A4, but this file is Letter/);
});

test("names the odd paper rather than counting it when the whole file is odd", async () => {
  const result = await check([await paper(["a4"]), await paper(["letter", "letter"])]);
  assert.strictEqual(checklist(result)[1][1], "Letter");
});

test("passes a bundle that is all Letter when Letter is what was asked for", async () => {
  const result = await check([await paper(["letter", "letter"])], { pageSize: "letter" });
  assert.strictEqual(pair(result.report, "Result", "Things to fix"), "0");
  assert.strictEqual(pair(result.report, "Result", "Page size expected"), "Letter");
});

test("fails a bundle that is not the paper that was asked for", async () => {
  const a4 = await paper(["a4"]);
  const result = await check([a4], { pageSize: "letter" });
  assert.match(about(result, a4.name), /the bundle is Letter, but this file is A4/);
});

test("counts a page turned sideways as the same paper", async () => {
  const result = await check([await paper(["a4", "a4-landscape"])]);
  assert.strictEqual(pair(result.report, "Result", "Things to fix"), "0");
});

test("says which pages are the odd size, as a range", async () => {
  const mixed = await paper(["a4", "a3", "a3", "a3", "a4", "a3"]);
  const result = await check([mixed]);
  assert.match(about(result, mixed.name), /A3 on pages 2-4, 6/);
});

test("does not complain about the base fourteen fonts", async () => {
  const spec = named("pdf");
  await probe({ op: "make_font_pdf", path: spec.path });
  const result = await check([spec]);
  assert.strictEqual(checklist(result)[0][2], "OK");
});

test("passes a font that really is in the file", async () => {
  const spec = named("pdf");
  await probe({
    op: "make_font_pdf",
    path: spec.path,
    embed: "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
  });
  const result = await check([spec]);
  assert.strictEqual(checklist(result)[0][2], "OK");
});

test("names a font the file only refers to", async () => {
  const spec = named("pdf");
  await probe({ op: "make_font_pdf", path: spec.path, loose: true });
  const result = await check([spec]);
  assert.strictEqual(checklist(result)[0][2], "1 not embedded");
  assert.match(about(result, spec.name), /Fonts: Fangti \(page 1\).*layout moves/);
});

test("counts the form fields nobody filled in", async () => {
  const spec = named("pdf");
  await probe({ op: "make_form", path: spec.path });
  const result = await check([spec]);
  assert.strictEqual(checklist(result)[0][3], "3 blank");
  assert.match(about(result, spec.name), /Fields: left empty: name \(page 1\), company/);
});

test("does not count an unticked box as an unanswered field", async () => {
  const spec = named("pdf");
  await probe({ op: "make_form", path: spec.path });
  const result = await check([spec]);
  assert.doesNotMatch(about(result, spec.name), /agreed/);
});

test("passes a form once every field has been filled in", async () => {
  const blank = named("pdf");
  await probe({ op: "make_form", path: blank.path });
  const filled = await runWorker("pdf_form.py", {
    op: "fill",
    inputs: [{ path: blank.path, name: blank.name }],
    outDir: work,
    options: { values: ["name = Alex", "company = Example", "dept = Finance"] },
  });
  const result = await check([
    { path: filled.files[0].path, name: filled.files[0].name, kind: "pdf" },
  ]);
  assert.strictEqual(checklist(result)[0][3], "OK");
});

test("reports what a file was left carrying", async () => {
  const spec = named("pdf");
  await probe({ op: "make_rich", path: spec.path });
  const result = await check([spec]);
  const said = about(result, spec.name);
  assert.match(said, /document properties still set/);
  assert.match(said, /author=Alex Doe/);
  assert.match(said, /annotation/);
  assert.match(said, /invisible text/);
});

test("reports an embedded file by name", async () => {
  const spec = named("pdf");
  await probe({ op: "make_content", path: spec.path });
  assert.match(about(await check([spec]), spec.name), /embedded file\(s\): notes.txt, data.csv/);
});

test("says a PDF with no text at all is a scan to run through OCR", async () => {
  const spec = named("pdf");
  await probe({ op: "make_empty_text", path: spec.path });
  assert.match(about(await check([spec]), spec.name), /it is a scan.*OCR/);
});

test("finds tracked changes still in a Word file", async () => {
  const clean = named("docx");
  await probe({ op: "make_office", kind: "docx", path: clean.path, lines: ["draft"] });
  const spec = named("docx");
  await probe({ op: "taint_office", source: clean.path, path: spec.path, tracked: true });
  assert.match(about(await check([spec]), spec.name), /tracked changes are still in the text/);
});

test("finds comments still in a Word file", async () => {
  const clean = named("docx");
  await probe({ op: "make_office", kind: "docx", path: clean.path, lines: ["draft"] });
  const spec = named("docx");
  await probe({ op: "taint_office", source: clean.path, path: spec.path, comments: true });
  assert.match(about(await check([spec]), spec.name), /1 comment/);
});

test("finds a hidden sheet in a workbook", async () => {
  const spec = named("xlsx");
  await probe({ op: "make_office", kind: "xlsx", path: spec.path, lines: ["a"], hidden: "secret" });
  assert.match(about(await check([spec]), spec.name), /hidden sheet\(s\): secret/);
});

test("finds speaker notes left on a deck", async () => {
  const spec = named("pptx");
  await probe({ op: "make_notes_deck", path: spec.path, notes: ["internal only", ""] });
  assert.match(about(await check([spec]), spec.name), /speaker notes on 1 slide/);
});

test("names whoever the document properties say wrote it", async () => {
  const spec = named("docx");
  await probe({ op: "make_office", kind: "docx", path: spec.path, lines: ["draft"], author: "Alex Doe" });
  assert.match(about(await check([spec]), spec.name), /document properties name Alex Doe/);
});

test("reports the GPS an untouched photo carries", async () => {
  const spec = named("jpg");
  await probe({ op: "make_photo", path: spec.path, gps: true });
  assert.match(about(await check([spec]), spec.name), /GPS coordinates in the EXIF/);
});

test("gives an image's size where a PDF would give its paper", async () => {
  const spec = named("png");
  await probe({ op: "make_image", path: spec.path, width: 800, height: 600 });
  assert.strictEqual(checklist(await check([spec]))[0][1], "800×600px");
});

test("leaves the checks that do not apply blank rather than passed", async () => {
  const spec = named("docx");
  await probe({ op: "make_office", kind: "docx", path: spec.path, lines: ["draft"] });
  const row = checklist(await check([spec]))[0];
  assert.deepStrictEqual(row.slice(1, 4), ["—", "—", "—"]);
});

test("checks the rest of the bundle when one file cannot be opened", async () => {
  const broken = named("pdf");
  fs.writeFileSync(broken.path, "not a pdf at all");
  const result = await check([await paper(["a4"]), broken]);
  assert.strictEqual(pair(result.report, "Result", "Files checked"), "2");
  assert.match(about(result, broken.name), /Could not open/);
});

test("counts files with something to fix apart from things to fix", async () => {
  const rich = named("pdf");
  await probe({ op: "make_rich", path: rich.path });
  const result = await check([await paper(["a4"]), rich]);
  assert.strictEqual(pair(result.report, "Result", "Files with something to fix"), "1");
  assert.ok(Number(pair(result.report, "Result", "Things to fix")) >= 1);
});

// An old binary format has no structure to read, so it is converted first and
// the modern copy is checked. Anything less passes a DOC that was never opened,
// which is the outcome this whole tool exists to prevent.
test("converts a legacy format and checks it properly", async () => {
  const modern = named("docx");
  await probe({
    op: "make_office",
    kind: "docx",
    path: modern.path,
    lines: ["draft"],
    author: "Alex Doe",
  });
  const { path: converted } = await probe({
    op: "to_legacy",
    path: modern.path,
    to: "doc",
    outDir: work,
  });
  const result = await check([{ path: converted, name: "contract.doc", kind: "doc" }]);
  assert.match(about(result, "contract.doc"), /Alex Doe/, "the author survived the conversion");
  assert.strictEqual(has(result.report, "Not checked"), false);
});

test("says a legacy format was not checked rather than passing it", async () => {
  const spec = named("doc");
  fs.writeFileSync(spec.path, "legacy bytes");
  // The case worth testing cannot be reached on a machine that has Writer.
  process.env.DOCTOOLS_LO_MODULES = "impress";
  try {
    const result = await check([spec]);
    assert.match(about(result, spec.name), /has to be converted/);
    assert.ok(has(result.report, "Not checked"));
  } finally {
    delete process.env.DOCTOOLS_LO_MODULES;
  }
});

test("refuses an empty request", async () => {
  await assert.rejects(() => check([]), /no input files/);
});

test("writes every finding in Chinese as well", async () => {
  const rich = named("pdf");
  await probe({ op: "make_rich", path: rich.path });
  const result = await check([rich]);
  const rows = section(result.report, "What to fix").rows;
  for (const row of rows) {
    assert.notStrictEqual(zh(row[1]), undefined, "check name needs Chinese");
    assert.match(zh(row[2]), /[一-鿿]/, `no Chinese in: ${zh(row[2])}`);
  }
});

test("preflight checks the PDF text layer independently of metadata and reports only locations", async () => {
  const spec=named("pdf");
  await probe({op:"make_lines",font:"china-t",path:spec.path,
    pages:[["Invoice"],["證號A123456789先生"],["A123456789Z"],["0912345678"]]});
  const reviewed=await check([spec]);
  const details=about(reviewed,spec.name);
  assert.match(details,/National ID.*page[s]? 2/);
  assert.match(details,/Mobile number.*page[s]? 4/);
  assert.doesNotMatch(JSON.stringify(reviewed.report),/A123456789|0912345678/);
  assert.notEqual(checklist(reviewed)[0][4],"OK");
});

test("one searchable page does not excuse a scan without a text layer", async () => {
  const spec=named("pdf");
  await probe({op:"make_page_scan",path:spec.path,textPages:[["Existing text"]]});
  const result=await check([spec]);
  assert.match(about(result,spec.name),/OCR.*page[s]? 1/);
  assert.ok(!has(result.report,"Nothing to fix"));
  assert.notEqual(checklist(result)[0][4],"OK");
});

test("a clear report describes coverage without authorising release", async () => {
  const result=await check([await paper(["a4"])]);
  const note=section(result.report,"Nothing to fix");
  assert.doesNotMatch(cell(note.text),/ready to send/);
  assert.match(zh(note.text),/人工/);
});

test("preflight counts external links and nested launch actions without retaining destinations", async () => {
  const spec = named("pdf");
  await probe({ op: "make_action_edges", path: spec.path });
  const checked = await check([spec]);
  assert.match(about(checked, spec.name), /4 launch action/);
  assert.match(about(checked, spec.name), /external link/);
  assert.doesNotMatch(JSON.stringify(checked.report), /example\.com|\.exe|manual\.pdf/);
});
