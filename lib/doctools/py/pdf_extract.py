"""Pull content out of a PDF: text, images, attachments, comments, counts.

These tools read rather than rewrite, so most of them return a `report` and
only write `files` when the user asked for the content on disk. See the header
of pdf_security.py for the report shape and the {en, zh} cell convention.
"""

import csv
import io
import os
import re

import pdf_hidden_images
from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    unique_out_path,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# Han, kana and hangul are not whitespace-delimited, so counting "words" the
# Western way undercounts a Chinese document by roughly the length of it.
CJK_RE = re.compile(
    r"[぀-ヿ㐀-䶿一-鿿豈-﫿가-힯ｦ-ﾟ]"
)
WORD_RE = re.compile(r"[^\W\d_]+(?:['’-][^\W\d_]+)*", re.UNICODE)
TEXT_SUFFIXES = {".txt", ".csv", ".md", ".json", ".xml"}


def _one(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    return items


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _source_names(items):
    """Human-readable, unique labels for same-named files in one report."""
    taken = set()
    labels = []
    for item in items:
        base = os.path.basename(str(item.get("name") or "document")) or "document"
        stem, suffix = os.path.splitext(base)
        candidate = base
        number = 2
        while candidate.lower() in taken:
            candidate = f"{stem} ({number}){suffix}"
            number += 1
        taken.add(candidate.lower())
        labels.append(candidate)
    return labels


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _table(title_en, title_zh, columns, rows):
    return {"title": _t(title_en, title_zh), "type": "table", "columns": columns, "rows": rows}


def _note(title_en, title_zh, en, zh):
    return {"title": _t(title_en, title_zh), "type": "note", "text": _t(en, zh)}


def _write(path, text):
    # BOM so Excel and Notepad on Windows read UTF-8 instead of guessing Big5.
    with open(path, "w", encoding="utf-8-sig", newline="") as handle:
        handle.write(text)
    return describe(path)


def _csv(path, header, rows):
    buffer = io.StringIO()
    writer = csv.writer(buffer)
    writer.writerow(header)
    writer.writerows(rows)
    return _write(path, buffer.getvalue())


# --- text -------------------------------------------------------------------


def op_text(payload, out_dir):
    """Save the page text as .txt, either as one file or one file per page."""
    items = _one(payload)
    options = payload.get("options") or {}
    # `sort` reads the page in visual order, which is what a human wants;
    # without it the text comes out in the order the file happens to store
    # it, which is occasionally what you need to debug a broken generator.
    sort = bool(options.get("readingOrder", True))
    markers = bool(options.get("pageMarkers", True))
    per_page = bool(options.get("perPage"))

    files = []
    empty = []
    read = 0
    characters = 0
    for position, item in enumerate(items):
        stem = _stem(item.get("name"))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            indices = parse_pages(options.get("pages"), doc.page_count)
            chunks = []
            for count, index in enumerate(indices):
                progress(
                    int((position + count / max(1, len(indices))) / len(items) * 90),
                    f"{stem} page {index + 1}",
                )
                text = doc[index].get_text("text", sort=sort).strip()
                if not text:
                    empty.append((stem, index + 1))
                if per_page:
                    files.append(_write(unique_out_path(out_dir, f"{stem}_p{index + 1}.txt"), text + "\n"))
                else:
                    chunks.append(f"--- page {index + 1} ---\n{text}" if markers else text)

            read += len(indices)
            characters += sum(len(c) for c in chunks)
            if not per_page:
                # A chosen name can only belong to one file, so a batch falls
                # back to naming each output after the PDF it came from.
                name = options.get("outputName") if len(items) == 1 else None
                files.append(
                    _write(
                        unique_out_path(out_dir, force_suffix(name or f"{stem}.txt", "txt")),
                        "\n\n".join(chunks).strip() + "\n",
                    )
                )
        finally:
            doc.close()

    rows = [
        [_t("Pages read", "讀取頁數"), str(read)],
        [_t("Characters", "字元數"), str(characters) if not per_page else "—"],
    ]
    if len(items) > 1:
        rows.insert(0, [_t("Files read", "讀取檔案數"), str(len(items))])
    sections = [_pairs("Result", "結果", rows)]
    if empty:
        # A PDF of scans has no text layer at all; saying so beats handing
        # back an empty file and letting the reader wonder what broke.
        one = len(items) == 1
        listed = ", ".join(str(p) if one else f"{s} p{p}" for s, p in empty[:20])
        listed += "…" if len(empty) > 20 else ""
        sections.append(
            _note(
                "No text on some pages",
                "部分頁面沒有文字",
                f"Pages {listed} hold no text layer — they are probably scans. Run OCR first.",
                f"第 {listed} 頁沒有文字圖層，可能是掃描檔，請先執行文字辨識。",
            )
        )
    return {"files": files, "report": {"sections": sections}}


# --- images -----------------------------------------------------------------

# Below this, an "image" is nearly always a rule, a bullet or a logo fragment.
MIN_SIDE_DEFAULT = 32


def op_images(payload, out_dir):
    """Save every embedded image, skipping the decorative small fry."""
    options = payload.get("options") or {}
    try:
        min_side = int(options.get("minSide", MIN_SIDE_DEFAULT))
    except (TypeError, ValueError):
        raise WorkerError("the minimum size must be a number", "bad_options") from None
    min_side = max(0, min_side)

    files = []
    rows = []
    skipped = 0
    items = _one(payload)
    for position, item in enumerate(items):
        stem = _stem(item.get("name"))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            hidden = {row["xref"] for row in pdf_hidden_images.find(doc)}
            # The same image placed on twenty pages is stored once; key on the
            # xref so it is saved once too.
            seen = set()
            for page in doc:
                progress(
                    int((position + page.number / max(1, doc.page_count)) / len(items) * 95),
                    f"{stem} page {page.number + 1}",
                )
                for info in doc.get_page_images(page.number, full=True):
                    xref = info[0]
                    if xref in seen:
                        continue
                    seen.add(xref)
                    try:
                        image = doc.extract_image(xref)
                    except Exception:  # noqa: BLE001 - a broken image is not fatal
                        skipped += 1
                        continue
                    if not image or not image.get("image"):
                        continue
                    width, height = image.get("width", 0), image.get("height", 0)
                    if width < min_side or height < min_side:
                        skipped += 1
                        continue
                    ext = image.get("ext") or "png"
                    suffix = "_hidden" if xref in hidden else ""
                    path = unique_out_path(out_dir, f"{stem}_p{page.number + 1}_{xref}{suffix}.{ext}")
                    with open(path, "wb") as handle:
                        handle.write(image["image"])
                    files.append(describe(path))
                    rows.append([os.path.basename(path), str(page.number + 1), f"{width}×{height}", ext])
        finally:
            doc.close()

    if not files:
        raise WorkerError("this file has no embedded images to extract", "nothing_found")

    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Images saved", "已儲存圖片"), str(len(files))],
                [_t("Skipped as too small", "略過（尺寸過小）"), str(skipped)],
            ],
        ),
        _table(
            "Images",
            "圖片",
            [_t("File", "檔案"), _t("Page", "頁"), _t("Size", "尺寸"), _t("Format", "格式")],
            rows,
        ),
    ]
    return {"files": files, "report": {"sections": sections}}


