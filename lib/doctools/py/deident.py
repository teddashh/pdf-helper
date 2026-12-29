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

import hashlib
import os
import re
from collections import Counter

import pymupdf as fitz
from _batch import batch
from _pdfutil import (
    describe,
    discard_redacted_thumbnails,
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
    body = text.upper().replace("\r", "").replace("\n", "")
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
# Han letters count as regex word characters. Limit ID boundaries to the
# identifier alphabet and retain offsets when normalizing full-width digits.
WIDTH = str.maketrans({c: c - 0xFEE0 for c in range(0xFF01, 0xFF5F)})
NATIONAL_ID = re.compile(
    r"(?<![A-Za-z0-9])[A-Za-z](?:\r?\n)?[A-Za-z0-9](?:(?:\r?\n)?[0-9]){8}(?![A-Za-z0-9])"
)
RULES = [
    ("id", "National ID", "身分證字號", NATIONAL_ID, valid_id),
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
    taken = bytearray(len(text))
    text = text.translate(WIDTH) if not text.isascii() else text
    hits = []
    for rule in rules:
        for match in rule[3].finditer(text):
            start, end = match.span()
            if taken.find(b"\1", start, end) >= 0:
                continue
            found = match.group()
            check = rule[4]
            if check and not check(found):
                continue
            taken[start:end] = b"\1" * (end - start)
            if rule[0] == "id":
                found = found.replace("\r", "").replace("\n", "")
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

    if options.get("preserve"):
        raise WorkerError("preview references apply to PDFs only", "bad_options")
    if options.get("preview"):
        return {"files": [], "report": {"sections": [_counts_section(counts, rules)]}}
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


def _locations(page, text, hits):
    """Map each matched character range back to its own line boxes.

    A page-wide search for the same string would also erase unrelated SKUs,
    repeated matches intentionally retained by a reviewer and nearby labels.
    """
    flags = fitz.TEXTFLAGS_TEXT
    lines = []
    plain = []
    offset = 0
    for block in page.get_text("rawdict", flags=flags)["blocks"]:
        for line in block.get("lines", []):
            chars = [c for span in line["spans"] for c in span["chars"]]
            plain.append("".join(c["c"] for c in chars) + "\n")
            lines.append((offset, chars))
            offset += len(plain[-1])
    if "".join(plain) != text:
        raise WorkerError("text positions disagree with the PDF, inspect the source", "unplaceable")

    at = 0
    for start, end, found, rule in hits:
        boxes = []
        while at < len(lines) and lines[at][0] + len(lines[at][1]) <= start:
            at += 1
        i = at
        while i < len(lines) and lines[i][0] < end:
            offset, chars = lines[i]
            rect = fitz.Rect()
            for char in chars[max(0, start - offset):end - offset]:
                rect |= fitz.Rect(char["bbox"])
            if not rect.is_empty:
                boxes.append(rect)
            i += 1
        if not boxes:
            raise WorkerError("could not locate personal data on the page", "unplaceable")
        yield start, found, rule, boxes


def op_document(payload, out_dir):
    items = payload.get("inputs")
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}
    rules = _chosen(options)
    style = _style(options)
    preview = options.get("preview", False)
    preserve = set(options.get("preserve") or [])
    if preview and preserve:
        raise WorkerError("preview the current document before keeping matches", "bad_options")

    files, locations = [], []
    counts = Counter()
    audit = Counter()
    for position, item in enumerate(items, 1):
        path = _redact(item, out_dir, options, rules, style, counts, audit, locations, preserve, position, len(items))
        if path:
            files.append(describe(path))
    if preserve:
        raise WorkerError("unknown or outdated preview code, preview the current files again", "bad_options")

    return {"files": files, "report": _document_report(len(items), preview, rules, counts, audit, locations)}


def _document_report(count, preview, rules, counts, audit, locations):
    rows = [
        [_t("Matches", "偵測筆數") if preview else _t("Items redacted", "已塗銷筆數"), str(sum(counts.values()))],
        [_t("Places on the page", "頁面位置數"), str(audit["places"])],
    ]
    if count > 1:
        rows.insert(0, [_t("Files inspected", "檢查檔案數") if preview else _t("Files redacted", "已處理檔案數"), str(count)])
    checks = [
        [_t("Source pages checked", "原稿已檢查頁數"), str(audit["checked"])],
        [_t("Pages outside selection", "未選取頁數"), str(audit["outside"])],
        [_t("Pages without text in source", "原稿無文字頁數"), str(audit["empty"])],
        [_t("Pages with images to inspect", "需人工檢查影像頁數"), str(audit["images"])],
    ]
    if not preview:
        checks.extend([
            [_t("Retained matches", "指定保留筆數"), str(audit["kept"])],
            [_t("Matches on reopening selected pages", "重開成品後選取頁面偵測筆數"), str(audit["remaining"])],
        ])
    sections = [
        _pairs("Result", "結果", rows),
        _pairs("Source review", "原稿複核", checks) if preview else _pairs("Output review", "成品複核", checks),
        {"title": _t("Scope", "檢查範圍"), "type": "note", "text": _t(
            "Only selected patterns in PDF text were checked. Inspect images, form fields, comments, attachments, "
            "other pages and document properties separately. Run the pre-submission check before sharing.",
            "僅檢查 PDF 文字層中的指定類型。影像、表單、註解、附件、其他頁面及文件屬性需另行確認。分享前請執行送件前檢核。",
        )},
        _counts_section(counts, rules),
    ]
    if locations:
        sections.append({
            "title": _t("PDF locations", "PDF 位置"), "type": "table",
            "columns": [_t("Code", "代碼"), _t("File #", "檔案序號"), _t("Page", "頁碼"),
                        _t("Kind", "類型"), _t("Left / top", "左側 / 頂端")],
            "rows": locations,
        })
    if audit["truncated"]:
        sections.append({"title": _t("First 500 matches", "前 500 處"), "type": "note", "text": _t(
            "Narrow the page range to review the remaining matches.",
            "請縮小頁面範圍，檢視其餘偵測項目。",
        )})
    privacy = {key: audit[key] for key in ("images", "empty", "outside", "remaining", "places")}
    return {"sections": sections, "privacy": privacy}


def _redact(item, out_dir, options, rules, style, counts, audit, locations, preserve, position, of):
    black = bool(options.get("blackBars"))
    preview = options.get("preview", False)
    # A preserve code is only valid for this input's exact bytes and location.
    with open(item["path"], "rb") as source:
        identity = hashlib.file_digest(source, "sha256").digest()
    with open_pdf(item["path"], item.get("password")) as doc:
        indices = parse_pages(options.get("pages"), doc.page_count)
        audit["checked"] += len(indices)
        audit["outside"] += len(doc) - len(indices)
        redacted = set()
        for count, index in enumerate(indices):
            progress(int(count / len(indices) * 90), f"page {index + 1}")
            page = doc[index]
            text = page.get_text()
            audit["empty"] += not text.strip()
            audit["images"] += bool(page.get_images() or page.get_image_info())
            hits = _scan(text, rules)
            if not hits:
                continue
            words = [(w[0], w[1], w[3]) for w in page.get_text("words")]
            marks, seen = [], set()
            for start, found, rule, boxes in _locations(page, text, hits):
                key = f"{position}/{index}/{start}/{rule[0]}".encode()
                code = hashlib.sha256(identity + key).hexdigest()[:16]
                if preview:
                    if len(locations) < 500:
                        box = boxes[0] * page.rotation_matrix
                        where = f"{box.x0 / page.rect.width:.0%} / {box.y0 / page.rect.height:.0%}"
                        locations.append([code, position, index + 1, _t(rule[1], rule[2]), where])
                    else:
                        audit["truncated"] = True
                elif code in preserve:
                    audit["kept"] += 1
                    preserve.remove(code)
                    continue
                if found not in seen:
                    counts[rule[0]] += 1
                    seen.add(found)
                audit["places"] += 1
                if preview:
                    continue
                for box in boxes:
                    page.add_redact_annot(box, fill=(0, 0, 0) if black else (1, 1, 1), cross_out=False)
                replacement = _replacement(found, rule, style)
                if replacement:
                    marks.append((boxes[0], replacement, _room(page, boxes[0], words)))
            if not preview and seen:
                page.apply_redactions()
                redacted.add(page.xref)
                for box, replacement, room in marks:
                    _draw(page, box, replacement, room, black)
        if preview:
            return None
        name = options.get("outputName") if of == 1 else None
        path = unique_out_path(out_dir, force_suffix(name or f"{_stem(item.get('name'))}_masked.pdf", "pdf"))
        if options.get("clearProperties"):
            doc.set_metadata({})
            doc.del_xml_metadata()
        discard_redacted_thumbnails(doc, redacted)
        doc.save(path, **SAVE)
    with open_pdf(path) as result:
        for index in indices:
            audit["remaining"] += len(_scan(result[index].get_text(), rules))
    return path


def _batch(payload, out_dir, items):
    options = payload.get("options") or {}
    rules, style = _chosen(options), _style(options)
    preview = options.get("preview", False)
    preserve = set(options.get("preserve") or [])
    if preview and preserve:
        raise WorkerError("preview the current document before keeping matches", "bad_options")

    def transform(request, folder):
        item, = request["inputs"]
        if str(item.get("kind")).lower() != "pdf":
            return op_text({**request, "options": {**request["options"], "preserve": []}}, folder)
        # Keep the original file number even when earlier files failed. Match
        # codes depend on it, and duplicate uploads must remain distinguishable.
        counts, audit, locations = Counter(), Counter(), []
        remaining = preserve.copy()
        path = _redact(item, folder, request["options"], rules, style, counts, audit,
                       locations, remaining, request["position"], len(items))
        return {"files": [describe(path)] if path else [], "counts": counts, "audit": audit,
                "locations": locations, "kept": preserve - remaining}

    def finish(results):
        counts, audit, locations = Counter(), Counter(), []
        text_sections = []
        documents = 0
        for position, result in results.items():
            if "counts" not in result:
                for section in result["report"]["sections"]:
                    section["title"] = {k: f"#{position} · {v}" for k, v in section["title"].items()}
                    text_sections.append(section)
                continue
            documents += 1
            counts.update(result["counts"])
            audit.update(result["audit"])
            locations.extend(result["locations"])
            preserve.difference_update(result["kept"])
        if preserve:
            raise WorkerError("unknown or outdated preview code, preview the current files again", "bad_options")
        report = {"sections": []}
        if documents:
            audit["truncated"] |= len(locations) > 500
            report = _document_report(documents, preview, rules, counts, audit, locations[:500])
        report["sections"].extend(text_sections)
        return report

    return batch(payload, out_dir, items, transform, "masked.zip", preview=preview, finish=finish)


def op_run(payload, out_dir):
    """De-identify whatever was dropped in, PDF or text.

    The file already says which of the two it is, so asking the user to say it
    again would only be a chance to get it wrong.
    """
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    if len(items) > 1:
        return _batch(payload, out_dir, items)
    return (op_document if str(items[0].get("kind")).lower() == "pdf" else op_text)(payload, out_dir)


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
