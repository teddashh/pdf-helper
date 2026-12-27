"""Turn a PDF into a deck, one page per slide.

Default slides keep the original rendering. Editable slides reconstruct text
over a text-free rendering only when all glyphs on a page can be verified.
The first selected page defines the deck size.
"""

import os
import shutil
import tempfile

import pymupdf as fitz
from _pdfutil import (
    BOLD,
    CJK_RE,
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    render_page,
    to_page_rect,
    to_visual_rect,
)
from _worker import WorkerError, progress, run
from PIL import Image, ImageChops
from pptx import Presentation
from pptx.dml.color import RGBColor
from pptx.enum.text import MSO_ANCHOR, MSO_AUTO_SIZE
from pptx.oxml.xmlchemy import OxmlElement
from pptx.util import Emu, Pt

EMU_PER_POINT = 12700

# PowerPoint refuses a slide larger than 56 inches on a side.
MAX_SIDE_POINTS = 56 * 72

# python-pptx ships the default template; layout 6 is its empty one.
BLANK_LAYOUT = 6

# python-pptx retains all slide XML and image blobs until save().
MAX_DECK_BOXES = 5000
MAX_DECK_IMAGES = 128 * 1024 * 1024
MAX_PAGE_GLYPHS = 8000
MAX_PAGE_BOXES = 400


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


def _lines(span):
    """A PDF text operation can span lines or independently positioned columns."""
    chars = span["chars"]
    start = 0
    for i in range(1, len(chars)):
        x, y = chars[i][2]
        if abs(y - chars[start][2][1]) > 0.5 or abs(x - chars[i - 1][3][2]) > span["size"] / 4:
            yield chars[start:i]
            start = i
    if chars:
        yield chars[start:]


def _thumbnail(page, dpi):
    pix = render_page(page, dpi=dpi)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def _editable_background(page, picture, dpi, scale, remaining):
    """Never put extracted text over a rendering that still contains its ink."""
    if not remaining or page.first_annot or page.first_widget:
        return []
    spans = page.get_texttrace()
    if not spans or sum(len(s["chars"]) for s in spans) > MAX_PAGE_GLYPHS:
        return []
    paint = page.get_bboxlog()
    if len(spans) * len(paint) > 400_000:
        return []
    runs = []
    glyphs = []
    for span in spans:
        if (
            span["type"] != 0
            or span["opacity"] != 1
            or span.get("layer")
            or span["dir"] != (1, 0)
            or span["wmode"]
            or span.get("bidi_lvl")
            or not 2 <= span["size"] * scale <= 400
            or len(span["color"]) != 3
        ):
            return []
        # Reject later artwork over text before sampling. An opaque mask
        # covering only one digit can leave neighbouring ink inside its box.
        seq = span["seqno"]
        if not 0 <= seq < len(paint) or paint[seq][0] != "fill-text":
            return []
        bounds = fitz.Rect(span["bbox"])
        for kind, box in paint[seq + 1 :]:
            if kind != "fill-text" and bounds.intersects(box):
                return []
        for chars in _lines(span):
            text = "".join(chr(c[0]) for c in chars)
            if not text.strip():
                continue
            if (
                not text.isprintable()
                or "\ufffd" in text
                or len(runs) >= min(remaining, MAX_PAGE_BOXES)
            ):
                return []
            rect = fitz.Rect(chars[0][3])
            for code, gid, _, box in chars:
                rect |= fitz.Rect(box)
                if chr(code).isspace():
                    continue
                visual = to_visual_rect(page, box)
                if gid <= 0 or visual.is_empty or not page.rect.contains(visual):
                    return []
                glyphs.append(visual)
            # Overlapping text can make a hidden run appear to contribute ink
            # when a later caption is drawn on top of a masking rectangle.
            for _, _, previous in runs:
                if (
                    min(rect.x1, previous.x1) - max(rect.x0, previous.x0) > 1
                    and min(rect.y1, previous.y1) - max(rect.y0, previous.y0) > 1
                ):
                    return []
            runs.append((text, span, rect))
    if not runs:
        return []

    # Work on a single disposable page. Transparent redaction retains raster
    # artwork, fills and vector strokes. Verify that text removal actually
    # changed the visible pixels of every glyph (e.g. white-on-white or covered
    # content must not become editable or appear in speaker notes).
    with fitz.open() as tmp:
        tmp.insert_pdf(
            page.parent,
            from_page=page.number,
            to_page=page.number,
            links=False,
            annots=False,
        )
        back = tmp[0]
        back.add_redact_annot(to_page_rect(back, back.rect), fill=False, cross_out=False)
        if not back.apply_redactions(images=0, graphics=0, text=0) or back.get_texttrace():
            return []
        check_dpi = min(144, int(1800 * 72 / max(page.rect.width, page.rect.height)))
        if check_dpi < 36 or back.rect != page.rect:
            return []
        diff = ImageChops.difference(_thumbnail(page, check_dpi), _thumbnail(back, check_dpi))
        zoom = fitz.Matrix(check_dpi / 72, check_dpi / 72)
        for box in glyphs:
            # Outward rounding includes boundary pixels from adjacent glyphs.
            left, top, right, bottom = (box * zoom).irect
            if right - left <= 2 or bottom - top <= 2:
                return []
            patch = diff.crop((left + 1, top + 1, right - 1, bottom - 1))
            if max(hi for _, hi in patch.getextrema()) < 24:
                return []
        render_page(back, dpi=dpi).save(picture)
    return runs


