"""Reading a scanned document, so it can be searched and copied from.

A scan is a picture of a page. Nothing in it is text, so nothing in it can be
searched, selected or quoted. This puts the words back without touching the
picture: each page is recognised, and the words are written onto it in
invisible ink, exactly over the marks they came from. The document still looks
like the scan it was -- because it is -- but a reader can now find a number in
it, and a copy and paste produces words rather than nothing.

Two things it is careful about, both of which ruin a scan when they are ignored:

A page that already has text is left alone. Many documents are only partly
scanned, and laying a second, worse copy of the words over a page that already
had good ones makes every search return two hits and every copy come out
doubled.

A page that was fed in sideways is stood upright before it is read, and the
words are then put back where they belong on the crooked page. Recognition of
upside-down text fails outright rather than degrading, so a document with one
page the wrong way up would otherwise come back silently missing that page.
"""

import os
import re
from time import monotonic

import pymupdf as fitz
import pytesseract
from _pdfutil import (
    describe,
    font_for,
    force_suffix,
    open_pdf,
    parse_pages,
    render_page,
    to_page_point,
    unique_out_path,
)
from _worker import WorkerError, progress, run
from PIL import Image

SAVE = {"garbage": 4, "deflate": True}

# What Tesseract is trained for. Much below this and recognition falls off
# sharply; much above it and a long document spends minutes producing nothing
# better.
READ_DPI = 300

# Reclaim render caches between recognition windows. Typed and unselected
# pages never consume a recognition slot. Reserve time to save the PDF and
# exact retry ranges before the job controller's 30-minute wall clock limit.
WINDOW = 200
MAX_RECOGNITIONS = 500
SOFT_LIMIT_SECONDS = 26 * 60

OUTCOMES = {
    "existing": ("Existing text", "原有文字"),
    "recognized": ("Recognized", "已辨識"),
    "weak": ("Low confidence", "信心偏低"),
    "empty": ("No readable text", "未讀到文字"),
    "failed": ("Recognition failed", "辨識失敗"),
    "deferred": ("Processing limit", "超出本次處理上限"),
    "excluded": ("Outside selection", "未選取"),
}

# How much of a page its own words have to cover before it counts as written
# rather than scanned. Counting characters instead would strand a scan that
# someone stamped a page number or a filing reference onto: those are real text,
# so the page looks written, and its whole body would go unread. Even a title
# page with a single line on it covers several times this.
WRITTEN_COVERAGE = 0.01

# Tesseract's own confidence in which way up the page is. Below this it is
# guessing, and turning a page on a guess is worse than leaving it.
TURN_CONFIDENCE = 1.0

# Words it is this unsure of are usually marks on the paper rather than
# language, and putting them in makes a search for them succeed wrongly.
MIN_WORD_CONFIDENCE = 30.0

# Everything installed, and what each is called in the two languages.
LANGUAGES = {
    "chi_tra": ("Traditional Chinese", "繁體中文"),
    "chi_sim": ("Simplified Chinese", "简体中文"),
    "eng": ("English", "英文"),
}
DEFAULT_LANGUAGES = ["chi_tra", "eng"]

# Page segmentation 3 is Tesseract's own default: find the blocks and columns
# without being told. The modes that assume a single block are faster but run a
# two-column page together into nonsense.
SEGMENTATION = "--psm 3"

WHITESPACE_RE = re.compile(r"\s+")


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _note(title_en, title_zh, text_en, text_zh):
    return {"title": _t(title_en, title_zh), "type": "note", "text": _t(text_en, text_zh)}


def _stem(name):
    base = os.path.basename(str(name or "document"))
    return re.sub(r"\.[A-Za-z0-9]{1,5}$", "", base) or "document"


def _languages(options):
    chosen = DEFAULT_LANGUAGES if options.get("languages") is None else options.get("languages")
    if isinstance(chosen, str):
        chosen = [chosen]
    picked = [str(code) for code in chosen if str(code) in LANGUAGES]
    if not picked:
        raise WorkerError(
            "choose at least one language to look for on the page", "no_language"
        )
    return picked


