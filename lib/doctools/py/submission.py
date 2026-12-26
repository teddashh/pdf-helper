"""Check a bundle of files before it is sent, so it does not come back.

Four things get a submission returned, and none of them are visible on screen
to the person sending it: pages that are not all the same paper, a font that
lives on the author's machine rather than in the file, a form field nobody
filled in, and whatever was left behind -- the reviewer's comments, the
tracked changes, the hidden sheet, the name in the document properties.

So each file is asked those four questions and the answers are laid out as a
checklist. Nothing is altered; this only reports. Anything that cannot be
checked says so rather than passing quietly, because a clean row that only
means "not looked at" is worse than no row at all.
"""

import os
import zipfile
from xml.etree import ElementTree

import pymupdf as fitz
from _office import convert, installed
from _pdfutil import hidden_text_spans, open_pdf
from _worker import WorkerError, progress, run
from deident import RULES, _chosen, _scan
from pdf_security import _launch_actions

# Paper, as a PDF measures it, with the two sides sorted so a landscape page
# counts as the same paper as a portrait one -- turning a page sideways is a
# choice, not a mistake.
PAPER = {
    (595, 842): "A4",
    (842, 1191): "A3",
    (420, 595): "A5",
    (612, 792): "Letter",
    (612, 1008): "Legal",
    (792, 1224): "Tabloid",
}
TOLERANCE = 3

# The fonts every PDF reader is required to have, so leaving them out of the
# file is not the same kind of omission as leaving out 標楷體.
BASE14 = {
    "courier", "courier-bold", "courier-oblique", "courier-boldoblique",
    "helvetica", "helvetica-bold", "helvetica-oblique", "helvetica-boldoblique",
    "times-roman", "times-bold", "times-italic", "times-bolditalic",
    "symbol", "zapfdingbats",
}

# Metadata that names a person or a project rather than the software, under
# the names a reader sees in the document properties panel.
TELLING = {"author": "作者", "subject": "主旨", "keywords": "關鍵字"}

OFFICE_ZIP = {"docx", "xlsx", "pptx", "odt", "ods", "odp"}
LEGACY = {"doc": "writer", "rtf": "writer", "xls": "calc", "ppt": "impress"}
# What each becomes once LibreOffice has opened it, so the same checks apply.
MODERNISE = {"doc": "docx", "rtf": "docx", "xls": "xlsx", "ppt": "pptx"}
IMAGES = {"jpg", "jpeg", "png", "tif", "tiff", "bmp", "webp", "gif", "heic"}

EXIF_GPS = 0x8825

CHECKS = ("size", "fonts", "fields", "leftover")


def _t(en, zh):
    return {"en": en, "zh": zh}


OK = _t("OK", "通過")
NA = _t("—", "—")

def _detail(value):
    """A report may outlive the input. Never echo a matched value in a detail."""
    text = str(value)
    return "•••" if _scan(text, RULES) else text


CHECK_NAMES = {
    "size": _t("Page size", "頁面尺寸"),
    "fonts": _t("Fonts", "字型嵌入"),
    "fields": _t("Fields", "欄位完整"),
    "leftover": _t("Leftover data", "敏感資料殘留"),
}


def _kind(item):
    kind = str(item.get("kind") or "").lower()
    if kind:
        return kind
    return os.path.splitext(str(item.get("name") or ""))[1].lstrip(".").lower()


def _paper(width, height):
    """What paper a page is, named when it is a size anyone would recognise."""
    sides = tuple(sorted((round(width), round(height))))
    for known, name in PAPER.items():
        if all(abs(a - b) <= TOLERANCE for a, b in zip(sides, known)):
            return known, name
    return sides, f"{sides[0]}×{sides[1]}pt"


class Sheet:
    """One file's row in the checklist, and the problems behind it."""

    def __init__(self, name):
        self.name = name
        self.cells = {check: NA for check in CHECKS}
        self.problems = []

    def passed(self, check):
        self.cells[check] = OK

    def failed(self, check, summary, detail):
        self.cells[check] = summary
        self.problems.append([self.name, CHECK_NAMES[check], detail])


# --- PDF --------------------------------------------------------------------


