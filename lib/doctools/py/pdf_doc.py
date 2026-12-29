"""Whole-document edits: compression and the bookmark outline.

These change the shape of the file rather than the look of a page -- what it
weighs, and how a reader navigates it.
"""

import os
import re

from _batch import batch
from _pdfutil import (
    body_size,
    describe,
    force_suffix,
    heading_level,
    lines_of,
    open_pdf,
    out_path,
    parse_pages,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# A typed outline line: optional indent for depth, a title, then the page.
OUTLINE_RE = re.compile(r"^(\s*)(.*?)\s*[|｜]\s*(\d+)\s*$")


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _note(title_en, title_zh, en, zh):
    return {"title": _t(title_en, title_zh), "type": "note", "text": _t(en, zh)}


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


def _int(options, key, default, low, high):
    try:
        value = int(options.get(key, default))
    except (TypeError, ValueError):
        raise WorkerError(f"'{key}' must be a number", "bad_options") from None
    return max(low, min(high, value))


def _one(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    return items[0]


def _size(text_bytes):
    for unit in ("B", "KB", "MB", "GB"):
        if text_bytes < 1024 or unit == "GB":
            return f"{text_bytes:.0f} {unit}" if unit == "B" else f"{text_bytes:.1f} {unit}"
        text_bytes /= 1024


# --- compress ---------------------------------------------------------------


def op_compress(payload, out_dir):
    """Recompress images and clean up the file structure."""
    item = _one(payload)
    options = payload.get("options") or {}
    dpi = _int(options, "imageDpi", 150, 0, 600)
    quality = _int(options, "quality", 70, 20, 95)
    grayscale = bool(options.get("grayscale"))

    source = item.get("path")
    before = os.path.getsize(source) if source and os.path.isfile(source) else 0

    doc = open_pdf(source, item.get("password"))
    try:
        if dpi:
            progress(20, "recompressing images")
            # Only images already finer than the target are touched, so a
            # screen-resolution logo is not blown up to 150 dpi. The threshold
            # has to sit strictly above the target, which is what "anything
            # finer than this" means anyway.
            doc.rewrite_images(
                dpi_threshold=dpi + 1, dpi_target=dpi, quality=quality, set_to_gray=grayscale
            )
        if options.get("subsetFonts", True):
            progress(55, "subsetting fonts")
            doc.subset_fonts()
        if options.get("stripMetadata"):
            doc.set_metadata({})

        progress(80, "writing")
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_small.pdf", "pdf"),
        )
        doc.save(path, garbage=4, deflate=True, deflate_images=True, deflate_fonts=True,
                 clean=True, use_objstms=1)
    finally:
        doc.close()

    after = os.path.getsize(path)
    saved = before - after
    percent = (saved / before * 100) if before else 0
    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Original size", "原始大小"), _size(before)],
                [_t("New size", "壓縮後大小"), _size(after)],
                [_t("Saved", "節省"), f"{_size(abs(saved))} ({percent:.1f}%)"],
            ],
        )
    ]
    if saved <= 0:
        # Worth saying plainly: a PDF that is already tight, or is mostly text,
        # can come out larger, and the user should keep their original.
        sections.append(
            _note(
                "No saving to be had",
                "無法再壓縮",
                "This file was already as small as these settings can make it, so the "
                "result is no smaller than the original. Keep the file you started with.",
                "這個檔案在目前設定下已無壓縮空間，輸出結果並未變小，建議保留原始檔案。",
            )
        )
    return {"files": [describe(path)], "report": {"sections": sections}}


# --- bookmarks --------------------------------------------------------------


def _typed_outline(text, page_count):
    """Read '  Title | 12' lines into table-of-contents entries.

    Depth comes from the leading indent, so pasting an outline out of a document
    keeps its shape without anyone having to number the levels.
    """
    # The form sends a `lines` field as a list; a plain string is accepted too.
    lines = text if isinstance(text, list) else str(text or "").splitlines()
    entries = []
    indents = []
    for number, raw in enumerate(lines, start=1):
        if not raw.strip():
            continue
        match = OUTLINE_RE.match(raw)
        if not match:
            raise WorkerError(
                f"line {number} should read 'Title | page', for example 'Introduction | 3'",
                "bad_options",
            )
        indent, title, page_text = match.groups()
        if not title:
            raise WorkerError(f"line {number} has no title", "bad_options")
        page = int(page_text)
        if page < 1 or page > page_count:
            raise WorkerError(
                f"line {number} points at page {page}, but the document has {page_count}",
                "bad_options",
            )
        width = len(indent.expandtabs(4))
        while indents and indents[-1] >= width:
            indents.pop()
        indents.append(width)
        entries.append([len(indents), title, page])
    if not entries:
        raise WorkerError("type at least one bookmark", "bad_options")
    return entries


def _detected_outline(doc, indices, depth):
    """Infer an outline from the typography, biggest text first."""
    body = body_size(doc, indices)
    entries = []
    for index in indices:
        for block in doc[index].get_text("dict").get("blocks", []):
            for text, size, bold in lines_of(block):
                level = heading_level(size, bold, body)
                if level and level <= depth and len(text) <= 120:
                    entries.append([level, text, index + 1])
    return _tidy(entries)


def _tidy(entries):
    """Make the levels legal: a table of contents cannot skip a level."""
    out = []
    previous = 0
    for level, title, page in entries:
        level = min(level, previous + 1)
        out.append([level, title, page])
        previous = level
    return out


def op_bookmark(payload, out_dir):
    """Give the document a navigable outline, typed or read off the headings."""
    item = _one(payload)
    options = payload.get("options") or {}
    source = str(options.get("source") or "auto")
    if source not in {"auto", "typed"}:
        raise WorkerError("unknown bookmark source", "bad_options")

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        if source == "typed":
            entries = _typed_outline(options.get("outline"), doc.page_count)
        else:
            indices = parse_pages(options.get("pages"), doc.page_count)
            entries = _detected_outline(doc, indices, _int(options, "depth", 3, 1, 4))
            if not entries:
                raise WorkerError(
                    "no headings stood out from the body text -- type the outline instead",
                    "no_headings",
                )

        existing = doc.get_toc()
        if not options.get("replace", True) and existing:
            entries = _tidy(existing + entries)
        progress(70, "writing bookmarks")
        doc.set_toc(entries)

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_bookmarked.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
    finally:
        doc.close()

    preview = [[str(e[0]), e[1], str(e[2])] for e in entries[:40]]
    return {
        "files": [describe(path)],
        "report": {
            "sections": [
                _pairs("Result", "結果", [[_t("Bookmarks added", "書籤數"), str(len(entries))]]),
                {
                    "title": _t("Outline", "目錄"),
                    "type": "table",
                    "columns": [_t("Level", "層級"), _t("Title", "標題"), _t("Page", "頁")],
                    "rows": preview,
                },
            ]
        },
    }


OPS = {
    "compress": op_compress,
    "bookmark": op_bookmark,
}


def handle(payload):
    op = payload.get("op")
    if op not in OPS:
        raise WorkerError(f"unknown operation: {op}", "bad_op")
    out_dir = payload.get("outDir")
    if not out_dir:
        raise WorkerError("no output directory", "bad_request")
    items = payload.get("inputs") or []
    if op == "compress" and len(items) > 1:
        result = batch(payload, out_dir, items, op_compress, "compressed.zip")
    else:
        result = OPS[op](payload, out_dir)
    progress(100, "done")
    return result


if __name__ == "__main__":
    run(handle)
