"""Security and privacy operations on a PDF.

metadata / hidden-scan inspect and return a `report`; the rest transform the
document and return `files`. A few do both: cleaning metadata reports what it
removed as well as writing the cleaned file.

Report shape (rendered generically by the browser, so a new tool needs no UI
code): {"sections": [{"title": {en, zh}, "type": "pairs"|"table"|"note", ...}]}

Any cell may be a plain string or a {"en": ..., "zh": ...} pair; the browser
picks the language. Use the pair for wording we chose, and a plain string for
content that came out of the document.
"""

import hashlib
import os
import re
import secrets

import pdf_crop_audit
import pdf_flatten
import pdf_hidden_images
import pymupdf as fitz
from _pdfutil import (
    describe,
    force_suffix,
    hidden_text_spans,
    open_pdf,
    out_path,
    unique_out_path,
)
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# Annotation subtypes that carry review content. Link and Popup are structural
# and deliberately excluded -- stripping links would break navigation.
CONTENT_ANNOTS = {
    "Text", "FreeText", "Square", "Circle", "Line", "Polygon", "PolyLine",
    "Highlight", "Underline", "Squiggly", "StrikeOut", "Stamp", "Ink", "FileAttachment",
}

PERMISSIONS = {
    "allowPrint": fitz.PDF_PERM_PRINT,
    "allowModify": fitz.PDF_PERM_MODIFY,
    "allowCopy": fitz.PDF_PERM_COPY,
    "allowAnnotate": fitz.PDF_PERM_ANNOTATE,
    "allowForm": fitz.PDF_PERM_FORM,
    "allowAccessibility": fitz.PDF_PERM_ACCESSIBILITY,
    "allowAssemble": fitz.PDF_PERM_ASSEMBLE,
    "allowPrintHq": fitz.PDF_PERM_PRINT_HQ,
}

ENCRYPTION = {
    "aes-256": fitz.PDF_ENCRYPT_AES_256,
    "aes-128": fitz.PDF_ENCRYPT_AES_128,
}


def _one(payload):
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    return items


def _stem(name):
    return re.sub(r"\.pdf$", "", os.path.basename(str(name or "document")), flags=re.IGNORECASE) or "document"


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _table(title_en, title_zh, columns, rows):
    return {"title": _t(title_en, title_zh), "type": "table", "columns": columns, "rows": rows}


def _note(title_en, title_zh, en, zh):
    return {"title": _t(title_en, title_zh), "type": "note", "text": _t(en, zh)}


# --- metadata ---------------------------------------------------------------

META_LABELS = [
    ("title", "Title", "標題"),
    ("author", "Author", "作者"),
    ("subject", "Subject", "主旨"),
    ("keywords", "Keywords", "關鍵字"),
    ("creator", "Created with", "建立程式"),
    ("producer", "Produced by", "產生程式"),
    ("creationDate", "Created", "建立時間"),
    ("modDate", "Modified", "修改時間"),
]


def op_metadata(payload, out_dir):
    """Report the metadata, and optionally write a copy with it removed."""
    item = _one(payload)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        meta = doc.metadata or {}
        rows = [[_t(en, zh), meta.get(key) or "—"] for key, en, zh in META_LABELS]
        xml = doc.get_xml_metadata()
        sections = [
            _pairs("Document properties", "文件內容資訊", rows),
            _pairs(
                "Other embedded data",
                "其他內嵌資料",
                [
                    [_t("XMP metadata", "XMP 中繼資料"), _t(f"{len(xml)} bytes", f"{len(xml)} 位元組") if xml else "—"],
                    [_t("Bookmarks", "書籤"), str(len(doc.get_toc()))],
                    [_t("Attachments", "附件"), str(doc.embfile_count())],
                    [_t("Form fields", "表單欄位"), _t("yes", "有") if doc.is_form_pdf else _t("no", "無")],
                ],
            ),
        ]

        wanted = {
            "clearInfo": bool(options.get("clearInfo", True)),
            "clearXmp": bool(options.get("clearXmp", True)),
            "clearBookmarks": bool(options.get("clearBookmarks")),
        }
        if not any(wanted.values()):
            return {"report": {"sections": sections}}

        cleared = _t("cleared", "已清除")
        removed = []
        if wanted["clearInfo"]:
            doc.set_metadata({})
            removed.append([_t("Document properties", "文件內容資訊"), cleared])
        if wanted["clearXmp"]:
            doc.del_xml_metadata()
            removed.append([_t("XMP metadata", "XMP 中繼資料"), cleared])
        if wanted["clearBookmarks"]:
            doc.set_toc([])
            removed.append([_t("Bookmarks", "書籤"), cleared])
        sections.append(_pairs("Removed", "已清除", removed))

        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_clean.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {"files": [describe(path)], "report": {"sections": sections}}
    finally:
        doc.close()


