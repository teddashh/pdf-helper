"""Lay several scans onto one sheet.

The everyday case is an ID card: two scans, each a small card adrift on a full
page of scanner white, that need to end up side by side on one A4. So the work
is finding where the content actually is, throwing the surrounding white away,
and arranging what is left.

Detection runs on a cheap thumbnail, but placement uses the original -- a PDF
page is drawn clipped, so it stays vector and its text stays selectable.
"""

import os

import fitz
from PIL import Image
from _pdfutil import describe, force_suffix, out_path, parse_pages, show_visual_page
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}
MM = 72.0 / 25.4

PAPER = {"a4": (595, 842), "letter": (612, 792), "legal": (612, 1008), "a3": (842, 1191)}

# Detection resolution. Enough to find an edge, cheap enough to run on a pile
# of scans without thinking about it.
PROBE_DPI = 36

LAYOUTS = {"stack", "row", "grid"}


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


def _paper(name):
    key = str(name or "a4").lower()
    if key not in PAPER:
        raise WorkerError("unsupported paper size", "bad_options")
    return PAPER[key]


class Piece:
    """One scan, ready to be drawn: a source page and the box worth keeping."""

    def __init__(self, doc, page_number, clip):
        self.doc = doc
        self.page_number = page_number
        self.clip = clip

    @property
    def ratio(self):
        return self.clip.width / self.clip.height if self.clip.height else 1.0


def _load(item):
    """Open an input as a PDF, converting a photo or scan into a one-page one."""
    path = item.get("path")
    name = os.path.basename(str(item.get("name") or "the file"))
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{name}' is missing", "missing_input")
    try:
        doc = fitz.open(path)
    except Exception as exc:  # noqa: BLE001 - the library raises many types
        raise WorkerError(f"'{name}' could not be read", "bad_input") from exc
    if doc.needs_pass:
        if not item.get("password") or not doc.authenticate(item["password"]):
            doc.close()
            raise WorkerError(f"'{name}' is password protected", "encrypted")
    if doc.is_pdf:
        if doc.page_count == 0:
            doc.close()
            raise WorkerError(f"'{name}' has no pages", "empty_pdf")
        return doc
    try:
        as_pdf = fitz.open("pdf", doc.convert_to_pdf())
    finally:
        doc.close()
    return as_pdf


def _content_box(page, threshold):
    """The part of the page that is not scanner white.

    Returns None when the page is blank, which is worth telling the user about
    rather than quietly placing an empty rectangle.
    """
    pix = page.get_pixmap(dpi=PROBE_DPI, colorspace=fitz.csGRAY)
    image = Image.frombytes("L", (pix.width, pix.height), pix.samples)
    # Everything paler than the threshold becomes pure white, so getbbox --
    # which trims zeros -- needs the image inverted first.
    mask = image.point(lambda v: 255 if v < threshold else 0)
    box = mask.getbbox()
    if not box:
        return None

    scale = 72.0 / PROBE_DPI
    # One probe pixel of slack all round, so a hairline edge is not shaved off.
    pad = scale
    rect = fitz.Rect(
        box[0] * scale - pad, box[1] * scale - pad,
        box[2] * scale + pad, box[3] * scale + pad,
    )
    return rect & page.rect


def _grid_for(count, layout):
    """Columns and rows for `count` pieces."""
    if layout == "row":
        return count, 1
    if layout == "stack":
        return 1, count
    columns = 1 if count <= 1 else 2 if count <= 4 else 3
    rows = -(-count // columns)
    return columns, rows


def op_merge(payload, out_dir):
    """Trim each scan to its content and arrange them on fresh sheets."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}

    layout = str(options.get("layout") or "stack")
    if layout not in LAYOUTS:
        raise WorkerError("unknown layout", "bad_options")
    width, height = _paper(options.get("paper") or "a4")
    if str(options.get("orientation") or "portrait") == "landscape":
        width, height = height, width
    margin = _int(options, "margin", 12, 0, 60) * MM
    gap = _int(options, "gap", 6, 0, 40) * MM
    per_sheet = _int(options, "perSheet", 2, 1, 9)
    threshold = _int(options, "threshold", 240, 100, 254)
    trim = options.get("trim", True)
    frames = bool(options.get("frames"))

    opened = []
    pieces = []
    blank = 0
    try:
        for position, item in enumerate(items):
            progress(int(position / len(items) * 60), os.path.basename(str(item.get("name") or "")))
            doc = _load(item)
            opened.append(doc)
            for index in parse_pages(options.get("pages"), doc.page_count):
                page = doc[index]
                clip = _content_box(page, threshold) if trim else page.rect
                if clip is None or clip.is_empty:
                    blank += 1
                    continue
                pieces.append(Piece(doc, index, clip))

        if not pieces:
            raise WorkerError(
                "every page looked blank -- lower the content threshold if the scans are faint",
                "all_blank",
            )

        out = fitz.open()
        columns, rows = _grid_for(min(per_sheet, len(pieces)), layout)
        cell_w = (width - margin * 2 - gap * (columns - 1)) / columns
        cell_h = (height - margin * 2 - gap * (rows - 1)) / rows
        if cell_w <= 1 or cell_h <= 1:
            raise WorkerError("the margins and gaps leave no room on the sheet", "bad_options")

        for count, piece in enumerate(pieces):
            slot = count % per_sheet
            if slot == 0:
                progress(60 + int(count / len(pieces) * 35), f"sheet {count // per_sheet + 1}")
                sheet = out.new_page(width=width, height=height)
            column, row = slot % columns, slot // columns
            cell = fitz.Rect(
                margin + column * (cell_w + gap),
                margin + row * (cell_h + gap),
                margin + column * (cell_w + gap) + cell_w,
                margin + row * (cell_h + gap) + cell_h,
            )
            box = _fit(cell, piece.ratio)
            show_visual_page(
                sheet,
                box,
                piece.doc,
                piece.page_number,
                clip=piece.clip,
            )
            if frames:
                sheet.draw_rect(box, color=(0.7, 0.7, 0.7), width=0.5)

        path = out_path(out_dir, force_suffix(options.get("outputName") or "combined.pdf", "pdf"))
        out.save(path, **SAVE)
        sheets = out.page_count
        out.close()
    finally:
        for doc in opened:
            doc.close()

    rows_out = [
        [_t("Scans placed", "已排入張數"), str(len(pieces))],
        [_t("Sheets written", "輸出張數"), str(sheets)],
    ]
    if blank:
        rows_out.append([_t("Blank pages skipped", "略過空白頁"), str(blank)])
    return {"files": [describe(path)], "report": {"sections": [_pairs("Result", "結果", rows_out)]}}


def _fit(cell, ratio):
    """The largest box of the given aspect ratio that fits inside `cell`."""
    width = cell.width
    height = width / ratio if ratio else cell.height
    if height > cell.height:
        height = cell.height
        width = height * ratio
    x = cell.x0 + (cell.width - width) / 2
    y = cell.y0 + (cell.height - height) / 2
    return fitz.Rect(x, y, x + width, y + height)


OPS = {"merge": op_merge}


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
