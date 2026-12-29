"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const deident = (payload) => runWorker("deident.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-deident-"));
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

function counted(report, kind) {
  const found = section(report, "What was found");
  if (found.type === "note") return 0;
  const row = found.rows.find((r) => cell(r[0]) === kind);
  return row ? Number(cell(row[1])) : 0;
}

// The worker writes a BOM so Excel opens it as UTF-8; strip it when reading back.
const read = (file) => fs.readFileSync(file.path, "utf8").replace(/^\uFEFF/, "");

let seq = 0;
function textFile(body, name) {
  const file = { path: path.join(work, `in-${seq++}-${name || "notes.txt"}`), name: name || "notes.txt" };
  fs.writeFileSync(file.path, body, "utf8");
  return file;
}

async function maskText(body, options = {}) {
  const out = outDir("text");
  const result = await deident({
    op: "text",
    outDir: out,
    inputs: [textFile(body)],
    options,
  });
  return { text: read(result.files[0]), report: result.report, files: result.files };
}

// --- what counts as personal data -------------------------------------------

test("a national ID is masked but a lookalike that fails its check digit is not", async () => {
  const { text } = await maskText("real A123456789 fake A123456780");
  assert.match(text, /real A\*+789/);
  assert.match(text, /fake A123456780/);
});

test("a resident certificate number is recognised too", async () => {
  const { text, report } = await maskText("居留證 AB00000001");
  assert.equal(counted(report, "National ID"), 1);
  assert.ok(!text.includes("AB00000001"));
});

test("valid company numbers are masked and a plain eight-digit number is left alone", async () => {
  const { text, report } = await maskText(
    "90000001 90000006 90000012 90000017 order 12345678 date 20260818"
  );
  assert.equal(counted(report, "Company number"), 4);
  assert.match(text, /order 12345678 date 20260818/);
});

test("the seven-in-the-seventh-place company number exception is honoured", async () => {
  // 10000073 fails the plain mod-5 test and only passes under the exception.
  const { report } = await maskText("統編 10000073");
  assert.equal(counted(report, "Company number"), 1);
});

test("a card number is masked only when it passes Luhn", async () => {
  const { text } = await maskText("good 4111111111111111 bad 4111111111111112");
  assert.match(text, /good 411\*+111\b/);
  assert.match(text, /bad 4111111111111112/);
});

test("a card number is not also read as a company number", async () => {
  const { report } = await maskText("card 4111111111111111");
  assert.equal(counted(report, "Payment card"), 1);
  assert.equal(counted(report, "Company number"), 0);
});

// --- how a hit is replaced ---------------------------------------------------

test("masking an email keeps the domain and hides the mailbox", async () => {
  const { text } = await maskText("mary.chen@example.com");
  assert.match(text, /^m\*+@example\.com$/);
  assert.ok(!text.includes("mary.chen"));
});

test("masking an address keeps the city and drops the house number", async () => {
  const { text } = await maskText("台北市信義區市府路45號3樓", { detect: ["address"] });
  assert.match(text, /^台北市\*+$/);
});

test("the label style names the kind of data in Chinese", async () => {
  const { text } = await maskText("ID: A123456789");
  const labelled = await maskText("ID: A123456789", { style: "label" });
  assert.equal(labelled.text, "ID: [身分證字號]");
  assert.notEqual(labelled.text, text);
});

test("the remove style deletes the value outright", async () => {
  const { text } = await maskText("ID: A123456789 end", { style: "remove" });
  assert.equal(text, "ID:  end");
});

test("an unknown replacement style is refused", async () => {
  await assert.rejects(maskText("A123456789", { style: "shred" }), /replacement style/);
});

// --- choosing what to look for ----------------------------------------------

test("only the chosen kinds are looked for", async () => {
  const body = "A123456789 0912345678 mary@example.com";
  const { text } = await maskText(body, { detect: ["email"] });
  assert.match(text, /^A123456789 0912345678 m\*+@example\.com$/);
});

test("addresses and plates are off unless asked for", async () => {
  const { report } = await maskText("台北市信義區市府路45號 車牌 ABC-1234");
  assert.equal(counted(report, "Address"), 0);
  assert.equal(counted(report, "Vehicle plate"), 0);
});

test("choosing nothing to look for is refused rather than quietly copying the file", async () => {
  await assert.rejects(maskText("A123456789", { detect: [] }), /at least one kind/);
});