def op_metadata_set(payload, out_dir):
    """Report the current properties, then write the supplied document information."""
    item = _one(payload)[0]
    options = payload.get("options") or {}
    values = {
        key: str(options.get(key)).strip()
        for key in ("title", "author", "subject", "keywords")
        if options.get(key) is not None and str(options.get(key)).strip()
    }
    if not values:
        raise WorkerError("fill in at least one document property", "bad_options")

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        before = doc.metadata or {}
        rows = [[_t(en, zh), before.get(key) or "—"] for key, en, zh in META_LABELS]
        metadata = {
            key: before.get(key) or ""
            for key in (
                "title", "author", "subject", "keywords", "creator", "producer",
                "creationDate", "modDate", "trapped",
            )
        }
        metadata.update(values)
        doc.set_metadata(metadata)

        changed = [
            [_t(en, zh), values[key]]
            for key, en, zh in META_LABELS
            if key in values
        ]
        sections = [
            _pairs("Document properties", "文件內容資訊", rows),
            _pairs("Set", "已設定", changed),
        ]
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_properties.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {"files": [describe(path)], "report": {"sections": sections}}
    finally:
        doc.close()


# --- encryption -------------------------------------------------------------


def op_encrypt(payload, out_dir):
    """Set an open password and lock down what the reader may do."""
    options = payload.get("options") or {}
    user_pw = options.get("userPassword") or ""
    owner_pw = options.get("ownerPassword") or ""
    if not isinstance(user_pw, str) or not isinstance(owner_pw, str):
        raise WorkerError("passwords must be text", "bad_options")
    if len(user_pw) > 40 or len(owner_pw) > 40:
        raise WorkerError("new PDF passwords can contain at most 40 characters", "password_too_long")
    if not user_pw and not owner_pw:
        raise WorkerError("set an open password or an owner password", "no_password")

    algorithm = ENCRYPTION.get(options.get("algorithm") or "aes-256")
    if algorithm is None:
        raise WorkerError("unsupported encryption type", "bad_options")

    # Anyone holding the owner password gets every permission regardless of the
    # flags, so reusing the open password as the owner password would make the
    # restrictions below decorative. Fall back to a value nobody knows instead.
    if not owner_pw:
        owner_pw = secrets.token_urlsafe(24)

    # Accessibility stays on unless explicitly denied: silently blocking screen
    # readers is the kind of default nobody notices until it matters.
    permissions = 0
    for key, flag in PERMISSIONS.items():
        default = key == "allowAccessibility"
        if key in options and not isinstance(options[key], bool):
            raise WorkerError(f"'{key}' must be true or false", "bad_options")
        if bool(options.get(key, default)):
            permissions |= flag

    files = []
    items = _one(payload)
    for index, item in enumerate(items):
        progress(int(index / len(items) * 95), f"{index + 1}/{len(items)}")
        doc = open_pdf(item.get("path"), item.get("password"))
        try:
            path = unique_out_path(out_dir, f"{_stem(item.get('name'))}_protected.pdf")
            doc.save(
                path,
                encryption=algorithm,
                owner_pw=owner_pw,
                user_pw=user_pw,
                permissions=permissions,
                **SAVE,
            )
            files.append(describe(path))
        finally:
            doc.close()
    return {"files": files}


def op_decrypt(payload, out_dir):
    """Remove the password from files the caller can already open."""
    options = payload.get("options") or {}
    password = str(options.get("password") or "")
    files = []
    failed = []
    items = _one(payload)
    for index, item in enumerate(items):
        progress(int(index / len(items) * 95), f"{index + 1}/{len(items)}")
        name = item.get("name")
        try:
            doc = open_pdf(item.get("path"), password or item.get("password"))
        except WorkerError as exc:
            # One wrong password shouldn't discard the whole batch.
            failed.append([os.path.basename(str(name)), str(exc)])
            continue
        try:
            path = unique_out_path(out_dir, f"{_stem(name)}_open.pdf")
            doc.save(path, encryption=fitz.PDF_ENCRYPT_NONE, **SAVE)
            files.append(describe(path))
        finally:
            doc.close()

    if not files:
        raise WorkerError("none of the files could be opened with that password", "encrypted")
    result = {"files": files}
    if failed:
        result["report"] = {
            "sections": [
                _table("Could not be opened", "無法開啟", [_t("File", "檔案"), _t("Reason", "原因")], failed)
            ]
        }
    return result


