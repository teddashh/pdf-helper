"""Read the QR codes on Taiwan e-invoices into an expense table.

A 電子發票證明聯 carries two QR codes. The left one opens with a fixed-width
header laid out by the 財政部 spec and goes on into what was bought; the right
one continues that item list and opens with `**`. Which is which is decided by
what the code says rather than where it sits, so a photo taken upside down
still reads.

Everything the header claims is checked: the invoice number's shape, the date,
the amounts as hexadecimal, and both company numbers against the 統一編號 check
digit. A code that fails any of that is reported as unreadable, and item lines
that do not add up as numbers are dropped while the header's amounts are kept.
Inventing a number on an expense claim is worse than admitting the photo was
too blurry.
"""

import base64
import binascii
import csv
import math
import os

import cv2
import numpy as np
import pymupdf as fitz
from _pdfutil import (
    describe,
    force_suffix,
    open_pdf,
    out_path,
    parse_pages,
    render_page,
)
from _taiwan import roc_date, valid_vat
from _worker import WorkerError, progress, run
from PIL import Image

# The left QR's fixed header, in the order and widths the 財政部 spec gives.
HEADER = [
    ("number", 10),  # 發票字軌號碼
    ("date", 7),  # 發票開立日期, 民國 YYYMMDD
    ("random", 4),  # 隨機碼
    ("sales", 8),  # 銷售額, 十六進位, 未稅
    ("total", 8),  # 總計額, 十六進位, 含稅
    ("buyer", 8),  # 買方統一編號
    ("seller", 8),  # 賣方統一編號
    ("check", 24),  # 加密驗證資訊
]
HEADER_LENGTH = sum(width for _, width in HEADER)

# Enough resolution to resolve a QR module on a receipt printed small.
DEFAULT_DPI = 200

# 中文編碼參數: how the item region of the code is written. Base64 wraps the
# UTF-8 bytes rather than replacing them, so it still reads as UTF-8 at the end.
ENCODINGS = {"0": "big5", "1": "utf-8", "2": "utf-8", "3": "utf-8"}
BASE64 = "2"

ITEM_COLUMNS = [
    "發票號碼 (Invoice no)",
    "品名 (Item)",
    "數量 (Qty)",
    "單價 (Unit price)",
    "小計 (Line total)",
]

CSV_COLUMNS = [
    "發票號碼 (Invoice no)",
    "開立日期 (Date)",
    "賣方統編 (Seller)",
    "買方統編 (Buyer)",
    "未稅 (Net)",
    "稅額 (Tax)",
    "總計 (Total)",
]


def _t(en, zh):
    return {"en": en, "zh": zh}


def _pairs(title_en, title_zh, rows):
    return {"title": _t(title_en, title_zh), "type": "pairs", "rows": rows}


def _amount(text):
    """One of the hexadecimal amount fields, or None if it is not one."""
    try:
        return int(text, 16)
    except ValueError:
        return None


def parse_left(payload):
    """The header of a left-hand QR, or None if this is not one.

    Returning None rather than raising is deliberate: a page may hold codes
    that are not invoices at all, and those are skipped rather than failing
    the whole job.
    """
    if len(payload) < HEADER_LENGTH:
        return None
    fields = {}
    at = 0
    for name, width in HEADER:
        fields[name] = payload[at : at + width]
        at += width

    number = fields["number"].upper()
    if not (number[:2].isalpha() and number[2:].isdigit()):
        return None
    date = roc_date(fields["date"])
    sales = _amount(fields["sales"])
    total = _amount(fields["total"])
    if date is None or sales is None or total is None:
        return None
    if not valid_vat(fields["seller"]):
        return None
    # 買方統一編號 is all zeros on an invoice made out to a person.
    buyer = fields["buyer"]
    if buyer != "00000000" and not valid_vat(buyer):
        return None

    return {
        "number": number,
        "date": date,
        "sales": sales,
        "total": total,
        "tax": total - sales,
        "seller": fields["seller"],
        "buyer": "" if buyer == "00000000" else buyer,
    }


