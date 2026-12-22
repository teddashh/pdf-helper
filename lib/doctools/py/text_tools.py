"""Working on lines of text: reshaping a list, and comparing two versions.

The two versions may be pasted into the form or uploaded as documents; either
way the comparison is the same, so both go through one implementation. What
differs is only how a spot is named: a line number for pasted text, and page 3
or slide 2 or Sheet1!B4 for a document, because nobody reads a slide deck as
lines.

Sorting uses the zh_TW collation where the system has it. For Han that comes out
in code-point order, which in the main CJK block is the radical-and-stroke
order a Chinese dictionary uses, so the result is the familiar 部首筆劃 ordering
rather than something arbitrary.
"""

import difflib
import json
import locale
import os
import re

from _pdfutil import describe, force_suffix, out_path
from _worker import WorkerError, progress, run

MAX_ROWS = 200

try:
    locale.setlocale(locale.LC_COLLATE, "zh_TW.UTF-8")
    _COLLATE = locale.strxfrm
except locale.Error:  # pragma: no cover - depends on the host's locales
    _COLLATE = None

NUMBER_RE = re.compile(r"-?\d+(?:\.\d+)?")


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "list")))[0] or "list"


def _text_of(item):
    """Read an input as text, whether it is a text file or a PDF."""
    path = item.get("path")
    name = os.path.basename(str(item.get("name") or "the file"))
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{name}' is missing", "missing_input")
    with open(path, "rb") as handle:
        head = handle.read(5)
    if head == b"%PDF-":
        import pymupdf as fitz

        doc = fitz.open(path)
        try:
            if doc.needs_pass and not (
                item.get("password") and doc.authenticate(item["password"])
            ):
                raise WorkerError(f"'{name}' is password protected", "encrypted")
            return "\n".join(page.get_text() for page in doc)
        finally:
            doc.close()
    with open(path, "rb") as handle:
        raw = handle.read()
    for encoding in ("utf-8-sig", "utf-8", "big5", "cp950", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    # Latin-1 maps every byte, so this always succeeds and nothing is lost that
    # the earlier attempts could have recovered.
    return raw.decode("latin-1")


def _as_lines(value):
    """A textarea option arrives as a list; a plain string is accepted too."""
    if isinstance(value, list):
        return [str(v) for v in value]
    return str(value or "").splitlines()


def _sort_key(mode):
    if mode == "numeric":
        def numeric(line):
            found = NUMBER_RE.search(line)
            # Lines with no number sort last rather than blowing up the compare.
            return (0, float(found.group()), "") if found else (1, 0.0, line)

        return numeric
    if mode == "length":
        return lambda line: (len(line), _COLLATE(line) if _COLLATE else line)
    return _COLLATE if _COLLATE else (lambda line: line)


# --- list processing --------------------------------------------------------


def op_list(payload, out_dir):
    """Sort, de-duplicate, filter and reshape a list, one item per line."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}

    text = "\n".join(_text_of(item) for item in items)
    lines = text.splitlines()
    started = len(lines)

    if options.get("trim", True):
        lines = [line.strip() for line in lines]
    if options.get("dropEmpty", True):
        lines = [line for line in lines if line.strip()]

    case = str(options.get("case") or "keep")
    if case == "upper":
        lines = [line.upper() for line in lines]
    elif case == "lower":
        lines = [line.lower() for line in lines]

    keep = str(options.get("contains") or "").strip()
    drop = str(options.get("excludes") or "").strip()
    filtered = 0
    if keep:
        kept = [line for line in lines if keep in line]
        filtered += len(lines) - len(kept)
        lines = kept
    if drop:
        kept = [line for line in lines if drop not in line]
        filtered += len(lines) - len(kept)
        lines = kept

    duplicates = 0
    if options.get("dedupe"):
        seen = set()
        unique = []
        for line in lines:
            if line in seen:
                duplicates += 1
                continue
            seen.add(line)
            unique.append(line)
        lines = unique

    order = str(options.get("sort") or "none")
    if order not in {"none", "asc", "desc", "numeric", "length"}:
        raise WorkerError("unknown sort order", "bad_options")
    if order != "none":
        lines = sorted(lines, key=_sort_key(order), reverse=(order == "desc"))

    prefix = str(options.get("prefix") or "")
    suffix = str(options.get("suffix") or "")
    if prefix or suffix:
        lines = [f"{prefix}{line}{suffix}" for line in lines]
    if options.get("number"):
        width = len(str(len(lines)))
        lines = [f"{i:>{width}}. {line}" for i, line in enumerate(lines, start=1)]

    shape = str(options.get("format") or "lines")
    if shape == "json":
        body, extension = json.dumps(lines, ensure_ascii=False, indent=2), ".json"
    elif shape == "comma":
        body, extension = ", ".join(lines), ".txt"
    elif shape == "lines":
        body, extension = "\n".join(lines), ".txt"
    else:
        raise WorkerError("unknown output format", "bad_options")

    progress(90, "writing")
    name = force_suffix(
        options.get("outputName") or f"{_stem(items[0].get('name'))}_list{extension}",
        extension,
    )
    path = out_path(out_dir, name)
    # utf-8-sig so Excel and Notepad read it as UTF-8 rather than Big5.
    with open(path, "w", encoding="utf-8-sig", newline="\n") as handle:
        handle.write(body)

    rows = [
        [_t("Lines read", "讀入行數"), str(started)],
        [_t("Lines written", "輸出行數"), str(len(lines))],
    ]
    if duplicates:
        rows.append([_t("Duplicates removed", "移除重複"), str(duplicates)])
    if filtered:
        rows.append([_t("Filtered out", "篩掉行數"), str(filtered)])
    return {"files": [describe(path)], "report": {"sections": [_pairs("Result", "結果", rows)]}}


# --- comparison -------------------------------------------------------------

_LABELS = {
    "replace": _t("Changed", "修改"),
    "delete": _t("Removed", "刪除"),
    "insert": _t("Added", "新增"),
}

# How much of a long line to show before it stops being worth reading.
MAX_CELL = 300


def _marked(text, mark, limit=MAX_CELL):
    """A whole side of a change, marked and cut to a readable length."""
    return [{"text": text[:limit], "mark": mark}] if text else []


def _picked(before, after, limit=MAX_CELL):
    """Both sides of a change with the characters that differ picked out.

    A changed line is usually mostly the same line, so showing it whole with
    the difference marked is what a reader needs. Saying "this line changed"
    leaves them to find the change themselves, which for a contract clause is
    the whole job.
    """
    matcher = difflib.SequenceMatcher(None, before, after, autojunk=False)
    left, right = [], []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if i2 > i1:
            left.append({"text": before[i1:i2], "mark": None if tag == "equal" else "out"})
        if j2 > j1:
            right.append({"text": after[j1:j2], "mark": None if tag == "equal" else "in"})
    return _capped(left, limit), _capped(right, limit)


def _capped(pieces, limit):
    """Keep the pieces up to a total length, so one huge line cannot fill the page."""
    out = []
    used = 0
    for piece in pieces:
        if used >= limit:
            out.append({"text": "…", "mark": None})
            break
        out.append({"text": piece["text"][: limit - used], "mark": piece["mark"]})
        used += len(piece["text"])
    return out


def _normalised(lines, options):
    """The lines as they should be compared, which is not how they are shown."""
    if options.get("ignoreCase"):
        lines = [line.lower() for line in lines]
    if options.get("ignoreSpace", True):
        lines = [re.sub(r"\s+", " ", line).strip() for line in lines]
    return lines


def _compare(left, right, options):
    """Line-level changes, each with the differing characters picked out.

    Returns the tallies and one row per change: the kind of change, which
    lines on each side it covers, and both sides ready to be shown.
    """
    matcher = difflib.SequenceMatcher(
        None, _normalised(left, options), _normalised(right, options), autojunk=False
    )
    counts = {"added": 0, "removed": 0, "changed": 0, "same": 0}
    rows = []
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            counts["same"] += i2 - i1
            continue
        if tag == "replace":
            counts["changed"] += max(i2 - i1, j2 - j1)
        elif tag == "delete":
            counts["removed"] += i2 - i1
        else:
            counts["added"] += j2 - j1
        if len(rows) >= MAX_ROWS:
            continue
        before = " / ".join(left[i1:i2])
        after = " / ".join(right[j1:j2])
        if before and after:
            shown_left, shown_right = _picked(before, after)
        else:
            shown_left = _marked(before, "out")
            shown_right = _marked(after, "in")
        rows.append((tag, i1, i2, j1, j2, shown_left, shown_right))
    return counts, rows


def _write_diff(out_dir, name, left, right):
    path = out_path(out_dir, force_suffix(name or "comparison.diff", "diff"))
    with open(path, "w", encoding="utf-8-sig", newline="\n") as handle:
        handle.write(
            "\n".join(
                difflib.unified_diff(left, right, fromfile="before", tofile="after", lineterm="")
            )
        )
    return path


def _sections(counts, rows, columns, unit_en, unit_zh):
    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t(f"{unit_en} added", f"新增{unit_zh}"), str(counts["added"])],
                [_t(f"{unit_en} removed", f"刪除{unit_zh}"), str(counts["removed"])],
                [_t(f"{unit_en} changed", f"修改{unit_zh}"), str(counts["changed"])],
                [_t(f"{unit_en} unchanged", f"未變更{unit_zh}"), str(counts["same"])],
            ],
        )
    ]
    if rows:
        sections.append(
            {
                "title": _t("What changed", "差異明細"),
                "type": "table",
                "columns": columns,
                "rows": rows,
            }
        )
    else:
        sections.append(
            {
                "title": _t("What changed", "差異明細"),
                "type": "note",
                "text": _t("The two versions are identical.", "兩個版本內容相同。"),
            }
        )
    return sections


def op_diff(payload, out_dir):
    """Compare two blocks of text and list what changed."""
    options = payload.get("options") or {}
    left = _as_lines(options.get("left"))
    right = _as_lines(options.get("right"))
    if not left and not right:
        raise WorkerError("paste the two versions you want to compare", "bad_options")

    counts, found = _compare(left, right, options)
    rows = [
        [
            _LABELS[tag],
            str(i1 + 1) if i2 > i1 else "",
            shown_left,
            str(j1 + 1) if j2 > j1 else "",
            shown_right,
        ]
        for tag, i1, i2, j1, j2, shown_left, shown_right in found
    ]

    progress(80, "writing")
    path = _write_diff(out_dir, options.get("outputName"), left, right)
    return {
        "files": [describe(path)],
        "report": {
            "sections": _sections(
                counts,
                rows,
                [
                    _t("Change", "變更"),
                    _t("Before line", "原行號"),
                    _t("Before", "原內容"),
                    _t("After line", "新行號"),
                    _t("After", "新內容"),
                ],
                "Lines",
                "行數",
            )
        },
    }


def op_documents(payload, out_dir):
    """Compare two documents of any kind, down to the character."""
    import _readers

    items = payload.get("inputs") or []
    if not isinstance(items, list) or len(items) != 2:
        raise WorkerError(
            "choose exactly two documents to compare -- the old one first", "need_two"
        )
    options = payload.get("options") or {}

    work = os.path.join(out_dir, "_read")
    os.makedirs(work, exist_ok=True)
    progress(10, os.path.basename(str(items[0].get("name") or "")))
    before = _readers.read(items[0], work)
    progress(45, os.path.basename(str(items[1].get("name") or "")))
    after = _readers.read(items[1], work)
    if not before and not after:
        raise WorkerError(
            "neither document has any text in it to compare -- if they are scans, "
            "run them through OCR first",
            "no_text",
        )

    left = [text for _, text in before]
    right = [text for _, text in after]
    progress(70, "comparing")
    counts, found = _compare(left, right, options)

    def where(spots, start, end):
        # Where a change begins is enough to find it; a range that spans a
        # page break would be more precise and less useful.
        return spots[start][0] if end > start and start < len(spots) else ""

    rows = [
        [
            _LABELS[tag],
            where(before, i1, i2),
            shown_left,
            where(after, j1, j2),
            shown_right,
        ]
        for tag, i1, i2, j1, j2, shown_left, shown_right in found
    ]

    progress(85, "writing")
    path = _write_diff(out_dir, options.get("outputName"), left, right)
    sections = _sections(
        counts,
        rows,
        [
            _t("Change", "變更"),
            _t("Was at", "原位置"),
            _t("Before", "原內容"),
            _t("Now at", "新位置"),
            _t("After", "新內容"),
        ],
        "Passages",
        "段落",
    )
    sections.insert(
        1,
        _pairs(
            "The two documents",
            "比對的兩份文件",
            [
                [_t("Before", "修改前"), os.path.basename(str(items[0].get("name") or ""))],
                [_t("After", "修改後"), os.path.basename(str(items[1].get("name") or ""))],
            ],
        ),
    )
    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"list": op_list, "diff": op_diff, "documents": op_documents}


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