def _installed():
    try:
        return set(pytesseract.get_languages(config=""))
    except Exception as exc:
        raise WorkerError(
            "text recognition is not installed on this server -- ask an "
            "administrator for 'tesseract-ocr'",
            "no_ocr",
        ) from exc


def _check(languages):
    have = _installed()
    missing = [code for code in languages if code not in have]
    if missing:
        names = ", ".join(LANGUAGES[code][0] for code in missing)
        packs = ", ".join("tesseract-ocr-" + code.replace("_", "-") for code in missing)
        raise WorkerError(
            f"this server cannot read {names} -- ask an administrator for '{packs}'",
            "no_language_pack",
        )


def _already_written(page):
    """Whether this page carries text of its own, rather than a stamp on a scan."""
    area = abs(page.rect.get_area())
    if not area:
        return False
    words = page.get_text("words")
    covered = sum(abs((x1 - x0) * (y1 - y0)) for x0, y0, x1, y1, *_ in words)
    if covered / area >= WRITTEN_COVERAGE:
        return True
    # A previous recognition can be a single short line. Do not duplicate
    # invisible OCR text on retries, even below the ordinary coverage cutoff.
    return bool(words) and any(run["type"] == 3 for run in page.get_texttrace())


def _picture(page):
    """The page as Tesseract wants to see it: grey, at the resolution it likes."""
    # A camera image without DPI metadata may look poster-sized. Bound
    # supersampling while keeping A4 and Letter scans at the requested DPI.
    area = max(page.rect.get_area(), 1)
    dpi = min(READ_DPI, max(1, int(72 * (12_000_000 / area) ** 0.5)))
    pixmap = render_page(page, dpi=dpi)
    picture = Image.frombytes("RGB", (pixmap.width, pixmap.height), pixmap.samples)
    return picture.convert("L"), dpi


def _which_way_up(picture):
    """How far clockwise the page has to turn to stand up, or 0 if unsure."""
    try:
        found = pytesseract.image_to_osd(picture, output_type=pytesseract.Output.DICT, timeout=12)
    except (RuntimeError, ValueError, OSError):  # too little text to determine orientation
        return 0
    if float(found.get("orientation_conf") or 0) < TURN_CONFIDENCE:
        return 0
    turn = int(found.get("rotate") or 0) % 360
    return turn if turn in (90, 180, 270) else 0


def _unturn(box, turn, width, height):
    """A box found on the uprighted picture, back where it sits on the original.

    `width` and `height` are the original picture's, and `turn` is how far
    clockwise it had to go to stand up -- so this undoes exactly that much.
    """
    x, y, w, h = box
    if turn == 90:
        return (y, height - x - w, h, w)
    if turn == 180:
        return (width - x - w, height - y - h, w, h)
    if turn == 270:
        return (width - y - h, x, h, w)
    return (x, y, w, h)


def _lines(picture, languages):
    """The lines of text on a picture, each with where it sits and how sure it is.

    Words are gathered back into the lines Tesseract found them on rather than
    written one at a time, because a phrase whose characters land in separate
    boxes cannot be searched for as a phrase -- and Chinese arrives one or two
    characters at a time.
    """
    found = pytesseract.image_to_data(
        picture,
        lang="+".join(languages),
        config=SEGMENTATION,
        timeout=60,
        output_type=pytesseract.Output.DICT,
    )
    grouped = {}
    for at, word in enumerate(found["text"]):
        word = WHITESPACE_RE.sub("", word or "")
        confidence = float(found["conf"][at])
        if not word or confidence < MIN_WORD_CONFIDENCE:
            continue
        key = (found["block_num"][at], found["par_num"][at], found["line_num"][at])
        grouped.setdefault(key, []).append(
            (
                found["left"][at],
                found["top"][at],
                found["width"][at],
                found["height"][at],
                word,
                confidence,
            )
        )

    lines = []
    for words in grouped.values():
        words.sort(key=lambda w: w[0])
        joined = "".join(w[4] for w in words)
        # Chinese is not spaced between words; Latin is, and running it
        # together would make every phrase in it unsearchable.
        text = joined if font_for(joined) == "china-t" else " ".join(w[4] for w in words)
        left = min(w[0] for w in words)
        top = min(w[1] for w in words)
        lines.append(
            {
                "text": text,
                "box": (
                    left,
                    top,
                    max(w[0] + w[2] for w in words) - left,
                    max(w[1] + w[3] for w in words) - top,
                ),
                "confidence": sum(w[5] for w in words) / len(words),
                "words": len(words),
            }
        )
    return lines


