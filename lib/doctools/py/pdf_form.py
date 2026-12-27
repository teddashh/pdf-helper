"""Read a PDF form's fields and fill them in.

You cannot fill in a form you cannot see, and the names AcroForm fields carry
are rarely the labels printed beside them -- `topmostSubform[0].f1_01[0]` is a
normal thing to find. So running this with nothing to fill is a supported use:
the report lists every field, and a second run puts values into them.

A name that matches no field is an error rather than something skipped. The
whole point of filling a form is that it arrives filled, and a typo that
quietly does nothing would only be noticed by whoever receives the blank.
"""

import csv
import json
import os
import re
import tempfile
import zipfile
from contextlib import nullcontext

import pymupdf as fitz
from _pdfutil import describe, force_suffix, open_pdf, out_path
from _worker import WorkerError, progress, run

SAVE = {"garbage": 4, "deflate": True}

# `name = value`, accepting the full-width punctuation a Chinese keyboard gives.
ASSIGN_RE = re.compile(r"^\s*([^=＝:：]+?)\s*[=＝:：]\s*(.*)$")

TICKED = {"yes", "y", "true", "1", "on", "x", "v", "✓", "是", "有", "勾"}
UNTICKED = {"no", "n", "false", "0", "off", "", "否", "無"}

KINDS = {
    fitz.PDF_WIDGET_TYPE_TEXT: ("Text", "文字"),
    fitz.PDF_WIDGET_TYPE_CHECKBOX: ("Tick box", "勾選框"),
    fitz.PDF_WIDGET_TYPE_RADIOBUTTON: ("Radio button", "單選鈕"),
    fitz.PDF_WIDGET_TYPE_COMBOBOX: ("Drop-down", "下拉選單"),
    fitz.PDF_WIDGET_TYPE_LISTBOX: ("List", "清單"),
    fitz.PDF_WIDGET_TYPE_BUTTON: ("Button", "按鈕"),
    fitz.PDF_WIDGET_TYPE_SIGNATURE: ("Signature", "簽章"),
}

# Nothing can be typed into these, so an attempt to is a misunderstanding
# rather than a value the tool should try to interpret.
UNFILLABLE = {fitz.PDF_WIDGET_TYPE_BUTTON, fitz.PDF_WIDGET_TYPE_SIGNATURE}

TICKABLE = {fitz.PDF_WIDGET_TYPE_CHECKBOX, fitz.PDF_WIDGET_TYPE_RADIOBUTTON}


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _stem(name):
    return os.path.splitext(os.path.basename(str(name or "document")))[0] or "document"


def _kind(widget):
    return _t(*KINDS.get(widget.field_type, ("Other", "其他")))


def _wanted(options):
    """The `name = value` lines, as a mapping. The form sends a list."""
    raw = options.get("values")
    lines = raw if isinstance(raw, list) else str(raw or "").splitlines()
    wanted = {}
    for line in lines:
        if not str(line).strip():
            continue
        match = ASSIGN_RE.match(str(line))
        if not match:
            raise WorkerError(
                f"'{str(line).strip()}' is not a 'field = value' line", "bad_options"
            )
        wanted[match.group(1)] = match.group(2)
    return wanted


def _tick(value, widget):
    text = str(value).strip().lower()
    if text in TICKED:
        return True
    if text in UNTICKED:
        return False
    raise WorkerError(
        f"'{widget.field_name}' is a tick box, so it takes yes or no, not '{value}'",
        "bad_options",
    )


def _choose(value, widget):
    """Pick one of a drop-down's options, matching how it is written on screen."""
    choices = list(widget.choice_values or [])
    for choice in choices:
        # A choice can be exported as (value, label); either is fair to type.
        if isinstance(choice, (list, tuple)):
            if str(value) in [str(part) for part in choice]:
                return choice[0]
        elif str(choice) == str(value):
            return choice
    shown = ", ".join(
        str(c[0]) if isinstance(c, (list, tuple)) else str(c) for c in choices
    )
    raise WorkerError(
        f"'{widget.field_name}' has no option '{value}' -- it offers: {shown}",
        "bad_options",
    )