# --- annotations ------------------------------------------------------------


def op_annotations_strip(payload, out_dir):
    """Delete comments, optionally filtered by type and author."""
    item = _one(payload)[0]
    options = payload.get("options") or {}
    types = {t.strip() for t in str(options.get("types") or "").split(",") if t.strip()}
    authors = {a.strip().lower() for a in str(options.get("authors") or "").split(",") if a.strip()}

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        removed = 0
        for page in doc:
            # Collect first: deleting while iterating skips annotations.
            doomed = []
            for annot in page.annots():
                info = annot.info or {}
                if types and annot.type[1] not in types:
                    continue
                if authors and str(info.get("title") or "").lower() not in authors:
                    continue
                doomed.append(annot)
            for annot in doomed:
                page.delete_annot(annot)
                removed += 1
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_stripped.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [_pairs("Result", "結果", [[_t("Annotations removed", "已移除註解"), str(removed)]])]
            },
        }
    finally:
        doc.close()


def op_annotations_flatten(payload, out_dir):
    """Bake annotations into the page so the recipient cannot remove them."""
    item = _one(payload)[0]
    options = payload.get("options") or {}
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        before = sum(1 for page in doc for _ in page.annots())
        doc.bake(annots=True, widgets=bool(options.get("includeFormFields")))
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}_flat.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
        return {
            "files": [describe(path)],
            "report": {
                "sections": [_pairs("Result", "結果", [[_t("Annotations flattened", "已平面化註解"), str(before)]])]
            },
        }
    finally:
        doc.close()


# --- hidden content ---------------------------------------------------------


def _xref_key(doc, xref, key):
    try:
        return doc.xref_get_key(xref, key)
    except Exception:  # noqa: BLE001 - malformed action dictionaries are report input
        return "null", "null"


def _action_key(prefix, key):
    return f"{prefix}/{key}" if prefix else key


def _action_file(doc, xref, prefix):
    """Read a Launch action's file specification without scanning raw text."""
    for suffix in ("F/UF", "F/F", "Win/F", "Unix/F", "Mac/F", "F"):
        kind, value = _xref_key(doc, xref, _action_key(prefix, suffix))
        if kind in {"string", "name"}:
            return str(value).lstrip("/")
    return ""


def _literal_end(text, start):
    """Index after a PDF literal string, including nested parentheses."""
    depth = 1
    index = start + 1
    while index < len(text) and depth:
        character = text[index]
        if character == "\\":
            index += 2
            continue
        if character == "(":
            depth += 1
        elif character == ")":
            depth -= 1
        index += 1
    return index


def _dictionary_end(text, start):
    """Index after a balanced PDF dictionary, ignoring string contents."""
    depth = 0
    index = start
    while index < len(text):
        if text[index] == "(":
            index = _literal_end(text, index)
            continue
        if text[index] == "%":
            newline = text.find("\n", index + 1)
            index = len(text) if newline < 0 else newline + 1
            continue
        if text.startswith("<<", index):
            depth += 1
            index += 2
            continue
        if text.startswith(">>", index):
            depth -= 1
            index += 2
            if depth == 0:
                return index
            continue
        if text[index] == "<":
            end = text.find(">", index + 1)
            index = len(text) if end < 0 else end + 1
            continue
        index += 1
    return len(text)


def _action_array_members(value):
    """Yield structured action dictionaries and references from a /Next array."""
    text = str(value)
    index = 0
    while index < len(text):
        if text[index] == "(":
            index = _literal_end(text, index)
            continue
        if text[index] == "%":
            newline = text.find("\n", index + 1)
            index = len(text) if newline < 0 else newline + 1
            continue
        if text.startswith("<<", index):
            end = _dictionary_end(text, index)
            yield "dict", text[index:end]
            index = end
            continue
        if text[index] == "<":
            end = text.find(">", index + 1)
            index = len(text) if end < 0 else end + 1
            continue
        match = re.match(r"(\d+)\s+\d+\s+R\b", text[index:])
        if match:
            yield "xref", int(match.group(1))
            index += match.end()
            continue
        index += 1