# Where a line of text starts, and how far it runs, for each way up a page can
# be. `insert_text` draws from the baseline outwards in the direction it is
# turned, so both the corner and which side of the box is its length change.
def _origin(box, turn):
    x, y, w, h = box
    if turn == 90:
        return (x + w * 0.84, y + h)
    if turn == 180:
        return (x + w, y + h * 0.16)
    if turn == 270:
        return (x + w * 0.16, y)
    return (x, y + h * 0.84)


def _write(page, lines, turn, picture, dpi):
    """Put the recognised lines onto the page in invisible ink."""
    scale = 72.0 / dpi
    written = 0
    for line in lines:
        text = line["text"]
        box = _unturn(line["box"], turn, picture.width, picture.height)
        x, y, w, h = (value * scale for value in box)
        font = font_for(text)
        length = fitz.get_text_length(text, fontname=font, fontsize=1)
        if not length or w <= 0 or h <= 0:
            continue
        # Sideways text runs down the box, not across it, so its length is the
        # other side. Sizing it to fit is what makes a selection cover the words
        # a reader dragged over rather than a box of the wrong shape.
        along = h if turn in (90, 270) else w
        visual_origin = fitz.Point(_origin((x, y, w, h), turn))
        page.insert_text(
            to_page_point(page, visual_origin),
            text,
            fontname=font,
            fontsize=along / length,
            render_mode=3,  # drawn but not shown: the scan underneath is what is read
            # `turn` is Tesseract's orientation inside the rendered picture;
            # /Rotate is the page's separate visual orientation. Both have to
            # be undone when writing into unrotated PDF content coordinates.
            rotate=(turn + page.rotation) % 360,
        )
        written += 1
    return written


def _as_pdf(item):
    """The upload as a document, wrapping a photograph in a page of its own."""
    path = item.get("path")
    name = os.path.basename(str(item.get("name") or "the file"))
    if not path or not os.path.isfile(path):
        raise WorkerError(f"'{name}' is missing", "missing_input")
    if str(item.get("kind") or "").lower() == "pdf":
        return open_pdf(path, item.get("password"))
    try:
        with Image.open(path) as picture:
            picture.load()
    except Exception as exc:
        raise WorkerError(
            f"'{name}' is neither a PDF nor a picture this can read", "bad_input"
        ) from exc
    try:
        with fitz.open(path) as photo:
            return fitz.open("pdf", photo.convert_to_pdf())
    except Exception as exc:
        raise WorkerError(f"'{name}' could not be turned into a page", "bad_input") from exc


def _ranges(numbers):
    """Contiguous page ranges, directly reusable as the next page selection."""
    groups = []
    for n in numbers:
        if groups and groups[-1][1] == n - 1:
            groups[-1][1] = n
        else:
            groups.append([n, n])
    return ", ".join(str(a) if a == b else f"{a}-{b}" for a, b in groups)


