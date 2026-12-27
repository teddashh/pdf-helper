"""Pull content out of a PDF: text, images, attachments, comments, counts.

These tools read rather than rewrite, so most of them return a `report` and
only write `files` when the user asked for the content on disk. See the header
of pdf_security.py for the report shape and the {en, zh} cell convention.
"""

import csv
import io
import os
import re
import tempfile

import pdf_hidden_images
import pymupdf as fitz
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


def _attachment_text(text):
    # Some PyMuPDF versions expose UTF-8 bytes as Latin-1 in embfile_info.
    try:
        text = text.encode("latin-1").decode("utf-8")
    except UnicodeError:
        pass
    return re.sub(r"[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]", "_", text)


def _attachment_indices(spec, count):
    """Reuse the page range parser, without implicit first/last or odd/even."""
    if not spec:
        return range(count)
    if any(not re.fullmatch(r"\s*[0-9]{1,4}\s*(?:-\s*[0-9]{1,4}\s*)?", term) for term in spec.split(",")):
        raise WorkerError("use attachment numbers such as 1, 3-5", "bad_options")
    try:
        return sorted(parse_pages(spec, count))
    except WorkerError as exc:
        raise WorkerError(f"attachment numbers must be between 1 and {count}", "bad_options") from exc


UNSAFE_ATTACHMENT = (
    "Cannot safely remove associated or shared attachments. Use an image-only copy instead. "
    "無法安全移除關聯或共用附件，請改用純影像副本。"
)


def _strip_attachments(doc, indices):
    # PyMuPDF 2.3 embfile_del(i) uses i as an array offset, but a PDF
    # name tree stores key/value pairs. Keep the original file specs and
    # streams intact by removing only the corresponding pairs.
    expected = doc.embfile_names()
    if len(set(expected)) != len(expected):
        raise WorkerError(UNSAFE_ATTACHMENT, "ambiguous_attachment")
    pdf = fitz.mupdf.pdf_document_from_fz_document(doc.this)
    names = fitz.mupdf.pdf_dict_getl(
        fitz.mupdf.pdf_trailer(pdf),
        *(fitz.PDF_NAME(key) for key in ("Root", "Names", "EmbeddedFiles", "Names")),
    )
    if fitz.mupdf.pdf_array_len(names) != 2 * len(expected):
        raise WorkerError("unsupported attachment name tree", "bad_pdf")
    streams = set()
    for index in reversed(indices):
        spec = fitz.mupdf.pdf_array_get(names, 2 * index + 1)
        embedded = fitz.mupdf.pdf_dict_get(spec, fitz.PDF_NAME("EF"))
        if not fitz.mupdf.pdf_dict_len(embedded):
            raise WorkerError(UNSAFE_ATTACHMENT, "ambiguous_attachment")
        for pos in range(fitz.mupdf.pdf_dict_len(embedded)):
            xref = fitz.mupdf.pdf_to_num(fitz.mupdf.pdf_dict_get_val(embedded, pos))
            if not xref or not doc.xref_is_stream(xref):
                raise WorkerError(UNSAFE_ATTACHMENT, "ambiguous_attachment")
            streams.add(xref)
        fitz.mupdf.pdf_array_delete(names, 2 * index + 1)
        fitz.mupdf.pdf_array_delete(names, 2 * index)
        expected.pop(index)
    return expected, streams