def _raw(chunk):
    """The bytes a code carried, back from the string OpenCV handed over.

    OpenCV decodes a code as UTF-8 when its bytes happen to be valid UTF-8 and
    falls back to latin-1 when they are not, so which way back is right depends
    on what came out rather than on what the invoice says it wrote: a Big5 name
    and a UTF-8 name split mid-character across the two codes both arrive here
    as latin-1.
    """
    try:
        return chunk.encode("latin-1")
    except UnicodeEncodeError:
        return chunk.encode("utf-8")


def _decode_chunk(chunk, flag):
    """One code's share of the item stream, as bytes.

    Base64 is applied to each code's own chunk rather than to the joined
    stream, so each has to come out of it before they are put together.
    """
    raw = _raw(chunk)
    if flag == BASE64:
        return base64.b64decode(raw + b"=" * (-len(raw) % 4))
    return raw


def _item_text(left_tail, right_tail, flag):
    """The joined item region of both codes, decoded as the flag says."""
    encoding = ENCODINGS.get(flag)
    if encoding is None:
        return None
    try:
        raw = _decode_chunk(left_tail, flag) + _decode_chunk(right_tail or "", flag)
        return raw.decode(encoding)
    except (UnicodeDecodeError, ValueError, binascii.Error):
        # A code read only half-right decodes to nonsense rather than to an
        # error, but one read badly enough lands here. Either way the items are
        # dropped instead of guessed at; the amounts come from the header.
        return None


def parse_items(left, right):
    """The 品名/數量/單價 lines the two codes carry, or None if unreadable.

    The item count is what makes this safe to read: 補充說明 may follow the
    items with nothing to mark where it starts, so exactly as many triples as
    the code says it holds are taken and anything after them is left alone.
    """
    tail = left[HEADER_LENGTH:]
    if not tail.startswith(":"):
        return None
    parts = tail[1:].split(":", 3)
    if len(parts) < 4:
        return None
    _seller_use, encoded_count, total_count, remainder = parts
    if not encoded_count.isdigit() or not total_count.isdigit():
        return None

    flag = remainder[:1]
    text = _item_text(remainder[2:], right[2:] if right else "", flag)
    if text is None:
        return None

    fields = text.split(":")
    wanted = int(encoded_count)
    if len(fields) < wanted * 3:
        return None

    items = []
    for index in range(wanted):
        name, quantity, price = fields[index * 3 : index * 3 + 3]
        try:
            items.append({
                "name": name,
                "quantity": float(quantity),
                "price": float(price),
            })
        except ValueError:
            return None
    return {"items": items, "carried": wanted, "onInvoice": int(total_count)}


def _codes(image):
    """Every QR code in a greyscale image, with where it sits and how big it is.

    Both of OpenCV's detectors are run and their findings pooled. They fail
    differently -- the ArUco one loses codes to heavy blur, the classic one to a
    photo held slightly crooked, and the classic one will report a code it
    located but could not read as an empty string -- so between them they get
    sheets that neither manages alone. A receipt is usually a phone photo, so
    that margin is worth the second pass.
    """
    found = []
    for detector in (cv2.QRCodeDetectorAruco(), cv2.QRCodeDetector()):
        ok, texts, points, _ = detector.detectAndDecodeMulti(image)
        if not ok:
            continue
        for text, corners in zip(texts, points if points is not None else []):
            if not text:
                continue
            xs = [float(corner[0]) for corner in corners]
            ys = [float(corner[1]) for corner in corners]
            spot = {
                "text": text,
                "x": sum(xs) / len(xs),
                "y": sum(ys) / len(ys),
                "size": max(max(ys) - min(ys), max(xs) - min(xs)),
            }
            if not any(_same(spot, seen) for seen in found):
                found.append(spot)
    return found


def _same(one, other):
    """Whether two finds are the same code seen by both detectors.

    They put its corners in slightly different places, so sameness is the same
    text at roughly the same spot rather than at exactly the same one.
    """
    if one["text"] != other["text"]:
        return False
    return math.hypot(one["x"] - other["x"], one["y"] - other["y"]) < min(
        one["size"], other["size"]
    ) / 2