test("an unknown kind of personal data is refused", async () => {
  await assert.rejects(maskText("A123456789", { detect: ["bloodtype"] }), /unknown kind/);
});

// --- the report --------------------------------------------------------------

test("the report counts each kind that was found", async () => {
  const { report } = await maskText("A123456789 F131104093 0912345678 mary@example.com");
  assert.equal(pair(report, "Result", "Items masked"), "4");
  assert.equal(counted(report, "National ID"), 2);
  assert.equal(counted(report, "Mobile number"), 1);
  assert.equal(counted(report, "Email address"), 1);
});

test("finding nothing says so rather than showing an empty table", async () => {
  const { report } = await maskText("nothing personal in here at all");
  const found = section(report, "What was found");
  assert.equal(found.type, "note");
  assert.match(cell(found.text), /No personal data/);
});

// --- reading files -----------------------------------------------------------

test("a legacy Big5 file is read and written back as UTF-8", async () => {
  const file = { path: path.join(work, "big5.txt"), name: "big5.txt" };
  await probe({ op: "write_text", path: file.path, text: "台北 A123456789\n", encoding: "big5" });
  const out = outDir("big5");
  const result = await deident({ op: "text", outDir: out, inputs: [file], options: {} });
  const text = read(result.files[0]);
  assert.match(text, /^台北 A\*+789$/m);
});

test("several files are scrubbed into one output", async () => {
  const out = outDir("many");
  const result = await deident({
    op: "text",
    outDir: out,
    inputs: [textFile("A123456789", "a.txt"), textFile("F131104093", "b.txt")],
    options: {},
  });
  assert.equal(pair(result.report, "Result", "Items masked"), "2");
  assert.equal(result.files[0].name, "a_masked.txt");
});

// --- PDFs --------------------------------------------------------------------

const LINES = [
  "Contract party details",
  "ID: A123456789",
  "VAT: 90000001",
  "Mobile: 0912345678",
  "Order no: 12345678901",
];

async function makePdf(pages, name) {
  const file = { path: path.join(work, `${name}.pdf`), name: `${name}.pdf`, kind: "pdf" };
  await probe({ op: "make_lines", path: file.path, pages });
  return file;
}

async function maskPdf(file, options = {}) {
  const out = outDir("pdf");
  const result = await deident({ op: "document", outDir: out, inputs: [file], options });
  return { result, out: { path: result.files[0].path } };
}

test("the personal data is taken out of the text layer, not covered over", async () => {
  const file = await makePdf([LINES], "contract");
  const { out } = await maskPdf(file);
  const { pages } = await probe({ op: "dump", path: out.path });
  assert.ok(!pages[0].text.includes("A123456789"), "the ID is still selectable in the output");
  assert.ok(!pages[0].text.includes("90000001"), "the company number is still selectable");
  assert.ok(!pages[0].text.includes("0912345678"), "the mobile number is still selectable");
  // The masked form did get written, so the page still reads as a document.
  assert.match(pages[0].text, /A\*+789/);
  assert.match(pages[0].text, /Order no: 12345678901/);
});

test("the replacement sits on the line the original sat on", async () => {
  const file = await makePdf([LINES], "baseline");
  const { out } = await maskPdf(file, { style: "label" });
  const { pages } = await probe({ op: "spans", path: out.path });
  const runs = pages[0];
  const untouched = runs.find((r) => r.text.includes("Contract party"));
  const label = runs.find((r) => r.text.includes("身分證字號"));
  assert.ok(label, "the label was not drawn");
  // The fixture lays the lines out 26pt apart, so the ID line's baseline is one
  // step below the heading's; anything else means the label is floating.
  assert.ok(
    Math.abs(label.baseline - (untouched.baseline + 26)) < 0.5,
    `label baseline ${label.baseline} is off the line at ${untouched.baseline + 26}`
  );
});

test("labels of different lengths are all set at the document's own size", async () => {
  const file = await makePdf([LINES], "sizes");
  const { out } = await maskPdf(file, { style: "label" });
  const { pages } = await probe({ op: "spans", path: out.path });
  const sizes = pages[0].filter((r) => /[一-鿿]/.test(r.text)).map((r) => r.size);
  assert.equal(sizes.length, 3);
  // They replace values of three different widths, so squeezing each into the
  // hole it filled would leave three different sizes.
  assert.ok(
    Math.max(...sizes) - Math.min(...sizes) < 0.6,
    `labels came out at mixed sizes: ${sizes.join(", ")}`
  );
});