def _apply(widget, value):
    kind = widget.field_type
    if kind in UNFILLABLE:
        raise WorkerError(
            f"'{widget.field_name}' is a {KINDS[kind][0].lower()} and cannot be filled in",
            "bad_options",
        )
    if kind == fitz.PDF_WIDGET_TYPE_CHECKBOX:
        widget.field_value = _tick(value, widget)
    elif kind == fitz.PDF_WIDGET_TYPE_RADIOBUTTON:
        widget.field_value = widget.on_state() if _tick(value, widget) else False
    elif kind in (fitz.PDF_WIDGET_TYPE_COMBOBOX, fitz.PDF_WIDGET_TYPE_LISTBOX):
        widget.field_value = _choose(value, widget)
    else:
        widget.field_value = str(value)
    widget.update()


def _shown(widget):
    """A field's value as a person would read it."""
    value = widget.field_value
    if widget.field_type in TICKABLE:
        # An untouched box reports the state name the PDF gave it, usually
        # "Off"; one this tool has set reports a bool. Both mean the same thing
        # to a reader, and neither is worth showing raw.
        ticked = value not in (False, None, "", "Off")
        return _t("ticked" if ticked else "not ticked", "已勾選" if ticked else "未勾選")
    return str(value) if value not in (None, "") else ""


MAX_ROWS = 250
MAX_OUTPUT = 100 * 1024 * 1024


def _unique_dict(pairs):
    result = dict(pairs)
    if len(result) != len(pairs):
        raise WorkerError("duplicate JSON column", "bad_data")
    return result


def _records(data):
    """Read UTF-8 records without type inference or spreadsheet formulas."""
    if os.path.getsize(data["path"]) > 2 * 1024 * 1024:
        raise WorkerError("use a CSV or JSON file up to 2 MiB", "bad_data")
    try:
        with open(data["path"], encoding="utf-8-sig", newline="") as src:
            if data["kind"] == "csv":
                reader = csv.reader(src, strict=True)
                headers = next(reader, [])
                if len(headers) != len(set(headers)):
                    raise WorkerError("duplicate CSV column", "bad_data")
                rows = []
                for record in reader:
                    if not record:
                        continue
                    rows.append(dict(zip(headers, record)) if len(record) == len(headers) else None)
                    if len(rows) > MAX_ROWS:
                        break
            else:
                rows = json.load(src, object_pairs_hook=_unique_dict, parse_int=str, parse_float=str)
                if not isinstance(rows, list) or not all(isinstance(r, dict) for r in rows):
                    raise WorkerError("use a JSON array of objects", "bad_data")
                headers = list(dict.fromkeys(k for r in rows for k in r))
    except (UnicodeDecodeError, csv.Error, json.JSONDecodeError, RecursionError) as exc:
        raise WorkerError("expected valid UTF-8 CSV or JSON", "bad_data") from exc
    if not 1 <= len(rows) <= MAX_ROWS:
        raise WorkerError("provide 1 to 250 data records", "bad_data")
    if not 1 <= len(headers) <= 128 or any(not h.strip() or len(h) > 128 for h in headers):
        raise WorkerError("provide 1 to 128 named columns (up to 128 characters each)", "bad_data")
    for row in rows:
        for name, value in (row or {}).items():
            if value is None:
                row[name] = ""
            elif isinstance(value, bool):
                row[name] = "yes" if value else "no"
            elif not isinstance(value, str):
                raise WorkerError("expected scalar column values", "bad_data")
    if any(re.search(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]", text)
           for text in [*headers, *(v for r in rows if r for v in r.values())]):
        raise WorkerError("invalid text in data", "bad_data")
    return headers, rows


def _batch_fields(item, headers, options, count):
    with open_pdf(item["path"], item.get("password")) as doc:
        if doc.page_count * count > 2500:
            raise WorkerError("use a smaller batch (up to 2,500 pages)", "too_many_pages")
        fields = {}
        radios = {}
        for page in doc:
            for widget in page.widgets():
                name = widget.field_name
                if not name or widget.field_type in UNFILLABLE:
                    continue
                if widget.field_type == fitz.PDF_WIDGET_TYPE_RADIOBUTTON:
                    radios.setdefault(name, []).append((widget.xref, widget.on_state()))
                fields[name] = _kind(widget)
                if len(fields) > 500:
                    raise WorkerError("use a template with at most 500 fields", "bad_input")
    if not fields:
        raise WorkerError("this PDF has no form fields to fill", "not_a_form")
    mapping = {f: f for f in fields if f in headers}
    seen = set()
    for line in options.get("mapping", []):
        name, sep, column = (s.strip() for s in line.partition("="))
        if not sep or name in seen or name not in fields or column not in headers:
            raise WorkerError("check mapping: each PDF field = one existing data column", "bad_options")
        mapping[name] = column
        seen.add(name)
    return fields, mapping, {name: group for name, group in radios.items() if len(group) > 1}


