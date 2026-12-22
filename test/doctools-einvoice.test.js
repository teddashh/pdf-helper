"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { runWorker } = require("../lib/doctools/python");

const fixturePy = path.join(__dirname, "fixtures", "py");
const probe = (payload) => runWorker("pdf_probe.py", payload, { pyDir: fixturePy });
const einvoice = (payload) => runWorker("einvoice.py", payload);

let work;

test.before(() => {
  work = fs.mkdtempSync(path.join(os.tmpdir(), "doctools-einvoice-"));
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

// Synthetic identifiers with valid check digits.
const SELLER = "90000001";
const BUYER = "90000006";

let seq = 0;
async function receipt(invoice, options = {}) {
  const file = {
    path: path.join(work, `inv-${seq++}.png`),
    name: `receipt-${seq}.png`,
    kind: "png",
  };
  await probe({ op: "make_einvoice", path: file.path, invoice, ...options });
  return file;
}

function items(result) {
  return section(result.report, "What was bought").rows.map((r) => r.slice(1));
}

async function scan(files, options = {}) {
  const out = outDir("scan");
  const result = await einvoice({
    op: "scan",
    outDir: out,
    inputs: Array.isArray(files) ? files : [files],
    options,
  });
  const raw = fs.readFileSync(result.files[0].path);
  // CSV is a CRLF format; assertions about content should not have to say so.
  return { result, csv: raw.toString("utf8").replace(/\r\n/g, "\n"), raw };
}

const BASE = {
  number: "AB12345678",
  date: "1150819",
  sales: 190,
  total: 200,
  seller: SELLER,
  buyer: BUYER,
};

test("an invoice photo becomes a row in the table", async () => {
  const { result } = await scan(await receipt(BASE));
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
  const [row] = section(result.report, "The invoices").rows;
  assert.deepEqual(row, ["AB12345678", "2026-08-19", SELLER, "200"]);
});

test("the 民國 date is converted to a Gregorian one", async () => {
  const { csv } = await scan(await receipt({ ...BASE, date: "1010101" }));
  assert.match(csv, /,2012-01-01,/);
});

test("the amounts are hexadecimal and the tax is what is left over", async () => {
  // 0x3E8 = 1000 net, 0x41A = 1050 gross, so 50 of tax.
  const { result, csv } = await scan(await receipt({ ...BASE, sales: 1000, total: 1050 }));
  assert.equal(pair(result.report, "Result", "Total claimed"), "NT$1,050");
  assert.equal(pair(result.report, "Result", "Tax included"), "NT$50");
  assert.match(csv, /,1000,50,1050$/m);
});

test("an invoice made out to a person has no buyer number", async () => {
  const { csv } = await scan(await receipt({ ...BASE, buyer: "00000000" }));
  assert.match(csv, /AB12345678,2026-08-19,90000001,,190,10,200/);
});

test("a company number that fails its check digit is not filed", async () => {
  await assert.rejects(scan(await receipt({ ...BASE, seller: "90000002" })), /no e-invoice QR/);
});

test("something shaped like an invoice number but not one is not filed", async () => {
  await assert.rejects(scan(await receipt({ ...BASE, number: "1234567890" })), /no e-invoice QR/);
});

test("a code that is not an invoice is left out and the count says so", async () => {
  const good = await receipt(BASE);
  const bad = await receipt({ ...BASE, number: "CD87654321", seller: "11111111" });
  const { result } = await scan([good, bad]);
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
  assert.match(cell(section(result.report, "Not read").text), /1 code\(s\) did not check out/);
});

test("nothing is reported as unread when every code was good", async () => {
  const { result } = await scan(await receipt(BASE));
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "Not read"),
    false
  );
});

test("the right-hand code is not mistaken for a second invoice", async () => {
  // The fixture writes both codes; only the left one is an invoice.
  const { result } = await scan(await receipt(BASE));
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
});

test("the same receipt photographed twice is one expense", async () => {
  const { result } = await scan([await receipt(BASE), await receipt(BASE)]);
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
  assert.equal(pair(result.report, "Result", "Total claimed"), "NT$200");
});

test("several invoices are totalled and sorted by date", async () => {
  const later = await receipt({ ...BASE, number: "CD22222222", date: "1150901", sales: 100, total: 105 });
  const earlier = await receipt({ ...BASE, number: "EF33333333", date: "1150102", sales: 10, total: 10 });
  const { result } = await scan([later, earlier, await receipt(BASE)]);
  assert.equal(pair(result.report, "Result", "Invoices read"), "3");
  assert.equal(pair(result.report, "Result", "Total claimed"), "NT$315");
  const dates = section(result.report, "The invoices").rows.map((r) => r[1]);
  assert.deepEqual(dates, ["2026-01-02", "2026-08-19", "2026-09-01"]);
});