def _pdf_sizes(sheet, doc, expected):
    papers = {}
    for page in doc:
        sides, name = _paper(page.rect.width, page.rect.height)
        papers.setdefault(sides, [name, []])[1].append(page.number + 1)
    if expected is None:
        expected = next(iter(papers))
    wrong = {sides: seen for sides, seen in papers.items() if sides != expected}
    if not wrong:
        sheet.passed("size")
        return expected

    # Saying which pages is only worth it when some of them are right. A file
    # that is the wrong paper throughout just needs naming.
    whole = len(wrong) == len(papers)
    listed = "; ".join(
        name if whole else f"{name} on page{'s' if len(pages) > 1 else ''} {_runs(pages)}"
        for name, pages in wrong.values()
    )
    want = PAPER.get(expected) or f"{expected[0]}×{expected[1]}pt"
    summary = (
        _t(f"{len(papers)} sizes", f"{len(papers)} 種尺寸")
        if len(papers) > 1
        else _t(listed, listed)
    )
    sheet.failed(
        "size",
        summary,
        _t(
            f"the bundle is {want}, but this file is {listed}"
            if whole
            else f"the bundle is {want}, but this file has {listed}",
            f"本批文件為 {want}，此檔為 {listed}"
            if whole
            else f"本批文件為 {want}，此檔另有 {listed}",
        ),
    )
    return expected


def _runs(pages):
    """A page list as a reader would write it: 1-3, 7."""
    out = []
    start = last = pages[0]
    for page in pages[1:] + [None]:
        if page == last + 1:
            last = page
            continue
        out.append(str(start) if start == last else f"{start}-{last}")
        start = last = page
    return ", ".join(out)


def _pdf_fonts(sheet, doc):
    loose = {}
    for page in doc:
        for xref, ext, _type, basefont, _name, _encoding, *_ in page.get_fonts(full=True):
            if ext != "n/a" and xref:
                continue
            # A subset carries a six-letter tag that is not part of the name.
            plain = basefont.split("+", 1)[-1]
            if plain.lower() in BASE14:
                continue
            loose.setdefault(plain, page.number + 1)
    if not loose:
        sheet.passed("fonts")
        return
    found = sorted(loose.items())
    sheet.failed(
        "fonts",
        _t(f"{len(loose)} not embedded", f"{len(loose)} 種未嵌入"),
        _t(
            ", ".join(f"{name} (page {page})" for name, page in found)
            + " -- these are not in the file, so a reader without them "
            "substitutes something else and the layout moves",
            "、".join(f"{name}（第 {page} 頁）" for name, page in found)
            + " 未嵌入檔案，對方電腦若無此字型將以其他字型代替，版面會跑掉",
        ),
    )


def _pdf_fields(sheet, doc):
    """Text and choice fields left empty. A cleared tick box is an answer."""
    if not doc.is_form_pdf:
        sheet.cells["fields"] = _t("no form", "無表單")
        return
    blank = []
    for page in doc:
        for widget in page.widgets():
            if widget.field_type in (fitz.PDF_WIDGET_TYPE_CHECKBOX, fitz.PDF_WIDGET_TYPE_RADIOBUTTON):
                continue
            if not str(widget.field_value or "").strip():
                blank.append(f"{_detail(widget.field_name)} (page {page.number + 1})")
    if not blank:
        sheet.passed("fields")
        return
    sheet.failed(
        "fields",
        _t(f"{len(blank)} blank", f"{len(blank)} 欄未填"),
        _t("left empty: " + ", ".join(blank), "未填寫：" + ", ".join(blank)),
    )


