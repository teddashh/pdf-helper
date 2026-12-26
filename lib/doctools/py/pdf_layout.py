"""Page furniture and re-layout: watermarks, page numbers, N-up, paper size.

Everything here draws onto pages or rebuilds them at a different size. The
document's own content is never re-flowed -- pages are placed as whole units,
so nothing about the original can shift.
"""

import math
import os
import re
import tempfile
from datetime import datetime
from pathlib import Path
from zoneinfo import ZoneInfo

import pdf_flatten
import pdf_hidden_images
import pymupdf as fitz
from _pdfutil import (
    describe,
    font_for,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    show_visual_page,
    to_page_point,
    to_page_rect,
    unique_out_path,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}
MM = 72.0 / 25.4

PAPER = {"a4": (595, 842), "letter": (612, 792), "legal": (612, 1008), "a3": (842, 1191)}

COLOURS = {
    "grey": (0.5, 0.5, 0.5),
    "red": (0.8, 0.1, 0.1),
    "blue": (0.1, 0.3, 0.7),
    "black": (0, 0, 0),
}

# How many columns and rows each "pages per sheet" choice lays out, and whether
# the sheet is turned on its side to hold them.
NUP_GRID = {2: (2, 1, True), 4: (2, 2, False), 6: (2, 3, False), 8: (2, 4, False), 9: (3, 3, False), 16: (4, 4, False)}

SLOTS = (
    ("headerLeft", "top", "left"),
    ("headerCenter", "top", "center"),
    ("headerRight", "top", "right"),
    ("footerLeft", "bottom", "left"),
    ("footerCenter", "bottom", "center"),
    ("footerRight", "bottom", "right"),
)
TOKENS = {"n", "total", "date", "time", "title", "filename"}
TOKEN_RE = re.compile(r"\{([^{}]+)\}")


