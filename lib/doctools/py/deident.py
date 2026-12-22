"""Find and mask personal data, in text and in PDFs.

The point of this tool is 個資法 compliance, so a near miss is worse than
useless: a number that gets past it is a leak, and a number it invents is a
corrupted document. Both of the Taiwanese identifiers it looks for carry a
check digit, so those are verified rather than pattern-matched -- otherwise
any ten characters shaped like an ID would be mangled.

In a PDF the text is genuinely removed rather than covered over. Drawing a
black box on top leaves the words underneath, selectable and copyable, which is
the classic way a redacted document leaks anyway.
"""

import os
import re

import pymupdf as fitz
from _pdfutil import (
    describe,
    font_for,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    to_page_rect,
    unique_out_path,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# `search_for` returns the whole line box, from the font's ascender down to its
# descender, so it recovers both the point size the original was set in and
# where its baseline sat. The built-in fonts agree on these proportions to
# within a few percent, which is close enough that the replacement lands on the
# line rather than floating above it.
LINE_HEIGHT = 1.37
BASELINE_UP = 0.22
GUTTER = 2.0

# The order the letters map to 10..35 for the national ID check digit.
ID_LETTERS = "ABCDEFGHJKLMNPQRSTUVXYWZIO"
VAT_WEIGHTS = (1, 2, 1, 2, 1, 2, 4, 1)


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def valid_id(text):
    """Whether a national ID or resident number passes its check digit."""
    body = text.upper()
    if len(body) != 10 or body[0] not in ID_LETTERS:
        return False
    head = ID_LETTERS.index(body[0]) + 10
    total = head // 10 + (head % 10) * 9
    tail = body[1:]
    # A resident certificate puts a second letter where the gender digit sits.
    if tail[0].isalpha():
        second = ID_LETTERS.index(tail[0]) + 10 if tail[0] in ID_LETTERS else -1
        if second < 0:
            return False
        tail = str(second % 10) + tail[1:]
    if not tail.isdigit():
        return False
    for position, digit in enumerate(tail[:8]):
        total += int(digit) * (8 - position)
    return (total + int(tail[8])) % 10 == 0


def valid_vat(text):
    """Whether a company number passes the 統一編號 check."""
    if len(text) != 8 or not text.isdigit():
        return False
    total = 0
    for digit, weight in zip(map(int, text), VAT_WEIGHTS):
        product = digit * weight
        total += product // 10 + product % 10
    if total % 5 == 0:
        return True
    # The rule has always had this exception for a 7 in the seventh place.
    return text[6] == "7" and (total + 1) % 5 == 0


def valid_card(text):
    """Luhn, so a run of digits is only treated as a card if it checks out."""
    digits = [int(c) for c in text if c.isdigit()]
    if not 13 <= len(digits) <= 19:
        return False
    total = 0
    for position, digit in enumerate(reversed(digits)):
        if position % 2:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


# Each rule is (key, English name, Chinese name, pattern, extra check).
# The patterns are deliberately loose; the check digit does the deciding.
RULES = [
    ("id", "National ID", "身分證字號", re.compile(r"\b[A-Za-z][A-Za-z0-9]\d{8}\b"), valid_id),
    ("vat", "Company number", "統一編號", re.compile(r"(?<!\d)\d{8}(?!\d)"), valid_vat),
    ("card", "Payment card", "信用卡號", re.compile(r"(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)"), valid_card),
    ("mobile", "Mobile number", "手機號碼", re.compile(r"(?<!\d)09\d{2}[- ]?\d{3}[- ]?\d{3}(?!\d)"), None),
    (
        "phone",
        "Landline",
        "市話號碼",
        re.compile(r"(?<![\d-])0\d{1,2}[- ]?\d{6,8}(?:[ ]?#\d{1,5})?(?![\d-])"),
        None,
    ),
    ("email", "Email address", "電子郵件", re.compile(r"\b[\w.+-]+@[\w-]+\.[\w.-]+\b"), None),
    (
        "address",
        "Address",
        "地址",
        re.compile(
            r"[一-鿿]{2,8}[縣市][一-鿿]{1,6}[鄉鎮市區]"
            r"[一-鿿0-9]{0,20}?\d{1,4}號(?:之\d{1,3})?"
            r"(?:\d{1,3}樓)?"
        ),
        None,
    ),
    ("passport", "Passport number", "護照號碼", re.compile(r"(?<![\dA-Za-z])3\d{8}(?![\dA-Za-z])"), None),
    ("plate", "Vehicle plate", "車牌號碼", re.compile(r"\b[A-Z]{2,3}-\d{3,4}\b|\b\d{3,4}-[A-Z]{2,3}\b"), None),
]

BY_KEY = {rule[0]: rule for rule in RULES}
DEFAULT_KEYS = ["id", "vat", "card", "mobile", "phone", "email"]


def _chosen(options):
    """Which detectors to run, in the order they are defined."""
    picked = options.get("detect", DEFAULT_KEYS)
    if isinstance(picked, str):
        picked = [picked]
    if not picked:
        # Unticking everything is a mistake worth hearing about, not a request
        # to hand back an unchanged copy of a file full of personal data.
        raise WorkerError("choose at least one kind of personal data to look for", "bad_options")
    unknown = [key for key in picked if key not in BY_KEY]
    if unknown:
        raise WorkerError(f"unknown kind of personal data: {unknown[0]}", "bad_options")
    return [BY_KEY[key] for key in BY_KEY if key in set(picked)]


def _replacement(found, rule, style):
    """What goes in place of a hit."""
    if style == "label":
        return f"[{rule[2]}]"
    if style == "remove":
        return ""
    # Masked: keep enough for a person to recognise their own record without
    # the value staying usable.
    if rule[0] == "email":
        # The domain is the useful half for reading a log back, and it is not
        # what identifies anyone; the mailbox is.
        local, at, domain = found.partition("@")
        return (local[0] if local else "") + "*" * max(1, len(local) - 1) + at + domain
    if rule[0] == "address":
        # Keeping the tail would leave the house and floor number, which is the
        # identifying part. Keep only as far as the city.
        # Lazy, or the 市 in 市府路 would be taken as the end of the city name.
        city = re.match(r"[一-鿿]{1,7}?[縣市]", found)
        head = city.group() if city else found[:3]
        return head + "*" * (len(found) - len(head))

    length = len(found)
    if length <= 4:
        return found[0] + "*" * (length - 1)
    keep_front = 1 if rule[0] == "id" else 3
    keep_back = 3
    if length <= keep_front + keep_back:
        keep_front, keep_back = 1, 1
    return found[:keep_front] + "*" * (length - keep_front - keep_back) + found[-keep_back:]


def _scan(text, rules):
    """Every hit in `text`, as (start, end, matched text, rule), non-overlapping.

    Rules are applied in order and a later rule may not claim a span an earlier
    one already took, so a company number inside a card number stays a card.
    """
    taken = []
    hits = []
    for rule in rules:
        for match in rule[3].finditer(text):
            start, end = match.span()
            if any(start < t_end and end > t_start for t_start, t_end in taken):
                continue
            found = match.group()
            check = rule[4]
            if check and not check(found):
                continue
            taken.append((start, end))
            hits.append((start, end, found, rule))
    hits.sort(key=lambda h: h[0])
    return hits


def _apply(text, hits, style):
    out = []
    last = 0
    for start, end, found, rule in hits:
        out.append(text[last:start])
        out.append(_replacement(found, rule, style))
        last = end
    out.append(text[last:])
    return "".join(out)


def _counts_section(counts, rules):
    rows = [
        [_t(rule[1], rule[2]), str(counts.get(rule[0], 0))]
        for rule in rules
        if counts.get(rule[0])
    ]
    if not rows:
        return {
            "title": _t("What was found", "偵測結果"),
            "type": "note",
            "text": _t(
                "No personal data of the chosen kinds was found. Check it by eye "
                "as well -- this looks for known patterns, not for everything.",
                "未偵測到所選類型的個人資料。仍建議人工複核：本工具只比對已知格式，"
                "無法涵蓋所有情況。",
            ),
        }
    return {
        "title": _t("What was found", "偵測結果"),
        "type": "table",
        "columns": [_t("Kind", "類型"), _t("Found", "筆數")],
        "rows": rows,
    }


def _style(options):
    style = str(options.get("style") or "mask")
    if style not in {"mask", "label", "remove"}:
        raise WorkerError("unknown replacement style", "bad_options")
    return style


# --- text -------------------------------------------------------------------


def _read(item):
    path = item.get("path")
    name = os.path.basename(str(item.get("name") or "the file"))
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{name}' is missing", "missing_input")
    with open(path, "rb") as handle:
        raw = handle.read()
    for encoding in ("utf-8-sig", "utf-8", "big5", "cp950", "gb18030"):
        try:
            return raw.decode(encoding)
        except UnicodeDecodeError:
            continue
    return raw.decode("latin-1")


def op_text(payload, out_dir):
    """Mask personal data in a text file."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    rules = _chosen(options)
    style = _style(options)

    text = "\n".join(_read(item) for item in items)
    hits = _scan(text, rules)
    counts = {}
    for _, _, _, rule in hits:
        counts[rule[0]] = counts.get(rule[0], 0) + 1

    progress(80, "writing")
    path = out_path(
        out_dir,
        force_suffix(options.get("outputName") or f"{_stem(items[0].get('name'))}_masked.txt", "txt"),
    )
    with open(path, "w", encoding="utf-8-sig", newline="\n") as handle:
        handle.write(_apply(text, hits, style))

    return {
        "files": [describe(path)],
        "report": {
            "sections": [
                _pairs("Result", "結果", [[_t("Items masked", "已遮蔽筆數"), str(len(hits))]]),
                _counts_section(counts, rules),
            ]
        },
    }


# --- PDF --------------------------------------------------------------------


def _room(page, box, words):
    """How wide the replacement may be before it collides with something.

    A label spells out what a number only implied, and the Chinese font draws
    every glyph full-width, so it rarely fits the hole it is filling. Usually
    the value sits at the end of its line with white space after it; using that
    space keeps every label at the document's own text size instead of
    shrinking each one to a different width.
    """
    # `box` and the extracted word coordinates are in the PDF's unrotated
    # content space.  `page.rect`, however, is the visual rectangle after the
    # page's /Rotate metadata; on a 90° / 270° page its x1 is the raw height.
    # Convert that visible rectangle back before using its right edge, or a
    # replacement near the edge is allowed to run off the underlying page and
    # is clipped when rendered.
    limit = to_page_rect(page, page.rect).x1
    middle = (box.y0 + box.y1) / 2
    for x0, y0, y1 in words:
        if y0 < middle < y1 and x0 >= box.x1:
            limit = min(limit, x0)
    return max(box.width, limit - box.x0 - GUTTER)


def _draw(page, box, text, room, black):
    """Put the replacement back on the line the original text sat on."""
    name = font_for(text)
    size = box.height / LINE_HEIGHT
    width = fitz.get_text_length(text, name, size)
    if width > room:
        size *= room / width
    page.insert_text(
        (box.x0, box.y1 - BASELINE_UP * box.height),
        text,
        fontsize=size,
        fontname=name,
        color=(1, 1, 1) if black else (0, 0, 0),
    )


def op_document(payload, out_dir):
    """Redact personal data out of a PDF, removing the text rather than hiding it."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    rules = _chosen(options)
    style = _style(options)
    black = bool(options.get("blackBars"))

    files = []
    counts = {}
    total = 0
    for position, item in enumerate(items):
        path, total = _redact(item, out_dir, options, rules, style, black, counts, total, position, len(items))
        files.append(describe(path))

    rows = [
        [_t("Items redacted", "已塗銷筆數"), str(sum(counts.values()))],
        [_t("Places on the page", "頁面塗銷處"), str(total)],
    ]
    if len(items) > 1:
        rows.insert(0, [_t("Files redacted", "已處理檔案數"), str(len(items))])

    return {
        "files": files,
        "report": {
            "sections": [
                _pairs("Result", "結果", rows),
                _counts_section(counts, rules),
                {
                    "title": _t("Note", "說明"),
                    "type": "note",
                    "text": _t(
                        "The text was removed from the file, not covered up, so it "
                        "cannot be selected or copied out of the result.",
                        "文字已自檔案中移除，而非以色塊遮蓋，因此無法從輸出檔中選取或複製。",
                    ),
                },
            ]
        },
    }


def _redact(item, out_dir, options, rules, style, black, counts, total, position, of):
    """Redact one PDF, adding what it found to the running `counts` and `total`."""
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        indices = parse_pages(options.get("pages"), doc.page_count)
        for count, index in enumerate(indices):
            progress(int((position + count / max(1, len(indices))) / of * 85), f"page {index + 1}")
            page = doc[index]
            hits = _scan(page.get_text(), rules)
            if not hits:
                continue
            # Read before redacting: applying the redactions is what deletes
            # the text, so afterwards there is nothing left to measure against.
            words = [(w[0], w[1], w[3]) for w in page.get_text("words")]
            marks = []
            seen = set()
            for _, _, found, rule in hits:
                # `search_for` already returns every place the value appears, so
                # a value that occurs twice would otherwise be redacted twice
                # over -- and counted twice in the report.
                if found in seen:
                    continue
                seen.add(found)
                boxes = page.search_for(found)
                if not boxes:
                    # The text layer runs the words together differently from
                    # how they are drawn; nothing to redact if it cannot be
                    # located on the page, and a silent miss would be a leak.
                    raise WorkerError(
                        f"found a {rule[1].lower()} on page {index + 1} that could not be "
                        f"located on the page -- convert the file to a plain PDF and retry",
                        "unplaceable",
                    )
                replacement = _replacement(found, rule, style)
                for box in boxes:
                    page.add_redact_annot(
                        box,
                        fill=(0, 0, 0) if black else (1, 1, 1),
                        cross_out=False,
                    )
                    if replacement:
                        marks.append((box, replacement, _room(page, box, words)))
                    total += 1
                counts[rule[0]] = counts.get(rule[0], 0) + 1
            # This is the step that actually deletes the underlying text.
            page.apply_redactions()
            # Applying a redaction erases everything inside its rectangle, so
            # the replacement can only be drawn once that has happened.
            for box, replacement, room in marks:
                _draw(page, box, replacement, room, black)

        progress(92, "writing")
        # A chosen name can only belong to one file, so a batch falls back to
        # naming each output after the PDF it came from.
        name = options.get("outputName") if of == 1 else None
        path = unique_out_path(
            out_dir, force_suffix(name or f"{_stem(item.get('name'))}_masked.pdf", "pdf")
        )
        doc.save(path, **SAVE)
        return path, total
    finally:
        doc.close()


def op_run(payload, out_dir):
    """De-identify whatever was dropped in, PDF or text.

    The file already says which of the two it is, so asking the user to say it
    again would only be a chance to get it wrong.
    """
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    kinds = {"document" if str(item.get("kind") or "").lower() == "pdf" else "text" for item in items}
    if len(kinds) > 1:
        raise WorkerError(
            "these are PDFs and text files together; run each sort on its own",
            "mixed_input",
        )
    return OPS[kinds.pop()](payload, out_dir)


OPS = {"text": op_text, "document": op_document, "run": op_run}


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