def _add_textbox(slide, page, placement, text, span, rect):
    # DrawingML rotates around the box centre, whereas the PDF rotates the
    # entire page. Position the centre in the fitted, rotated page first.
    left, top, width, _ = placement
    factor = width / page.rect.width
    visual = to_visual_rect(page, rect)
    x = left + (visual.x0 + visual.x1 - rect.width) * factor / 2
    y = top + (visual.y0 + visual.y1 - rect.height) * factor / 2
    shape = slide.shapes.add_textbox(
        int(x), int(y), int(rect.width * factor), int(rect.height * factor)
    )
    shape.rotation = page.rotation
    frame = shape.text_frame
    frame.auto_size = MSO_AUTO_SIZE.NONE
    frame.word_wrap = False
    frame.vertical_anchor = MSO_ANCHOR.MIDDLE
    frame.margin_left = frame.margin_right = frame.margin_top = frame.margin_bottom = 0
    para = frame.paragraphs[0]
    para.space_before = para.space_after = 0
    run = para.add_run()
    run.text = text
    font = run.font
    font.size = Pt(span["size"] * factor / EMU_PER_POINT)
    font.bold = bool(span["flags"] & BOLD)
    font.italic = bool(span["flags"] & fitz.TEXT_FONT_ITALIC)
    font.color.rgb = RGBColor(*(round(max(0, min(1, value)) * 255) for value in span["color"]))
    family = span["font"].split("+")[-1].split("-")[0]
    if not family.isprintable() or len(family) > 64:
        family = "Arial"
    font.name = {
        "Helvetica": "Arial",
        "Times": "Times New Roman",
        "Courier": "Courier New",
    }.get(family, family or "Arial")
    if CJK_RE.search(text):
        # python-pptx exposes only the Latin typeface. Set DrawingML's East
        # Asian typeface explicitly so PowerPoint won't use the theme default.
        east = OxmlElement("a:ea")
        east.set("typeface", "Microsoft JhengHei" if family == "Fangti" else font.name)
        run._r.get_or_add_rPr().append(east)


def op_from_pdf(payload, out_dir):
    """Render each page of a PDF onto a slide."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    item = items[0]
    options = payload.get("options") or {}
    dpi = _int(options, "dpi", 150, 72, 300)
    notes = options.get("notes", True)
    editable = options.get("editableText") is True

    doc = open_pdf(item.get("path"), item.get("password"))
    scratch = tempfile.mkdtemp(prefix="slides-")
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        if editable and len(indices) > 500:
            raise WorkerError("select up to 500 pages per editable deck", "render_limit")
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
        fallback = []
        # Single-page copies do not preserve a document's layer visibility.
        remaining = 0 if editable and doc.get_ocgs() else MAX_DECK_BOXES
        image_bytes = 0
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 90), f"page {index + 1}")
            page = doc[index]
            picture = os.path.join(scratch, f"{index}.png")
            placement = _fit(page.rect, first.width, first.height)
            runs = []
            if editable:
                scale = placement[2] / page.rect.width / EMU_PER_POINT
                try:
                    runs = _editable_background(page, picture, dpi, scale, remaining)
                except (ValueError, RuntimeError, OverflowError):
                    # Unsupported drawing or font data can still render intact.
                    runs = []
                if not runs:
                    fallback.append(str(index + 1))
                remaining -= len(runs)
            if not runs:
                render_page(page, dpi=dpi).save(picture)
            image_bytes += os.path.getsize(picture)
            if editable and image_bytes > MAX_DECK_IMAGES:
                raise WorkerError(
                    "slide images exceed 128 MiB, reduce dpi or select fewer pages",
                    "render_limit",
                )
            slide = deck.slides.add_slide(layout)
            slide.shapes.add_picture(picture, *placement)
            os.unlink(picture)
            for line in runs:
                _add_textbox(slide, page, placement, *line)
            if notes:
                text = "\n".join(run[0] for run in runs) if editable else page.get_text().strip()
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
            _pairs(
                "Speaker notes",
                "備忘稿",
                [[_t("Slides with notes", "含備忘稿"), str(noted)]],
            )
        )
    if editable:
        sections.append(
            _pairs(
                "Editable text",
                "可編輯文字",
                [
                    [
                        _t("Slides with editable text", "可編輯投影片數"),
                        str(len(indices) - len(fallback)),
                    ],
                    [
                        _t("Picture-only pages", "僅保留圖片的原頁碼"),
                        ", ".join(fallback) or "—",
                    ],
                ],
            )
        )
        note = _t(
            "Check spacing and fonts in PowerPoint. Scans, complex layouts and pages with "
            "unverified text stay pictures without speaker notes.",
            "請在 PowerPoint 確認間距與字型。掃描頁、複雜版面與無法確認文字可見性的頁面保留為圖片，不附備忘稿。",
        )
    else:
        note = _t(
            "Each slide holds a picture of the page, so the words on it cannot be edited."
            + (" The text is in the speaker notes." if notes else ""),
            "每張投影片是該頁的圖片，頁面上的文字無法編輯。"
            + ("文字改放在備忘稿中。" if notes else ""),
        )
    sections.append({"title": _t("Note", "說明"), "type": "note", "text": note})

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
