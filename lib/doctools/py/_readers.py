"""Get the text out of whatever was uploaded, and say where each line came from.

Comparing two documents means comparing what they say, not how they are
stored, so every format is reduced to the same thing: a list of (where, text).
The "where" is what a reader would call the spot -- page 3, slide 2, Sheet1!B4
-- because a report that says line 412 changed is no help with a document
nobody reads as lines.

Formats that are really zip files are opened directly rather than through
LibreOffice, so this works on a machine that only has some of its modules.
Only the legacy binary formats need it, and those say so.
"""

import os
import zipfile
from xml.etree import ElementTree

from _office import convert, require
from _worker import WorkerError

# ODF puts its content in one XML file; these are the elements that hold a
# line of text in any of the three document kinds.
ODF_TEXT = "{urn:oasis:names:tc:opendocument:xmlns:text:1.0}"
ODF_LINES = (ODF_TEXT + "p", ODF_TEXT + "h")

PLAIN = {"txt", "md", "csv", "tsv", "json", "xml", "html", "htm", "log"}

# What each legacy format has to become before it can be read.
MODERNISE = {"doc": "docx", "rtf": "docx", "xls": "xlsx", "ppt": "pptx"}

READABLE = (
    {"pdf", "docx", "pptx", "xlsx", "odt", "odp", "ods"} | PLAIN | set(MODERNISE)
)


def _t(en, zh):
    return {"en": en, "zh": zh}


def _kind(item):
    kind = str(item.get("kind") or "").lower()
    if kind:
        return kind
    return os.path.splitext(str(item.get("name") or ""))[1].lstrip(".").lower()


def _lines(where, text):
    """One block of text as separate lines, each tagged with where it sits."""
    return [(where, line.strip()) for line in str(text or "").splitlines() if line.strip()]


def _read_pdf(path, password):
    from _pdfutil import open_pdf

    doc = open_pdf(path, password)
    try:
        out = []
        for index, page in enumerate(doc):
            out += _lines(_t(f"page {index + 1}", f"第 {index + 1} 頁"), page.get_text())
        return out
    finally:
        doc.close()


def _read_docx(path):
    import docx

    document = docx.Document(path)
    out = []
    for count, paragraph in enumerate(document.paragraphs, start=1):
        out += _lines(_t(f"paragraph {count}", f"第 {count} 段"), paragraph.text)
    for number, table in enumerate(document.tables, start=1):
        for y, row in enumerate(table.rows, start=1):
            for x, cell in enumerate(row.cells, start=1):
                out += _lines(
                    _t(f"table {number} row {y} col {x}", f"表格 {number} 第 {y} 列第 {x} 欄"),
                    cell.text,
                )
    return out


def _read_pptx(path):
    from pptx import Presentation

    deck = Presentation(path)
    out = []
    for index, slide in enumerate(deck.slides, start=1):
        for shape in slide.shapes:
            if shape.has_text_frame:
                out += _lines(_t(f"slide {index}", f"第 {index} 張"), shape.text_frame.text)
        if slide.has_notes_slide:
            out += _lines(
                _t(f"slide {index} notes", f"第 {index} 張備忘稿"),
                slide.notes_slide.notes_text_frame.text,
            )
    return out


def _read_xlsx(path):
    import openpyxl

    book = openpyxl.load_workbook(path, data_only=True, read_only=True)
    try:
        out = []
        for sheet in book.worksheets:
            for row in sheet.iter_rows():
                for cell in row:
                    if cell.value not in (None, ""):
                        where = f"{sheet.title}!{cell.coordinate}"
                        out += _lines(_t(where, where), cell.value)
        return out
    finally:
        book.close()


def _read_odf(path, kind):
    """An OpenDocument file, read out of the zip it really is."""
    try:
        with zipfile.ZipFile(path) as archive:
            content = archive.read("content.xml")
    except (zipfile.BadZipFile, KeyError) as exc:
        raise WorkerError(
            f"this {kind.upper()} file is damaged and cannot be read", "bad_office"
        ) from exc
    root = ElementTree.fromstring(content)
    label = {"odt": ("paragraph", "第 {} 段"), "odp": ("slide", "第 {} 張"), "ods": ("row", "第 {} 列")}
    english, chinese = label.get(kind, ("line", "第 {} 行"))
    out = []
    count = 0
    for node in root.iter():
        if node.tag not in ODF_LINES:
            continue
        count += 1
        text = "".join(node.itertext())
        out += _lines(_t(f"{english} {count}", chinese.format(count)), text)
    return out


def _read_plain(path, name):
    with open(path, "rb") as handle:
        raw = handle.read()
    for encoding in ("utf-8-sig", "utf-8", "big5", "cp950", "gb18030"):
        try:
            text = raw.decode(encoding)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise WorkerError(f"'{name}' is not readable as text", "bad_text")
    out = []
    for count, line in enumerate(text.splitlines(), start=1):
        out += _lines(_t(f"line {count}", f"第 {count} 行"), line)
    return out


def read(item, work_dir):
    """Every line of text in a file, each tagged with where it came from."""
    name = os.path.basename(str(item.get("name") or "the file"))
    path = item.get("path")
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{name}' is missing", "missing_input")

    kind = _kind(item)
    if kind not in READABLE:
        raise WorkerError(
            f"'{name}' is not a kind of document this can read", "unreadable_format"
        )

    if kind in MODERNISE:
        # The old binary formats have no readable structure of their own, so
        # LibreOffice turns them into the modern one first.
        require(kind, f"'{name}'")
        path = convert(path, MODERNISE[kind], work_dir)
        kind = MODERNISE[kind]

    if kind == "pdf":
        return _read_pdf(path, item.get("password"))
    if kind == "docx":
        return _read_docx(path)
    if kind == "pptx":
        return _read_pptx(path)
    if kind == "xlsx":
        return _read_xlsx(path)
    if kind in ("odt", "odp", "ods"):
        return _read_odf(path, kind)
    return _read_plain(path, name)
