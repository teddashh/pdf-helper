"""Read Taiwan rail travel proofs into one expense table.

Rail tickets carry no 統一發票 -- the 高鐵電子車票證明 or 台鐵購票證明 is itself
the voucher a claim is made on -- so what the sheet has to say is where the
journey went, when, and what it cost. Every one of these proofs writes those as
`標籤：值`, which is what this reads. The two operators and the Chinese and
bilingual forms name the same field differently, so each answers to several
labels, and a bilingual line has its English label sitting between the Chinese
one and the value.

Nothing is inferred. A proof whose date or fare could not be read is listed as
unread rather than filled in from the file name or from the row above it,
because a wrong number on an expense claim is worse than a missing one.
"""

import csv
import os
import re

from _pdfutil import describe, force_suffix, open_pdf, out_path, parse_pages
from _worker import WorkerError, progress, run

ROC_EPOCH = 1911

# What each operator calls the same thing. Several of these are read only so
# that they are recognised as labels: a blank field must not let the field
# above it reach down and swallow the next label as its value.
FIELDS = {
    "date": ["乘車日期", "搭乘日期", "出發日期", "行駛日期"],
    "from": ["起程站", "出發站", "起站"],
    "to": ["到達站", "抵達站", "迄站", "訖站"],
    "route": ["乘車區間", "起訖站", "行程"],
    "train": ["車次"],
    "ticket": ["卡號/票號", "票號"],
    "booking": ["訂位代號", "訂票代碼"],
    "fare": ["單程票價", "票價"],
    "net": ["銷售額"],
    "tax": ["營業稅額"],
    "kind": ["票證類別", "票種"],
    "printed": ["列印日期", "印製日期"],
    "paid": ["付款日期"],
    "vat": ["統一編號"],
    "company": ["營利事業名稱"],
    "control": ["控管編號"],
    "notes": ["注意事項"],
}

KEPT = ("date", "from", "to", "route", "train", "ticket", "fare", "tax")

FIELD_OF = {alias: field for field, aliases in FIELDS.items() for alias in aliases}

# Longest alias first so 卡號/票號 is not read as a bare 票號 with a stray
# 卡號/ left in front of it, nor 單程票價 as 票價.
_ALIASES = sorted(FIELD_OF, key=len, reverse=True)

# A label, then the English label that a bilingual proof prints beside it.
LABEL_RE = re.compile(
    "(" + "|".join(re.escape(alias) for alias in _ALIASES) + ")"
    r"(?:\s*[A-Za-z][A-Za-z.]*(?:\s+[A-Za-z][A-Za-z.]*)*)?"
)

DATE_RE = re.compile(r"(\d{3,4})\s*[-/年.]\s*(\d{1,2})\s*[-/月.]\s*(\d{1,2})")
TIME_RE = re.compile(r"\b(\d{1,2}):(\d{2})\b")
MONEY_RE = re.compile(r"\d[\d,]*")

# 高鐵台北車站 and 臺北 are the same platform; an expense table that lists them
# apart is one a person has to tidy by hand.
STATION_TRIM = re.compile(r"^(?:高鐵|台鐵|捷運)|(?:車站|站)$")

# Where the two halves of a 乘車區間 are divided.
ROUTE_SPLIT = re.compile(r"\s*(?:[-–—~～]|至|到|往)\s*")

# What the T Express 購票證明 says about itself. Printing that instead of the
# 電子車票證明 is an easy mistake and one finance sends back.
NOT_A_VOUCHER = "不得作為乘車憑證"

CSV_COLUMNS = [
    "乘車日期 (Date)",
    "起程站 (From)",
    "到達站 (To)",
    "車次 (Train)",
    "票價 (Fare)",
    "稅額 (Tax)",
    "票號 (Ticket no)",
    "來源檔案 (Source)",
]


def _t(en, zh):
    return {"en": en, "zh": zh}


def _clean(text):
    """A value with its separator and surrounding space taken off."""
    return text.strip().lstrip(":：").strip()


def _date(text):
    """A travel date as ISO, keeping the time of day when one was printed.

    A three-digit year is 民國; a four-digit one is not. Two digits are left
    alone rather than guessed at, since 24 could be either.
    """
    if not text:
        return None
    match = DATE_RE.search(text)
    if not match:
        return None
    year, month, day = (int(part) for part in match.groups())
    if year < 1000:
        year += ROC_EPOCH
    if not 1 <= month <= 12 or not 1 <= day <= 31:
        return None
    stamp = f"{year:04d}-{month:02d}-{day:02d}"
    clock = TIME_RE.search(text[match.end() :])
    if clock and int(clock.group(1)) < 24:
        stamp += f" {int(clock.group(1)):02d}:{clock.group(2)}"
    return stamp