test("an invoice scanned into a PDF is read as well as a photo", async () => {
  const image = await receipt(BASE);
  const pdf = { path: path.join(work, "scan.pdf"), name: "scan.pdf", kind: "pdf" };
  await probe({ op: "sheet_to_pdf", image: image.path, path: pdf.path });
  const { result } = await scan(pdf);
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
});

test("a file with no invoice in it says what to do about it", async () => {
  const blank = { path: path.join(work, "blank.pdf"), name: "blank.pdf", kind: "pdf" };
  await probe({ op: "make", path: blank.path, pages: 1, label: "page " });
  await assert.rejects(scan(blank), /photograph the whole 證明聯/);
});

test("the table opens in Excel as UTF-8 and has the columns accounting expects", async () => {
  const { csv, raw, result } = await scan(await receipt(BASE));
  assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf], "expected a UTF-8 BOM");
  assert.ok(raw.includes("\r\n"), "expected the CRLF line endings CSV is defined with");
  const header = csv.replace(/^\uFEFF/, "").split("\n")[0];
  assert.equal(
    header,
    "發票號碼 (Invoice no),開立日期 (Date),賣方統編 (Seller),買方統編 (Buyer),未稅 (Net),稅額 (Tax),總計 (Total)"
  );
  assert.equal(result.files[0].name, "einvoices.csv");
});

test("the table can be given a name", async () => {
  const { result } = await scan(await receipt(BASE), { outputName: "august-claim.pdf" });
  assert.equal(result.files[0].name, "august-claim.csv");
});

// --- what was bought ----------------------------------------------------------

// The worked example from the 財政部 spec: three items split across the two
// codes, the split falling inside the first item's price rather than tidily
// between items.
const SPEC_EXAMPLE = {
  items: [
    ["乾電池", 1, 105],
    ["口罩", 1, 210],
    ["牛奶", 1, 25],
  ],
};

test("the items the codes carry are read out of them", async () => {
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "0" } });
  const { result } = await scan(file);
  assert.deepEqual(items(result), [
    ["乾電池", "1", "105", "105"],
    ["口罩", "1", "210", "210"],
    ["牛奶", "1", "25", "25"],
  ]);
});

for (const [flag, described] of [
  ["0", "Big5"],
  ["1", "UTF-8"],
  ["2", "Base64"],
  ["3", "UTF-8 for a foreign seller"],
]) {
  test(`items written in ${described} are read`, async () => {
    const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag } });
    const { result } = await scan(file);
    assert.deepEqual(items(result)[0], ["乾電池", "1", "105", "105"]);
    assert.equal(items(result).length, 3);
  });
}

test("a name cut in half across the two codes is put back together", async () => {
  // 9 bytes is exactly 乾電池 in UTF-8; 10 lands inside 口's first byte, which
  // is what a receipt long enough to need both codes really does.
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "1", split: 15 } });
  const { result } = await scan(file);
  assert.deepEqual(items(result).map((r) => r[0]), ["乾電池", "口罩", "牛奶"]);
});

test("Base64 is undone per code, not over the joined pair", async () => {
  // Each code carries its own Base64 chunk with its own padding, so a split
  // that is not a multiple of three only reads if they are decoded separately.
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "2", split: 10 } });
  const { result } = await scan(file);
  assert.deepEqual(items(result).map((r) => r[0]), ["乾電池", "口罩", "牛奶"]);
});

test("a note after the items is not read as one", async () => {
  // 補充說明 has nothing marking where it begins, so only the stated number of
  // items is taken and the rest of the code is left alone.
  const file = await receipt(BASE, {
    detail: { ...SPEC_EXAMPLE, flag: "1", extra: "感謝惠顧" },
  });
  const { result } = await scan(file);
  assert.equal(items(result).length, 3);
});

test("a code carrying fewer items than the invoice has says so", async () => {
  const file = await receipt(BASE, {
    detail: { items: [["乾電池", 1, 105]], flag: "1", onInvoice: 4 },
  });
  const { result } = await scan(file);
  assert.equal(items(result).length, 1);
  assert.match(
    cell(section(result.report, "Only part of the items").text),
    /carry only some of what was bought/
  );
});

test("nothing says items are missing when the codes carry them all", async () => {
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "1" } });
  const { result } = await scan(file);
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "Only part of the items"),
    false
  );
});

