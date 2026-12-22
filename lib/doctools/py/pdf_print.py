"""Compose print-ready PDF pages in visual coordinates."""

from contextlib import ExitStack
from itertools import zip_longest

import pymupdf as fitz
from _pdfutil import describe, force_suffix, open_pdf, out_path, show_visual_page
from _worker import WorkerError, progress, run
from pdf_layout import PAPER

MAX_PAGES = 2000


def booklet(output, source, options):
    binding = options.get("binding", "left")
    paper = options.get("paper", "a4")
    if binding not in ("left", "right") or not isinstance(paper, str) or paper not in PAPER:
        raise WorkerError("choose a supported paper size and binding", "bad_options")

    height, width = PAPER[paper]
    source.bake()
    padded = (len(source) + 3) // 4 * 4
    sides = padded // 2
    for side in range(sides):
        progress(95 * side // sides, f"laying out side {side + 1}/{sides}")
        sheet = output.new_page(width=width, height=height)
        # Each pair sums to padded - 1. Turn the sheet over along its short edge.
        pair = (padded - side - 1, side)
        if (side % 2 == 1) != (binding == "right"):
            pair = pair[::-1]
        for slot, index in enumerate(pair):
            if index < len(source) and source[index].get_contents():
                box = fitz.Rect(slot * width / 2, 0, (slot + 1) * width / 2, height)
                show_visual_page(sheet, box, source, index)


def interleave(output, fronts, backs, options):
    reverse = options.get("reverseBacks", False)
    if not isinstance(reverse, bool):
        raise WorkerError("reverseBacks must be true or false", "bad_options")

    # Copy each stack as a unit to retain shared resources and internal links.
    progress(15, "copying fronts")
    output.insert_pdf(fronts)
    progress(50, "copying backs")
    output.insert_pdf(backs)
    front_pages = range(len(fronts))
    back_pages = range(len(fronts), len(output))
    if reverse:
        back_pages = back_pages[::-1]
    pairs = zip_longest(front_pages, back_pages)
    progress(85, "interleaving pages")
    output.select([index for pair in pairs for index in pair if index is not None])


def split_spreads(output, source, options):
    order = options.get("order", "left")
    percent = options.get("splitPercent", 50)
    if order not in ("left", "right"):
        raise WorkerError("read the left or right page first", "bad_options")
    if not isinstance(percent, (float, int)) or not 10 <= percent <= 90:
        raise WorkerError("the fold must be between 10% and 90%", "bad_options")

    source.bake()
    for index, page in enumerate(source):
        progress(95 * index // len(source), f"splitting spread {index + 1}/{len(source)}")
        width, height = page.rect.width, page.rect.height
        fold = width * percent / 100
        halves = (fitz.Rect(0, 0, fold, height), fitz.Rect(fold, 0, width, height))
        if min(fold, width - fold, height) < 1:
            raise WorkerError(f"page {index + 1} is too small to split", "bad_pdf")
        has_content = bool(page.get_contents())
        for clip in halves if order == "left" else halves[::-1]:
            target = output.new_page(width=clip.width, height=height)
            if has_content:
                show_visual_page(target, target.rect, source, index, clip=clip)


def handle(payload):
    op = payload.get("op")
    if op not in ("booklet", "interleave", "split-spreads"):
        raise WorkerError("unknown print operation", "bad_op")
    count = 2 if op == "interleave" else 1
    inputs = payload.get("inputs")
    if not isinstance(inputs, list) or len(inputs) != count or not all(isinstance(i, dict) for i in inputs):
        raise WorkerError(f"expected {count} PDF file(s)", "bad_inputs")
    options = payload.get("options", {})
    out_dir = payload.get("outDir")
    if not out_dir or not isinstance(options, dict):
        raise WorkerError("invalid print request", "bad_request")
    with ExitStack() as stack, fitz.open() as output:
        sources = [stack.enter_context(open_pdf(item.get("path"))) for item in inputs]
        if sum(map(len, sources)) > MAX_PAGES:
            raise WorkerError(f"choose at most {MAX_PAGES} pages", "too_many_pages")
        if op == "interleave":
            interleave(output, sources[0], sources[1], options)
            name = "interleaved.pdf"
        elif op == "split-spreads":
            split_spreads(output, sources[0], options)
            name = "pages.pdf"
        else:
            booklet(output, sources[0], options)
            name = "booklet.pdf"
        path = out_path(out_dir, force_suffix(options.get("outputName") or name, "pdf"))
        output.save(path, garbage=3, deflate=True)
    progress(100, "done")
    return {"files": [describe(path)]}


if __name__ == "__main__":
    run(handle)
