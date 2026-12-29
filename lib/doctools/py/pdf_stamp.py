"""Chops, signatures and straddle seals.

Both operations take one PDF plus one image and paste the image onto pages, so
they share the loading, background-knockout and placement helpers here.

A scanned chop is red ink on white paper. Pasted as-is it covers the document
with a white tile, so `_prepare` can turn the paper transparent and leave only
the ink -- that is what makes a digital chop look stamped rather than stuck on.
"""

import io
import os
import re

import pymupdf as fitz
from _batch import batch
from _marks import date_label, generate, with_date
from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    to_page_rect,
)
from _worker import WorkerError, progress, run
from PIL import Image, ImageChops

SAVE = {"garbage": 4, "deflate": True}
MM = 72.0 / 25.4

# Nine anchor points, named the way the form offers them.
VERTICAL = {"top": 0.0, "middle": 0.5, "bottom": 1.0}
HORIZONTAL = {"left": 0.0, "center": 0.5, "right": 1.0}

EDGES = {"right", "left", "top", "bottom"}

# Below this a strip carries no recognisable ink, so a seal made of them could
# not be checked by eye -- which is the only thing a straddle seal is for.
MIN_STRIP = 3.0


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


def _int(options, key, default, low, high):
    try:
        value = int(options.get(key, default))
    except (TypeError, ValueError):
        raise WorkerError(f"'{key}' must be a number", "bad_options") from None
    return max(low, min(high, value))


def _split_inputs(payload, multiple=False):
    """Sort the uploads into the document and the chop.

    `kind` is sniffed from the magic bytes server-side, so this does not depend
    on the user naming the files sensibly.
    """
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    pdfs = [i for i in items if str(i.get("kind") or "").lower() == "pdf"]
    images = [i for i in items if i not in pdfs]
    if not pdfs:
        raise WorkerError("add the PDF you want to stamp", "no_pdf")
    if not images:
        raise WorkerError("add an image of the chop, signature or logo", "no_stamp")
    if not multiple and len(pdfs) > 1:
        raise WorkerError("stamp one PDF at a time", "too_many_pdfs")
    if len(images) > 1:
        raise WorkerError("use one stamp image at a time", "too_many_stamps")
    return (pdfs if multiple else pdfs[0]), images[0]


def _prepare(item, options):
    """Load the chop as RGBA, optionally knocking the paper out from behind it."""
    path = item.get("path")
    if not path or not os.path.isfile(path):
        raise WorkerError("the stamp image is missing", "missing_input")
    try:
        image = Image.open(path)
        image.load()
    except Exception as exc:
        name = os.path.basename(str(item.get("name") or "the stamp"))
        raise WorkerError(f"'{name}' could not be read as an image", "bad_image") from exc

    image = image.convert("RGBA")
    if options.get("keepBackground"):
        return image

    # Anything at least this bright in all three channels is paper. A red chop
    # and a black signature both sit far below it, so one threshold serves both.
    cutoff = _int(options, "whiteLevel", 235, 120, 254)
    # Do this in Pillow's native band operations. Building a Python tuple and
    # then a second list of every RGBA pixel roughly doubles a large stamp's
    # already considerable memory footprint; get_flattened_data() also does not
    # exist in the Pillow 10 version this service promises to support.
    red, green, blue, alpha = image.split()
    darkest = ImageChops.darker(ImageChops.darker(red, green), blue)
    ink = darkest.point(lambda value: 0 if value >= cutoff else 255)
    image.putalpha(ImageChops.multiply(alpha, ink))
    return image


def _as_png(image):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG")
    return buffer.getvalue()


def _fade(image, opacity):
    """Scale the alpha channel so the chop reads as ink over the text beneath.

    insert_image has no opacity setting, so the translucency has to be baked
    into the image before it is placed.
    """
    if opacity >= 100:
        return image
    alpha = image.getchannel("A").point(lambda v: int(v * opacity / 100))
    faded = image.copy()
    faded.putalpha(alpha)
    return faded


