"""Page-level PDF operations: merge, split, rotate, select, delete, reorder.

Request:
    {"op": "merge", "inputs": [{"path": ..., "name": ...}], "outDir": ...,
     "options": {...}}

Every op returns {"files": [{"path", "name", "bytes"}, ...]}.
"""

import math
import os
import re

import pymupdf as fitz
from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    parse_pages,
    unique_out_path,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}
MAX_OUTPUT_FILES = 500
MM = 72.0 / 25.4


def _inputs(payload, *, exactly_one=False):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    if exactly_one and len(items) != 1:
        raise WorkerError("this tool takes exactly one file", "one_input_only")
    return items


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _table(title_en, title_zh, columns, rows):
    return {"title": _t(title_en, title_zh), "type": "table", "columns": columns, "rows": rows}


def _save_new(doc, out_dir, name):
    path = unique_out_path(out_dir, force_suffix(name, "pdf"))
    doc.save(path, **SAVE)
    return describe(path)


def _insert_pages(target, source, pages):
    """Copy each contiguous run in one call, including reverse selections.

    PyMuPDF checks the entire source for widgets on every insert_pdf call.
    Keeping adjacent pages together also preserves links within the run.
    """
    offset = target.page_count
    runs = []
    start = 0
    while start < len(pages):
        end = start
        step = 0
        while end + 1 < len(pages):
            delta = pages[end + 1] - pages[end]
            if abs(delta) != 1 or (step and delta != step):
                break
            step = delta
            end += 1
        target.insert_pdf(source, from_page=pages[start], to_page=pages[end])
        runs.append((start, end))
        start = end + 1

    # insert_pdf only reconnects links within the same insertion. Wait until
    # all destinations exist, and never retain a reference to an omitted page.
    positions = {page: i for i, page in enumerate(pages)}
    if len(runs) > 1:
        for start, end in runs:
            for i in range(start, end + 1):
                for link in source[pages[i]].get_links():
                    dest = positions.get(link.get("page"))
                    if link["kind"] == fitz.LINK_GOTO and dest is not None and not start <= dest <= end:
                        target[offset + i].insert_link({
                            "kind": fitz.LINK_GOTO, "from": link["from"], "page": offset + dest,
                            "to": link.get("to", fitz.Point(0, 0)), "zoom": link.get("zoom", 0),
                        })
    outline = []
    ancestors = []
    for level, title, page in source.get_toc():
        while ancestors and ancestors[-1] >= level:
            ancestors.pop()
        if page - 1 in positions:
            ancestors.append(level)
            outline.append([len(ancestors), title, offset + positions[page - 1] + 1])
    return outline


def op_merge(payload, out_dir):
    """Concatenate several PDFs, optionally bookmarking each source by name."""
    items = _inputs(payload)
    options = payload.get("options") or {}
    bookmark = bool(options.get("bookmarkPerFile"))
    out_name = options.get("outputName") or "merged.pdf"

    merged = fitz.open()
    toc = []
    try:
        for index, item in enumerate(items):
            progress(int(index / len(items) * 90), f"merging {index + 1}/{len(items)}")
            src = open_pdf(item.get("path"), item.get("password"))
            try:
                pages = parse_pages(item.get("pages"), src.page_count)
                first = merged.page_count + 1
                children = _insert_pages(merged, src, pages)
                if bookmark and merged.page_count >= first:
                    toc.append([1, _stem(item.get("name")), first])
                toc.extend([level + int(bookmark), title, page] for level, title, page in children)
            finally:
                src.close()
        if not merged.page_count:
            raise WorkerError("the selection produced an empty document", "empty_result")
        if toc:
            merged.set_toc(toc)
        progress(95, "writing")
        return {"files": [_save_new(merged, out_dir, out_name)]}
    finally:
        merged.close()


