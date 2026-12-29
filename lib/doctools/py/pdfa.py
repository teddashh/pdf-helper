"""Create a PDF/A-2b candidate privately and publish only after veraPDF passes."""

import json
import os
import re
import resource
import shutil
import subprocess
import tempfile
from pathlib import Path

from _pdfutil import describe, open_pdf, out_path
from _worker import WorkerError, progress, run
from PIL import ImageCms

# pdfwrite needs an explicit RGB output intent. All PostScript and file names
# are fixed, independent of the upload, its display name and the job directory.
INTENT = """%!
[/_objdef {rgb} /type /stream /OBJ pdfmark
[{rgb} << /N 3 >> /PUT pdfmark
[{rgb} (rgb.icc) (r) file /PUT pdfmark
[/_objdef {intent} /type /dict /OBJ pdfmark
[{intent} << /Type /OutputIntent /S /GTS_PDFA1
  /OutputConditionIdentifier (sRGB) /DestOutputProfile {rgb} >> /PUT pdfmark
[{Catalog} << /OutputIntents [{intent}] >> /PUT pdfmark
"""
CONVERT = [
    "gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dPDFSTOPONERROR",
    "-sDEVICE=pdfwrite", "-dPDFA=2", "-dPDFACompatibilityPolicy=2",
    "-sColorConversionStrategy=RGB", "-dEmbedAllFonts=true", "-dAutoRotatePages=/None",
    "--permit-file-read=rgb.icc", "-sOutputFile=candidate.pdf", "intent.ps", "source.pdf",
]
VALIDATE = [
    "verapdf", "--flavour", "2b", "--format", "json",
    "--maxfailuresdisplayed", "1", "--disableerrormessages", "candidate.pdf",
]


def _limit_files(limit):
    # This worker serves one job. Bound the child processes' individual files,
    # including scratch files, without raising a tighter administrator limit.
    soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
    if soft == resource.RLIM_INFINITY or soft > limit:
        resource.setrlimit(resource.RLIMIT_FSIZE, (limit, hard))


def _execute(command, work, timeout, output=subprocess.DEVNULL):
    # Do not pass service credentials, Ghostscript flags or Java options from
    # the server environment to either parser.
    env = {
        "PATH": os.environ["PATH"], "HOME": str(work),
        "JAVA_OPTS": "-Xmx512m -XX:ActiveProcessorCount=2 -Djava.awt.headless=true",
    }
    try:
        return subprocess.run(
            command, check=False, cwd=work, env=env, timeout=timeout, stdin=subprocess.DEVNULL,
            stdout=output, stderr=subprocess.DEVNULL,
        ).returncode
    except subprocess.TimeoutExpired as exc:
        raise WorkerError(f"{command[0]} timed out / 處理逾時", "timeout") from exc
    except OSError as exc:
        raise WorkerError(f"Cannot run {command[0]} / 無法執行 {command[0]}", "missing_dependency") from exc


