"""Use bounded page renders to inspect scans without changing the original."""

import hashlib
import io
from contextlib import ExitStack

import pymupdf as fitz
from _pdfutil import describe, force_suffix, open_pdf, out_path
from _worker import WorkerError, progress, run
from PIL import Image, ImageChops


def _label(en, zh):
    return {"en": en, "zh": zh}


def _render(page):
    longest = max(page.rect.width, page.rect.height)
    if not 1 <= longest <= 100000:
        raise WorkerError("unsupported page dimensions", "bad_pdf")
    scale = min(2, 1440 / longest)
    pix = page.get_pixmap(matrix=fitz.Matrix(scale, scale), alpha=False)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def _review(title, columns, rows, output=None):
    section = {"type": "table", "title": title, "columns": columns, "rows": rows}
    return {"files": [describe(output)] if output else [], "report": {"sections": [section]}}


def _clean(doc, options, folder):
    mode = options.get("mode", "both")
    apply = options.get("apply", False)
    if mode not in ("both", "blanks", "duplicates") or not isinstance(apply, bool):
        raise WorkerError("choose a cleanup mode", "bad_options")
    seen, keep, rows = {}, [], []
    for i, page in enumerate(doc):
        progress(95 * i // len(doc), f"{i + 1}/{len(doc)}")
        if page.first_widget or page.first_annot or page.get_links():
            keep.append(i)
            continue
        image = _render(page)
        text = page.get_text()
        if not text.strip() and image.getextrema() == ((255, 255),) * 3:
            if mode != "duplicates":
                rows.append([i + 1, _label("Blank", "空白")])
                continue
        elif mode != "blanks":
            digest = hashlib.sha256(image.tobytes())
            digest.update(text.encode("utf-8"))
            key = (tuple(page.rect), page.rotation, digest.digest())
            if key in seen:
                rows.append([i + 1, _label(f"Matches page {seen[key]}", f"與第 {seen[key]} 頁相同")])
                continue
            seen[key] = i + 1
        keep.append(i)
    output = None
    if apply:
        if not keep:
            raise WorkerError("no pages would remain", "empty_result")
        if len(keep) < len(doc):
            doc.select(keep)
        output = out_path(folder, force_suffix(options.get("outputName") or "cleaned.pdf", "pdf"))
        doc.save(output, garbage=3, deflate=True)
    title = _label("Removed pages", "已移除的頁面") if apply else _label("Candidates", "建議移除的頁面")
    if not rows:
        title = _label("No matching pages", "未找到符合的頁面")
    return _review(title, [_label("Page", "頁碼"), _label("Reason", "原因")], rows, output)


def _compare(before, after, options, folder):
    threshold = options.get("threshold", 12)
    only = options.get("changedOnly", False)
    if type(threshold) not in (int, float) or not 0 <= threshold <= 254 or not isinstance(only, bool):
        raise WorkerError("invalid comparison settings", "bad_options")
    total = max(len(before), len(after))
    if total > 100:
        raise WorkerError("compare up to 100 pages per file", "too_many_pages")
    rows = []
    output = None
    with fitz.open() as result:
        for i in range(total):
            progress(95 * i // total, f"{i + 1}/{total}")
            left = before[i] if i < len(before) else None
            right = after[i] if i < len(after) else None
            view = _render(right if right is not None else left)
            if left is None:
                status = _label("Added", "新增")
            elif right is None:
                status = _label("Removed", "移除")
            elif left.rect != right.rect:
                status = _label("Resized", "尺寸改變")
            else:
                red, green, blue = ImageChops.difference(_render(left), view).split()
                delta = ImageChops.lighter(red, ImageChops.lighter(green, blue))
                mask = delta.point(lambda x: 255 if x > threshold else 0)
                if mask.getbbox():
                    status = _label("Changed", "有差異")
                    view.paste((224, 0, 76), mask=mask)
                else:
                    status = _label("Unchanged", "相同")
            rows.append([i + 1, status])
            if only and status["en"] == "Unchanged":
                continue
            page = result.new_page(width=view.width + 24, height=view.height + 40)
            page.insert_text((12, 18), f"{i + 1}   {status['en']}", fontsize=11)
            image = io.BytesIO()
            view.save(image, "PNG")
            page.insert_image((12, 28, 12 + view.width, 28 + view.height), stream=image.getvalue())
        if len(result):
            output = out_path(folder, force_suffix(options.get("outputName") or "comparison.pdf", "pdf"))
            result.save(output, deflate=True)
    return _review(_label("Visual comparison", "視覺比對"),
                   [_label("Page", "頁碼"), _label("Result", "結果")], rows, output)


def handle(payload):
    inputs = payload.get("inputs")
    op = payload.get("op")
    options = payload.get("options", {})
    if op not in ("clean", "compare"):
        raise WorkerError("unknown review operation", "bad_op")
    count = 2 if op == "compare" else 1
    if not isinstance(inputs, list) or len(inputs) != count or not all(isinstance(i, dict) for i in inputs):
        raise WorkerError(f"choose {count} PDF file(s)", "bad_inputs")
    if not isinstance(options, dict) or not payload.get("outDir"):
        raise WorkerError("invalid request", "bad_options")
    with ExitStack() as stack:
        docs = [stack.enter_context(open_pdf(item.get("path"))) for item in inputs]
        if max(map(len, docs)) > 1000:
            raise WorkerError("review at most 1000 pages at once", "too_many_pages")
        if op == "compare":
            return _compare(*docs, options, payload["outDir"])
        return _clean(docs[0], options, payload["outDir"])


if __name__ == "__main__":
    run(handle)