def _split_chunks(mode, options, page_count):
    """Yield (label, [page indices]) for each output file.

    `mode` is what the whole tool is doing, so how to split is `splitBy`.
    """
    if mode == "each":
        return [(f"{i + 1}", [i]) for i in range(page_count)]
    if mode == "every":
        # `or` would turn an explicit 0 into the default; an explicit 0 is a
        # mistake the user should hear about.
        try:
            size = int(options.get("size", 1))
        except (TypeError, ValueError):
            raise WorkerError("pages per file must be a whole number", "bad_options") from None
        if size < 1:
            raise WorkerError("pages per file must be at least 1", "bad_options")
        chunks = []
        for start in range(0, page_count, size):
            end = min(start + size, page_count)
            label = f"{start + 1}" if end - start == 1 else f"{start + 1}-{end}"
            chunks.append((label, list(range(start, end))))
        return chunks
    if mode == "ranges":
        specs = options.get("ranges") or []
        if not isinstance(specs, list) or not specs:
            raise WorkerError("no page ranges given", "bad_options")
        return [(str(spec).replace(",", "_"), parse_pages(str(spec), page_count)) for spec in specs]
    raise WorkerError(f"unknown split mode: {mode}", "bad_options")


def op_split(payload, out_dir):
    """Split one PDF into several: per page, fixed size, or explicit ranges."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    src = open_pdf(item.get("path"), item.get("password"))
    try:
        chunks = _split_chunks(options.get("splitBy") or "each", options, src.page_count)
        if len(chunks) > MAX_OUTPUT_FILES:
            raise WorkerError(
                f"that would produce {len(chunks)} files; split in smaller batches", "too_many_outputs"
            )
        stem = _stem(item.get("name"))
        files = []
        for index, (label, pages) in enumerate(chunks):
            progress(int(index / len(chunks) * 95), f"writing {index + 1}/{len(chunks)}")
            part = fitz.open()
            try:
                part.set_toc(_insert_pages(part, src, pages))
                files.append(_save_new(part, out_dir, f"{stem}_{label}.pdf"))
            finally:
                part.close()
        return {"files": files}
    finally:
        src.close()


def op_rotate(payload, out_dir):
    """Rotate selected pages. `absolute` sets the angle instead of adding to it."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    angle = int(options.get("angle") or 90)
    if angle % 90 or not -360 < angle < 360:
        raise WorkerError("rotation must be a multiple of 90 degrees", "bad_options")

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        pages = parse_pages(options.get("pages"), doc.page_count)
        for page_index in pages:
            page = doc[page_index]
            page.set_rotation(angle % 360 if options.get("absolute") else (page.rotation + angle) % 360)
        return {"files": [_save_new(doc, out_dir, options.get("outputName") or f"{_stem(item.get('name'))}.pdf")]}
    finally:
        doc.close()


def _crop_amounts(options):
    amounts = {}
    for key in ("top", "bottom", "left", "right"):
        try:
            value = float(options.get(key, 0) or 0)
        except (TypeError, ValueError):
            raise WorkerError(f"'{key}' must be a number of millimetres", "bad_options") from None
        if not math.isfinite(value) or value < 0:
            raise WorkerError("crop amounts cannot be negative", "bad_options")
        amounts[key] = value * MM
    return amounts


def _trimmed_box(page, amounts):
    box = fitz.Rect(page.cropbox)
    top, bottom = amounts["top"], amounts["bottom"]
    left, right = amounts["left"], amounts["right"]
    rotation = page.rotation % 360
    if rotation == 90:
        left, top, right, bottom = top, right, bottom, left
    elif rotation == 180:
        left, top, right, bottom = right, bottom, left, top
    elif rotation == 270:
        left, top, right, bottom = bottom, left, top, right
    return fitz.Rect(box.x0 + left, box.y0 + top, box.x1 - right, box.y1 - bottom)