def _pdf_leftovers(sheet, doc, rules):
    found = []
    meta = doc.metadata or {}
    named = [key for key in TELLING if str(meta.get(key) or "").strip()]
    if named:
        found.append(_t(
            "document properties still set ("
            + ", ".join(f"{key}={_detail(meta[key])}" for key in named)
            + ")",
            "文件內容資訊未清除（"
            + "、".join(f"{TELLING[key]}={_detail(meta[key])}" for key in named)
            + "）",
        ))

    # A text check cannot clear image-only pages, even when other pages are searchable.
    empty = []
    flagged = {}
    annots = hidden = links = launches = 0
    for page in doc:
        annots += sum(1 for _ in page.annots())
        hidden += len(hidden_text_spans(page))
        # A Launch action can also be nested behind a URI or a remote document link.
        # Retain counts only. A target may contain a local path or a signed URL.
        for link in page.get_links():
            xref = link.get("xref")
            actions = _launch_actions(doc, xref) if xref else []
            launches += len(actions) or int(link.get("kind") == fitz.LINK_LAUNCH)
            links += link.get("kind") in (fitz.LINK_URI, fitz.LINK_GOTOR)
        text = page.get_text()
        if not text.strip():
            empty.append(page.number + 1)
            continue
        matches = {rule[0] for _, _, _, rule in _scan(text, rules)}
        for key in matches:
            flagged.setdefault(key, []).append(page.number + 1)
    for key, en, zh, *_ in rules:
        if key in flagged:
            pages = _runs(flagged[key])
            found.append(_t(f"Possible {en} on pages {pages}", f"第 {pages} 頁可能包含{zh}"))
    if len(empty) == len(doc):
        found.append(_t(
            "No extractable text. Check whether it is a scan and run OCR before sharing.",
            "整份文件皆無可讀文字。請核對掃描影像並先執行文字辨識。",
        ))
    elif empty:
        pages = _runs(empty)
        found.append(_t(f"No text layer. Review or OCR pages {pages}", f"第 {pages} 頁沒有文字層，請人工確認或執行文字辨識。"))

    if annots:
        found.append(_t(f"{annots} annotation(s) or comment(s)", f"{annots} 個註解或標註"))

    embedded = doc.embfile_count()
    if embedded:
        names = ", ".join(_detail(doc.embfile_info(i).get("filename") or "?") for i in range(embedded))
        found.append(_t(f"{embedded} embedded file(s): {names}", f"{embedded} 個內嵌檔案：{names}"))

    if hidden:
        found.append(_t(f"{hidden} run(s) of invisible text", f"{hidden} 段看不見的文字"))

    if launches:
        found.append(_t(f"{launches} launch action(s)", f"{launches} 個啟動動作"))
    if links:
        found.append(_t(f"{links} external link(s)", f"{links} 個外部連結"))
    catalog = doc.pdf_catalog()
    if doc.xref_get_key(catalog, "Metadata")[0] != "null":
        found.append(_t("check embedded XMP metadata", "請檢查內嵌的 XMP 中繼資料"))
    if any(doc.xref_get_key(catalog, key)[0] != "null" for key in ("AA", "Names/JavaScript")):
        found.append(_t("document actions or scripts", "文件動作或腳本"))
    if doc.xref_get_key(catalog, "OpenAction")[0] != "null":
        found.append(_t("an action that runs when the file opens", "開啟檔案時會執行的動作"))

    _record(sheet, found)


def _record(sheet, found):
    if not found:
        sheet.passed("leftover")
        return
    sheet.failed(
        "leftover",
        _t(f"{len(found)} found", f"{len(found)} 項"),
        _t("; ".join(item["en"] for item in found), "；".join(item["zh"] for item in found)),
    )


def _check_pdf(sheet, item, expected, rules):
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        expected = _pdf_sizes(sheet, doc, expected)
        _pdf_fonts(sheet, doc)
        _pdf_fields(sheet, doc)
        _pdf_leftovers(sheet, doc, rules)
        return expected
    finally:
        doc.close()


# --- Office -----------------------------------------------------------------


def _part(archive, name):
    try:
        return archive.read(name).decode("utf-8", "replace")
    except KeyError:
        return ""


def _properties(archive, kind):
    """Who the file says wrote it, from whichever properties part it keeps."""
    named = []
    if kind.startswith("od"):
        meta = _part(archive, "meta.xml")
        for tag in ("creator", "initial-creator"):
            named.extend(_values(meta, tag))
    else:
        core = _part(archive, "docProps/core.xml")
        for tag in ("creator", "lastModifiedBy", "subject", "keywords"):
            named += _values(core, tag)
    return [value for value in dict.fromkeys(named) if value.strip()]


def _values(xml, tag):
    """Every value of a tag, whatever namespace it was written in."""
    if not xml:
        return []
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError:
        return []
    return [
        (node.text or "").strip()
        for node in root.iter()
        if node.tag.rsplit("}", 1)[-1] == tag and (node.text or "").strip()
    ]