# --- attachments ------------------------------------------------------------


def op_attachments(payload, out_dir):
    """List the embedded files, save them to disk, or strip them out."""
    items = _one(payload)
    options = payload.get("options") or {}
    mode = str(options.get("mode") or "list")
    if mode not in {"list", "save", "strip"}:
        raise WorkerError("unknown mode", "bad_options")

    batch = len(items) > 1
    sources = _source_names(items)
    files = []
    rows = []
    removed = 0
    for position, item in enumerate(items):
        stem = _stem(item.get("name"))
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            entries = []
            for index in range(doc.embfile_count()):
                info = doc.embfile_info(index) or {}
                entries.append(
                    {
                        "index": index,
                        "name": info.get("filename") or info.get("name") or f"attachment{index + 1}",
                        "bytes": int(info.get("length") or 0),
                        "desc": info.get("desc") or "",
                    }
                )
            for entry in entries:
                row = [entry["name"], str(entry["bytes"]), entry["desc"]]
                rows.append([sources[position]] + row if batch else row)

            if mode == "save":
                for entry in entries:
                    progress(int((position + entry["index"] / len(entries)) / len(items) * 90), entry["name"])
                    # The name comes from inside the document, so it is untrusted;
                    # out_path keeps it inside the job's output directory. Two PDFs
                    # may well carry an attachment of the same name, so a batch
                    # keeps them apart by the file they came out of.
                    path = unique_out_path(
                        out_dir, f"{stem}_{entry['name']}" if batch else entry["name"]
                    )
                    with open(path, "wb") as handle:
                        handle.write(doc.embfile_get(entry["index"]))
                    files.append(describe(path))
            elif mode == "strip" and entries:
                # delete by name, highest index first so the rest keep their slot
                for entry in reversed(entries):
                    doc.embfile_del(entry["index"])
                removed += len(entries)
                name = options.get("outputName") if not batch else None
                path = unique_out_path(
                    out_dir, force_suffix(name or f"{stem}_noattach.pdf", "pdf")
                )
                doc.save(path, **SAVE)
                files.append(describe(path))
        finally:
            doc.close()

    if not rows:
        return {
            "report": {
                "sections": [
                    _note(
                        "No attachments",
                        "沒有附件",
                        "This PDF has no embedded files.",
                        "這個 PDF 沒有內嵌檔案。",
                    )
                ]
            }
        }

    columns = [_t("Name", "名稱"), _t("Bytes", "位元組"), _t("Description", "說明")]
    sections = [_table("Attachments", "附件", [_t("File", "檔案")] + columns if batch else columns, rows)]
    if mode == "strip":
        sections.append(
            _pairs("Result", "結果", [[_t("Attachments removed", "已移除附件"), str(removed)]])
        )
    return ({"files": files} if files else {}) | {"report": {"sections": sections}}


