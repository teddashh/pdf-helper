"""Run document transforms serially, publishing only completed outputs."""

import os
import tempfile
import zipfile

from _pdfutil import describe, open_pdf, out_path, unique_out_path
from _worker import WorkerError, progress, progress_range

MAX_BYTES = 60 * 1024 * 1024


def _t(en, zh):
    return {"en": en, "zh": zh}


REASONS = {
    "bad_pdf": _t("Unreadable PDF", "無法讀取 PDF"),
    "encrypted": _t("Password-protected PDF", "PDF 受密碼保護"),
    "empty_pdf": _t("PDF has no pages", "PDF 沒有頁面"),
    "missing_input": _t("File missing", "找不到檔案"),
    "bad_pages": _t("Invalid page selection for this PDF", "頁面範圍不適用於這份 PDF"),
    "bad_image": _t("Unreadable stamp image", "無法讀取印章圖檔"),
    "unplaceable": _t("Cannot locate personal data on the page", "無法在頁面上定位個資"),
    "bad_options": _t("Check the tool settings", "請檢查工具設定"),
    "too_large": _t("Outputs exceed 60 MiB. Split the batch.", "輸出合計超過 60 MiB，請分批處理。"),
}


def _reason(exc):
    # Native parser messages can contain server paths and document contents.
    return REASONS.get(getattr(exc, "code", None), _t(
        "Processing failed. Check the source file.", "處理失敗，請檢查原始檔案。"
    ))


def _preflight(items, shared):
    if len(items) > 12:
        raise WorkerError("At most 12 documents per batch. 每批最多 12 份文件。", "too_many_files")
    errors = {}
    size = sum(os.path.getsize(item["path"]) for item in shared)
    pages = 0
    for number, item in enumerate(items, 1):
        try:
            size += os.path.getsize(item["path"])
            if str(item.get("kind", "pdf")).lower() == "pdf":
                with open_pdf(item["path"], item.get("password")) as doc:
                    pages += doc.page_count
        except OSError:
            errors[number] = REASONS["missing_input"]
        except Exception as exc:  # noqa: BLE001 - isolate native parser failures by file
            errors[number] = _reason(exc)
        if size > MAX_BYTES:
            raise WorkerError("Batch exceeds 60 MiB. 每批檔案合計上限為 60 MiB。", "too_large")
        if pages > 500:
            raise WorkerError("Batch exceeds 500 PDF pages. 每批 PDF 合計上限為 500 頁。", "too_many_pages")
    return errors


def batch(payload, out_dir, items, transform, archive_name, *, shared=(), preview=False, finish=None):
    """Each invocation receives a private directory. A failed save or audit
    cannot leak a partial file into the archive, even with duplicate names.
    """
    errors = _preflight(items, shared)
    options = dict(payload.get("options") or {})
    options.pop("outputName", None)
    rows, outputs, files, results = [], [], [], {}
    total = 0
    os.makedirs(out_dir, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out_dir) as work:
        for number, item in enumerate(items, 1):
            name = item.get("name") or str(number)
            if number in errors:
                rows.append([number, name, _t("Failed", "失敗"), errors[number]])
                continue
            try:
                with tempfile.TemporaryDirectory(dir=work) as folder, progress_range(number, len(items)):
                    request = {**payload, "inputs": [item, *shared], "options": options,
                               "outDir": folder, "position": number}
                    progress(0, name)
                    result = transform(request, folder)
                    detail = _t("Preview only", "僅預覽")
                    if not preview:
                        output, = result["files"]
                        if total + output["bytes"] > MAX_BYTES:
                            raise WorkerError("output limit", "too_large")
                        target = unique_out_path(work, output["name"].replace("\\", "_"))
                        os.replace(output["path"], target)
                        detail = os.path.basename(target)
            except Exception as exc:  # noqa: BLE001 - isolate native parser failures by file
                rows.append([number, name, _t("Failed", "失敗"), _reason(exc)])
                continue
            if not preview:
                total += output["bytes"]
                outputs.append(target)
            results[number] = result
            rows.append([number, name, _t("Success", "成功"), detail])

        report = finish(results) if finish else {"sections": []}
        ok, failed = len(results), len(items) - len(results)
        report["batch"] = {"succeeded": ok, "failed": failed}
        report["sections"].insert(0, {
            "type": "table",
            "title": _t(f"{ok} succeeded, {failed} failed", f"成功 {ok} 份，失敗 {failed} 份"),
            "columns": ["#", _t("File", "原始檔案"), _t("Status", "狀態"), _t("Result or reason", "結果或原因")],
            "rows": rows,
        })
        if outputs:
            pending = os.path.join(work, "pending.zip")
            with zipfile.ZipFile(pending, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=1) as archive:
                for output in outputs:
                    archive.write(output, os.path.basename(output))
            path = out_path(out_dir, archive_name)
            os.replace(pending, path)
            files.append(describe(path))
    return {"files": files, "report": report}