# How far apart the two codes of one 證明聯 can sit, as a multiple of their own
# size. They are printed side by side, so their centres are about one code apart;
# the allowance is for a wide gutter, not for reaching onto the next receipt.
REACH = 2.5


def _pair(codes):
    """Match each left-hand code with the right-hand one that continues it.

    Nothing inside a right-hand code says which invoice it belongs to, so the
    only thing to go on is that the two codes of a 證明聯 are printed next to
    each other. Which side is which is not usable -- a photo taken sideways or
    upside down puts the continuation above or to the left -- so it is distance
    alone, and the closest pairs are settled first so that receipts sharing a
    sheet claim their own before a leftover code can be stitched onto the wrong
    invoice. A code with nothing near enough is left unpaired.
    """
    lefts = [code for code in codes if not code["text"].startswith("**")]
    rights = [code for code in codes if code["text"].startswith("**")]

    options = []
    for left in lefts:
        for right in rights:
            gap = math.hypot(right["x"] - left["x"], right["y"] - left["y"])
            if gap <= REACH * max(left["size"], right["size"]):
                options.append((gap, id(left), id(right)))

    taken = {}
    spoken_for = set()
    for _gap, left_id, right_id in sorted(options):
        if left_id in taken or right_id in spoken_for:
            continue
        taken[left_id] = right_id
        spoken_for.add(right_id)

    by_id = {id(right): right for right in rights}
    return [
        (left["text"], by_id[taken[id(left)]]["text"] if id(left) in taken else None)
        for left in lefts
    ]


def _from_pdf(item, options):
    """The QR codes in a PDF, kept apart page by page.

    Grouping matters: pairing a code on one page with one on another would
    stitch two unrelated receipts together.
    """
    dpi = options.get("dpi") or DEFAULT_DPI
    doc = open_pdf(item.get("path"), item.get("password"))
    pages = []
    try:
        for index in parse_pages(options.get("pages"), doc.page_count):
            pixmap = render_page(doc[index], dpi=dpi, colorspace=fitz.csGRAY)
            image = np.frombuffer(pixmap.samples, dtype=np.uint8).reshape(
                pixmap.height, pixmap.width
            )
            pages.append(_codes(image))
    finally:
        doc.close()
    return pages


def _from_image(item):
    """The QR codes in a photo or scan."""
    try:
        with Image.open(item.get("path")) as picture:
            image = np.array(picture.convert("L"))
    except Exception as exc:
        raise WorkerError(
            f"'{os.path.basename(str(item.get('name')))}' is not a readable image ({exc})",
            "bad_image",
        ) from exc
    return [_codes(image)]


def _number(value):
    """A quantity or a price as it should be read, not as float() prints it."""
    return int(value) if float(value).is_integer() else round(value, 4)


def _lines(invoices):
    """Every item of every invoice, ready for a table or a CSV."""
    rows = []
    for invoice in invoices:
        for entry in invoice.get("items") or []:
            rows.append([
                invoice["number"],
                entry["name"],
                _number(entry["quantity"]),
                _number(entry["price"]),
                _number(entry["quantity"] * entry["price"]),
            ])
    return rows


