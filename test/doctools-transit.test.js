"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const transit = (payload) => runWorker("transit.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-transit-"));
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

function has(report, title) {
  return (report.sections || []).some((s) => cell(s.title) === title);
}

function pair(report, title, label) {
  const row = section(report, title).rows.find((r) => cell(r[0]) === label);
  assert.ok(row, `expected a "${label}" row in "${title}"`);
  return cell(row[1]);
}

function journeys(result) {
  return section(result.report, "The journeys").rows.map((r) => r.map(cell));
}

// The 高鐵電子車票證明, field for field as the operator prints it: Chinese only,
// full-width colons, and half the boxes left empty.
function proofA(over = {}) {
  const spec = {
    printed: "2024-10-09",
    date: "2024-07-13 11:31:00",
    kind: "手機電子票證",
    from: "高鐵台北車站",
    to: "高鐵左營車站",
    net: "1419",
    tax: "71",
    fare: "1490",
    ...over,
  };
  return [
    "台灣高鐵電子車票證明",
    `列印日期：${spec.printed}`,
    "統一編號：",
    "營利事業名稱：",
    "卡號/票號：",
    "付款日期：",
    `乘車日期：${spec.date}`,
    `票證類別：${spec.kind}`,
    `起程站：${spec.from}`,
    `到達站：${spec.to}`,
    `銷售額：${spec.net}`,
    `營業稅額：${spec.tax}`,
    `票價：${spec.fare}`,
    "控管編號：",
    "注意事項：",
    "1. 本憑證依據財政部104年6月2日台財稅字第10404017330號函",
  ];
}

// The T Express 購票證明: bilingual labels, and the values in a second column
// rather than after a colon.
function proofB(over = {}) {
  const spec = {
    booking: "01234567",
    ticket: "1234567890123",
    date: "2018/04/27",
    train: "825",
    route: "台北 Taipei - 新竹",
    fare: "NT$ 290",
    ...over,
  };
  return [
    "台灣高鐵 T Express 購票證明",
    "票種 Ticket Type : 普通 Regular Ticket",
    `訂位代號 Reservation No. : ${spec.booking}`,
    `票號 Ticket No. : ${spec.ticket}`,
    ["乘車日期 Travel Date", spec.date],
    ["車次 Train No.", spec.train],
    ["乘車區間 Itinerary", spec.route],
    ["票價 Fare", spec.fare],
    "本單據不得作為乘車憑證使用",
  ];
}

// A 台鐵購票證明, which names the same fields its own way.
function proofTRA(over = {}) {
  const spec = {
    booking: "1234567",
    date: "113/07/13",
    train: "122",
    from: "臺北",
    to: "高雄",
    fare: "843",
    ...over,
  };
  return [
    "臺灣鐵路 購票證明",
    `訂票代碼：${spec.booking}`,
    `乘車日期：${spec.date}`,
    `車次：${spec.train}`,
    `出發站：${spec.from}`,
    `抵達站：${spec.to}`,
    `票價：${spec.fare}`,
  ];
}

let seq = 0;
async function file(pages, label = "proof") {
  const spec = {
    path: path.join(work, `${label}-${seq++}.pdf`),
    name: `${label}-${seq}.pdf`,
    kind: "pdf",
  };
  await probe({ op: "make_transit", path: spec.path, pages });
  return spec;
}

function collect(inputs, options = {}) {
  return transit({
    op: "collect",
    inputs,
    outDir: outDir("out"),
    options,
  });
}

function csv(result) {
  return fs.readFileSync(result.files[0].path, "utf8").replace(/^\uFEFF/, "").trim().split("\n");
}

