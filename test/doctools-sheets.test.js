"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const { runWorker, resolvePython, PY_DIR } = require("../lib/doctools/python");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dt-tables-"));
const input = { name: "price.pdf", path: path.join(dir, "price.pdf") };
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));

test.before(() => {
  execFileSync(resolvePython(), ["-c", `
import pymupdf as fitz, sys
doc = fitz.open()
doc.new_page().insert_text((72, 72), "First page without tables")
page = doc.new_page()
for top in (72, 310):
    rows = (("Code", "Price", "Tax"), ("0012", "1,234.50", "10%"), ("=2+2", "-5", "#N/A"),
            ("1234567890123456", "1,20", "https://example.org"))
    for r, row in enumerate(rows):
        for c, text in enumerate(row):
            x, y = 72 + c * 150, top + r * 25
            page.draw_rect((x, y, x + 150, y + 25))
            page.insert_text((x + 5, y + 17), text)
doc.save(sys.argv[1])
`, input.path]);
});

const convert = options => runWorker("pdf_tables.py", {
  inputs: [input], op: "tables", outDir: dir, options,
});

test("ruled tables become separate sheets with safe text, numbers and source locations", async () => {
  const result = await convert({ outputName: "sales.xlsm" });
  assert.equal(result.files[0].name, "sales.xlsx");
  assert.equal(result.report.sections[0].rows.length, 2);
  execFileSync(resolvePython(), ["-c", `
import openpyxl, sys
book = openpyxl.load_workbook(sys.argv[1])
assert book.sheetnames == ["P2-T1", "P2-T2"]
for sheet in book:
    assert list(sheet.values) == [("Code", "Price", "Tax"), ("0012", 1234.5, 0.1),
                                  ("=2+2", -5, "#N/A"), ("1234567890123456", "1,20", "https://example.org")]
    assert sheet["C2"].number_format.endswith("%")
    assert sheet["A3"].data_type == sheet["C3"].data_type == "s"
    assert not sheet["C4"].hyperlink
    assert sheet.freeze_panes == "A2"
    assert sheet.auto_filter.ref == "A1:C4"
`, result.files[0].path]);
});

test("selecting a page without tables fails with actionable feedback and no workbook", async () => {
  await assert.rejects(convert({ pages: "1", outputName: "missing.xlsx" }), /ruled table/i);
  assert.ok(!fs.existsSync(path.join(dir, "missing.xlsx")));
});

test("exact text mode keeps numeric-looking cells as strings", async () => {
  const result = await convert({ pages: "2", numbers: false });
  execFileSync(resolvePython(), ["-c", `
import openpyxl, sys
sheet = openpyxl.load_workbook(sys.argv[1]).active
assert sheet["B2"].value == "1,234.50"
assert sheet["C2"].value == "10%"
`, result.files[0].path]);
});

test("budgets apply across sheets and never publish a partial workbook", () => {
  execFileSync(resolvePython(), ["-c", `
import sys
from unittest.mock import patch
import pdf_tables as tables
payload = {"op": "tables", "inputs": [{"path": sys.argv[1]}], "outDir": sys.argv[2],
           "options": {"outputName": "partial.xlsx"}}
for limit, maximum in (("MAX_CELLS", 16), ("MAX_TABLES", 1), ("MAX_CHARS", 100)):
    with patch.object(tables, limit, maximum):
        try:
            tables.handle(payload)
        except tables.WorkerError as exc:
            assert exc.code == "too_large"
        else:
            raise AssertionError(f"exceeded {limit}")
`, input.path, dir], { cwd: PY_DIR });
  assert.ok(!fs.existsSync(path.join(dir, "partial.xlsx")));
});