def _items(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    return items


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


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


def _fit_length(rect, angle):
    """The longest line at `angle` degrees that still fits inside the page."""
    radians = math.radians(angle)
    across, down = abs(math.cos(radians)), abs(math.sin(radians))
    limit = min(
        rect.width / across if across > 1e-6 else float("inf"),
        rect.height / down if down > 1e-6 else float("inf"),
    )
    return limit * 0.85


def _paper(name):
    key = str(name or "a4").lower()
    if key not in PAPER:
        raise WorkerError("unsupported paper size", "bad_options")
    return PAPER[key]


def _result(path, rows):
    return {"files": [describe(path)], "report": {"sections": [_pairs("Result", "結果", rows)]}}


def _output_name(options, items, item, suffix):
    """A chosen name only makes sense for one file; a batch keeps its own names."""
    chosen = options.get("outputName")
    if chosen and len(items) == 1:
        return force_suffix(chosen, "pdf")
    return f"{_stem(item.get('name'))}_{suffix}.pdf"


# --- watermark --------------------------------------------------------------


def _stamp_page(page, text, font, options):
    colour = COLOURS.get(str(options.get("colour") or "grey"), COLOURS["grey"])
    opacity = _int(options, "opacity", 15, 3, 100) / 100
    angle = _int(options, "angle", 45, -90, 90)
    rect = page.rect

    if str(options.get("layout") or "diagonal") == "tiled":
        size = _int(options, "size", 24, 6, 200)
        width = fitz.get_text_length(text, fontname=font, fontsize=size)
        step_x, step_y = width + size * 2, size * 5
        y = rect.y0 + step_y / 2
        while y < rect.y1:
            x = rect.x0 + size
            while x < rect.x1:
                point = to_page_point(page, fitz.Point(x, y))
                page.insert_text(
                    point, text, fontname=font, fontsize=size, color=colour,
                    fill_opacity=opacity,
                    rotate=page.rotation,
                    morph=(point, fitz.Matrix(angle)),
                )
                x += step_x
            y += step_y
        return

    size = _int(options, "size", 0, 0, 400)
    if not size:
        # Rotated text of length L covers L·cos θ across the page and L·sin θ
        # down it, so sizing to the page width alone leaves a diagonal
        # watermark about a third too small.
        unit = fitz.get_text_length(text, fontname=font, fontsize=100) or 1
        size = max(8, int(_fit_length(rect, angle) / unit * 100))
    width = fitz.get_text_length(text, fontname=font, fontsize=size)
    visual_centre = fitz.Point(rect.x0 + rect.width / 2, rect.y0 + rect.height / 2)
    visual_start = fitz.Point(visual_centre.x - width / 2, visual_centre.y + size * 0.35)
    centre = to_page_point(page, visual_centre)
    start = to_page_point(page, visual_start)
    page.insert_text(
        start, text, fontname=font, fontsize=size, color=colour,
        fill_opacity=opacity,
        rotate=page.rotation,
        morph=(centre, fitz.Matrix(angle)),
    )


def _watermark_logo(item, options):
    """Decode a single uploaded logo once. Never resolve an asset path from options."""
    from pdf_stamp import _as_png, _fade, _turn
    from PIL import Image, ImageOps

    def mm(key, default, minimum):
        value = options.get(key, default)
        if type(value) not in (int, float) or not minimum <= value <= 200:
            raise WorkerError(f"'{key}' must be between {minimum} and 200 mm", "bad_options")
        return value * MM

    size = mm("size_mm", 60, 10)
    gap = mm("gap_mm", 30, 0)
    try:
        with Image.open(item["path"], formats=("PNG", "JPEG", "BMP", "WEBP", "TIFF", "GIF")) as source:
            if source.width * source.height > 16_000_000 or max(source.size) > 10_000:
                raise WorkerError("watermark image exceeds 16 MP or 10000 pixels per side", "bad_image")
            if getattr(source, "is_animated", False):
                raise WorkerError("use a still, single-frame watermark image", "bad_image")
            # Even at the maximum physical size this preserves 300 DPI and
            # bounds the diagonal bitmap allocated by rotate(expand=True).
            source.thumbnail((2400, 2400))
            image = ImageOps.exif_transpose(source).convert("RGBA")
    except WorkerError:
        raise
    except Exception as exc:
        raise WorkerError("could not read the watermark image", "bad_image") from exc
    image.info.clear()
    image = _fade(image, _int(options, "opacity", 15, 3, 100))
    if not image.getchannel("A").getbbox():
        raise WorkerError("the watermark image is transparent", "bad_image")
    # Match the text watermark angle. Size describes the unrotated long edge.
    scale = size / max(image.size)
    image = _turn(image, -_int(options, "angle", 45, -90, 90))
    return _as_png(image), image.width * scale, image.height * scale, gap


def _place_logo(page, logo, tiled, xref, remaining):
    """Centre a grid of complete logos, reusing a single PDF image per document."""
    png, width, height, gap = logo
    rect = page.rect
    scale = min(1, rect.width / width, rect.height / height)
    width, height = width * scale, height * scale
    dx, dy = width + gap, height + gap
    columns = max(1, math.floor((rect.width + gap) / dx)) if tiled else 1
    rows = max(1, math.floor((rect.height + gap) / dy)) if tiled else 1
    count = columns * rows
    if count > min(1000, remaining):
        raise WorkerError("too many tiles; increase image size or gap, or select fewer pages", "bad_options")
    left = rect.x0 + (rect.width - columns * dx + gap) / 2
    top = rect.y0 + (rect.height - rows * dy + gap) / 2
    for row in range(rows):
        y = top + row * dy
        for column in range(columns):
            x = left + column * dx
            box = to_page_rect(page, fitz.Rect(x, y, x + width, y + height))
            xref = page.insert_image(box, xref=xref, stream=None if xref else png, rotate=page.rotation)
    return xref, remaining - count


def op_watermark(payload, out_dir):
    """Stamp text or one uploaded image across a batch of PDFs."""
    options = payload.get("options") or {}
    items = _items(payload)
    mode = options.get("mode", "text")
    text = str(options.get("text") or "").strip()
    logo = None
    if mode == "image":
        images = [item for item in items if item.get("kind") != "pdf"]
        items = [item for item in items if item.get("kind") == "pdf"]
        if len(images) != 1 or not items:
            raise WorkerError("add one image and at least one PDF", "bad_options")
        logo = _watermark_logo(images[0], options)
    elif mode == "text" and text:
        font = font_for(text)
    else:
        raise WorkerError("type the watermark text", "bad_options")

    files = []
    flatten = options.get("flatten", False)
    if not isinstance(flatten, bool):
        raise WorkerError("invalid flatten option", "bad_options")
    hidden = 0
    stamped = 0
    flatten_budget = 100 * 1024 * 1024
    remaining = 20_000
    for position, item in enumerate(items):
        progress(int(position / len(items) * 95), os.path.basename(str(item.get("name") or "")))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            indices = parse_pages(options.get("pages"), doc.page_count)
            xref = 0
            if not flatten:
                hidden += len(pdf_hidden_images.find(doc))
            for index in indices:
                if logo:
                    xref, remaining = _place_logo(doc[index], logo, options.get("layout") == "tiled", xref, remaining)
                else:
                    _stamp_page(doc[index], text, font, options)
                stamped += 1
            path = unique_out_path(out_dir, _output_name(options, items, item, "watermark"))
            if flatten:
                with tempfile.TemporaryDirectory(dir=out_dir) as scratch:
                    source = Path(scratch) / "stamped.pdf"
                    doc.save(source, **SAVE)
                    flatten_budget = pdf_flatten.flatten(source, Path(path), options.get("dpi", 200), flatten_budget)
            else:
                doc.save(path, **SAVE)
            files.append(describe(path))
        finally:
            doc.close()

    return {
        "files": files,
        "report": {
            "sections": [
                _pairs(
                    "Result",
                    "結果",
                    [
                        [_t("Files stamped", "處理檔案數"), str(len(files))],
                        [_t("Pages stamped", "已加浮水印頁數"), str(stamped)],
                        *([[_t("Check hidden images before sharing", "分享前請檢查未顯示圖片"), str(hidden)]]
                          if hidden else []),
                    ],
                )
            ]
        },
    }


# --- page numbers -----------------------------------------------------------


def _slot_templates(options):
    if not any(key in options for key, _, _ in SLOTS):
        # Called with no form at all, so write what this tool has always
        # written: the page number in the middle of the footer.
        return [("bottom", "center", "{n}")]
    slots = [(vertical, horizontal, str(options.get(key) or "")) for key, vertical, horizontal in SLOTS]
    if not any(template for _, _, template in slots):
        raise WorkerError("fill in at least one header or footer field", "bad_options")
    return slots


def _check_tokens(slots):
    for _, _, template in slots:
        unknown = sorted(set(TOKEN_RE.findall(template)) - TOKENS)
        if unknown:
            raise WorkerError(f"unknown header/footer token: {{{unknown[0]}}}", "bad_options")
        if "{" in TOKEN_RE.sub("", template) or "}" in TOKEN_RE.sub("", template):
            raise WorkerError("a header/footer token has unmatched braces", "bad_options")


def _fill_tokens(template, values):
    return TOKEN_RE.sub(lambda match: values[match.group(1)], template)


def op_page_numbers(payload, out_dir):
    """Write independent header and footer fields onto each selected page."""
    options = payload.get("options") or {}
    slots = _slot_templates(options)
    _check_tokens(slots)
    size = _int(options, "size", 10, 5, 48)
    margin = _int(options, "margin", 12, 0, 80)
    start = _int(options, "startAt", 1, -9999, 99999)
    skip_first = bool(options.get("skipFirst"))
    now = datetime.now(ZoneInfo("Asia/Taipei"))

    files = []
    written = 0
    items = _items(payload)
    # A batch numbers straight through, so a document split across files still
    # reads as one sequence.  `{total}` is the last number in that same sequence,
    # not each source file's local page count (which would produce "3 / 2" in
    # the second file) and not a count detached from a non-one starting number.
    selections = []
    for item in items:
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            selections.append(parse_pages(options.get("pages"), doc.page_count))
        finally:
            doc.close()
    total = start + sum(len(indices) for indices in selections) - 1
    counter = start
    for place, (item, indices) in enumerate(zip(items, selections)):
        progress(int(place / len(items) * 95), os.path.basename(str(item.get("name") or "")))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            for offset, index in enumerate(indices):
                if skip_first and offset == 0:
                    counter += 1
                    continue
                values = {
                    "n": str(counter),
                    "total": str(total),
                    "date": now.strftime("%Y/%m/%d"),
                    "time": now.strftime("%H:%M"),
                    "title": str((doc.metadata or {}).get("title") or ""),
                    "filename": os.path.basename(str(item.get("name") or "document.pdf")),
                }
                counter += 1
                page = doc[index]
                rect = page.rect
                page_written = False
                for vertical, horizontal, template in slots:
                    label = _fill_tokens(template, values)
                    if not label:
                        continue
                    font = font_for(label)
                    width = fitz.get_text_length(label, fontname=font, fontsize=size)
                    if horizontal == "left":
                        x = rect.x0 + margin
                    elif horizontal == "right":
                        x = rect.x1 - margin - width
                    else:
                        x = rect.x0 + (rect.width - width) / 2
                    y = rect.y0 + margin + size if vertical == "top" else rect.y1 - margin
                    page.insert_text(
                        to_page_point(page, fitz.Point(x, y)),
                        label,
                        fontname=font,
                        fontsize=size,
                        color=(0, 0, 0),
                        rotate=page.rotation,
                    )
                    page_written = True
                if page_written:
                    written += 1
            path = unique_out_path(out_dir, _output_name(options, items, item, "numbered"))
            doc.save(path, **SAVE)
            files.append(describe(path))
        finally:
            doc.close()

    return {
        "files": files,
        "report": {
            "sections": [_pairs("Result", "結果", [[_t("Pages numbered", "已編號頁數"), str(written)]])]
        },
    }


# --- N pages per sheet ------------------------------------------------------


def op_nup(payload, out_dir):
    """Place several pages on each sheet, in reading order."""
    item = _items(payload)[0]
    options = payload.get("options") or {}
    per_sheet = _int(options, "perSheet", 4, 2, 16)
    if per_sheet not in NUP_GRID:
        raise WorkerError("pages per sheet must be 2, 4, 6, 8, 9 or 16", "bad_options")
    cols, rows, landscape = NUP_GRID[per_sheet]
    width, height = _paper(options.get("paper") or "a4")
    if landscape:
        width, height = height, width
    margin = _int(options, "margin", 8, 0, 40) * MM
    gap = _int(options, "gap", 4, 0, 30) * MM
    frames = bool(options.get("frames"))

    doc = open_pdf(item.get("path"), item.get("password"))
    out = fitz.open()
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        cell_w = (width - margin * 2 - gap * (cols - 1)) / cols
        cell_h = (height - margin * 2 - gap * (rows - 1)) / rows
        sheet = None
        for count, index in enumerate(indices):
            slot = count % per_sheet
            if slot == 0:
                progress(int(count / len(indices) * 90), f"sheet {count // per_sheet + 1}")
                sheet = out.new_page(width=width, height=height)
            col, row = slot % cols, slot // cols
            box = fitz.Rect(
                margin + col * (cell_w + gap),
                margin + row * (cell_h + gap),
                margin + col * (cell_w + gap) + cell_w,
                margin + row * (cell_h + gap) + cell_h,
            )
            show_visual_page(sheet, box, doc, index, keep_proportion=True)
            if frames:
                sheet.draw_rect(box, color=(0.7, 0.7, 0.7), width=0.5)

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_{per_sheet}up.pdf", "pdf"),
        )
        out.save(path, **SAVE)
        return _result(
            path,
            [
                [_t("Pages placed", "已排入頁數"), str(len(indices))],
                [_t("Sheets written", "輸出張數"), str(out.page_count)],
            ],
        )
    finally:
        out.close()
        doc.close()