def _fill_record(doc, row, mapping, radios):
    """Only report the record and field, never values from the data file."""
    if row is None:
        return _t("Wrong number of columns", "欄位數不符")
    if not mapping:
        return _t("Map at least one field", "請指定至少一組欄位對應")
    chosen = {}
    for name, group in radios.items():
        if name not in mapping:
            continue
        value = row.get(mapping[name], "")
        matches = [xref for xref, state in group if state and state == value]
        if len(matches) != 1:
            return _t(f"Choose one export value: {name}", f"請指定唯一選項值：{name}")
        chosen[name] = matches[0]
    for page in doc:
        for widget in page.widgets():
            name = widget.field_name
            if name not in mapping:
                empty = widget.field_value in (None, "", False)
                if widget.field_type in TICKABLE and widget.field_value == "Off":
                    empty = True
                if widget.field_flags & fitz.PDF_FIELD_IS_REQUIRED and empty:
                    return _t(f"Required: {name}", f"必填欄位：{name}")
                if not empty and widget.field_type not in UNFILLABLE:
                    return _t(f"Clear or map existing field: {name}", f"請清空或對應範本既有內容：{name}")
                continue
            column = mapping[name]
            if column not in row:
                return _t(f"Missing column: {column}", f"缺少資料欄：{column}")
            value = row[column]
            if widget.field_flags & fitz.PDF_FIELD_IS_READ_ONLY:
                return _t(f"Read-only field: {name}", f"唯讀欄位：{name}")
            if name in chosen:
                if widget.xref == chosen[name]:
                    widget.field_value = value
                    widget.update()
                continue
            if widget.field_flags & fitz.PDF_FIELD_IS_REQUIRED and (
                not value.strip() or (widget.field_type in TICKABLE and value.strip().lower() in UNTICKED)
            ):
                return _t(f"Required: {name}", f"必填欄位：{name}")
            if len(value) > min(widget.text_maxlen or 4096, 4096):
                return _t(f"Too long: {name}", f"內容過長：{name}")
            if ("\n" in value or "\r" in value) and not widget.field_flags & fitz.PDF_TX_FIELD_IS_MULTILINE:
                return _t(f"Single line only: {name}", f"此欄僅接受單行：{name}")
            try:
                _apply(widget, value)
            except WorkerError:
                return _t(f"Invalid choice: {name}", f"選項不符：{name}")
    for name, selected in chosen.items():
        for xref, state in radios[name]:
            expected = "/" + state if xref == selected else "/Off"
            if doc.xref_get_key(xref, "AS")[1] != expected:
                return _t(f"Cannot confirm radio selection: {name}", f"無法確認單選狀態：{name}")
    return None