def _recognize(page, languages, tally, save_text, scores):
    picture, dpi = _picture(page)
    try:
        turn = _which_way_up(picture)
        upright = picture.rotate(-turn, expand=True) if turn else picture
        lines = _lines(upright, languages)
    except (RuntimeError, OSError):
        # Tesseract can time out or fail on a single page. Leave that page
        # intact, flag the exact retry location and continue independently.
        return "failed"
    tally["read"] += 1
    if not lines:
        return "empty"
    written = _write(page, lines, turn, picture, dpi)
    if turn:
        tally["turned"] += 1
    words = sum(line["words"] for line in lines)
    weighted = sum(line["confidence"] * line["words"] for line in lines)
    tally["words"] += words
    tally["weighted"] += weighted
    if save_text:
        tally["text"].extend(line["text"] for line in lines)
    if written != len(lines) or not page.get_text().strip():
        return "failed"
    score = round(weighted / words, 1)
    scores[page.number + 1] = score
    return "weak" if score < 70 else "recognized"


def _read_document(item, options, languages, out_dir, share, deadline):
    name = os.path.basename(str(item.get("name") or "document"))
    doc = _as_pdf(item)
    try:
        skip_written = options.get("skipPagesWithText", True)
        pages = doc.page_count
        selected = set(parse_pages(options.get("pages"), pages))
        if not selected:
            raise WorkerError("that page range selects no pages", "bad_pages")
        outcomes = {key: [] for key in OUTCOMES}
        scores = {}
        tally = {"pages": pages, "read": 0, "skipped": 0, "turned": 0, "words": 0, "weighted": 0, "text": []}
        attempts = 0
        for number in range(pages):
            if number not in selected:
                status = "excluded"
            elif monotonic() >= deadline:
                status = "deferred"
            elif skip_written and _already_written(doc[number]):
                status = "existing"
                tally["skipped"] += 1
            elif attempts >= MAX_RECOGNITIONS:
                status = "deferred"
            else:
                if attempts and attempts % WINDOW == 0:
                    fitz.TOOLS.store_shrink(100)
                progress(int(share[0] + (number / pages) * share[1]), f"{name} — {number + 1}/{pages}")
                attempts += 1
                status = _recognize(doc[number], languages, tally, options.get("saveText"), scores)
            outcomes[status].append(number + 1)
        coverage = {
            "pages": pages, "confidence": scores,
            "ranges": {key: _ranges(values) for key, values in outcomes.items() if values},
        }
        wanted = str(options.get("outputName") or "").strip()
        # One name cannot serve a batch, so it is honoured only for a single file.
        target = force_suffix(
            wanted if wanted and options.get("single") else f"{_stem(name)}_searchable.pdf",
            "pdf",
        )
        path = unique_out_path(out_dir, target)
        doc.save(path, **SAVE)
        made = [describe(path)]

        if options.get("saveText") and tally["text"]:
            side = unique_out_path(out_dir, f"{_stem(os.path.basename(path))}.txt")
            with open(side, "w", encoding="utf-8") as handle:
                handle.write("\n".join(tally["text"]) + "\n")
            made.append(describe(side))
        return tally, made, coverage
    finally:
        doc.close()