# --- paper size -------------------------------------------------------------


def op_page_size(payload, out_dir):
    """Rebuild every page at one paper size."""
    item = _items(payload)[0]
    options = payload.get("options") or {}
    width, height = _paper(options.get("paper") or "a4")
    orientation = str(options.get("orientation") or "auto")
    if orientation not in {"auto", "portrait", "landscape"}:
        raise WorkerError("unknown orientation", "bad_options")
    margin = _int(options, "margin", 0, 0, 50) * MM
    scale = str(options.get("fit") or "fit") == "fit"

    doc = open_pdf(item.get("path"), item.get("password"))
    out = fitz.open()
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 90), f"page {index + 1}")
            source = doc[index].rect
            sheet_w, sheet_h = width, height
            turn = orientation == "landscape" or (orientation == "auto" and source.width > source.height)
            if turn:
                sheet_w, sheet_h = height, width
            page = out.new_page(width=sheet_w, height=sheet_h)
            box = fitz.Rect(margin, margin, sheet_w - margin, sheet_h - margin)
            if not scale:
                # Keep the original at 100% and centre it; anything past the
                # sheet edge is genuinely off the paper, as it would be in print.
                centre_x, centre_y = sheet_w / 2, sheet_h / 2
                box = fitz.Rect(
                    centre_x - source.width / 2, centre_y - source.height / 2,
                    centre_x + source.width / 2, centre_y + source.height / 2,
                )
            show_visual_page(page, box, doc, index, keep_proportion=True)

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_resized.pdf", "pdf"),
        )
        out.save(path, **SAVE)
        return _result(
            path,
            [
                [_t("Pages rebuilt", "重建頁數"), str(len(indices))],
                [_t("Paper", "紙張"), f"{round(width)}×{round(height)} pt"],
            ],
        )
    finally:
        out.close()
        doc.close()


