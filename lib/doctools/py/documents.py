"""Make an editable document out of something that is not one yet.

Markdown becomes a Word file or a laid-out PDF; a PDF becomes a Word file by
reading its structure back out of its typography. Both go through the shared
document model, so the Word and PDF a single Markdown file produces say the
same thing rather than drifting apart in two renderers.

Neither direction needs LibreOffice. That matters because a machine may have
Impress and not Writer, and a tool that only works on some machines is worse
than one that is honest about what it does.
"""

import os

import _docmodel
import pymupdf as fitz
from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    unique_out_path,
)
from _worker import WorkerError, progress, run

PAPER = {"a4": "a4", "letter": "letter", "legal": "legal", "a3": "a3"}

# Margins in points. An inch all round is what a printed report expects.
MARGIN = 72

# Story lays HTML into a page; this is what it looks like when it does.
STYLESHEET = """
body { font-size: 11pt; line-height: 1.5; }
h1 { font-size: 22pt; margin-top: 0; margin-bottom: 12pt; }
h2 { font-size: 17pt; margin-top: 16pt; margin-bottom: 8pt; }
h3 { font-size: 14pt; margin-top: 14pt; margin-bottom: 6pt; }
h4, h5, h6 { font-size: 12pt; margin-top: 12pt; margin-bottom: 4pt; }
p { margin-top: 0; margin-bottom: 9pt; }
li { margin-bottom: 4pt; }
blockquote { margin-left: 18pt; color: #444444; font-style: italic; }
pre, code { font-family: monospace; font-size: 10pt; }
pre { background-color: #f4f4f6; margin-bottom: 9pt; }
table { width: 100%; border-collapse: collapse; margin-bottom: 9pt; }
th, td { border: 1px solid #bbbbbb; padding: 4pt; text-align: left; }
th { background-color: #eeeef2; }
a { color: #1a4fc4; }
/* Left alone, a rule comes out as a heavy black bar with a box round it. */
hr { border: none; border-top: 1px solid #cccccc; margin: 12pt 0; }
"""

