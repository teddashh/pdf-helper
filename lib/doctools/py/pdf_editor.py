"""Editing a page directly: text, shapes, highlights and signatures.

Two halves. `open` hands the browser a picture of each page to drag things onto,
plus where every piece of text already on it sits -- which is what lets a reader
click a line and change it. `apply` takes back a list of items in page
coordinates and draws them, so the browser only has to say what goes where.

Changing text that is already there is not editing it in place, because a PDF
has no paragraphs to reflow. It is done as a real redaction that deletes the old
glyphs, followed by new text drawn in the space they left. That distinction is
the whole point: a white box drawn over a paragraph hides nothing, because the
words underneath are still in the file and still come out of a copy and paste.
"""

import io
import json
import math
import os
import re
from collections import Counter

import pymupdf as fitz
from _pdfutil import (
    describe,
    discard_redacted_thumbnails,
    font_for,
    force_suffix,
    open_pdf,
    out_path,
    render_page,
    to_page_point,
    to_page_rect,
    to_visual_rect,
)
from _worker import WorkerError, progress, run
from PIL import Image

SAVE = {"garbage": 4, "deflate": True}

# Enough to read and to place things accurately, without a hundred-page
# document turning into a hundred megabytes of PNG.
PREVIEW_DPI = 110
MAX_PREVIEW_PAGES = 100
MAX_SPANS = 800
MAX_ITEMS = 2000

# Below this the replacement text is too small to read, so it is reported as
# not fitting rather than shrunk into invisibility.
MIN_FONT = 5.0

HIGHLIGHT_OPACITY = 0.35

ALIGN = {
    "left": fitz.TEXT_ALIGN_LEFT,
    "center": fitz.TEXT_ALIGN_CENTER,
    "right": fitz.TEXT_ALIGN_RIGHT,
    "justify": fitz.TEXT_ALIGN_JUSTIFY,
}