# --- borders ----------------------------------------------------------------

# PDF dash arrays, in the units of the line width being drawn.
DASHES = {"solid": None, "dashed": "[6 4] 0", "dotted": "[1 3] 0"}


def op_border(payload, out_dir):
    """Draw a frame just inside the edge of each page."""
    options = payload.get("options") or {}
    style = str(options.get("style") or "solid")
    if style not in DASHES and style != "double":
        raise WorkerError("unknown border style", "bad_options")
    colour = COLOURS.get(str(options.get("colour") or "black"), COLOURS["black"])
    width = max(0.25, min(20.0, float(options.get("width", 1.5) or 1.5)))
    inset = _int(options, "inset", 10, 0, 50) * MM
    radius = _int(options, "radius", 0, 0, 30) * MM

    files = []
    drawn = 0
    items = _items(payload)
    for place, item in enumerate(items):
        progress(int(place / len(items) * 95), os.path.basename(str(item.get("name") or "")))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            indices = parse_pages(options.get("pages"), doc.page_count)
            for index in indices:
                page = doc[index]
                visual_box = page.rect + (inset, inset, -inset, -inset)
                if visual_box.is_empty or visual_box.width <= 0 or visual_box.height <= 0:
                    raise WorkerError("the inset is wider than the page", "bad_options")
                _frame(page, to_page_rect(page, visual_box), colour, width, style, radius)
                if style == "double":
                    # The gap is proportional so a heavy frame keeps its
                    # doubling visible instead of the two lines merging.
                    step = width * 3
                    inner = visual_box + (step, step, -step, -step)
                    if inner.width > 0 and inner.height > 0:
                        _frame(
                            page,
                            to_page_rect(page, inner),
                            colour,
                            width,
                            style,
                            max(0.0, radius - step),
                        )
                drawn += 1
            path = unique_out_path(out_dir, _output_name(options, items, item, "framed"))
            doc.save(path, **SAVE)
            files.append(describe(path))
        finally:
            doc.close()

    return {
        "files": files,
        "report": {
            "sections": [_pairs("Result", "結果", [[_t("Pages framed", "加框頁數"), str(drawn)]])]
        },
    }


def _frame(page, box, colour, width, style, radius):
    # draw_rect only takes a radius as a fraction of the shorter side, and
    # rejects 0, so a square corner has to mean "no radius at all".
    ratio = None
    if radius > 0:
        ratio = min(0.5, radius / min(box.width, box.height))
    page.draw_rect(
        box, color=colour, width=width, dashes=DASHES.get(style),
        radius=ratio, lineJoin=1,
    )


OPS = {
    "watermark": op_watermark,
    "page-numbers": op_page_numbers,
    "nup": op_nup,
    "page-size": op_page_size,
    "border": op_border,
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
