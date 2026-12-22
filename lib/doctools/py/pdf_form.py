"""Read a PDF form's fields and fill them in.

You cannot fill in a form you cannot see, and the names AcroForm fields carry
are rarely the labels printed beside them -- `topmostSubform[0].f1_01[0]` is a
normal thing to find. So running this with nothing to fill is a supported use:
the report lists every field, and a second run puts values into them.

A name that matches no field is an error rather than something skipped. The
whole point of filling a form is that it arrives filled, and a typo that
quietly does nothing would only be noticed by whoever receives the blank.
"""

import os
import re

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


def op_fill(payload, out_dir):
    """Fill in a PDF's form fields, or just report what fields it has."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    item = items[0]
    options = payload.get("options") or {}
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
