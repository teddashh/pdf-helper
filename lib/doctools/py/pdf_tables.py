"""Extract selectable text from ruled PDF tables into editable Excel sheets."""

import os
import re
from unicodedata import east_asian_width

from _docmodel import find_page_tables
from _pdfutil import describe, force_suffix, open_pdf, out_path, parse_pages
from _worker import WorkerError, progress, run
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

MAX_TABLES = 200
MAX_CELLS = 100_000
MAX_CHARS = 4_000_000
NUMBER = re.compile(r"-?(?:0|[1-9][0-9]*|[1-9][0-9]{0,2}(?:,[0-9]{3})+)(?:\.([0-9]+))?(%)?")
WRAP = Alignment(wrap_text=True, vertical="top")
HEADING = Font(bold=True, color="FFFFFF")
FILL = PatternFill("solid", fgColor="18595E")


def _write_cell(cell, text, numbers):
    # Excel rounds identifiers longer than 15 digits. Also preserve leading
    # zeroes, ambiguous separators and text beginning with a formula marker.
    match = NUMBER.fullmatch(text) if numbers and len(text) <= 22 else None
    if match and sum(c.isdigit() for c in text) <= 15:
        value = text.rstrip("%").replace(",", "")
        cell.value = float(value) / 100 if match[2] else float(value)
        pattern = "#,##0" if "," in text else "0"
        if match[1]:
            pattern += "." + "0" * len(match[1])
        cell.number_format = pattern + (match[2] or "")
    else:
        cell.value = text
        cell.data_type = "s"
    cell.alignment = WRAP


def _fill(sheet, grid, numbers):
    widths = {}
    for r, row in enumerate(grid, 1):
        for c, value in enumerate(row, 1):
            text = value or ""
            if len(text) > 32767 or ILLEGAL_CHARACTERS_RE.search(text):
                raise WorkerError(
                    f"{sheet.title} {get_column_letter(c)}{r} cannot be stored in Excel. "
                    "Export as Markdown instead.", "bad_cell"
                )
            cell = sheet.cell(r, c)
            _write_cell(cell, text, numbers)
            if r == 1:
                cell.font = HEADING
                cell.fill = FILL
            width = sum(2 if east_asian_width(ch) in ("W", "F") else 1 for ch in text[:60])
            widths[c] = max(widths.get(c, 10), min(60, width + 4))
    for c, width in widths.items():
        sheet.column_dimensions[get_column_letter(c)].width = width
    sheet.freeze_panes = "A2"
    sheet.auto_filter.ref = sheet.dimensions


def _limit():
    raise WorkerError(
        "Too many tables or cells. Export fewer pages at once. 表格或儲存格過多，請分頁匯出。",
        "too_large",
    )


def handle(payload):
    if payload.get("op") != "tables" or not payload.get("outDir"):
        raise WorkerError("expected a table export and output directory", "bad_request")
    inputs = payload.get("inputs") or []
    if len(inputs) != 1:
        raise WorkerError("select one PDF", "bad_input")
    item = inputs[0]
    options = payload.get("options") or {}
    book = Workbook()
    book.remove(book.active)
    rows = []
    cells = chars = covered = 0
    with open_pdf(item["path"], item.get("password")) as doc:
        pages = parse_pages(options.get("pages"), doc.page_count)
        for count, index in enumerate(pages):
            progress(int(90 * count / len(pages)), f"Page {index + 1}")
            page = doc[index]
            before = len(rows)
            for number, table in enumerate(find_page_tables(page, ruled_only=True), 1):
                cells += table.row_count * table.col_count
                if cells > MAX_CELLS or table.col_count > 16384:
                    _limit()
                grid = table.extract()
                if not any((v or "").strip() for row in grid for v in row):
                    continue
                chars += sum(len(v or "") for row in grid for v in row)
                if len(rows) >= MAX_TABLES or chars > MAX_CHARS:
                    _limit()
                sheet = book.create_sheet(f"P{index + 1}-T{number}")
                _fill(sheet, grid, options.get("numbers", True))
                rows.append([sheet.title, str(index + 1), str(sheet.max_row), str(sheet.max_column)])
            covered += len(rows) > before
    if not rows:
        raise WorkerError(
            "No ruled tables with selectable text. Select other pages or use OCR for scanned text. "
            "找不到有文字層的框線表格，請改選其他頁，掃描文件可用 OCR 取出文字。",
            "no_tables",
        )
    progress(95, "Excel")
    stem = os.path.splitext(os.path.basename(item.get("name") or "document"))[0]
    path = out_path(payload["outDir"], force_suffix(options.get("outputName") or f"{stem}.xlsx", "xlsx"))
    book.save(path)
    progress(100, "done")
    return {
        "files": [describe(path)],
        "report": {"sections": [{
            "title": {"en": f"Tables on {covered} of {len(pages)} pages",
                      "zh": f"選取 {len(pages)} 頁，其中 {covered} 頁含有表格"},
            "type": "table",
            "columns": [{"en": "Sheet", "zh": "工作表"}, {"en": "Page", "zh": "頁碼"},
                        {"en": "Rows", "zh": "列數"}, {"en": "Columns", "zh": "欄數"}],
            "rows": rows,
        }]},
    }


if __name__ == "__main__":
    run(handle)