def op_attachments(payload, out_dir):
    """List embedded files or save/remove the chosen entries by original number."""
    items = _one(payload)
    options = payload.get("options") or {}
    mode = str(options.get("mode") or "list")
    if mode not in {"list", "save", "strip"}:
        raise WorkerError("unknown mode", "bad_options")

    batch = len(items) > 1
    spec = options.get("attachmentNumbers", "")
    if not isinstance(spec, str) or len(spec) > 4096:
        raise WorkerError("invalid attachment numbers", "bad_options")
    spec = spec.strip()
    if spec and (batch or mode == "list"):
        raise WorkerError("select attachments to save or remove from a single PDF", "bad_options")

    sources = _source_names(items)
    files = []
    rows = []
    remaining = 100 * 1024 * 1024
    total = 0
    for position, item in enumerate(items):
        stem = _stem(item.get("name"))
        with open_pdf(item.get("path"), item.get("password")) as doc:
            count = doc.embfile_count()
            total += count
            if total > 500:
                raise WorkerError("at most 500 attachments per job", "too_many_attachments")
            # PDF/A can associate files with a catalogue, page, or nested object
            # independently of the attachment list. Do not break those relationships.
            if mode == "strip" and any(
                re.search(r"/AF(?:Relationship)?\b", doc.xref_object(xref, compressed=True))
                for xref in range(1, doc.xref_length())
            ):
                raise WorkerError(UNSAFE_ATTACHMENT, "associated_attachment")
            indices = _attachment_indices(spec, count)
            for index in indices:
                info = doc.embfile_info(index)
                raw = info.get("ufilename") or info.get("filename") or info.get("name") or ""
                # Path syntax in the PDF need not match the host platform.
                leaf = _attachment_text(raw).replace("\\", "/").split("/")[-1].strip(" .")
                filename = re.sub(r'[<>:"|?*]', "_", leaf) or f"attachment{index + 1}"
                size = int(info.get("size", -1))
                desc = _attachment_text(info.get("description") or info.get("desc") or "")
                row = [filename[:512], str(size) if size >= 0 else "—", desc[:1024], str(index + 1)]
                if batch:
                    row.insert(0, sources[position])
                rows.append(row)
                if mode != "save":
                    continue
                progress(int((position + index / count) / len(items) * 90), filename)
                # Check both the PDF's claim and the actual decoded bytes.
                if size > remaining:
                    raise WorkerError("attachments exceed 100 MiB per job", "attachment_limit")
                data = doc.embfile_get(index)
                remaining -= len(data)
                if remaining < 0:
                    raise WorkerError("attachments exceed 100 MiB per job", "attachment_limit")
                path = unique_out_path(out_dir, f"{stem}_{filename}" if batch else filename)
                row[-4] = os.path.basename(path)
                row[-3] = str(len(data))
                with open(path, "wb") as handle:
                    handle.write(data)
                del data
                files.append(describe(path))
            if mode == "strip" and indices:
                expected, removed_streams = _strip_attachments(doc, indices)
                name = options.get("outputName") if not batch else None
                suffix = "selected_removed" if expected else "noattach"
                path = unique_out_path(out_dir, force_suffix(name or f"{stem}_{suffix}.pdf", "pdf"))
                # Level 1 removes unreachable objects without renumbering survivors.
                # Verify each selected stream is gone before publishing the copy.
                with tempfile.TemporaryDirectory(dir=out_dir) as temp:
                    candidate = os.path.join(temp, "copy.pdf")
                    doc.save(candidate, garbage=1, deflate=True)
                    with open_pdf(candidate) as check:
                        if any(x < check.xref_length() and check.xref_is_stream(x) for x in removed_streams):
                            raise WorkerError(UNSAFE_ATTACHMENT, "shared_attachment")
                        if check.embfile_names() != expected or check.page_count != doc.page_count:
                            raise WorkerError("could not verify remaining attachments", "verification_failed")
                    os.replace(candidate, path)
                files.append(describe(path))

    columns = [_t("Name", "名稱"), _t("Bytes", "位元組"), _t("Description", "說明"), _t("No.", "編號")]
    if rows:
        sections = [_table("Attachments", "附件", [_t("File", "檔案")] + columns if batch else columns, rows)]
    else:
        sections = [_note("No attachments", "沒有附件", "No document attachments found.", "沒有內嵌檔案。")]
    if mode == "strip" and rows:
        sections.append(_pairs("Result", "結果", [[_t("Attachments removed", "已移除附件"), str(len(rows))]]))
    sections.append(_note(
        "Scope", "處理範圍",
        "Document attachments only. Page annotations and other embedded content may remain. "
        "Only open files you trust.",
        "僅處理文件附件。頁面註解與其他內嵌內容仍可能保留。請只開啟可信任的檔案。",
    ))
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