def _check_cropbox(page, box, page_number):
    media = page.mediabox
    inside = (
        box.x0 >= media.x0 - 0.01 and box.y0 >= media.y0 - 0.01
        and box.x1 <= media.x1 + 0.01 and box.y1 <= media.y1 + 0.01
    )
    if box.is_empty or box.width <= 0.01 or box.height <= 0.01:
        raise WorkerError(
            f"the crop removes all of page {page_number}; reduce the edge amounts",
            "bad_options",
        )
    if not inside:
        raise WorkerError(
            f"the crop box for page {page_number} falls outside that page; "
            "turn off same box or reduce the edge amounts",
            "bad_options",
        )


def op_crop(payload, out_dir):
    """Trim selected pages, optionally reusing the first selected page's box."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    amounts = _crop_amounts(options)
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        same_box = bool(options.get("sameBox"))
        first_box = _trimmed_box(doc[indices[0]], amounts) if same_box else None
        sizes = []
        for page_index in indices:
            page = doc[page_index]
            box = fitz.Rect(first_box) if first_box is not None else _trimmed_box(page, amounts)
            _check_cropbox(page, box, page_index + 1)
            try:
                page.set_cropbox(box)
            except ValueError as exc:
                raise WorkerError(
                    f"page {page_index + 1} cannot use that crop box; reduce the edge amounts",
                    "bad_options",
                ) from exc
            sizes.append([
                str(page_index + 1),
                f"{page.rect.width / MM:.1f} × {page.rect.height / MM:.1f} mm",
            ])

        name = options.get("outputName") or f"{_stem(item.get('name'))}_cropped.pdf"
        rows = [[_t("Pages cropped", "已裁切頁數"), str(len(indices))]]
        measured = {size for _, size in sizes}
        sections = [_pairs("Result", "結果", rows)]
        # A hundred rows all saying the same thing is not a report, so the
        # per-page table only appears when the pages really did end up different.
        if len(measured) == 1:
            rows.append([_t("New page size", "裁切後頁面尺寸"), measured.pop()])
        else:
            sections.append(
                _table(
                    "Resulting page sizes",
                    "裁切後頁面尺寸",
                    [_t("Page", "頁碼"), _t("Size", "尺寸")],
                    sizes,
                )
            )
        return {"files": [_save_new(doc, out_dir, name)], "report": {"sections": sections}}
    finally:
        doc.close()


def _rebuild(doc, keep, out_dir, name):
    """Write a new document containing `keep` (0-based indices), in that order."""
    if not keep:
        raise WorkerError("that would remove every page", "empty_result")
    built = fitz.open()
    try:
        built.set_toc(_insert_pages(built, doc, keep))
        return _save_new(built, out_dir, name)
    finally:
        built.close()


def op_select(payload, out_dir):
    """Keep only the selected pages, in the order given."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        keep = parse_pages(options.get("pages"), doc.page_count)
        name = options.get("outputName") or f"{_stem(item.get('name'))}_pages.pdf"
        return {"files": [_rebuild(doc, keep, out_dir, name)]}
    finally:
        doc.close()


def op_delete(payload, out_dir):
    """Drop the selected pages, keeping the rest in their original order."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        drop = set(parse_pages(options.get("pages"), doc.page_count))
        keep = [i for i in range(doc.page_count) if i not in drop]
        name = options.get("outputName") or f"{_stem(item.get('name'))}_trimmed.pdf"
        return {"files": [_rebuild(doc, keep, out_dir, name)]}
    finally:
        doc.close()


def op_reorder(payload, out_dir):
    """Rearrange pages. Pages left out of `order` keep their relative position."""
    item = _inputs(payload, exactly_one=True)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        lead = parse_pages(options.get("order"), doc.page_count)
        rest = [i for i in range(doc.page_count) if i not in set(lead)]
        name = options.get("outputName") or f"{_stem(item.get('name'))}_reordered.pdf"
        return {"files": [_rebuild(doc, lead + rest, out_dir, name)]}
    finally:
        doc.close()


OPS = {
    "merge": op_merge,
    "split": op_split,
    "rotate": op_rotate,
    "crop": op_crop,
    "select": op_select,
    "delete": op_delete,
    "reorder": op_reorder,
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