def _money(text):
    """A fare as a whole number of dollars, or None if there is no number."""
    if not text:
        return None
    match = MONEY_RE.search(text)
    if not match:
        return None
    return int(match.group(0).replace(",", ""))


def _station(text):
    """A station under one name, whichever way the operator wrote it."""
    if not text:
        return ""
    name = text.replace("臺", "台").strip()
    # A station name is only ever characters, so the English name beside it and
    # the departure time after it are not part of it. If taking those away
    # leaves nothing, the name was in English and is kept as it was.
    chinese = re.sub(r"\s+", "", re.sub(r"[A-Za-z.\-'\d:：]+", "", name))
    if chinese:
        name = chinese
    else:
        name = re.sub(r"\s+", " ", TIME_RE.sub("", name)).strip()
    while True:
        shorter = STATION_TRIM.sub("", name).strip()
        if shorter == name or not shorter:
            break
        name = shorter
    return name


def _route(text):
    """The two ends of a 乘車區間 written as one field."""
    parts = [part for part in ROUTE_SPLIT.split(text or "") if part.strip()]
    if len(parts) < 2:
        return "", ""
    return _station(parts[0]), _station(parts[-1])


def _page_pairs(text):
    """Every labelled value on a page, in reading order.

    A label with nothing after it takes the following line, which is how a
    two-column table reads once the page is flattened into lines. It may only
    do that from the last label on its own line, and only from a line that
    carries no label of its own, so a run of blank fields stays blank.
    """
    lines = [line.strip() for line in text.splitlines()]
    hits = []
    labelled = set()
    for index, line in enumerate(lines):
        if not line:
            continue
        found = list(LABEL_RE.finditer(line))
        if found:
            labelled.add(index)
        for at, match in enumerate(found):
            stop = found[at + 1].start() if at + 1 < len(found) else len(line)
            hits.append({
                "line": index,
                "field": FIELD_OF[match.group(1)],
                "value": _clean(line[match.end() : stop]),
                "last": at == len(found) - 1,
            })

    for hit in hits:
        if hit["value"] or not hit["last"]:
            continue
        following = hit["line"] + 1
        while following < len(lines) and not lines[following]:
            following += 1
        if following < len(lines) and following not in labelled:
            hit["value"] = _clean(lines[following])

    return [(hit["field"], hit["value"]) for hit in hits if hit["value"]]


def _records(pairs):
    """Split one file's labelled values into a record per proof.

    Nothing marks where one proof ends and the next begins on a sheet holding
    several, so a field coming round a second time is what starts a new one.
    Blank fields never reach here, so a proof that left half its boxes empty
    does not split the one after it.
    """
    out = []
    current = {}
    for field, value in pairs:
        if field in current:
            out.append(current)
            current = {}
        current[field] = value
    if current:
        out.append(current)
    return out


def _journey(record, source):
    """One record as a claim row, or None if it says nothing about a journey."""
    start = _station(record.get("from"))
    end = _station(record.get("to"))
    if not (start and end) and record.get("route"):
        start, end = _route(record["route"])

    journey = {
        "date": _date(record.get("date")),
        "from": start,
        "to": end,
        "train": record.get("train", ""),
        "fare": _money(record.get("fare")),
        "tax": _money(record.get("tax")),
        "net": _money(record.get("net")),
        "ticket": record.get("ticket", ""),
        "source": source,
    }
    if not any([journey["date"], journey["fare"], start, end]):
        return None
    return journey


def _key(journey):
    """What makes two rows the same journey rather than two claims.

    The ticket number settles it when the proof carries one; a 電子車票證明
    does not, so the same trip photographed and downloaded is matched on where
    it went, when, and what it cost.
    """
    if journey["ticket"]:
        return ("ticket", journey["ticket"])
    return ("trip", journey["date"], journey["from"], journey["to"], journey["fare"])


def _pages(item, options):
    doc = open_pdf(item.get("path"), item.get("password"))
    try:
        return [doc[index].get_text() for index in parse_pages(options.get("pages"), doc.page_count)]
    finally:
        doc.close()