def handle(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    out_dir = payload.get("outDir")
    options = dict(payload.get("options") or {})
    options["single"] = len(items) == 1

    languages = _languages(options)
    _check(languages)

    files = []
    totals = {"pages": 0, "read": 0, "skipped": 0, "turned": 0, "words": 0, "weighted": 0}
    deadline = monotonic() + SOFT_LIMIT_SECONDS
    documents = []
    for at, item in enumerate(items):
        share = (at / len(items) * 95, 95 / len(items))
        tally, made, coverage = _read_document(item, options, languages, out_dir, share, deadline)
        files.extend(made)
        documents.append(coverage)
        for key in totals:
            totals[key] += tally[key]

    progress(100, "done")
    confidence = (totals["weighted"] / totals["words"]) if totals["words"] else 0.0
    rows = [
        [_t("Pages", "頁數"), str(totals["pages"])],
        [_t("Pages read", "已辨識頁數"), str(totals["read"])],
        [_t("Words found", "辨識字詞"), str(totals["words"])],
        [
            _t("Languages", "辨識語言"),
            _t(
                ", ".join(LANGUAGES[code][0] for code in languages),
                "、".join(LANGUAGES[code][1] for code in languages),
            ),
        ],
    ]
    if totals["skipped"]:
        rows.insert(2, [_t("Pages already readable", "原本即可讀取"), str(totals["skipped"])])
    if totals["turned"]:
        rows.append([_t("Sideways pages straightened", "已校正方向頁數"), str(totals["turned"])])
    if totals["words"]:
        rows.append([_t("Confidence", "辨識信心"), f"{confidence:.0f}%"])

    sections = [_pairs("Result", "結果", rows)]

    if not totals["words"] and totals["read"]:
        sections.append(
            _note(
                "No text was found",
                "未辨識出文字",
                "Nothing on these pages was recognised as writing. A scan below "
                "about 200 dots per inch, or one of a photograph rather than a "
                "document, often cannot be read.",
                "這些頁面中未辨識出任何文字。掃描解析度低於約 200 dpi，或內容為照片"
                "而非文件時，通常無法辨識。",
            )
        )
    elif totals["words"] and confidence < 70:
        sections.append(
            _note(
                "The reading is uncertain",
                "辨識結果不夠可靠",
                f"On average the recognition was only {confidence:.0f}% sure of "
                "itself, so searching this document will miss things. Scanning "
                "it again, straight and at 300 dots per inch, reads better.",
                f"平均辨識信心僅 {confidence:.0f}%，搜尋時可能遺漏內容。建議以 300 dpi "
                "重新掃描並擺正頁面。",
            )
        )

    if totals["skipped"]:
        sections.append(
            _note(
                "Pages that already had text",
                "原本即可讀取的頁面",
                f"{totals['skipped']} pages were left as they were, because the "
                "text on them could already be searched. Laying a second reading "
                "over those would make every search find them twice.",
                f"有 {totals['skipped']} 頁原本就能搜尋，因此保持原樣。重複疊加辨識"
                "結果會使搜尋出現重複命中。",
            )
        )

    review, readable, confidence_rows = [], [], []
    for number, document in enumerate(documents, 1):
        for key, pages in document["ranges"].items():
            group = readable if key in ("existing", "recognized") else review
            group.append([number, _t(*OUTCOMES[key]), pages])
        for page, value in document["confidence"].items():
            if len(confidence_rows) < 500:
                confidence_rows.append([number, page, f"{value:g}%"])
    headings = [_t("File #", "檔案序號"), _t("Result", "結果"), _t("Pages", "頁碼")]
    if review:
        sections.insert(0, {"title": _t("Pages to review", "待複核頁面"),
                            "type": "table", "columns": headings, "rows": review})
        sections.insert(1, _note(
            "Retry selected pages", "重試指定頁面",
            "Check the listed pages. For a new reading, open the original in OCR and copy the page range into Pages. "
            "To continue unfinished pages, use this output and leave the skip option on.",
            "請核對清單中的頁面。重新辨識時請開啟原稿，將頁碼複製到辨識範圍。若要接續未完成頁面，請使用成品並保留略過已有文字的設定。",
        ))
    if readable:
        sections.append({"title": _t("Text coverage", "文字覆蓋範圍"),
                         "type": "table", "columns": headings, "rows": readable})
    if confidence_rows:
        sections.append({
            "title": _t("Confidence by page (first 500 readings)", "逐頁辨識信心（前 500 筆）"),
            "type": "table", "columns": [_t("File #", "檔案序號"), _t("Page", "頁碼"), _t("Confidence", "信心")],
            "rows": confidence_rows,
        })
    return {"files": files, "report": {"sections": sections, "ocr": documents}}


if __name__ == "__main__":
    run(handle)
