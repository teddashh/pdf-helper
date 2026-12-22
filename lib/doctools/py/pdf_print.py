"""Compose print-ready PDF pages in visual coordinates."""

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


def handle(payload):
    if payload.get("op") != "booklet":
        raise WorkerError("unknown print operation", "bad_op")
    inputs = payload.get("inputs")
    if not isinstance(inputs, list) or len(inputs) != 1:
        raise WorkerError("choose one PDF", "bad_inputs")
    options = payload.get("options", {})
    out_dir = payload.get("outDir")
    if not out_dir or not isinstance(options, dict):
        raise WorkerError("invalid print request", "bad_request")
    with open_pdf(inputs[0].get("path")) as source, fitz.open() as output:
        if len(source) > MAX_PAGES:
            raise WorkerError(f"choose at most {MAX_PAGES} pages", "too_many_pages")
        booklet(output, source, options)
        path = out_path(out_dir, force_suffix(options.get("outputName") or "booklet.pdf", "pdf"))
        output.save(path, garbage=3, deflate=True)
    progress(100, "done")
    return {"files": [describe(path)]}


if __name__ == "__main__":
    run(handle)