test("a label too long for the space left is squeezed rather than run into the next word", async () => {
  const file = await makePdf([["A123456789 tail"]], "tight");
  const { out } = await maskPdf(file, { style: "label" });
  const { pages } = await probe({ op: "spans", path: out.path });
  const label = pages[0].find((r) => r.text.includes("身分證字號"));
  const tail = pages[0].find((r) => r.text.includes("tail"));
  assert.ok(label.size < tail.size, "the label was not squeezed to fit");
  assert.ok(label.x < tail.x, "the label overran the word after it");
});

for (const rotation of [90, 270]) {
  test(`a label at the visible edge stays on a page rotated ${rotation}°`, async () => {
    const file = { path: path.join(work, `edge-r${rotation}.pdf`), name: `edge-r${rotation}.pdf`, kind: "pdf" };
    await probe({
      op: "make_lines",
      path: file.path,
      pages: [["ID: A123456789"]],
      x: 490,
      rotation,
    });
    const { out } = await maskPdf(file, { style: "label" });
    const { pages } = await probe({ op: "spans", path: out.path });
    const label = pages[0].find((run) => run.text.includes("身分證字號"));
    assert.ok(label, "the replacement label was not drawn");
    assert.ok(label.bbox[2] <= 595.1, `the replacement ran past the page edge: ${label.bbox}`);
    const [x0, y0, x1, y1] = label.visualBBox;
    assert.ok(
      x0 >= -0.1 && y0 >= -0.1 && x1 <= 842.1 && y1 <= 595.1,
      `the visible replacement was clipped: ${label.visualBBox}`
    );
  });
}

test("black bars fill the hole where the text was", async () => {
  const file = await makePdf([["A123456789"]], "bars");
  // Take the sample from where the source actually put the text rather than
  // from a guessed spot on the page.
  const [[box]] = (await probe({ op: "text_boxes", path: file.path })).pages;
  const [[width, height]] = (await probe({ op: "page_sizes", path: file.path })).sizes;
  const middle = { x: (box[0] + box[2]) / 2 / width, y: (box[1] + box[3]) / 2 / height };

  const plain = await maskPdf(file, { style: "remove" });
  const white = await probe({ op: "pixel", path: plain.out.path, ...middle, dpi: 150 });
  assert.ok(white.colour.every((c) => c > 200), `expected the text gone, got ${white.colour.join(",")}`);

  const barred = await maskPdf(file, { style: "remove", blackBars: true });
  const black = await probe({ op: "pixel", path: barred.out.path, ...middle, dpi: 150 });
  assert.ok(black.colour.every((c) => c < 40), `expected a black bar, got ${black.colour.join(",")}`);
});

test("only the chosen pages are worked on", async () => {
  const file = await makePdf([LINES, LINES], "twopage");
  const { result, out } = await maskPdf(file, { pages: "2" });
  const { pages } = await probe({ op: "dump", path: out.path });
  assert.ok(pages[0].text.includes("A123456789"), "page 1 should have been left alone");
  assert.ok(!pages[1].text.includes("A123456789"), "page 2 should have been scrubbed");
  assert.equal(pair(result.report, "Result", "Items redacted"), "3");
});

test("the report says how many places on the page were redacted", async () => {
  const file = await makePdf([["A123456789 and again A123456789"]], "repeat");
  const { result } = await maskPdf(file);
  assert.equal(pair(result.report, "Result", "Items redacted"), "1");
  assert.equal(pair(result.report, "Result", "Places on the page"), "2");
});

test("the output is named after the input and its suffix always matches its bytes", async () => {
  const file = await makePdf([LINES], "quarterly");
  const { result } = await maskPdf(file);
  assert.equal(result.files[0].name, "quarterly_masked.pdf");
  const named = await maskPdf(file, { outputName: "clean.txt" });
  assert.equal(named.result.files[0].name, "clean.pdf");
  const namedText = await maskText("ID: A123456789", { outputName: "clean.pdf" });
  assert.equal(namedText.files[0].name, "clean.txt");
});

// --- one tool, whichever sort of file was dropped in --------------------------

test("a PDF is redacted and a text file masked, without being asked which", async () => {
  const pdf = await makePdf([LINES], "either-pdf");
  const fromPdf = await deident({ op: "run", outDir: outDir("run-pdf"), inputs: [pdf], options: {} });
  assert.equal(pair(fromPdf.report, "Result", "Items redacted"), "3");

  const text = { ...textFile("ID: A123456789"), kind: "txt" };
  const fromText = await deident({ op: "run", outDir: outDir("run-txt"), inputs: [text], options: {} });
  assert.equal(pair(fromText.report, "Result", "Items masked"), "1");
});