HEX_RE = re.compile(r"^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


def _colour(value, default=None):
    if value in (None, ""):
        if default is None:
            raise WorkerError("an item has no colour", "bad_item")
        return default
    found = HEX_RE.match(str(value))
    if not found:
        raise WorkerError(f"'{value}' is not a colour", "bad_item")
    digits = found.group(1)
    if len(digits) == 3:
        digits = "".join(character * 2 for character in digits)
    return tuple(int(digits[at : at + 2], 16) / 255 for at in (0, 2, 4))


def _number(item, key, default=None):
    value = item.get(key, default)
    if value is None:
        raise WorkerError(f"an item on the page is missing '{key}'", "bad_item")
    try:
        number = float(value)
    except (TypeError, ValueError):
        raise WorkerError(f"'{key}' has to be a number, and is '{value}'", "bad_item") from None
    if not math.isfinite(number):
        raise WorkerError(f"'{key}' has to be a number", "bad_item")
    return number


def _rect(item, page=None):
    box = fitz.Rect(
        _number(item, "x"),
        _number(item, "y"),
        _number(item, "x") + _number(item, "w"),
        _number(item, "y") + _number(item, "h"),
    )
    box.normalize()
    if box.is_empty:
        raise WorkerError("an item on the page has no width or height", "bad_item")
    return to_page_rect(page, box) if page is not None else box


def _split_inputs(payload):
    """Sort the uploads into the document and the pictures placed on it."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    pdfs = [i for i in items if str(i.get("kind") or "").lower() == "pdf"]
    if not pdfs:
        raise WorkerError("choose the PDF you want to edit", "no_pdf")
    if len(pdfs) > 1:
        raise WorkerError("edit one PDF at a time", "too_many_pdfs")
    return pdfs[0], [i for i in items if i is not pdfs[0]]


# --- opening a document for editing ------------------------------------------


def _spans(page):
    """Every piece of text on the page, with where it sits and how it is set."""
    found = []
    for block in page.get_text("dict").get("blocks", []):
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                text = span.get("text") or ""
                if not text.strip():
                    continue
                box = to_visual_rect(page, span.get("bbox"))
                colour = int(span.get("color") or 0)
                found.append({
                    "text": text,
                    "x": round(box.x0, 2),
                    "y": round(box.y0, 2),
                    "w": round(box.width, 2),
                    "h": round(box.height, 2),
                    "size": round(span.get("size") or 0, 2),
                    "colour": "#%06x" % (colour & 0xFFFFFF),
                })
                if len(found) >= MAX_SPANS:
                    return found
    return found


def op_open(payload, out_dir):
    """A picture of each page, and where the text on it is."""
    item, _ = _split_inputs(payload)
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        shown = min(doc.page_count, MAX_PREVIEW_PAGES)
        files = []
        pages = []
        for index in range(shown):
            progress(int(index / shown * 90), f"page {index + 1}/{shown}")
            page = doc[index]
            name = f"page-{index + 1}.png"
            render_page(page, dpi=PREVIEW_DPI, alpha=False).save(out_path(out_dir, name))
            files.append(describe(out_path(out_dir, name)))
            pages.append({
                "number": index + 1,
                "width": round(page.rect.width, 2),
                "height": round(page.rect.height, 2),
                "image": name,
                "text": _spans(page),
            })

        layout = out_path(out_dir, "layout.json")
        with open(layout, "w", encoding="utf-8") as handle:
            json.dump({"pages": pages, "pageCount": doc.page_count}, handle, ensure_ascii=False)
        files.append(describe(layout))

        sections = [
            _pairs("Result", "結果", [
                [_t("Pages", "頁數"), str(doc.page_count)],
                [_t("Ready to edit", "可編輯頁數"), str(shown)],
            ])
        ]
        if shown < doc.page_count:
            sections.append({
                "title": _t("Only the first pages are shown", "僅顯示前段頁面"),
                "type": "note",
                "text": _t(
                    f"The editor lays out the first {MAX_PREVIEW_PAGES} pages of a "
                    f"document. This one has {doc.page_count}, so split it first to "
                    "reach the rest.",
                    f"編輯器一次可處理前 {MAX_PREVIEW_PAGES} 頁，本文件共 "
                    f"{doc.page_count} 頁；其餘頁面請先分割檔案後再編輯。",
                ),
            })
        return {"files": files, "report": {"sections": sections}}
    finally:
        doc.close()


# --- drawing what came back --------------------------------------------------


def _write(page, item, missed):
    """Text set into its box, shrinking only as far as it stays readable."""
    text = str(item.get("text") or "").strip()
    if not text:
        return
    box = _rect(item, page)
    size = _number(item, "size", 12)
    colour = _colour(item.get("colour"), (0, 0, 0))
    align = ALIGN.get(str(item.get("align") or "left"))
    if align is None:
        raise WorkerError(f"'{item.get('align')}' is not an alignment", "bad_item")
    font = font_for(text)
    # insert_textbox draws nothing at all and returns a negative number when the
    # text will not fit, so the size comes down until it does rather than the
    # tail being lost without anybody noticing.
    while size >= MIN_FONT:
        if page.insert_textbox(
            box,
            text,
            fontname=font,
            fontsize=size,
            color=colour,
            align=align,
            rotate=page.rotation,
        ) >= 0:
            return
        size -= 0.5
    missed.append((page.number + 1, text))


def _picture(item, images):
    """The upload an image item points at, as PNG bytes."""
    at = int(_number(item, "image", 0))
    if at < 0 or at >= len(images):
        raise WorkerError("a picture was placed that was not uploaded with it", "bad_item")
    path = images[at].get("path")
    name = os.path.basename(str(images[at].get("name") or "the picture"))
    try:
        picture = Image.open(path)
        picture.load()
    except Exception as exc:
        raise WorkerError(f"'{name}' could not be read as an image", "bad_image") from exc
    buffer = io.BytesIO()
    picture.convert("RGBA").save(buffer, format="PNG")
    return buffer.getvalue()


def _place(page, item, images, missed):
    kind = str(item.get("type") or "")
    if kind == "text":
        _write(page, item, missed)
    elif kind == "highlight":
        # A marker pen goes over the words and leaves them readable, which is
        # a translucent fill and no outline.
        page.draw_rect(
            _rect(item, page), color=None, fill=_colour(item.get("colour"), (1, 0.92, 0.23)),
            fill_opacity=HIGHLIGHT_OPACITY,
        )
    elif kind in ("rect", "ellipse"):
        draw = page.draw_rect if kind == "rect" else page.draw_oval
        fill = _colour(item["fill"]) if item.get("fill") else None
        draw(
            _rect(item, page), color=_colour(item.get("colour"), (0, 0, 0)), fill=fill,
            width=_number(item, "width", 1.5),
        )
    elif kind == "line":
        page.draw_line(
            to_page_point(page, fitz.Point(_number(item, "x"), _number(item, "y"))),
            to_page_point(page, fitz.Point(_number(item, "x2"), _number(item, "y2"))),
            color=_colour(item.get("colour"), (0, 0, 0)),
            width=_number(item, "width", 1.5),
        )
    elif kind == "image":
        page.insert_image(
            _rect(item, page),
            stream=_picture(item, images),
            overlay=True,
            keep_proportion=True,
            rotate=page.rotation,
        )
    else:
        raise WorkerError(f"'{kind}' is not something the editor can draw", "bad_item")


def op_apply(payload, out_dir):
    """Draw the items the editor placed, and save the result."""
    options = payload.get("options") or {}
    pdf_item, images = _split_inputs(payload)

    items = options.get("items")
    if not isinstance(items, list) or not items:
        raise WorkerError("nothing was placed on the page", "no_items")
    if len(items) > MAX_ITEMS:
        raise WorkerError(f"the editor handles up to {MAX_ITEMS} items at a time", "too_many_items")

    doc = open_pdf(pdf_item.get("path"), pdf_item.get("password"))
    try:
        by_page = {}
        for item in items:
            if not isinstance(item, dict):
                raise WorkerError("an item on the page is malformed", "bad_item")
            number = int(_number(item, "page"))
            if number < 1 or number > doc.page_count:
                raise WorkerError(f"there is no page {number} in this document", "bad_item")
            by_page.setdefault(number - 1, []).append(item)

        redacted = set()
        drawn = Counter()
        missed = []
        for count, index in enumerate(sorted(by_page)):
            progress(int(count / len(by_page) * 90), f"page {index + 1}")
            page = doc[index]
            group = by_page[index]

            erased = [i for i in group if str(i.get("type")) == "erase"]
            for item in erased:
                page.add_redact_annot(_rect(item, page), fill=(1, 1, 1))
            if erased:
                # This is the step that really deletes the old glyphs, and it
                # wipes everything inside its rectangles -- so it has to happen
                # before anything new is drawn on top.
                page.apply_redactions()
                redacted.add(page.xref)
                drawn["erase"] += len(erased)

            for item in group:
                if str(item.get("type")) == "erase":
                    continue
                _place(page, item, images, missed)
                drawn[str(item.get("type"))] += 1

        progress(94, "writing")
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(pdf_item.get('name'))}_edited.pdf", "pdf"),
        )
        discard_redacted_thumbnails(doc, redacted)
        doc.save(path, **SAVE)
    finally:
        doc.close()

    names = {
        "text": _t("Text added", "新增文字"),
        "erase": _t("Areas erased", "刪除區塊"),
        "highlight": _t("Highlights", "螢光標記"),
        "rect": _t("Rectangles", "矩形"),
        "ellipse": _t("Ellipses", "橢圓"),
        "line": _t("Lines", "線條"),
        "image": _t("Pictures", "圖片"),
    }
    rows = [[_t("Pages changed", "變更頁數"), str(len(by_page))]]
    rows += [[names[kind], str(drawn[kind])] for kind in names if drawn.get(kind)]
    sections = [_pairs("Result", "結果", rows)]

    if drawn.get("erase"):
        sections.append({
            "title": _t("What erasing did", "刪除方式說明"),
            "type": "note",
            "text": _t(
                "Erased areas were redacted, so the words that were there are gone "
                "from the file rather than covered over. Anything else that sat "
                "inside those rectangles went with them.",
                "刪除區塊採真實移除（redaction），原有文字已自檔案中刪去，並非以白框"
                "覆蓋；該範圍內的其他內容亦一併移除。",
            ),
        })
    if missed:
        listed = "、".join(sorted({f"第 {page} 頁" for page, _ in missed}))
        sections.append({
            "title": _t("Some text did not fit", "部分文字放不下"),
            "type": "note",
            "text": _t(
                f"{len(missed)} text boxes were too small for what was typed in "
                f"them, even at {MIN_FONT:g}pt, so they were left out rather than "
                "written off the edge. Make the box bigger and apply again.",
                f"有 {len(missed)} 個文字方塊即使縮到 {MIN_FONT:g}pt 仍放不下所輸入的"
                f"文字（{listed}），因此未寫入，以免超出範圍。請放大方塊後重新套用。",
            ),
        })

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"open": op_open, "apply": op_apply}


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