def _launch_actions(doc, annotation_xref):
    """Return Launch files reachable from a link's /A and /Next actions.

    PyMuPDF's high-level link kind can map Launch to GoToR. Conversely, looking
    for the bytes `/S /Launch` in an annotation also matches innocent Contents
    strings. xref_get_key follows indirect dictionaries and lets us compare the
    actual /S name; /Next references are walked with cycle protection.
    """
    found = []
    visited = set()

    def walk(xref, prefix=""):
        identity = (xref, prefix)
        if identity in visited or len(visited) >= 1000:
            return
        visited.add(identity)

        kind, value = _xref_key(doc, xref, _action_key(prefix, "S"))
        if kind == "name" and value == "/Launch":
            found.append(_action_file(doc, xref, prefix))

        next_key = _action_key(prefix, "Next")
        next_kind, next_value = _xref_key(doc, xref, next_key)
        if next_kind == "xref":
            match = re.fullmatch(r"\s*(\d+)\s+\d+\s+R\s*", str(next_value))
            if match:
                walk(int(match.group(1)))
        elif next_kind == "dict":
            walk(xref, next_key)
        elif next_kind == "array":
            for member_kind, member in _action_array_members(next_value):
                if len(visited) >= 1000:
                    break
                if member_kind == "xref":
                    walk(member)
                    continue
                # PyMuPDF cannot address an inline array dictionary by a key
                # path. Promote it to a temporary in-memory xref for the same
                # structured key inspection; the source PDF is never saved.
                try:
                    temporary = doc.get_new_xref()
                    doc.update_object(temporary, member)
                    walk(temporary)
                except Exception:  # noqa: BLE001 - broken members need manual review
                    raise WorkerError("could not inspect a link action", "bad_pdf") from None

    action_kind, action_value = _xref_key(doc, annotation_xref, "A")
    if action_kind == "xref":
        match = re.fullmatch(r"\s*(\d+)\s+\d+\s+R\s*", str(action_value))
        if match:
            walk(int(match.group(1)))
    elif action_kind == "dict":
        walk(annotation_xref, "A")
    return found


def _proof_pages(doc):
    """Bounded visual guard independent of the resource walker."""
    budget = 180_000_000
    proof = []
    for page in doc:
        w, h = page.rect.width, page.rect.height
        if not 0 < max(w, h) <= 1_000_000 or min(w, h) <= 0:
            raise WorkerError("invalid page dimensions", "render_limit")
        scale = min(2, 1024 / max(w, h))
        budget -= (int(w * scale) + 1) * (int(h * scale) + 1)
        if budget < 0:
            raise WorkerError("split the document to verify image removal", "render_limit")
        pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False, annots=True)
        proof.append((pix.width, pix.height, hashlib.sha256(pix.samples_mv).digest()))
    return proof


def _share_copy(doc, out_dir, options):
    if options.get("removeImages") or options.get("thumbnails"):
        raise WorkerError("choose either an image-only copy or a detailed scan", "bad_options")
    if doc.needs_pass or doc.metadata.get("encryption"):
        raise WorkerError("an image-only copy cannot preserve PDF encryption", "encrypted")
    path = out_path(out_dir, "share.pdf")
    pdf_flatten.render_copy(doc, path, options.get("dpi", 144))
    with open_pdf(path) as result:
        if (len(result) != len(doc) or result.embfile_count() or result.get_xml_metadata()
                or result.get_toc() or any(result.metadata.get(k) for k in ("title", "author", "subject", "keywords", "creator", "producer", "creationDate", "modDate"))):
            raise WorkerError("could not verify the image-only copy", "bad_pdf")
        for original, page in zip(doc, result):
            if (abs(page.rect - original.rect) > 0.01 or page.first_annot or page.first_widget
                    or page.get_links() or page.get_text() or len(page.get_images()) != 1):
                raise WorkerError("could not verify the rendered pages", "bad_pdf")
    sections = [
        _pairs("Reopened copy", "重開副本檢查", [
            [_t("Image-only pages", "純影像頁數"), str(len(doc))],
            [_t("Embedded files removed", "已移除內嵌檔案"), str(doc.embfile_count())],
        ]),
        _note("Before sharing", "分享前請核對",
              "Review every page. Visible text can still be read by OCR. No original text layer, links or signatures remain.",
              "請逐頁檢查。畫面上的文字仍可用 OCR 辨識。副本不保留原文字層、連結與數位簽章。"),
    ]
    return {"report": {"sections": sections}, "files": [describe(path)]}