def op_collect(payload, out_dir):
    """Read every travel proof in the uploaded files into one table."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}

    journeys = {}
    incomplete = []
    disputed = []
    silent = []
    warned = []
    blank = []
    for count, item in enumerate(items):
        name = os.path.basename(str(item.get("name") or "the file"))
        progress(int(count / len(items) * 85), name)
        pages = _pages(item, options)
        text = "\n".join(pages)
        if not text.strip():
            blank.append(name)
            continue
        if NOT_A_VOUCHER in text:
            warned.append(name)

        pairs = []
        for page in pages:
            pairs += _page_pairs(page)
        found = [journey for journey in (_journey(r, name) for r in _records(pairs)) if journey]
        if not found:
            silent.append(name)
        for journey in found:
            if not journey["date"] or journey["fare"] is None:
                incomplete.append(journey)
                continue
            if (
                journey["net"] is not None
                and journey["tax"] is not None
                and journey["net"] + journey["tax"] != journey["fare"]
            ):
                disputed.append(journey)
            journeys.setdefault(_key(journey), journey)

    if not journeys:
        raise WorkerError(
            "no travel proof could be read -- these tools read the 電子車票證明 "
            "or 購票證明 PDF, not a photograph of a ticket",
            "no_proof",
        )

    rows = sorted(journeys.values(), key=lambda j: (j["date"], j["from"], j["ticket"]))
    progress(90, "writing")
    path = out_path(out_dir, force_suffix(options.get("outputName") or "transit.csv", "csv"))
    with open(path, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(CSV_COLUMNS)
        for journey in rows:
            writer.writerow([
                journey["date"],
                journey["from"],
                journey["to"],
                journey["train"],
                journey["fare"],
                "" if journey["tax"] is None else journey["tax"],
                journey["ticket"],
                journey["source"],
            ])

    total = sum(journey["fare"] for journey in rows)
    tax = sum(journey["tax"] or 0 for journey in rows)
    result = [
        [_t("Journeys", "行程數"), str(len(rows))],
        [_t("Total claimed", "合計金額"), f"NT${total:,}"],
    ]
    if tax:
        result.append([_t("Tax included", "其中稅額"), f"NT${tax:,}"])
    sections = [
        {"title": _t("Result", "結果"), "type": "pairs", "rows": result},
        {
            "title": _t("The journeys", "行程明細"),
            "type": "table",
            "columns": [
                _t("Date", "乘車日期"),
                _t("From", "起程站"),
                _t("To", "到達站"),
                _t("Train", "車次"),
                _t("Fare", "票價"),
            ],
            "rows": [
                [j["date"], j["from"], j["to"], j["train"], f"{j['fare']:,}"] for j in rows
            ],
        },
    ]

    if warned:
        listed = "、".join(sorted(set(warned)))
        sections.append({
            "title": _t("Says it is not a voucher", "單據自述不得作為憑證"),
            "type": "note",
            "text": _t(
                f"{listed} carries the line 「不得作為乘車憑證」 -- it is the "
                "購票證明 rather than the 電子車票證明. The journeys are still "
                "listed above, but check what your finance office accepts before "
                "claiming on it.",
                f"{listed} 上印有「不得作為乘車憑證」，屬購票證明而非電子車票證明。"
                "行程仍列於上表，惟報帳前請先確認貴單位是否受理。",
            ),
        })
    if incomplete:
        listed = "、".join(sorted({journey["source"] for journey in incomplete}))
        sections.append({
            "title": _t("Missing a date or a fare", "日期或票價不全"),
            "type": "note",
            "text": _t(
                f"{len(incomplete)} proof(s) in {listed} were left out because the "
                "travel date or the fare could not be read. They are not guessed "
                "at -- add those rows by hand, or download the proof again.",
                f"{listed} 中有 {len(incomplete)} 筆因乘車日期或票價無法讀取而未列入，"
                "並未臆測填補。請自行補列，或重新下載該張證明。",
            ),
        })
    if disputed:
        listed = "、".join(sorted({journey["source"] for journey in disputed}))
        sections.append({
            "title": _t("Amounts do not add up", "金額不符"),
            "type": "note",
            "text": _t(
                f"On {listed} the 銷售額 and 營業稅額 do not come to the 票價. The "
                "fare above is the one the proof prints as 票價; check the tax "
                "column against the sheet before deducting it.",
                f"{listed} 的銷售額與營業稅額加總不等於票價。上表票價採該張證明所印"
                "之票價，扣抵稅額前請先核對原件。",
            ),
        })
    if silent or blank:
        listed = "、".join(sorted(set(silent + blank)))
        sections.append({
            "title": _t("Nothing found", "未讀到內容"),
            "type": "note",
            "text": _t(
                f"No travel proof was found in {listed}. A scan or a photograph "
                "has no text to read, so run it through OCR first; otherwise "
                "check it is the proof itself rather than the booking e-mail.",
                f"{listed} 中未找到乘車證明。掃描檔或照片沒有文字圖層，請先做文字辨識"
                "（OCR）；或確認該檔為證明本身，而非訂位通知信。",
            ),
        })

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"collect": op_collect}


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