def _write_items(out_dir, csv_path, lines):
    """The item breakdown, beside the invoice table rather than inside it."""
    stem = os.path.splitext(os.path.basename(csv_path))[0]
    path = out_path(out_dir, f"{stem}_items.csv")
    with open(path, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(ITEM_COLUMNS)
        writer.writerows(lines)
    return path


def op_scan(payload, out_dir):
    """Read every invoice in the uploaded files into one table."""
    items = payload.get("inputs") or []
    if not isinstance(items, list) or not items:
        raise WorkerError("no input files", "no_input")
    options = payload.get("options") or {}

    invoices = {}
    unreadable = 0
    for count, item in enumerate(items):
        progress(int(count / len(items) * 85), os.path.basename(str(item.get("name") or "")))
        kind = str(item.get("kind") or "").lower()
        pages = _from_pdf(item, options) if kind == "pdf" else _from_image(item)
        for codes in pages:
            for left, right in _pair(codes):
                invoice = parse_left(left)
                if invoice is None:
                    unreadable += 1
                    continue
                detail = parse_items(left, right)
                if detail:
                    invoice.update(detail)
                # The same invoice photographed twice is one expense. The copy
                # that carried its items wins, since a second photo may have
                # caught only one of the two codes.
                kept = invoices.get(invoice["number"])
                if kept is None or (not kept.get("items") and detail):
                    invoices[invoice["number"]] = invoice

    if not invoices:
        raise WorkerError(
            "no e-invoice QR code could be read -- photograph the whole 證明聯 "
            "square on and try again",
            "no_invoice",
        )

    rows = sorted(invoices.values(), key=lambda i: (i["date"], i["number"]))
    progress(90, "writing")
    path = out_path(out_dir, force_suffix(options.get("outputName") or "einvoices.csv", "csv"))
    with open(path, "w", encoding="utf-8-sig", newline="") as handle:
        writer = csv.writer(handle)
        writer.writerow(CSV_COLUMNS)
        for invoice in rows:
            writer.writerow([
                invoice["number"],
                invoice["date"],
                invoice["seller"],
                invoice["buyer"],
                invoice["sales"],
                invoice["tax"],
                invoice["total"],
            ])

    files = [path]
    lines = _lines(rows)
    if lines:
        files.append(_write_items(out_dir, path, lines))

    total = sum(invoice["total"] for invoice in rows)
    tax = sum(invoice["tax"] for invoice in rows)
    sections = [
        _pairs(
            "Result",
            "結果",
            [
                [_t("Invoices read", "已讀取發票"), str(len(rows))],
                [_t("Total claimed", "合計金額"), f"NT${total:,}"],
                [_t("Tax included", "其中稅額"), f"NT${tax:,}"],
            ],
        ),
        {
            "title": _t("The invoices", "發票明細"),
            "type": "table",
            "columns": [
                _t("Invoice no", "發票號碼"),
                _t("Date", "日期"),
                _t("Seller", "賣方統編"),
                _t("Total", "總計"),
            ],
            "rows": [
                [i["number"], i["date"], i["seller"], f"{i['total']:,}"] for i in rows
            ],
        },
    ]
    if lines:
        sections.append(
            {
                "title": _t("What was bought", "品項明細"),
                "type": "table",
                "columns": [
                    _t("Invoice no", "發票號碼"),
                    _t("Item", "品名"),
                    _t("Qty", "數量"),
                    _t("Unit price", "單價"),
                    _t("Line total", "小計"),
                ],
                "rows": [[str(cell) for cell in line] for line in lines],
            }
        )
    short = [i for i in rows if i.get("items") and i["carried"] < i["onInvoice"]]
    if short:
        listed = "、".join(i["number"] for i in short)
        sections.append(
            {
                "title": _t("Only part of the items", "品項僅部分記載"),
                "type": "note",
                "text": _t(
                    f"The QR codes on {listed} carry only some of what was bought "
                    "-- the receipt itself lists more. The totals above are still "
                    "the invoice's own, so a claim made on them is right; only the "
                    "item breakdown is incomplete.",
                    f"{listed} 的二維條碼僅記載部分品項，發票本身列有更多。"
                    "上方金額仍為發票所載總額，報帳無虞，僅品項明細不完整。",
                ),
            }
        )
    if unreadable:
        sections.append(
            {
                "title": _t("Not read", "未能讀取"),
                "type": "note",
                "text": _t(
                    f"{unreadable} code(s) did not check out and were left out rather "
                    "than guessed at. Re-photograph those receipts square on, in good "
                    "light, with the whole 證明聯 in frame.",
                    f"有 {unreadable} 個條碼未通過檢核，已略過而非臆測填入。"
                    "請將該張證明聯完整、正面、光線充足地重新拍攝。",
                ),
            }
        )

    return {"files": [describe(each) for each in files], "report": {"sections": sections}}


OPS = {"scan": op_scan}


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