def op_hidden_scan(payload, out_dir):
    """Report scripts, embedded files, external actions and invisible text."""
    item = _one(payload)[0]
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        options = payload.get("options") or {}
        for flag in ("removeImages", "thumbnails", "shareCopy"):
            if not isinstance(options.get(flag, False), bool):
                raise WorkerError("invalid image options", "bad_options")
        if options.get("shareCopy"):
            return _share_copy(doc, out_dir, options)
        scripts = []
        for xref in range(1, doc.xref_length()):
            try:
                keys = doc.xref_get_keys(xref)
            except Exception:  # noqa: BLE001
                scripts.append([f"object {xref}", _t("Could not inspect", "無法檢查")])
                continue
            if "JS" in keys or "JavaScript" in keys:
                scripts.append([f"object {xref}", _t("embedded JavaScript", "內嵌 JavaScript")])
        if doc.xref_get_key(doc.pdf_catalog(), "OpenAction")[0] != "null":
            scripts.append([_t("catalog", "文件目錄"), _t("runs an action when opened", "開啟時會執行動作")])

        embeds = [
            [info.get("name") or "?", str(info.get("length") or 0)]
            for info in (doc.embfile_info(i) for i in range(doc.embfile_count()))
        ]

        links = []
        launches = []
        hidden = []
        media = []
        for page in doc:
            progress(int(page.number / max(1, doc.page_count) * 90), f"page {page.number + 1}")
            for link in page.get_links():
                xref = int(link.get("xref") or 0)
                actions = _launch_actions(doc, xref) if xref else []
                if link.get("kind") == fitz.LINK_URI:
                    links.append([str(page.number + 1), link.get("uri") or ""])
                if actions:
                    launches.extend([str(page.number + 1), name] for name in actions)
                elif link.get("kind") == fitz.LINK_LAUNCH:
                    launches.append([str(page.number + 1), link.get("file") or ""])
            spans = hidden_text_spans(page)
            if spans and pdf_crop_audit.is_cropped(page):
                for row in spans:
                    row[2] = _t("Text omitted on cropped page", "已省略裁切頁面的文字")
            hidden.extend(spans)
            raw = doc.xref_object(page.xref, compressed=True) or ""
            for marker in ("/3D", "/RichMedia", "/Movie"):
                if marker in raw:
                    media.append([str(page.number + 1), marker.lstrip("/")])

        annots = [
            [str(page.number + 1), annot.type[1], str((annot.info or {}).get("title") or "")]
            for page in doc
            for annot in page.annots()
        ]

        with open(item["path"], "rb") as original:
            images, clipped, incomplete = pdf_hidden_images.scan(
                doc, original.read(), with_thumbs=options.get("thumbnails", False)
            )
        names = {
            "unused": _t("Unused resource", "未繪製資源"), "orphan": _t("Unreferenced", "未引用"),
            "thumbnail": _t("Embedded thumbnail", "內嵌縮圖"), "outside-page": _t("Outside page", "頁外"),
            "tiny": _t("Nearly invisible", "極小圖片"), "old-version": _t("Previous revision", "舊版本"),
        }
        sections = [
            _pairs(
                "Summary",
                "摘要",
                [
                    [_t("Scripts and open actions", "腳本與啟動動作"), str(len(scripts))],
                    [_t("Embedded files", "內嵌檔案"), str(len(embeds))],
                    [_t("External links", "外部連結"), str(len(links))],
                    [_t("Launch actions", "啟動動作"), str(len(launches))],
                    [_t("Invisible text", "看不見的文字"), str(len(hidden))],
                    [_t("Annotations", "註解"), str(len(annots))],
                    [_t("3D / media objects", "3D 與多媒體物件"), str(len(media))],
                ],
            )
        ]
        page = _t("Page", "頁")
        sections[0]["rows"].append([_t("Hidden images", "未顯示的圖片"), str(len(images))])
        try:
            cropped = pdf_crop_audit.scan(doc)
        except (WorkerError, ValueError, RuntimeError, TypeError, IndexError, OverflowError, OSError):
            # Keep independent findings, but never report a clean result on partial inspection.
            cropped = []
            incomplete = True
        if cropped:
            sections[0]["rows"].append([_t("Pages with cropped content", "裁切框外有內容的頁數"), str(len(cropped))])
            sections.append(_table("Outside the crop box", "裁切框外的內容",
                                   [page, _t("Characters", "字元"), _t("Images", "圖片"), _t("Drawings", "圖形")],
                                   [[str(r[k]) for k in ("page", "text", "images", "drawings")] for r in cropped]))
        if incomplete:
            sections.append(_note("Incomplete inspection", "檢查未完成",
                                   "Some crops or clips could not be checked. Split the document or review an image-only copy.",
                                   "部分裁切範圍無法檢查。請拆分檔案重試，或核對純影像副本。"))
        if clipped:
            sections[0]["rows"].append([_t("Clipped images", "局部被裁切的圖片"), str(len(clipped))])
            sections.append(_table("Clipped images", "局部被裁切的圖片",
                                   [page, _t("Original pixels", "原圖像素")],
                                   [[", ".join(map(str, pages[:30])), f"{w}×{h}"] for pages,w,h in clipped[:500]]))
        if cropped or clipped:
            sections.append(_note("Before sharing", "分享前請核對",
                                   "Removing hidden images leaves clipped content intact. Use an image-only copy and review it.",
                                   "清除未顯示圖片仍會保留被裁切的內容。請輸出純影像副本並逐頁核對。"))
        if images:
            rows = []
            for entry in images[:500]:
                preview = entry.get("thumb")
                rows.append([", ".join(map(str, entry["pages"][:30])) or "—", names[entry["reason"]],
                             f"{entry['width']}×{entry['height']}", {"thumbnail": preview} if preview else "—"])
            sections.append(_table("Hidden images (first 500)", "未顯示的圖片（前 500 筆）",
                                   [_t("Page", "頁"), _t("Reason", "原因"), _t("Pixels", "像素"),
                                    _t("Preview", "預覽")], rows))
        if scripts:
            sections.append(
                _table("Scripts and open actions", "腳本與啟動動作", [_t("Where", "位置"), _t("What", "內容")], scripts)
            )
        if embeds:
            sections.append(
                _table("Embedded files", "內嵌檔案", [_t("Name", "名稱"), _t("Bytes", "位元組")], embeds)
            )
        if links:
            sections.append(_table("External links", "外部連結", [page, _t("URL", "網址")], links))
        if launches:
            sections.append(_table("Launch actions", "啟動動作", [page, _t("Target", "目標")], launches))
        if hidden:
            sections.append(
                _table("Invisible text", "看不見的文字", [page, _t("Why", "原因"), _t("Text", "內容")], hidden)
            )
        if annots:
            sections.append(
                _table("Annotations", "註解", [page, _t("Type", "類型"), _t("Author", "作者")], annots)
            )
        if media:
            sections.append(_table("3D / media objects", "3D 與多媒體物件", [page, _t("Type", "類型")], media))
        if len(sections) == 1:
            sections.append(_note("Nothing found", "未發現問題", "No hidden content was found in this file.", "這個檔案沒有發現隱藏內容。"))

        if options.get("removeImages"):
            proof = _proof_pages(doc)
            pdf_hidden_images.remove(doc)
            path = out_path(out_dir, "inspected.pdf")
            doc.save(path, garbage=4, deflate=True)
            with open_pdf(path) as result:
                if proof != _proof_pages(result):
                    raise WorkerError("image removal changed visible content; no copy returned", "bad_options")
                remaining = len(pdf_hidden_images.find(result))
            sections.append(_pairs("Reopened copy", "重開副本檢查",
                                   [[_t("Remaining hidden images", "剩餘未顯示圖片"), str(remaining)]]))
            return {"report": {"sections": sections}, "files": [describe(path)]}

        return {"report": {"sections": sections}}
    finally:
        doc.close()


OPS = {
    "metadata": op_metadata,
    "metadata-set": op_metadata_set,
    "encrypt": op_encrypt,
    "decrypt": op_decrypt,
    "annotations-strip": op_annotations_strip,
    "annotations-flatten": op_annotations_flatten,
    "hidden-scan": op_hidden_scan,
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