def _turn(image, degrees):
    """Rotate the prepared RGBA image by any angle the form permits.

    PyMuPDF's ``insert_image(rotate=...)`` accepts only multiples of 90 even
    though its argument looks like an arbitrary degree value.  Rotating the
    pixels first keeps the form's -180..180 promise and leaves transparent
    corners around a diagonal chop instead of failing inside the PDF library.
    Positive values turn clockwise, matching the convention used by the rest
    of the browser UI.
    """
    if degrees % 360 == 0:
        return image
    return image.rotate(-degrees, resample=Image.Resampling.BICUBIC, expand=True)


# --- single stamp -----------------------------------------------------------


def op_stamp(payload, out_dir):
    """Paste a chop, signature or logo onto the chosen pages."""
    options = payload.get("options") or {}
    pdf_item, image_item = _split_inputs(payload)

    position = str(options.get("position") or "bottom-right")
    try:
        vertical, horizontal = position.split("-")
        anchor_y, anchor_x = VERTICAL[vertical], HORIZONTAL[horizontal]
    except (ValueError, KeyError):
        raise WorkerError("unknown position", "bad_options") from None

    width_mm = _int(options, "size", 30, 5, 200)
    margin = _int(options, "margin", 15, 0, 100) * MM
    opacity = _int(options, "opacity", 100, 10, 100)
    rotate = _int(options, "rotate", 0, -180, 180)

    label = date_label(options)
    image = _turn(_fade(with_date(_prepare(image_item, options), label, options), opacity), rotate)
    png = _as_png(image)
    width = width_mm * MM
    height = width * image.height / image.width

    doc = open_pdf(pdf_item.get("path"), pdf_item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 90), f"page {index + 1}")
            page = doc[index]
            rect = page.rect
            # The anchor slides the box between the two margins, so "center"
            # lands on the middle of the page and "right" on the right margin.
            span_x = rect.width - margin * 2 - width
            span_y = rect.height - margin * 2 - height
            x = rect.x0 + margin + max(0.0, span_x) * anchor_x
            y = rect.y0 + margin + max(0.0, span_y) * anchor_y
            visual_box = fitz.Rect(x, y, x + width, y + height)
            page.insert_image(
                to_page_rect(page, visual_box),
                stream=png,
                overlay=True,
                keep_proportion=True,
                # De-rotating the box fixes its position. The image itself must
                # also counter the page's /Rotate or a wide signature becomes
                # vertical even though its visual box is horizontal.
                rotate=page.rotation,
            )

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(pdf_item.get('name'))}_stamped.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [
                    _pairs(
                        "Result",
                        "結果",
                        [
                            *([[_t("Date mark", "日期標記"), label]] if label else []),
                            [_t("Pages stamped", "已用印頁數"), str(len(indices))],
                            [_t("Stamp width", "印章寬度"), f"{width_mm} mm"],
                            [
                                _t("Background", "背景"),
                                _t("kept", "保留") if options.get("keepBackground") else _t("removed", "去除"),
                            ],
                        ],
                    )
                ]
            },
        }
    finally:
        doc.close()


# --- straddle seal ----------------------------------------------------------