test("a mixed batch creates separate masked outputs", async () => {
  const pdf = await makePdf([LINES], "mixed-pdf");
  const text = { ...textFile("ID: A123456789"), kind: "txt" };
  const result = await deident({ op: "run", outDir: outDir("run-mixed"), inputs: [pdf, text], options: {} });
  assert.deepEqual(result.report.sections[0].rows.map(row=>row[3]),["mixed-pdf_masked.pdf","notes_masked.txt"]);
});

test("several PDFs are redacted in one go, counted together", async () => {
  const first = await makePdf([LINES], "batch-one");
  const second = await makePdf([["ID: A123456789"]], "batch-two");
  const result = await deident({
    op: "run",
    outDir: outDir("run-batch"),
    inputs: [first, second],
    options: {},
  });
  assert.deepEqual(result.files.map(f=>f.name), ["masked.zip"]);
  assert.equal(pair(result.report, "Result", "Files redacted"), "2");
  assert.equal(pair(result.report, "Result", "Items redacted"), "4");
  assert.deepStrictEqual(
    result.report.sections[0].rows.map(row => row[3]),
    ["batch-one_masked.pdf", "batch-two_masked.pdf"]
  );
});

test("same-named PDFs keep both redacted outputs", async () => {
  const first = { ...(await makePdf([LINES], "same-a")), name: "same.pdf" };
  const second = { ...(await makePdf([["ID: A123456789"]], "same-b")), name: "same.pdf" };
  const result = await deident({
    op: "run",
    outDir: outDir("run-same-name"),
    inputs: [first, second],
    options: {},
  });
  assert.deepStrictEqual(
    result.report.sections[0].rows.map(row => row[3]),
    ["same_masked.pdf", "same_masked (2).pdf"],
  );
});

test("Chinese labels and soft wraps do not hide a national ID or eat a longer SKU", async () => {
  const original = "證號A123456789先生 證號Ａ１２３４５６７８９ AB00000001先生\nA12345\n6789\nA123456789Z XM-A123456780";
  const {text, report} = await maskText(original, { style:"remove", detect:["id"] });
  assert.equal(counted(report,"National ID"),4);
  assert.match(text,/證號先生/);
  assert.match(text,/A123456789Z XM-A123456780/);
});

test("PDF preview exposes per-hit references without source values and writes no output", async () => {
  const file = {path:path.join(work,"zh.pdf"), name:"zh.pdf",kind:"pdf"};
  await probe({op:"make_lines",path:file.path,font:"china-t",
    pages:[["證號A123456789先生","證號：A123456789","A123456789Z"],["A12345","6789"],[]]});
  const options = {detect:["id"],style:"remove"};
  const previewDir = outDir("preview");
  const preview = await deident({op:"run",inputs:[file],options:{...options,preview:true},outDir:previewDir});
  assert.deepEqual(preview.files,[]);
  assert.deepEqual(fs.readdirSync(previewDir),[]);
  assert.doesNotMatch(JSON.stringify(preview.report),/123456789/);
  const locations = section(preview.report,"PDF locations").rows;
  assert.equal(locations.length,3);
  const code=locations[1][0];
  const {result,out}=await maskPdf(file,{...options,preserve:[code]});
  const {pages}=await probe({op:"dump",path:out.path});
  assert.match(pages[0].text,/證號：A123456789/);
  assert.match(pages[0].text,/A123456789Z/);
  assert.doesNotMatch(pages[0].text,/證號A123456789/);
  assert.doesNotMatch(pages[1].text,/12345|6789/);
  assert.equal(pair(result.report,"Output review","Retained matches"),"1");
  assert.equal(pair(result.report,"Output review","Pages without text in source"),"1");
  await assert.rejects(maskPdf(file,{...options,preserve:["unknown"]}),/preview/);
});

test("a text-only detector preview leaves the original values out of history", async () => {
  const source = textFile("mary@example.com");
  const result = await deident({op:"text",inputs:[source],options:{preview:true},outDir:outDir("preview-text")});
  assert.deepEqual(result.files,[]);
  assert.equal(counted(result.report,"Email address"),1);
  assert.doesNotMatch(JSON.stringify(result.report),/mary/);
});
