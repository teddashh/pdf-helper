"use strict";

const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { UploadStore, sniff, safeName } = require("../lib/doctools/uploads");

function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "doctools-uploads-"));
}

const PDF = Buffer.from("%PDF-1.7\n%\xe2\xe3\xcf\xd3\n", "latin1");
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);

// A ZIP whose first entry is the uncompressed "mimetype" member an ODF package
// is required to start with.
function odfPackage(mime) {
  const head = Buffer.alloc(30);
  head.write("PK\x03\x04", 0, "latin1");
  head.writeUInt16LE(8, 26); // file name length: "mimetype"
  return Buffer.concat([head, Buffer.from("mimetype" + mime, "latin1"), Buffer.alloc(64)]);
}

function ooxmlPackage() {
  const head = Buffer.alloc(30);
  head.write("PK\x03\x04", 0, "latin1");
  head.writeUInt16LE(19, 26);
  return Buffer.concat([head, Buffer.from("[Content_Types].xml", "latin1"), Buffer.alloc(64)]);
}

test("identifies formats by their magic bytes", () => {
  assert.strictEqual(sniff(PDF, "report.pdf"), "pdf");
  assert.strictEqual(sniff(PNG, "shot.png"), "png");
  assert.strictEqual(sniff(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), "p.jpg"), "jpg");
  assert.strictEqual(sniff(Buffer.from("{\\rtf1\\ansi"), "a.rtf"), "rtf");
  assert.strictEqual(
    sniff(Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP"), Buffer.alloc(8)]), "a.webp"),
    "webp"
  );
});

test("the filename cannot override what the bytes say", () => {
  // A PDF named .png is still a PDF; an executable named .pdf is rejected.
  assert.strictEqual(sniff(PDF, "totally-an-image.png"), "pdf");
  assert.strictEqual(sniff(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]), "invoice.pdf"), null);
  assert.strictEqual(sniff(Buffer.from("MZ\x90\x00binary\x00stuff", "latin1"), "notes.txt"), null);
});

test("reads the media type out of an ODF package", () => {
  assert.strictEqual(sniff(odfPackage("application/vnd.oasis.opendocument.text"), "a.odt"), "odt");
  assert.strictEqual(sniff(odfPackage("application/vnd.oasis.opendocument.spreadsheet"), "a.ods"), "ods");
  assert.strictEqual(sniff(odfPackage("application/vnd.oasis.opendocument.presentation"), "a.odp"), "odp");
});

test("uses the extension only to disambiguate the OOXML family", () => {
  const zip = ooxmlPackage();
  assert.strictEqual(sniff(zip, "a.docx"), "docx");
  assert.strictEqual(sniff(zip, "a.xlsx"), "xlsx");
  assert.strictEqual(sniff(zip, "a.pptx"), "pptx");
  // A bare ZIP is not a document and must not be accepted as one.
  assert.strictEqual(sniff(zip, "a.zip"), "zip");
});

test("accepts text only when it is really decodable UTF-8", () => {
  assert.strictEqual(sniff(Buffer.from("hello, 世界\n"), "a.txt"), "txt");
  assert.strictEqual(sniff(Buffer.from("a,b,c\n1,2,3\n"), "a.csv"), "csv");
  assert.strictEqual(sniff(Buffer.from([0xff, 0xfe, 0x00, 0x01, 0x02]), "a.txt"), null);
});

test("sanitizes display names without mangling ordinary ones", () => {
  assert.strictEqual(safeName("Q3 report - final.pdf", "pdf"), "Q3 report - final.pdf");
  assert.strictEqual(safeName("2026年度報告.pdf", "pdf"), "2026年度報告.pdf");
  assert.strictEqual(safeName("../../etc/passwd", "pdf"), "passwd");
  // basename() only splits on "/" here, so the backslash survives as a literal
  // character and is neutralised by the separator replacement instead.
  assert.strictEqual(safeName("a/b\\c:d*e?.pdf", "pdf"), "b_c_d_e_.pdf");
  assert.strictEqual(safeName("...hidden", "pdf"), "hidden");
  assert.strictEqual(safeName("", "pdf"), "upload.pdf");
  assert.strictEqual(safeName("   ", "pdf"), "upload.pdf");
  assert.ok(Buffer.byteLength(safeName("x".repeat(500), "pdf"), "utf8") <= 200);
  const han = safeName("文".repeat(120) + ".pdf", "pdf");
  assert.ok(Buffer.byteLength(han, "utf8") <= 200);
  assert.ok(han.endsWith(".pdf"));
  const emoji = safeName("a".repeat(199) + "🔑.pdf", "pdf");
  assert.ok(Buffer.byteLength(emoji, "utf8") <= 200);
  assert.strictEqual(Buffer.from(emoji, "utf8").toString("utf8"), emoji, "must not split a surrogate pair");
  assert.ok(emoji.endsWith(".pdf"));
});

