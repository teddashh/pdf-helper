"""Audit retained page content between the CropBox and MediaBox, without editing the source."""
import math

import pymupdf as fitz
from _worker import WorkerError

MAX_CROPPED_PAGES = 500
MAX_IMAGE_PIXELS = 40_000_000
MAX_PROBES = 512


def _outside(box, sheet, crop):
    return box.intersects(sheet) and not box.intersects(crop)


def _has_detail(display, box):
    # Sample only interior pixels. White page pixels around a solid-colour image
    # and interpolation at the crop edge must not turn a blank margin into a hit.
    zoom = min(2.0, 320 / max(box.width, box.height))
    sample = box * fitz.Matrix(zoom, zoom)
    clip = fitz.Rect(math.ceil(sample.x0) + 1, math.ceil(sample.y0) + 1,
                     math.floor(sample.x1) - 1, math.floor(sample.y1) - 1)
    if clip.is_empty:
        return False
    pix = display.get_pixmap(matrix=fitz.Matrix(zoom, zoom), clip=clip / fitz.Matrix(zoom, zoom),
                             colorspace=fitz.csRGB, alpha=False)
    samples = pix.samples
    return any(max(channel) - min(channel) >= 24 for channel in (samples[i::3] for i in range(3)))


def _measure(page, crop, probes):
    sheet = page.rect
    if sheet.is_empty or not max(sheet.width, sheet.height) <= 1_000_000:
        raise WorkerError("invalid page dimensions for crop inspection", "render_limit")
    # Text drawn with both fill and stroke can produce two traces for one glyph.
    text = set()
    for span in page.get_texttrace():
        for code, _, origin, box in span["chars"]:
            if not chr(code).isspace() and _outside(fitz.Rect(box), sheet, crop):
                text.add((code, origin))
    drawings = 0
    for path in page.get_cdrawings():
        box = fitz.Rect(path["rect"])
        if "s" in path["type"]:
            half = max(0.01, path["width"] / 2)
            box += (-half, -half, half, half)
        if not box.is_empty and _outside(box, sheet, crop):
            drawings += 1

    images = 0
    display = None
    for image in page.get_image_info():
        box = fitz.Rect(image["bbox"]) & sheet
        if box.is_empty or crop.contains(box):
            continue
        if image["width"] * image["height"] > MAX_IMAGE_PIXELS:
            raise WorkerError("image too large for crop inspection", "render_limit")
        if display is None:
            display = page.get_displaylist(annots=False)
        for margin in ((0, 0, crop.x0, sheet.y1), (crop.x1, 0, sheet.x1, sheet.y1),
                       (0, 0, sheet.x1, crop.y0), (0, crop.y1, sheet.x1, sheet.y1)):
            part = box & fitz.Rect(margin)
            if part.is_empty:
                continue
            probes += 1
            if probes > MAX_PROBES:
                raise WorkerError("too many image margins to inspect, split this PDF", "render_limit")
            if _has_detail(display, part):
                images += 1
                break
    return len(text), images, drawings, probes


def is_cropped(page):
    media, crop = page.mediabox, page.cropbox
    return media.width > crop.width or media.height > crop.height


def scan(doc):
    """Return only affected pages, with counts and no private text or thumbnails."""
    rows = []
    cropped = probes = 0
    for page in doc:
        if not is_cropped(page):
            continue
        media, crop = page.mediabox, page.cropbox
        cropped += 1
        if cropped > MAX_CROPPED_PAGES:
            raise WorkerError("too many cropped pages to inspect, split this PDF", "render_limit")
        # PyMuPDF temporarily changes rotation when reading traces. A scratch
        # page keeps even the source's incremental-save state intact.
        with fitz.open() as scratch:
            scratch.insert_pdf(doc, from_page=page.number, to_page=page.number,
                               links=False, annots=False, widgets=False)
            full = scratch[0]
            full.set_rotation(0)
            full.set_cropbox(fitz.Rect(media.x0, 0, media.x1, media.height))
            # CropBox x is in media coordinates, y is measured from its top.
            # Page coordinates also include the page's optional UserUnit scale.
            visible = (crop - (media.x0, 0, media.x0, 0)) * fitz.Matrix(
                full.rect.width / media.width, full.rect.height / media.height)
            text, images, drawings, probes = _measure(full, visible, probes)
            if text or images or drawings:
                rows.append({"page": page.number + 1, "text": text, "images": images, "drawings": drawings})
    return rows