def _batch(items, options, out_dir):
    forms = [item for item in items if item.get("kind") == "pdf"]
    tables = [item for item in items if item.get("kind") in ("csv", "json")]
    if len(forms) != 1 or len(tables) != 1 or len(items) != 2 or options.get("values"):
        raise WorkerError("choose one PDF template and one CSV or JSON file", "bad_input")
    mode = options.get("batch", "preview")
    if mode not in ("preview", "zip"):
        raise WorkerError("choose preview or ZIP", "bad_options")
    item = forms[0]
    headers, rows = _records(tables[0])
    sample = options.get("previewRow", 1)
    if mode == "preview" and (type(sample) is not int or not 1 <= sample <= len(rows)):
        raise WorkerError(f"choose a preview record from 1 to {len(rows)}", "bad_options")
    fields, mapping, radios = _batch_fields(item, headers, options, len(rows))
    statuses = []
    files = []
    size = 0
    errors = 0
    archive = mode == "zip"
    dest = force_suffix(options.get("outputName") or "forms", "zip") if archive else f"preview-{sample:03}.pdf"
    path = out_path(out_dir, dest)
    # A ZIP is only committed if all records are valid. No intermediate PDFs
    # escape the job directory and each render starts with the original file.
    with tempfile.TemporaryDirectory(dir=out_dir) as temp:
        pending = os.path.join(temp, "output")
        with zipfile.ZipFile(pending, "w") if archive else nullcontext() as output:
            for number, row in enumerate(rows, 1):
                progress(95 * (number - 1) // len(rows), f"{number}/{len(rows)}")
                with open_pdf(item["path"], item.get("password")) as doc:
                    issue = _fill_record(doc, row, mapping, radios)
                    statuses.append([str(number), issue or _t("Valid", "通過")])
                    if issue:
                        errors += 1
                        continue
                    if (archive and errors) or (not archive and number != sample):
                        continue
                    if options.get("flatten"):
                        doc.bake(annots=False, widgets=True)
                    data = doc.tobytes(**SAVE)
                    size += len(data)
                    if size > MAX_OUTPUT:
                        raise WorkerError("outputs exceed 100 MiB, split the batch", "too_large")
                    if archive:
                        output.writestr(f"form-{number:03}.pdf", data)
                    else:
                        with open(pending, "wb") as preview:
                            preview.write(data)
        if (not archive or not errors) and os.path.isfile(pending):
            os.replace(pending, path)
            files.append(describe(path))
    if errors:
        summary = _t(f"Fix {errors} invalid record(s) before exporting a ZIP.", f"請修正 {errors} 筆錯誤再輸出 ZIP。")
    elif archive:
        summary = _t(f"Exported {len(rows)} PDFs.", f"已匯出 {len(rows)} 份 PDF。")
    else:
        summary = _t(f"Check record {sample}, then choose ZIP.", f"核對第 {sample} 筆試填後，選擇 ZIP。")
    return {"files": files, "report": {"sections": [
        {"type": "note", "title": _t("Batch", "批次填表"), "text": summary},
        {"type": "table", "title": _t("Field mapping", "欄位對應"),
         "columns": [_t("PDF field", "PDF 欄位"), _t("Data column", "資料欄"), _t("Type", "類型")],
         "rows": [[name, mapping.get(name, "—"), kind] for name, kind in fields.items()]},
        {"type": "note", "title": _t("Unused columns", "未使用的資料欄"),
         "text": ", ".join(h for h in headers if h not in mapping.values()) or "—"},
        {"type": "table", "title": _t("Records", "逐筆檢查"),
         "columns": [_t("Record", "資料列"), _t("Status", "狀態")], "rows": statuses},
    ]}}


def op_fill(payload, out_dir):
    """Fill in a PDF's form fields, or just report what fields it has."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    item = items[0]
    options = payload.get("options") or {}
    if len(items) > 1 or item.get("kind") in ("csv", "json"):
        return _batch(items, options, out_dir)
    wanted = _wanted(options)
    flatten = bool(options.get("flatten"))

    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        if not doc.is_form_pdf:
            raise WorkerError(
                "this PDF has no form fields -- it is a flat document, so there is "
                "nothing to fill in",
                "not_a_form",
            )

        progress(30, "reading the form")
        fields = []
        filled = 0
        left = dict(wanted)
        for index in range(doc.page_count):
            page = doc[index]
            for widget in page.widgets():
                name = widget.field_name or ""
                if name in left:
                    _apply(widget, left.pop(name))
                    filled += 1
                fields.append([name, _kind(widget), _shown(widget), str(index + 1)])

        if left:
            missing = ", ".join(sorted(left))
            raise WorkerError(
                f"this form has no field called {missing}", "unknown_field"
            )

        if flatten:
            progress(70, "flattening")
            # Turns the filled values into ordinary page content: the form is
            # no longer a form, so nobody downstream can change the answers.
            doc.bake(annots=False, widgets=True)

        progress(90, "writing")
        suffix = "_flat" if flatten else "_filled"
        path = out_path(
            out_dir,
            force_suffix(options.get("outputName") or f"{_stem(item.get('name'))}{suffix}.pdf", "pdf"),
        )
        doc.save(path, **SAVE)
    finally:
        doc.close()

    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Fields in the form", "表單欄位數"), str(len(fields))],
                [_t("Fields filled in", "已填入欄位"), str(filled)],
                [
                    _t("Still a form", "仍為可填表單"),
                    _t("no", "否") if flatten else _t("yes", "是"),
                ],
            ],
        ),
        {
            "title": _t("The fields", "欄位一覽"),
            "type": "table",
            "columns": [
                _t("Name", "欄位名稱"),
                _t("Kind", "類型"),
                _t("Value", "內容"),
                _t("Page", "頁"),
            ],
            "rows": fields,
        },
    ]
    if not wanted:
        sections.append(
            {
                "title": _t("Next", "下一步"),
                "type": "note",
                "text": _t(
                    "Nothing was filled in. Copy the names above into the values box "
                    "as 'name = value', one per line, and run it again.",
                    "本次未填入任何內容。請將上方欄位名稱以「名稱 = 內容」格式逐行填入，再執行一次。",
                ),
            }
        )

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"fill": op_fill}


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