def _check_office(sheet, item, kind):
    try:
        archive = zipfile.ZipFile(item.get("path"))
    except (zipfile.BadZipFile, OSError) as exc:
        raise WorkerError(f"'{sheet.name}' is damaged and cannot be read", "bad_office") from exc

    with archive:
        names = set(archive.namelist())
        found = []
        for who in _properties(archive, kind):
            found.append(_t(f"document properties name {who}", f"文件內容資訊留有「{who}」"))

        if kind == "docx":
            body = _part(archive, "word/document.xml")
            if "<w:ins " in body or "<w:del " in body:
                found.append(_t("tracked changes are still in the text", "內文仍有追蹤修訂"))
            if "word/comments.xml" in names:
                comments = len(_values(_part(archive, "word/comments.xml"), "t"))
                found.append(_t(f"{comments} comment(s)", f"{comments} 則註解"))
        elif kind == "xlsx":
            book = _part(archive, "xl/workbook.xml")
            hidden = [
                node.get("name")
                for node in _nodes(book, "sheet")
                if node.get("state") in ("hidden", "veryHidden")
            ]
            if hidden:
                found.append(
                    _t(f"hidden sheet(s): {', '.join(hidden)}", f"隱藏工作表：{'、'.join(hidden)}")
                )
            if any(name.startswith("xl/comments") for name in names):
                found.append(_t("cell comments", "儲存格註解"))
        elif kind == "pptx":
            notes = [name for name in names if name.startswith("ppt/notesSlides/notesSlide")]
            spoken = sum(1 for name in notes if any(_values(_part(archive, name), "t")))
            if spoken:
                found.append(_t(f"speaker notes on {spoken} slide(s)", f"{spoken} 張投影片有備忘稿"))

        _record(sheet, found)


def _nodes(xml, tag):
    if not xml:
        return []
    try:
        root = ElementTree.fromstring(xml)
    except ElementTree.ParseError:
        return []
    return [node for node in root.iter() if node.tag.rsplit("}", 1)[-1] == tag]


# --- Images -----------------------------------------------------------------


def _check_image(sheet, item):
    from PIL import Image

    try:
        with Image.open(item.get("path")) as picture:
            width, height = picture.size
            exif = picture.getexif()
    except Exception as exc:
        raise WorkerError(f"'{sheet.name}' is not a readable image ({exc})", "bad_image") from exc

    sheet.cells["size"] = _t(f"{width}×{height}px", f"{width}×{height}px")
    found = []
    if exif:
        if EXIF_GPS in exif:
            found.append(_t("GPS coordinates in the EXIF", "EXIF 內含 GPS 座標"))
        else:
            found.append(_t(f"{len(exif)} EXIF tag(s)", f"{len(exif)} 項 EXIF 資訊"))
    _record(sheet, found)


# --- the run ----------------------------------------------------------------