test("reads a 高鐵電子車票證明 into a claim row", async () => {
  const result = await collect([await file([proofA()])]);
  assert.deepStrictEqual(journeys(result), [
    ["2024-07-13 11:31", "台北", "左營", "", "1,490"],
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
  assert.strictEqual(pair(result.report, "Result", "Total claimed"), "NT$1,490");
  assert.strictEqual(pair(result.report, "Result", "Tax included"), "NT$71");
});

test("writes the table as a CSV with a byte order mark for Excel", async () => {
  const result = await collect([await file([proofA()])]);
  const raw = fs.readFileSync(result.files[0].path, "utf8");
  assert.ok(raw.startsWith("\uFEFF"), "expected a BOM so Excel reads the Chinese");
  const lines = csv(result);
  assert.match(lines[0], /^乘車日期 \(Date\),起程站 \(From\)/);
  assert.match(lines[1], /^2024-07-13 11:31,台北,左營,,1490,71,,/);
});

test("names the source file each row came from", async () => {
  const one = await file([proofA()], "hsr");
  const result = await collect([one]);
  assert.ok(csv(result)[1].endsWith(one.name), csv(result)[1]);
});

test("reads a station under one name however it was written", async () => {
  const result = await collect([
    await file([proofA({ from: "臺北", to: "左營" })]),
  ]);
  assert.deepStrictEqual(journeys(result)[0].slice(1, 3), ["台北", "左營"]);
});

test("reads a 民國 date as the year it means", async () => {
  const result = await collect([await file([proofTRA()])]);
  assert.strictEqual(journeys(result)[0][0], "2024-07-13");
});

test("reads the labels 台鐵 uses as well as 高鐵's", async () => {
  const result = await collect([await file([proofTRA()])]);
  assert.deepStrictEqual(journeys(result), [
    ["2024-07-13", "台北", "高雄", "122", "843"],
  ]);
});

test("takes the value from the next line when it sits in a second column", async () => {
  const result = await collect([await file([proofB()])]);
  assert.deepStrictEqual(journeys(result), [
    ["2018-04-27", "台北", "新竹", "825", "290"],
  ]);
});

test("splits a 乘車區間 written as one field into both ends", async () => {
  const result = await collect([
    await file([proofB({ route: "新竹 - 台北" })]),
  ]);
  assert.deepStrictEqual(journeys(result)[0].slice(1, 3), ["新竹", "台北"]);
});

test("keeps a blank field blank rather than reaching down for the next label", async () => {
  // 卡號/票號 and 付款日期 are empty on a 電子車票證明, and the label under each
  // must not be read as its value.
  const result = await collect([await file([proofA()])]);
  const row = csv(result)[1].split(",");
  assert.strictEqual(row[6], "", `票號 should be empty, got ${row[6]}`);
});

test("reads several proofs stacked on one sheet", async () => {
  const sheet = proofA().concat(
    proofA({ printed: "2024-10-09", date: "2024-07-15 18:02:00", from: "高鐵左營車站", to: "高鐵台北車站", net: "1419", tax: "71", fare: "1490" })
  );
  const result = await collect([await file([sheet])]);
  assert.deepStrictEqual(journeys(result), [
    ["2024-07-13 11:31", "台北", "左營", "", "1,490"],
    ["2024-07-15 18:02", "左營", "台北", "", "1,490"],
  ]);
  assert.strictEqual(pair(result.report, "Result", "Total claimed"), "NT$2,980");
});

test("reads a proof per page of a merged file", async () => {
  const result = await collect([
    await file([proofA(), proofTRA()]),
  ]);
  assert.strictEqual(journeys(result).length, 2);
});

test("adds up several files into one table", async () => {
  const result = await collect([
    await file([proofA()]),
    await file([proofTRA()]),
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "2");
  assert.strictEqual(pair(result.report, "Result", "Total claimed"), "NT$2,333");
});

test("counts the same ticket downloaded twice as one journey", async () => {
  const result = await collect([
    await file([proofB()]),
    await file([proofB()]),
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
});

test("counts the same trip on a proof with no ticket number as one journey", async () => {
  const result = await collect([
    await file([proofA()]),
    await file([proofA()]),
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
});

test("keeps the outward and return legs of the same day apart", async () => {
  const result = await collect([
    await file([proofA()]),
    await file([proofA({ date: "2024-07-13 20:15:00", from: "高鐵左營車站", to: "高鐵台北車站" })]),
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "2");
});

test("sorts the table by date", async () => {
  const result = await collect([
    await file([proofTRA({ date: "113/09/01" })]),
    await file([proofA()]),
  ]);
  assert.deepStrictEqual(journeys(result).map((r) => r[0]), [
    "2024-07-13 11:31",
    "2024-09-01",
  ]);
});

test("says so when a proof declares it is not a voucher", async () => {
  const result = await collect([await file([proofB()])]);
  const note = section(result.report, "Says it is not a voucher");
  assert.match(cell(note.text), /不得作為乘車憑證/);
});

test("says nothing about vouchers when every proof is the right one", async () => {
  const result = await collect([await file([proofA()])]);
  assert.strictEqual(has(result.report, "Says it is not a voucher"), false);
});

test("leaves out a proof with no fare rather than guessing one", async () => {
  const result = await collect([
    await file([proofA()]),
    await file([proofA({ date: "2024-07-20 09:00:00", fare: "" })]),
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
  assert.match(cell(section(result.report, "Missing a date or a fare").text), /1 proof/);
});

test("leaves out a proof with no travel date", async () => {
  const rows = proofA().filter((line) => !String(line).startsWith("乘車日期"));
  const result = await collect([await file([proofA()]), await file([rows])]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
  assert.ok(has(result.report, "Missing a date or a fare"));
});

test("does not fall back on the print date when the travel date is gone", async () => {
  // 列印日期 is right there at the top of every 電子車票證明, and reading it as
  // the travel date would file the claim against the wrong month.
  const rows = proofA().filter((line) => !String(line).startsWith("乘車日期"));
  const dateless = await file([rows]);
  await assert.rejects(() => collect([dateless]), /no travel proof could be read/);
});

test("says so when the amounts on a proof do not add up", async () => {
  const result = await collect([await file([proofA({ net: "1000", tax: "71" })])]);
  const note = section(result.report, "Amounts do not add up");
  assert.match(cell(note.text), /銷售額/);
  // The fare the proof printed is still what is claimed.
  assert.strictEqual(journeys(result)[0][4], "1,490");
});

test("says nothing about amounts when they do add up", async () => {
  const result = await collect([await file([proofA()])]);
  assert.strictEqual(has(result.report, "Amounts do not add up"), false);
});

test("names the file when nothing in it could be read", async () => {
  const stray = await file([["這是一封訂位通知信", "謝謝您的訂購"]], "email");
  const result = await collect([await file([proofA()]), stray]);
  const note = section(result.report, "Nothing found");
  assert.match(cell(note.text), new RegExp(stray.name));
});

test("tells the user to run OCR when the PDF has no text at all", async () => {
  const scan = { path: path.join(work, "scan.pdf"), name: "scan.pdf", kind: "pdf" };
  await probe({ op: "make_blank", path: scan.path, pages: 1 });
  const result = await collect([await file([proofA()]), scan]);
  assert.match(cell(section(result.report, "Nothing found").text), /OCR/);
});

test("fails with a message worth reading when no proof is found at all", async () => {
  const stray = await file([["這是一封訂位通知信"]], "email");
  await assert.rejects(() => collect([stray]), /no travel proof could be read/);
});

test("refuses an empty request", async () => {
  await assert.rejects(() => collect([]), /no input files/);
});

test("honours a page range", async () => {
  const merged = await file([proofA(), proofTRA()]);
  const result = await collect([merged], { pages: "2" });
  assert.deepStrictEqual(journeys(result), [["2024-07-13", "台北", "高雄", "122", "843"]]);
});

test("honours the output name", async () => {
  const result = await collect([await file([proofA()])], { outputName: "claim.pdf" });
  assert.strictEqual(result.files[0].name, "claim.csv");
});

test("keeps an output name that climbs out of the folder inside it", async () => {
  const one = await file([proofA()]);
  const out = outDir("escape");
  const result = await transit({
    op: "collect",
    inputs: [one],
    outDir: out,
    options: { outputName: "../escaped.csv" },
  });
  assert.strictEqual(result.files[0].name, "escaped.csv");
  assert.strictEqual(path.dirname(result.files[0].path), fs.realpathSync(out));
});

test("reads a proof whose PDF is password protected", async () => {
  const open = await file([proofA()], "locked");
  const sealed = await runWorker("pdf_security.py", {
    op: "encrypt",
    inputs: [{ path: open.path, name: open.name }],
    outDir: outDir("sealed"),
    options: { userPassword: "s3cret" },
  });
  const result = await collect([
    { path: sealed.files[0].path, name: sealed.files[0].name, kind: "pdf", password: "s3cret" },
  ]);
  assert.strictEqual(pair(result.report, "Result", "Journeys"), "1");
});
