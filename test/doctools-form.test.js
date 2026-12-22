"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const form = (payload) => runWorker("pdf_form.py", payload);

let work;
let FORM;
let FLAT;

test.before(async () => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-form-"));
  FORM = { path: path.join(work, "claim.pdf"), name: "claim.pdf", kind: "pdf" };
  FLAT = { path: path.join(work, "plain.pdf"), name: "plain.pdf", kind: "pdf" };
  await probe({ op: "make_form", path: FORM.path });
  await probe({ op: "make", path: FLAT.path, pages: 1, label: "page " });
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

function field(report, name) {
  const row = section(report, "The fields").rows.find((r) => r[0] === name);
  assert.ok(row, `expected a field called "${name}"`);
  return cell(row[2]);
}

async function fill(options = {}, input = FORM) {
  const out = outDir("form");
  const result = await form({ op: "fill", outDir: out, inputs: [input], options });
  const read = await probe({ op: "form_fields", path: result.files[0].path });
  return { result, read };
}

test("a PDF with no form fields is refused with a reason", async () => {
  await assert.rejects(fill({}, FLAT), /no form fields/);
});

test("running with nothing to fill lists the fields and says what to do next", async () => {
  const { result } = await fill();
  assert.equal(pair(result.report, "Result", "Fields in the form"), "4");
  assert.equal(pair(result.report, "Result", "Fields filled in"), "0");
  const names = section(result.report, "The fields").rows.map((r) => r[0]);
  assert.deepEqual(names, ["name", "company", "agreed", "dept"]);
  assert.match(cell(section(result.report, "Next").text), /run it again/);
  // An untouched box reports the state name from the PDF, "Off", rather than
  // the boolean one this tool has set; the reader should not see either.
  assert.equal(field(result.report, "agreed"), "not ticked");
});

test("filling something in drops the what-to-do-next note", async () => {
  const { result } = await fill({ values: ["name = Alex"] });
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "Next"),
    false
  );
});

test("text fields take what they are given, Chinese included", async () => {
  const { result, read } = await fill({ values: ["name = 王小明", "company = 測試文件"] });
  assert.equal(pair(result.report, "Result", "Fields filled in"), "2");
  assert.equal(field(result.report, "name"), "王小明");
  assert.equal(read.fields.find((f) => f.name === "company").value, "測試文件");
});

test("a tick box takes yes or no, in either language", async () => {
  const ticked = await fill({ values: ["agreed = yes"] });
  assert.equal(field(ticked.result.report, "agreed"), "ticked");
  const chinese = await fill({ values: ["agreed = 是"] });
  assert.equal(field(chinese.result.report, "agreed"), "ticked");
  const off = await fill({ values: ["agreed = no"] });
  assert.equal(field(off.result.report, "agreed"), "not ticked");
});

test("a tick box refuses a value that is neither yes nor no", async () => {
  await assert.rejects(fill({ values: ["agreed = maybe"] }), /takes yes or no/);
});

test("a drop-down accepts one of its own options", async () => {
  const { result } = await fill({ values: ["dept = 會計部"] });
  assert.equal(field(result.report, "dept"), "會計部");
});

test("a drop-down refuses an option it does not have and says what it offers", async () => {
  await assert.rejects(fill({ values: ["dept = Marketing"] }), /it offers: Sales, Finance, 會計部/);
});

test("a field name that is not in the form is an error, not a quiet skip", async () => {
  await assert.rejects(fill({ values: ["nmae = Alex"] }), /no field called nmae/);
});

test("a line that is not 'field = value' is refused", async () => {
  await assert.rejects(fill({ values: ["just some text"] }), /is not a 'field = value' line/);
});

test("the full-width punctuation a Chinese keyboard produces is accepted", async () => {
  const { result } = await fill({ values: ["name＝王小明", "company：測試文件"] });
  assert.equal(field(result.report, "name"), "王小明");
  assert.equal(field(result.report, "company"), "測試文件");
});

test("locking the answers turns the fields into ordinary page content", async () => {
  const { result, read } = await fill({ values: ["name = 王小明", "agreed = yes"], flatten: true });
  assert.equal(pair(result.report, "Result", "Still a form"), "no");
  assert.equal(read.isForm, false);
  assert.equal(read.fields.length, 0);
  // The answer is still on the page, just no longer editable.
  assert.match(read.text, /王小明/);
});

test("without locking it stays a form that can be filled in again", async () => {
  const { result, read } = await fill({ values: ["name = Alex"] });
  assert.equal(pair(result.report, "Result", "Still a form"), "yes");
  assert.equal(read.isForm, true);
  assert.equal(read.fields.length, 4);
});

test("the output name says whether the answers were locked", async () => {
  const filled = await fill({ values: ["name = Alex"] });
  assert.equal(filled.result.files[0].name, "claim_filled.pdf");
  const locked = await fill({ values: ["name = Alex"], flatten: true });
  assert.equal(locked.result.files[0].name, "claim_flat.pdf");
  const named = await fill({ values: ["name = Alex"], outputName: "submission.docx" });
  assert.equal(named.result.files[0].name, "submission.pdf");
});
