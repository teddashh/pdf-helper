"""Convert between PDF, images and Markdown.

Everything here is done by PyMuPDF alone. The Office-backed directions
(Word, slides, spreadsheets) live elsewhere and are not built yet.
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
    render_page,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}
MM = 72.0 / 25.4

# 150 dpi is a readable screen image; past 600 a single A4 page is a hundred
# megabytes of pixels, which is a memory error dressed up as an option.
DPI_MIN, DPI_MAX = 36, 600

PAPER = {"a4": (595, 842), "letter": (612, 792), "legal": (612, 1008), "a3": (842, 1191)}

# PyMuPDF span flags: bit 4 is the synthetic/real bold marker.


def _items(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    return items


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _int(options, key, default, low, high):
    try:
        value = int(options.get(key, default))
    except (TypeError, ValueError):
        raise WorkerError(f"'{key}' must be a number", "bad_options") from None
    return max(low, min(high, value))


# --- PDF -> images ----------------------------------------------------------


def op_to_image(payload, out_dir):
    """Render each page as a picture."""
    item = _items(payload)[0]
    options = payload.get("options") or {}
    dpi = _int(options, "dpi", 150, DPI_MIN, DPI_MAX)
    fmt = str(options.get("format") or "png").lower()
    if fmt not in {"png", "jpg"}:
        raise WorkerError("unsupported image format", "bad_options")

    stem = _stem(item.get("name"))
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        files = []
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 95), f"page {index + 1}/{len(indices)}")
            # JPEG has no alpha channel, so never ask for one; a transparent
            # PNG of a white page is also rarely what anyone wants.
            pixmap = render_page(doc[index], dpi=dpi, alpha=False)
            path = out_path(out_dir, f"{stem}_p{index + 1:03d}.{fmt}")
            if fmt == "jpg":
                pixmap.save(path, jpg_quality=_int(options, "quality", 90, 40, 100))
            else:
                pixmap.save(path)
            files.append(describe(path))
        return {
            "files": files,
            "report": {
                "sections": [
                    _pairs(
                        "Result",
                        "結果",
                        [
                            [_t("Pages rendered", "已輸出頁數"), str(len(files))],
                            [_t("Resolution", "解析度"), f"{dpi} dpi"],
                        ],
                    )
                ]
            },
        }
    finally:
        doc.close()


# --- images -> PDF ----------------------------------------------------------


def _open_image(item):
    """Open an image as a one-page document. A PDF opens fine, so reject it."""
    path = item.get("path")
    name = os.path.basename(str(item.get("name") or path or "file"))
    if not path or not os.path.isfile(path):
        raise WorkerError("the file is missing", "missing_input")
    try:
        image = fitz.open(path)
    except Exception as exc:
        raise WorkerError(f"'{name}' is not a readable image", "bad_image") from exc
    if image.is_pdf:
        image.close()
        raise WorkerError(f"'{name}' is a PDF, not an image", "bad_image")
    return image


def op_from_images(payload, out_dir):
    """Combine images into one PDF, in the order they were given."""
    options = payload.get("options") or {}
    paper = str(options.get("pageSize") or "auto").lower()
    if paper != "auto" and paper not in PAPER:
        raise WorkerError("unsupported paper size", "bad_options")
    margin = _int(options, "margin", 0, 0, 50) * MM

    items = _items(payload)
    out = fitz.open()
    try:
        for position, item in enumerate(items):
            progress(int(position / len(items) * 95), os.path.basename(str(item.get("name") or "")))
            image = _open_image(item)
            try:
                # convert_to_pdf sizes the page from the image at 96 dpi, so a
                # 1920px screenshot lands at a sensible 1440pt rather than
                # being read as if every pixel were a typographic point.
                as_pdf = fitz.open("pdf", image.convert_to_pdf())
            finally:
                image.close()
            try:
                if paper == "auto" and not margin:
                    out.insert_pdf(as_pdf)
                    continue
                source = as_pdf[0].rect
                if paper == "auto":
                    width, height = source.width + margin * 2, source.height + margin * 2
                else:
                    width, height = PAPER[paper]
                    # Match the paper to the picture rather than making the
                    # user pick portrait or landscape for every batch.
                    if source.width > source.height:
                        width, height = height, width
                page = out.new_page(width=width, height=height)
                box = fitz.Rect(margin, margin, width - margin, height - margin)
                page.show_pdf_page(box, as_pdf, 0, keep_proportion=True)
            finally:
                as_pdf.close()

        if not out.page_count:
            raise WorkerError("no images to combine", "no_input")
        path = out_path(out_dir, force_suffix(options.get("outputName") or "images.pdf", "pdf"))
        out.save(path, **SAVE)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [
                    _pairs("Result", "結果", [[_t("Pages written", "輸出頁數"), str(out.page_count)]])
                ]
            },
        }
    finally:
        out.close()


# --- PDF -> Markdown --------------------------------------------------------


def op_to_markdown(payload, out_dir):
    """Convert the text to Markdown, keeping headings and tables."""
    item = _items(payload)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        blocks, table_count, body = _docmodel.from_pdf(
            doc,
            indices,
            want_tables=bool(options.get("tables", True)),
            on_page=lambda count, index: progress(
                int(count / len(indices) * 90), f"page {index + 1}"
            ),
        )
        markdown = _docmodel.to_markdown(blocks)
        name = force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}.md", "md")
        path = out_path(out_dir, name)
        with open(path, "w", encoding="utf-8") as handle:
            handle.write(markdown)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [
                    _pairs(
                        "Result",
                        "結果",
                        [
                            [_t("Pages converted", "轉換頁數"), str(len(indices))],
                            [_t("Tables found", "偵測到的表格"), str(table_count)],
                            [_t("Body text size", "內文字級"), f"{body} pt"],
                        ],
                    )
                ]
            },
        }
    finally:
        doc.close()


OPS = {
    "to-image": op_to_image,
    "from-images": op_from_images,
    "to-markdown": op_to_markdown,
}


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
