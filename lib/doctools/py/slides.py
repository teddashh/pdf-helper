"""Turn a PDF into a deck, one page per slide.

A PDF page has no notion of a title or a bullet, so nothing here pretends to
recover an editable slide: each page is rendered and placed as the slide's
picture. What can be carried across honestly is the text, which goes into the
speaker notes -- that keeps the deck searchable and gives whoever presents it
something to read from.

The slide size is taken from the first page so a deck that was printed to PDF
comes back the shape it started, rather than being squeezed into 4:3.
"""

import os
import shutil
import tempfile

from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    render_page,
)
from _worker import WorkerError, progress, run
from pptx import Presentation
from pptx.util import Emu

EMU_PER_POINT = 12700

# PowerPoint refuses a slide larger than 56 inches on a side.
MAX_SIDE_POINTS = 56 * 72

# python-pptx ships the default template; layout 6 is its empty one.
BLANK_LAYOUT = 6


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _int(options, key, default, low, high):
    try:
        value = int(options.get(key, default))
    except (TypeError, ValueError):
        raise WorkerError(f"'{key}' must be a number", "bad_options") from None
    return max(low, min(high, value))


def _fit(page_rect, slide_width, slide_height):
    """Where to put a page on the slide, keeping its shape.

    Pages of one size are the normal case and land edge to edge. A page of a
    different shape -- a landscape chart in a portrait report -- is centred at
    the largest size that still fits, rather than stretched to the corners.
    """
    scale = min(slide_width / page_rect.width, slide_height / page_rect.height)
    width = page_rect.width * scale
    height = page_rect.height * scale
    return (
        Emu(int((slide_width - width) / 2 * EMU_PER_POINT)),
        Emu(int((slide_height - height) / 2 * EMU_PER_POINT)),
        Emu(int(width * EMU_PER_POINT)),
        Emu(int(height * EMU_PER_POINT)),
    )


def op_from_pdf(payload, out_dir):
    """Render each page of a PDF onto a slide."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    item = items[0]
    options = payload.get("options") or {}
    dpi = _int(options, "dpi", 150, 72, 300)
    notes = options.get("notes", True)

    doc = open_pdf(item.get("path"), item.get("password"))
    scratch = tempfile.mkdtemp(prefix="slides-")
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        first = doc[indices[0]].rect
        if max(first.width, first.height) > MAX_SIDE_POINTS:
            raise WorkerError(
                "these pages are too large to be slides -- shrink the PDF first",
                "page_too_big",
            )

        deck = Presentation()
        deck.slide_width = Emu(int(first.width * EMU_PER_POINT))
        deck.slide_height = Emu(int(first.height * EMU_PER_POINT))
        layout = deck.slide_layouts[BLANK_LAYOUT]

        noted = 0
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 90), f"page {index + 1}")
            page = doc[index]
            picture = os.path.join(scratch, f"{index}.png")
            render_page(page, dpi=dpi).save(picture)

            slide = deck.slides.add_slide(layout)
            slide.shapes.add_picture(picture, *_fit(page.rect, first.width, first.height))
            if notes:
                text = page.get_text().strip()
                if text:
                    slide.notes_slide.notes_text_frame.text = text
                    noted += 1

        progress(94, "writing")
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}.pptx", "pptx"),
        )
        deck.save(path)
    finally:
        doc.close()
        shutil.rmtree(scratch, ignore_errors=True)

    shape = _t(
        f"{round(first.width / 72, 2)} x {round(first.height / 72, 2)} in",
        f"{round(first.width / 72, 2)} x {round(first.height / 72, 2)} 英寸",
    )
    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Slides", "投影片數"), str(len(indices))],
                [_t("Slide size", "投影片尺寸"), shape],
                [_t("Rendered at", "輸出解析度"), f"{dpi} dpi"],
            ],
        )
    ]
    if notes:
        sections.append(
            _pairs("Speaker notes", "備忘稿", [[_t("Slides with notes", "含備忘稿"), str(noted)]])
        )
    sections.append(
        {
            "title": _t("Note", "說明"),
            "type": "note",
            "text": _t(
                "Each slide holds a picture of the page, so the deck looks exactly "
                "like the PDF but the words on it cannot be edited. The text is in "
                "the speaker notes instead.",
                "每張投影片是該頁的圖片，因此外觀與 PDF 完全相同，但頁面上的文字無法編輯；"
                "文字改放在備忘稿中。",
            ),
        }
    )

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"from_pdf": op_from_pdf}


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