# --- annotations ------------------------------------------------------------

# Popup is the floating note window that belongs to another annotation, and Link
# is navigation, not a comment. Listing either would pad the review list.
SKIP_ANNOTS = {"Popup", "Link"}


def op_annotations(payload, out_dir):
    """Collect every comment into one review list."""
    item = _one(payload)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        rows = []
        for page in doc:
            progress(int(page.number / max(1, doc.page_count) * 90), f"page {page.number + 1}")
            for annot in page.annots():
                kind = annot.type[1]
                if kind in SKIP_ANNOTS:
                    continue
                info = annot.info or {}
                # The passage the reviewer marked up, which is usually what
                # makes a bare "fix this" comment intelligible.
                quoted = ""
                try:
                    quoted = page.get_textbox(annot.rect).strip().replace("\n", " ")
                except Exception:  # noqa: BLE001 - a damaged annotation is skippable
                    quoted = ""
                rows.append(
                    [
                        str(page.number + 1),
                        kind,
                        str(info.get("title") or ""),
                        str(info.get("modDate") or info.get("creationDate") or ""),
                        str(info.get("content") or "").replace("\n", " "),
                        quoted[:200],
                    ]
                )
        if not rows:
            return {
                "report": {
                    "sections": [
                        _note("No comments", "沒有註解", "This PDF has no annotations.", "這個 PDF 沒有註解。")
                    ]
                }
            }

        columns = [
            _t("Page", "頁"),
            _t("Type", "類型"),
            _t("Author", "作者"),
            _t("When", "時間"),
            _t("Comment", "註解內容"),
            _t("Marked text", "標註文字"),
        ]
        sections = [
            _pairs("Result", "結果", [[_t("Comments found", "註解數量"), str(len(rows))]]),
            _table("Comments", "註解", columns, rows),
        ]
        result = {"report": {"sections": sections}}
        if options.get("saveCsv"):
            path = out_path(out_dir, f"{_stem(item.get('name'))}_comments.csv")
            result["files"] = [_csv(path, [c["en"] for c in columns], rows)]
        return result
    finally:
        doc.close()


# --- word count -------------------------------------------------------------


def _count(text):
    # Python's \w includes Han, so "上班小幫手" would otherwise be counted as one
    # Western word on top of its five CJK characters. Take the CJK out first so
    # the two counts partition the text instead of overlapping.
    western = CJK_RE.sub(" ", text)
    return {
        "chars": len(text),
        "charsNoSpace": len(re.sub(r"\s+", "", text)),
        "words": len(WORD_RE.findall(western)),
        "cjk": len(CJK_RE.findall(text)),
    }


def _page_texts(item):
    """The document's text, one string per page. Plain text files are one page."""
    path = item.get("path")
    if not path or not os.path.isfile(path):
        raise WorkerError("the file is missing", "missing_input")
    if os.path.splitext(str(item.get("name") or path))[1].lower() in TEXT_SUFFIXES:
        with open(path, "r", encoding="utf-8", errors="replace") as handle:
            return [handle.read()]
    doc = open_pdf(path, item.get("password"))
    try:
        return [page.get_text("text", sort=True) for page in doc]
    finally:
        doc.close()


def op_wordcount(payload, out_dir):
    """Count characters, Western words and CJK characters, per page and total."""
    options = payload.get("options") or {}
    items = _one(payload)
    total = {"chars": 0, "charsNoSpace": 0, "words": 0, "cjk": 0}
    rows = []
    for position, item in enumerate(items):
        progress(int(position / len(items) * 90), str(item.get("name") or ""))
        name = os.path.basename(str(item.get("name") or "document"))
        for number, text in enumerate(_page_texts(item), start=1):
            counts = _count(text)
            for key in total:
                total[key] += counts[key]
            rows.append(
                [name, str(number), str(counts["chars"]), str(counts["words"]), str(counts["cjk"])]
            )

    sections = [
        _pairs(
            "Total",
            "總計",
            [
                [_t("Characters", "字元數"), str(total["chars"])],
                [_t("Characters, excluding spaces", "字元數（不含空白）"), str(total["charsNoSpace"])],
                [_t("Words (Western)", "詞數（西文）"), str(total["words"])],
                [_t("Chinese / Japanese / Korean characters", "中日韓字元"), str(total["cjk"])],
            ],
        ),
        _table(
            "Per page",
            "逐頁統計",
            [_t("File", "檔案"), _t("Page", "頁"), _t("Characters", "字元"), _t("Words", "詞"), _t("CJK", "中日韓")],
            rows,
        ),
    ]
    result = {"report": {"sections": sections}}
    if options.get("saveCsv"):
        path = out_path(out_dir, "wordcount.csv")
        result["files"] = [_csv(path, ["File", "Page", "Characters", "Words", "CJK"], rows)]
    return result


OPS = {
    "text": op_text,
    "images": op_images,
    "attachments": op_attachments,
    "annotations": op_annotations,
    "wordcount": op_wordcount,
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