def op_seam_stamp(payload, out_dir):
    """Cut one chop into slivers, one per page, along the page edge.

    Fanning the pages out lines the slivers back up into the whole chop, so a
    removed or swapped page leaves a visible gap. Long documents are sealed in
    groups because a sliver of a 40 mm chop split 200 ways is invisible.
    """
    options = payload.get("options") or {}
    pdf_item, image_item = _split_inputs(payload)

    edge = str(options.get("edge") or "right")
    if edge not in EDGES:
        raise WorkerError("unknown edge", "bad_options")
    size_mm = _int(options, "size", 40, 10, 200)
    offset = _int(options, "offset", 50, 0, 100) / 100
    opacity = _int(options, "opacity", 100, 10, 100)
    group_size = _int(options, "groupSize", 0, 0, 200)

    label = date_label(options)
    image = _fade(with_date(_prepare(image_item, options), label, options), opacity)
    size = size_mm * MM
    # The chop is square on the page whatever the source aspect, because a strip
    # of it has to line up with the strips on the pages either side.
    height = size * image.height / image.width

    doc = open_pdf(pdf_item.get("path"), pdf_item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        groups = _group(indices, group_size)
        # Along the top or bottom edge the chop is cut the other way, so the
        # span being divided is its height rather than its width.
        span = height if edge in {"top", "bottom"} else size
        widest = max(len(g) for g in groups)
        if span / widest < MIN_STRIP:
            raise WorkerError(
                f"{widest} pages would each get a sliver under 1 mm wide -- "
                f"raise the stamp size or seal in groups",
                "bad_options",
            )

        for number, group in enumerate(groups):
            progress(int(number / len(groups) * 90), f"group {number + 1}")
            _seal_group(doc, group, image, edge, size, height, offset)

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(pdf_item.get('name'))}_seam.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [
                    _pairs(
                        "Result",
                        "結果",
                        [
                            *([[_t("Date mark", "日期標記"), label]] if label else []),
                            [_t("Pages sealed", "蓋印頁數"), str(len(indices))],
                            [_t("Seals", "印章枚數"), str(len(groups))],
                            [_t("Pages per seal", "每枚跨頁數"), str(widest)],
                        ],
                    )
                ]
            },
        }
    finally:
        doc.close()


def _group(indices, group_size):
    """Split the pages into the runs that each get their own chop."""
    if group_size < 2:
        return [indices]
    return [indices[i : i + group_size] for i in range(0, len(indices), group_size)]


def _seal_group(doc, indices, image, edge, size, height, offset):
    """Cut one chop across the pages in `indices`, in order."""
    count = len(indices)
    horizontal_cut = edge in {"left", "right"}
    pixels = image.width if horizontal_cut else image.height

    for position, index in enumerate(indices):
        low = round(pixels * position / count)
        high = round(pixels * (position + 1) / count)
        if high <= low:
            high = low + 1
        crop = (low, 0, high, image.height) if horizontal_cut else (0, low, image.width, high)
        strip = image.crop(crop)
        if not strip.getchannel("A").getbbox():
            raise WorkerError(
                f"Page {index + 1} has an empty strip. Seal in smaller groups or choose another image. "
                f"第 {index + 1} 頁的印章切片為空白，請減少每枚跨頁數分組蓋印或更換圖檔。",
                "empty_strip",
            )
        png = _as_png(strip)

        page = doc[index]
        rect = page.rect
        share_from = size * position / count if horizontal_cut else height * position / count
        share_to = size * (position + 1) / count if horizontal_cut else height * (position + 1) / count
        thickness = share_to - share_from

        if horizontal_cut:
            top = rect.y0 + (rect.height - height) * offset
            x0 = rect.x1 - thickness if edge == "right" else rect.x0
            box = fitz.Rect(x0, top, x0 + thickness, top + height)
        else:
            left = rect.x0 + (rect.width - size) * offset
            y0 = rect.y1 - thickness if edge == "bottom" else rect.y0
            box = fitz.Rect(left, y0, left + size, y0 + thickness)

        # keep_proportion would letterbox a tall sliver back to square and
        # break the join, so the strip is stretched to exactly its share.
        page.insert_image(
            to_page_rect(page, box),
            stream=png,
            overlay=True,
            keep_proportion=False,
            rotate=page.rotation,
        )


OPS = {
    "seal-generate": generate,
    "sign-type": generate,
    "sign-draw": generate,
    "stamp": op_stamp,
    "seam-stamp": op_seam_stamp,
}


def handle(payload):
    op = payload.get("op")
    if op not in OPS:
        raise WorkerError(f"unknown operation: {op}", "bad_op")
    out_dir = payload.get("outDir")
    if not out_dir:
        raise WorkerError("no output directory", "bad_request")
    if op == "stamp" and len(payload.get("inputs") or []) > 2:
        pdfs, image = _split_inputs(payload, multiple=True)
        result = batch(payload, out_dir, pdfs, op_stamp, "stamped.zip", shared=[image])
    else:
        result = OPS[op](payload, out_dir)
    progress(100, "done")
    return result


if __name__ == "__main__":
    run(handle)