TARGETS = {"docx", "pdf"}


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _read_text(item):
    """A text file's contents, whatever it was saved as."""
    path = item.get("path")
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{item.get('name')}' is missing", "missing_input")
    with open(path, "rb") as handle:
        raw = handle.read()
    for encoding in ("utf-8-sig", "utf-8", "big5", "cp950", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    raise WorkerError(
        f"'{item.get('name')}' is not readable as text -- save it as UTF-8 and try again",
        "bad_text",
    )


def _counts(blocks):
    """What the document turned out to hold, for the report."""
    tally = {}
    for block in blocks:
        tally[block["type"]] = tally.get(block["type"], 0) + 1
    return tally


def _outline(blocks):
    """The headings, so the report shows the shape that was found."""
    return [
        [str(block["level"]), _docmodel.plain(block["runs"])]
        for block in blocks
        if block["type"] == "heading"
    ]


def _write_pdf(blocks, path, paper):
    """Lay the blocks out into pages, wrapping and breaking as they need."""
    story = fitz.Story(html=_docmodel.to_html(blocks), user_css=STYLESHEET)
    page = fitz.paper_rect(paper)
    frame = page + (MARGIN, MARGIN, -MARGIN, -MARGIN)
    writer = fitz.DocumentWriter(path)
    pages = 0
    more = True
    while more:
        device = writer.begin_page(page)
        more, _ = story.place(frame)
        story.draw(device)
        writer.end_page()
        pages += 1
    writer.close()
    return pages


def _produce(blocks, out_dir, name, target, paper):
    """Write the blocks out in the chosen format."""
    path = unique_out_path(out_dir, force_suffix(name, target))
    if target == "docx":
        _docmodel.to_docx(blocks, path)
        return path, None
    return path, _write_pdf(blocks, path, paper)


def _target(options):
    target = str(options.get("target") or "docx").lower()
    if target not in TARGETS:
        raise WorkerError("choose Word or PDF to convert to", "bad_options")
    return target


def _paper(options):
    paper = str(options.get("pageSize") or "a4").lower()
    if paper not in PAPER:
        raise WorkerError(f"'{paper}' is not a paper size this knows", "bad_options")
    return PAPER[paper]


def op_from_markdown(payload, out_dir):
    """Render Markdown files as Word documents or PDFs."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    target = _target(options)
    paper = _paper(options)

    produced = []
    pages = 0
    tally = {}
    for count, item in enumerate(items):
        name = os.path.basename(str(item.get("name") or "the file"))
        progress(int(count / len(items) * 90), name)
        blocks = _docmodel.from_markdown(_read_text(item))
        if not blocks:
            raise WorkerError(f"'{name}' has nothing in it to convert", "empty_input")
        chosen = options.get("outputName") if len(items) == 1 else None
        path, made = _produce(
            blocks, out_dir, chosen or f"{_stem(item.get('name'))}.{target}", target, paper
        )
        produced.append(path)
        pages += made or 0
        for kind, number in _counts(blocks).items():
            tally[kind] = tally.get(kind, 0) + number

    rows = [
        [_t("Files converted", "已轉換檔案"), str(len(produced))],
        [_t("New format", "輸出格式"), target.upper()],
        [_t("Headings", "標題"), str(tally.get("heading", 0))],
        [_t("Paragraphs", "段落"), str(tally.get("para", 0))],
        [_t("List items", "清單項目"), str(tally.get("item", 0))],
        [_t("Tables", "表格"), str(tally.get("table", 0))],
    ]
    if target == "pdf":
        rows.append([_t("Pages", "總頁數"), str(pages)])

    return {
        "files": [describe(path) for path in produced],
        "report": {"sections": [_pairs("Result", "結果", rows)]},
    }


def op_from_pdf(payload, out_dir):
    """Turn a PDF back into an editable Word document."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    item = items[0]
    options = payload.get("options") or {}

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        blocks, tables, body = _docmodel.from_pdf(
            doc,
            indices,
            want_tables=bool(options.get("tables", True)),
            on_page=lambda count, index: progress(
                int(count / len(indices) * 90), f"page {index + 1}"
            ),
        )
    finally:
        doc.close()

    if not blocks:
        raise WorkerError(
            "there is no text in this PDF to convert -- it is probably a scan, "
            "so run it through OCR first",
            "no_text",
        )

    progress(92, "writing")
    path = out_path(
        out_dir,
        force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}.docx", "docx"),
    )
    _docmodel.to_docx(blocks, path)

    tally = _counts(blocks)
    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Pages read", "讀取頁數"), str(len(indices))],
                [_t("Headings found", "偵測到的標題"), str(tally.get("heading", 0))],
                [_t("Paragraphs", "段落"), str(tally.get("para", 0))],
                [_t("Tables found", "偵測到的表格"), str(tables)],
                [_t("Body text size", "內文字級"), f"{body} pt"],
            ],
        )
    ]
    outline = _outline(blocks)
    if outline:
        sections.append(
            {
                "title": _t("The headings it found", "偵測到的標題"),
                "type": "table",
                "columns": [_t("Level", "層級"), _t("Heading", "標題")],
                "rows": outline[:40],
            }
        )
    sections.append(
        {
            "title": _t("What to check", "請檢查"),
            "type": "note",
            "text": _t(
                "A PDF records type, not structure, so the headings above were read "
                "back from what is larger or bolder than the body text. Check them "
                "in Word before sending the document on.",
                "PDF 只記錄字體外觀而非文件結構，上列標題是依字級與粗細推斷而來。"
                "請先在 Word 中確認後再行送出。",
            ),
        }
    )

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"from_markdown": op_from_markdown, "from_pdf": op_from_pdf}


def handle(payload):
    op = payload.get("op")
    if op not in OPS:
        raise WorkerError(f"unknown operation: {op}", "bad_op")
    out_dir = payload.get("outDir")
    if not out_dir:
        raise WorkerError("no output directory", "bad_request")
    result = OPS[op](payload, out_dir)
    progress(100, "done")
    return result


if __name__ == "__main__":
    run(handle)