test("stores and resolves an upload for its owner", () => {
  const store = new UploadStore({ directory: tmpDir() });
  const handle = store.put("a@example.com", PDF, "Q3 report.pdf");
  assert.strictEqual(handle.kind, "pdf");
  assert.strictEqual(handle.name, "Q3 report.pdf");
  assert.strictEqual(handle.bytes, PDF.length);

  const resolved = store.get("a@example.com", handle.id);
  assert.ok(fs.existsSync(resolved.path));
  assert.deepStrictEqual(fs.readFileSync(resolved.path), PDF);
  // The user's filename never becomes a path component.
  assert.doesNotMatch(resolved.path, /Q3 report/);
});

test("uploads are scoped to the account that made them", () => {
  const store = new UploadStore({ directory: tmpDir() });
  const handle = store.put("a@example.com", PDF, "secret.pdf");
  assert.throws(() => store.get("b@example.com", handle.id), (e) => e.statusCode === 404);
  // Case differences in a UPN are the same account.
  assert.ok(store.get("A@EXAMPLE.com", handle.id));
});

test("rejects empty, unsupported and traversal-shaped ids", () => {
  const store = new UploadStore({ directory: tmpDir() });
  assert.throws(() => store.put("a@example.com", Buffer.alloc(0), "empty.pdf"), (e) => e.statusCode === 400);
  assert.throws(
    () => store.put("a@example.com", Buffer.from("MZ\x90\x00", "latin1"), "tool.exe"),
    (e) => e.statusCode === 415
  );
  assert.throws(() => store.put("", PDF, "a.pdf"), (e) => e.statusCode === 401);
  for (const bad of ["../../../etc/passwd", "..", "", "zz", "a".repeat(40)]) {
    assert.throws(() => store.get("a@example.com", bad), (e) => e.statusCode === 404);
  }
});

test("sweep removes staged files past their TTL", () => {
  const dir = tmpDir();
  const store = new UploadStore({ directory: dir, ttlMs: 1000 });
  const handle = store.put("a@example.com", PDF, "a.pdf");

  assert.strictEqual(store.sweep(Date.now()), 0);
  assert.ok(store.get("a@example.com", handle.id));

  assert.strictEqual(store.sweep(Date.now() + 5000), 1);
  assert.throws(() => store.get("a@example.com", handle.id), (e) => e.statusCode === 404);
});

test("text upload checks complete UTF-8 sequences and rejects binary tails", () => {
  const prefix = "a".repeat(4095);
  assert.strictEqual(sniff(Buffer.from(prefix + "繁體中文"), "summary.md"), "md");
  assert.strictEqual(sniff(Buffer.from(prefix + "🌕"), "notes.txt"), "txt");
  assert.strictEqual(sniff(Buffer.from(prefix + "later\0"), "notes.csv"), null);
  assert.strictEqual(sniff(Buffer.concat([Buffer.from(prefix + "later"), Buffer.from([0xc0])]), "notes.txt"), null);
});

test("format lookup only accepts declared extensions and package identifiers", () => {
  const ole = Buffer.from("d0cf11e0a1b11ae1", "hex");
  for (const name of ["text.constructor", "doc.__proto__"]) {
    assert.strictEqual(sniff(Buffer.from("text"), name), null);
    assert.strictEqual(sniff(ole, name), "ole");
    assert.strictEqual(sniff(ooxmlPackage(), name), "zip");
  }
  assert.strictEqual(sniff(odfPackage("constructor"), "text.odt"), "zip");
  assert.strictEqual(sniff(ole, "REPORT.DOC"), "doc");
  assert.strictEqual(sniff(ooxmlPackage(), "slides.PPTM"), "pptx");
});