test("the items are written beside the invoice table, not into it", async () => {
  const out = outDir("scan");
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "1" } });
  const result = await einvoice({ op: "scan", outDir: out, inputs: [file], options: {} });
  assert.deepEqual(result.files.map((f) => f.name), ["einvoices.csv", "einvoices_items.csv"]);
  const csv = fs.readFileSync(result.files[1].path).toString("utf8").replace(/\r\n/g, "\n");
  assert.match(csv, /品名 \(Item\)/);
  assert.match(csv, /^AB12345678,乾電池,1,105,105$/m);
});

test("the items file is named after the table it belongs to", async () => {
  const out = outDir("scan");
  const file = await receipt(BASE, { detail: { ...SPEC_EXAMPLE, flag: "1" } });
  const result = await einvoice({
    op: "scan",
    outDir: out,
    inputs: [file],
    options: { outputName: "august-claim.csv" },
  });
  assert.deepEqual(result.files.map((f) => f.name), [
    "august-claim.csv",
    "august-claim_items.csv",
  ]);
});

test("an invoice whose codes carry no items still files", async () => {
  const { result } = await scan(await receipt(BASE));
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "What was bought"),
    false
  );
});

test("a fractional quantity is kept, a whole one is not dressed up as a decimal", async () => {
  const file = await receipt(BASE, {
    detail: { items: [["白米", 2.5, 40]], flag: "1" },
  });
  const { result } = await scan(file);
  assert.deepEqual(items(result), [["白米", "2.5", "40", "100"]]);
});

test("items that do not parse are dropped rather than guessed at", async () => {
  const file = await receipt(BASE, {
    detail: { items: [["乾電池", "one", "105"]], flag: "1" },
  });
  const { result } = await scan(file);
  assert.equal(pair(result.report, "Result", "Invoices read"), "1");
  assert.equal(
    (result.report.sections || []).some((s) => cell(s.title) === "What was bought"),
    false
  );
});

test("a left-hand code with no continuation keeps what it can", async () => {
  const file = await receipt(BASE, {
    detail: { items: [["乾電池", 1, 105]], flag: "1", onInvoice: 3 },
    leftOnly: true,
  });
  const { result } = await scan(file);
  assert.deepEqual(items(result), [["乾電池", "1", "105", "105"]]);
  assert.equal(pair(result.report, "Result", "Total claimed"), "NT$200");
});

for (const turn of [90, 180, 270]) {
  test(`a receipt photographed ${turn} degrees round still reads`, async () => {
    // Turning the sheet moves the continuation code above or to the left of
    // the one it continues, so nothing may depend on which side it is on.
    const file = await receipt(BASE, {
      detail: { ...SPEC_EXAMPLE, flag: "1", split: 15 },
      rotate: turn,
    });
    const { result } = await scan(file);
    assert.equal(pair(result.report, "Result", "Invoices read"), "1");
    assert.deepEqual(items(result).map((r) => r[0]), ["乾電池", "口罩", "牛奶"]);
  });
}

// --- telling one receipt from another on the same sheet ------------------------

async function sheet(receipts) {
  const file = {
    path: path.join(work, `sheet-${seq++}.png`),
    name: `claim-${seq}.png`,
    kind: "png",
  };
  await probe({ op: "make_einvoice", path: file.path, receipts });
  return file;
}

test("two receipts on one sheet keep their own items", async () => {
  const file = await sheet([
    { invoice: BASE, detail: { items: [["乾電池", 1, 105]], flag: "1", split: 4 } },
    {
      invoice: { ...BASE, number: "CD22222222" },
      detail: { items: [["口罩", 2, 30]], flag: "1", split: 4 },
    },
  ]);
  const { result } = await scan(file);
  const rows = section(result.report, "What was bought").rows;
  assert.deepEqual(rows, [
    ["AB12345678", "乾電池", "1", "105", "105"],
    ["CD22222222", "口罩", "2", "30", "60"],
  ]);
});

test("a receipt with no continuation does not borrow the one below it", async () => {
  // The second receipt's right-hand code sits a long way down the sheet. It
  // must not be stitched onto the first, which would attribute one invoice's
  // purchases to another.
  const file = await sheet([
    {
      invoice: BASE,
      detail: { items: [["乾電池", 1, 105]], flag: "1", split: 4 },
      leftOnly: true,
    },
    {
      invoice: { ...BASE, number: "CD22222222" },
      detail: { items: [["口罩", 2, 30]], flag: "1", split: 4 },
    },
  ]);
  const { result } = await scan(file);
  assert.equal(pair(result.report, "Result", "Invoices read"), "2");
  assert.deepEqual(section(result.report, "What was bought").rows, [
    ["CD22222222", "口罩", "2", "30", "60"],
  ]);
});