def _validate(work):
    # Neither metadata nor a zero exit status proves conformance. Require one
    # complete, consistent result for the exact file and requested profile.
    candidate = work / "candidate.pdf"
    _limit_files(2**20)
    with tempfile.TemporaryFile(dir=work) as output:
        status = _execute(VALIDATE, work, 90, output)
        output.seek(0)
        try:
            report = json.loads(output.read(2**20))["report"]
            job, = report["jobs"]
            result, = job["validationResult"]
            item = job["itemDetails"]
            details = result["details"]
            passed, failed = details["passedChecks"], details["failedChecks"]
            compliant = result["compliant"]
            summary = report["batchSummary"]["validationSummary"]
            if not (
                status in (0, 1) and compliant is (status == 0)
                and result["jobEndStatus"] == "normal" and result["profileName"] == "PDF/A-2b validation profile"
                and item["name"] == str(candidate) and item["size"] == candidate.stat().st_size
                and summary["successfulJobCount"] == summary["totalJobCount"] == 1
                and summary["compliantPdfaCount"] == int(compliant)
                and type(passed) is int and passed >= 0 and type(failed) is int and failed >= 0
                and passed + failed > 0 and compliant == (failed == 0)
            ):
                raise ValueError
        except (KeyError, ValueError, TypeError, RecursionError) as exc:
            raise WorkerError(
                "veraPDF could not verify PDF/A-2b. No file released. / veraPDF 無法完成 PDF/A-2b 驗證，未提供檔案。",
                "validation_error",
            ) from exc
    if not compliant:
        clauses = sorted({
            str(r["clause"]) for r in details.get("ruleSummaries", [])
            if isinstance(r, dict) and re.fullmatch(r"[0-9.]{1,30}", str(r.get("clause", "")))
        })
        refs = " · ISO 19005-2 § " + ", ".join(clauses[:5]) if clauses else ""
        raise WorkerError(
            f"veraPDF · PDF/A-2b failed ({failed} checks). No file released. / "
            f"PDF/A-2b 驗證未通過（{failed} 項），未提供檔案。{refs}", "non_compliant",
        )
    return passed


def handle(payload):
    inputs = payload.get("inputs", [])
    if payload.get("op") != "convert" or len(inputs) != 1 or inputs[0].get("kind") != "pdf":
        raise WorkerError("Choose one PDF / 請選擇一份 PDF", "bad_request")
    source = inputs[0]
    try:
        with open_pdf(source["path"]) as doc:
            if not doc.is_pdf:
                raise WorkerError("Choose a PDF / 請選擇 PDF", "bad_pdf")
            pages = doc.page_count
    except WorkerError as exc:
        if exc.code == "encrypted":
            raise WorkerError("Unlock the PDF first / 請先解除 PDF 密碼保護", "encrypted") from exc
        raise WorkerError("Choose a readable PDF / 請選擇可讀取的 PDF", "bad_pdf") from exc
    target = out_path(payload["outDir"], Path(source["name"]).stem + "-pdfa-2b.pdf")
    with tempfile.TemporaryDirectory(dir=payload["outDir"]) as folder:
        work = Path(folder).resolve()
        progress(10, "Ghostscript · PDF/A-2b")
        shutil.copyfile(source["path"], work / "source.pdf")
        profile = ImageCms.ImageCmsProfile(ImageCms.createProfile("sRGB"))
        (work / "rgb.icc").write_bytes(profile.tobytes())
        (work / "intent.ps").write_text(INTENT, encoding="ascii")
        candidate = work / "candidate.pdf"
        _limit_files(512 * 2**20)
        if _execute(CONVERT, work, 180) or not candidate.is_file():
            raise WorkerError(
                "Ghostscript could not convert this PDF to PDF/A-2b. / Ghostscript 無法將此檔轉成 PDF/A-2b。",
                "conversion_failed",
            )
        try:
            with open_pdf(str(candidate)) as doc:
                complete = doc.is_pdf and doc.page_count == pages
        except WorkerError:
            complete = False
        if not complete:
            raise WorkerError("Incomplete conversion / 轉檔結果不完整", "conversion_failed")
        progress(70, "veraPDF · PDF/A-2b")
        checks = _validate(work)
        candidate.replace(target)
    page_label = "page" if pages == 1 else "pages"
    return {
        "files": [describe(target)],
        "report": {
            "profile": "PDF/A-2b", "validator": "veraPDF", "compliant": True,
            "passedChecks": checks, "pages": pages,
            "sections": [{
                "type": "note",
                "title": {"en": "PDF/A-2b validation passed", "zh": "PDF/A-2b 驗證通過"},
                "text": {
                    "en": f"veraPDF passed all {checks} checks across {pages} {page_label}. Review the layout before filing.",
                    "zh": f"共 {pages} 頁，veraPDF 的 {checks} 項檢查全部通過。送件前請確認版面。",
                },
            }],
        },
    }


if __name__ == "__main__":
    run(handle)