def op_check(payload, out_dir):
    """Ask every file in the bundle the four questions that get one returned."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}

    rules = _chosen(options)
    wanted = str(options.get("pageSize") or "same").lower()
    expected = None
    for sides, name in PAPER.items():
        if name.lower() == wanted:
            expected = sides
    fixed = expected is not None

    modules = installed()
    sheets = []
    unchecked = []
    for count, item in enumerate(items):
        name = _detail(os.path.basename(str(item.get("name") or "the file")))
        progress(int(count / len(items) * 95), name)
        sheet = Sheet(name)
        sheets.append(sheet)
        kind = _kind(item)
        try:
            if kind == "pdf":
                found = _check_pdf(sheet, item, expected, rules)
                if not fixed and wanted == "same":
                    expected = found
            elif kind in OFFICE_ZIP:
                _check_office(sheet, item, kind)
            elif kind in IMAGES:
                _check_image(sheet, item)
            elif kind in LEGACY and LEGACY[kind] in modules:
                # An old binary format has no structure to inspect, so it is
                # turned into the modern one first and that copy is checked. The
                # copy is thrown away with the working directory; nothing the
                # sender submitted is altered.
                modern = MODERNISE[kind]
                _check_office(
                    sheet,
                    {"path": convert(item.get("path"), modern, out_dir)},
                    modern,
                )
            elif kind in LEGACY:
                unchecked.append((name, LEGACY[kind]))
                sheet.problems.append([
                    name,
                    _t("Format", "檔案格式"),
                    _t(
                        f"a {kind.upper()} file has to be converted before it can be "
                        "read, and LibreOffice "
                        f"{LEGACY[kind].title()} is not installed on this server",
                        f"{kind.upper()} 檔須先轉檔才能檢查，但本伺服器未安裝 "
                        f"LibreOffice {LEGACY[kind].title()}",
                    ),
                ])
            else:
                sheet.problems.append([
                    name,
                    _t("Format", "檔案格式"),
                    _t(
                        "this is not a kind of file this check knows how to read",
                        "此檢核不認得這種檔案格式",
                    ),
                ])
        except WorkerError as exc:
            # One unreadable file must not throw away the rest of the bundle;
            # a submission check that stops at the first problem is no check.
            sheet.problems.append([name, _t("Could not open", "無法開啟"), _t(str(exc), str(exc))])

    problems = [row for sheet in sheets for row in sheet.problems]
    troubled = sum(1 for sheet in sheets if sheet.problems)
    result = [
        [_t("Files checked", "檢核檔案數"), str(len(sheets))],
        [_t("Files with something to fix", "有待處理的檔案"), str(troubled)],
        [_t("Things to fix", "待處理項目"), str(len(problems))],
    ]
    if expected:
        paper = PAPER.get(expected) or f"{expected[0]}×{expected[1]}pt"
        result.append([
            _t("Page size expected", "認定頁面尺寸"),
            paper if fixed else _t(f"{paper} (from the first file)", f"{paper}（依第一個檔案）"),
        ])

    sections = [
        {"title": _t("Result", "結果"), "type": "pairs", "rows": result},
        {
            "title": _t("Checklist", "檢核表"),
            "type": "table",
            "columns": [_t("File", "檔案")] + [CHECK_NAMES[check] for check in CHECKS],
            "rows": [[sheet.name] + [sheet.cells[check] for check in CHECKS] for sheet in sheets],
        },
    ]
    if any(_kind(item) == "pdf" for item in items):
        sections.append({
            "type": "note", "title": _t("PDF review scope", "PDF 檢查範圍"),
            "text": _t(
                "Checked PDF text for " + ", ".join(rule[1] for rule in rules) + ". Inspect pictures, form values, "
                "attachments and other formats separately. Pattern matching can miss data.",
                "PDF 文字層已檢查" + "、".join(rule[2] for rule in rules) + "。自動偵測可能漏判，"
                "請另行確認影像、表單內容、附件及其他格式。",
            ),
        })
    if problems:
        sections.append({
            "title": _t("What to fix", "待處理項目"),
            "type": "table",
            "columns": [_t("File", "檔案"), _t("Check", "檢核項目"), _t("What", "說明")],
            "rows": problems,
        })
    else:
        sections.append({
            "title": _t("Nothing to fix", "無待處理項目"),
            "type": "note",
            "text": _t(
                "No findings in the checks performed. Review the final files manually before sharing.",
                "本次檢查範圍內未發現異常。送件前仍需人工複核成品。",
            ),
        })
    if unchecked and "writer" not in modules:
        sections.append({
            "title": _t("Not checked", "未檢核"),
            "type": "note",
            "text": _t(
                "The legacy Office formats above were not opened at all, so they are "
                "unchecked rather than clean. Save them as DOCX, XLSX or PPTX and run "
                "this again.",
                "上列舊版 Office 格式並未開啟檢查，屬「未檢核」而非「通過」。"
                "請另存為 DOCX、XLSX 或 PPTX 後重新檢核。",
            ),
        })

    return {"report": {"sections": sections, "issues": len(problems)}}


OPS = {"check": op_check}


def handle(payload):
    op = payload.get("op")
    if op not in OPS:
        raise WorkerError(f"unknown operation: {op}", "bad_op")
    result = OPS[op](payload, payload.get("outDir"))
    progress(100, "done")
    return result


if __name__ == "__main__":
    run(handle)
