"""Convert office files: to PDF, or between one office format and another.

Both jobs are the same LibreOffice call with a different target, so they share
a worker. What each adds is the part LibreOffice will not do: refusing a format
whose module is not installed before starting, and joining the results into one
PDF when a stack of files is really one document.
"""

import os
import shutil
import tempfile

import pymupdf as fitz
from _office import convert, require
from _pdfutil import describe, force_suffix, out_path, unique_out_path
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# What can be produced, and what a file has to go through to get there.
TARGETS = {
    "pdf": None,
    "docx": "writer",
    "odt": "writer",
    "rtf": "writer",
    "txt": "writer",
    "html": "writer",
    "xlsx": "calc",
    "ods": "calc",
    "csv": "calc",
    "pptx": "impress",
    "odp": "impress",
}

# Going between families -- a spreadsheet into a presentation, say -- is not a
# conversion, it is a mistake, and LibreOffice would silently produce nonsense.
FAMILY = {
    "writer": {"docx", "odt", "rtf", "txt", "html"},
    "calc": {"xlsx", "ods", "csv"},
    "impress": {"pptx", "odp"},
    "draw": {"odg"},
}


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _extension(item):
    kind = str(item.get("kind") or "").lower()
    if kind:
        return kind
    return os.path.splitext(str(item.get("name") or ""))[1].lstrip(".").lower()


def _named(path, stem, out_dir):
    """Give a converted file the name its source arrived under.

    An upload is stored under a content id and LibreOffice names its output
    after the file it read, so without this the download arrives called
    something the reader has never seen.
    """
    suffix = os.path.splitext(path)[1]
    wanted = stem + suffix
    target = unique_out_path(out_dir, wanted)
    if target != path:
        os.replace(path, target)
    return target


def _each(items, out_dir, target, progress_to=85):
    """Convert every input, reporting which module each one needed."""
    produced = []
    os.makedirs(out_dir, exist_ok=True)
    for count, item in enumerate(items):
        name = os.path.basename(str(item.get("name") or "the file"))
        progress(int(count / len(items) * progress_to), name)
        path = item.get("path")
        if not path or not os.path.isfile(path):
            raise WorkerError(f"'{name}' is missing", "missing_input")
        require(_extension(item), f"'{name}'")
        # LibreOffice derives its raw output name from the private upload path.
        # Isolate each conversion so that stem cannot overwrite an earlier file
        # whose public display name happens to match a later upload id.
        scratch = tempfile.mkdtemp(prefix=".convert-", dir=out_dir)
        try:
            converted = convert(path, target, scratch)
            produced.append(_named(converted, _stem(name), out_dir))
        finally:
            shutil.rmtree(scratch, ignore_errors=True)
    return produced


def _combined(paths, out_dir, name):
    """Join converted PDFs in the order they were given."""
    target = out_path(out_dir, force_suffix(name, "pdf"))
    # A user may choose the same name as one of the temporary PDFs. Write the
    # joined document aside first, then retire the pieces and atomically put it
    # at the requested name.
    scratch = unique_out_path(out_dir, ".joining.pdf")
    merged = fitz.open()
    try:
        for path in paths:
            with fitz.open(path) as piece:
                merged.insert_pdf(piece)
        merged.save(scratch, **SAVE)
    finally:
        merged.close()
    for path in paths:
        os.remove(path)
    os.replace(scratch, target)
    return target


def op_to_pdf(payload, out_dir):
    """Turn office files into PDFs."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    combine = bool(options.get("combine"))

    produced = _each(items, out_dir, "pdf")

    if combine and len(produced) > 1:
        progress(90, "joining")
        name = options.get("outputName") or f"{_stem(items[0].get('name'))}_combined.pdf"
        produced = [_combined(produced, out_dir, name)]
    elif options.get("outputName") and len(produced) == 1:
        renamed = out_path(out_dir, force_suffix(options["outputName"], "pdf"))
        os.replace(produced[0], renamed)
        produced = [renamed]

    pages = 0
    for path in produced:
        with fitz.open(path) as doc:
            pages += doc.page_count

    return {
        "files": [describe(path) for path in produced],
        "report": {
            "sections": [
                _pairs(
                    "Result",
                    "結果",
                    [
                        [_t("Files converted", "已轉換檔案"), str(len(items))],
                        [_t("PDFs produced", "產出 PDF"), str(len(produced))],
                        [_t("Pages", "總頁數"), str(pages)],
                    ],
                )
            ]
        },
    }


def op_convert(payload, out_dir):
    """Turn office files into another office format."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    target = str(options.get("target") or "").lower()
    if target not in TARGETS:
        raise WorkerError("choose a format to convert to", "bad_options")

    needed = TARGETS[target]
    if needed:
        require(next(iter(FAMILY[needed])), f"the {target.upper()} format")

    for item in items:
        source = _extension(item)
        if needed and source not in FAMILY[needed]:
            name = os.path.basename(str(item.get("name") or "the file"))
            raise WorkerError(
                f"'{name}' is a {source.upper()} file, which does not become a "
                f"{target.upper()} -- convert it to PDF instead",
                "wrong_family",
            )

    produced = _each(items, out_dir, target, progress_to=90)
    if options.get("outputName") and len(produced) == 1:
        renamed = out_path(out_dir, force_suffix(options["outputName"], target))
        os.replace(produced[0], renamed)
        produced = [renamed]

    return {
        "files": [describe(path) for path in produced],
        "report": {
            "sections": [
                _pairs(
                    "Result",
                    "結果",
                    [
                        [_t("Files converted", "已轉換檔案"), str(len(produced))],
                        [_t("New format", "輸出格式"), target.upper()],
                    ],
                )
            ]
        },
    }


OPS = {"to_pdf": op_to_pdf, "convert": op_convert}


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
