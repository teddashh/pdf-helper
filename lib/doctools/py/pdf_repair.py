"""Repair selected raster scans while leaving the rest of the PDF in place."""

import math
import re

import cv2 as cv
import numpy as np
import pymupdf as fitz
from _pdfutil import describe, force_suffix, parse_pages, render_page, unique_out_path
from _worker import WorkerError, progress, run
from pdf_scan import _load, _t

# Avoid multiplying the queue's worker count by OpenCV's pool size.
cv.setNumThreads(1)
MAX_SELECTED = 100
MAX_ENCODED = 100 * 1024 * 1024


def _small(image, edge):
    scale = min(1.0, edge / max(image.shape[:2]))
    if scale == 1:
        return image
    return cv.resize(image, None, fx=scale, fy=scale, interpolation=cv.INTER_AREA)


def _valid_quad(points, area):
    if not cv.isContourConvex(points) or cv.contourArea(points, oriented=True) < area * 0.1:
        return False
    sides = np.linalg.norm(np.roll(points, -1, axis=0) - points, axis=1)
    return min(sides) > max(sides) / 12


def _manual(text):
    pieces = re.split(r"[,，\s]+", str(text).strip())
    if len(pieces) == 8 and all(re.fullmatch(r"\d{1,3}(?:\.\d+)?", v) for v in pieces):
        quad = np.float32(pieces).reshape(4, 2)
        if quad.max() <= 100 and _valid_quad(quad, 10000) and np.argmin(quad.sum(axis=1)) == 0:
            return quad / 100
    raise WorkerError("use four paper corners in clockwise order from top left, x,y in 0–100%", "bad_options")


def _detect(gray):
    """Only warp a large, bright, convex sheet. Avoid guessing from small figures."""
    small = _small(gray, 900)
    height, width = small.shape
    blurred = cv.GaussianBlur(small, (5, 5), 0)
    _, white = cv.threshold(blurred, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU)
    contours, _ = cv.findContours(white, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE)
    if not contours:
        return None
    edge = max(contours, key=cv.contourArea)
    fraction = cv.contourArea(edge) / (width * height)
    if not 0.25 <= fraction <= 0.96:
        return None
    quad = cv.approxPolyDP(edge, cv.arcLength(edge, True) * 0.02, True)
    if len(quad) != 4:
        return None
    points = np.float32(quad.reshape(4, 2))
    if cv.contourArea(points, oriented=True) < 0:
        points = points[::-1]
    points = np.roll(points, -np.argmin(points.sum(axis=1)), axis=0)
    if not _valid_quad(points, width * height):
        return None
    return points / np.float32([width - 1, height - 1])


def _warp(image, relative):
    height, width = image.shape[:2]
    src = relative * np.float32([width - 1, height - 1])
    a, b, c, d = np.linalg.norm(np.roll(src, -1, axis=0) - src, axis=1)
    x, y = max(a, c), max(b, d)
    # Cap the new buffer as well. A diagonal can be longer than either side.
    scale = min(1, math.sqrt((width * height) / (x * y)))
    w, h = max(2, int(x * scale)), max(2, int(y * scale))
    dest = np.float32([[0, 0], [w-1, 0], [w-1, h-1], [0, h-1]])
    return cv.warpPerspective(image, cv.getPerspectiveTransform(src, dest), (w, h))


def _skew(image):
    """Find the rotation that concentrates text into distinct horizontal rows."""
    gray = cv.cvtColor(_small(image, 1000), cv.COLOR_RGB2GRAY)
    y, x = np.nonzero(cv.adaptiveThreshold(gray, 255, cv.ADAPTIVE_THRESH_MEAN_C, cv.THRESH_BINARY_INV, 31, 22))
    if len(x) < 150:
        return 0
    stride = max(1, len(x) // 30000)
    x, y = x[::stride], y[::stride]

    def contrast(angle):
        theta = math.radians(angle)
        lines = np.rint(y * math.cos(theta) - x * math.sin(theta)).astype(int)
        profile = np.bincount(lines - lines.min()).astype(float)
        return np.sum(profile * profile)

    best = max(range(-12, 13), key=contrast)
    if abs(best) == 12:
        return 0
    angle = max((best + n / 10 for n in range(-9, 10)), key=contrast)
    if abs(angle) < 0.2 or contrast(angle) <= contrast(0) * 1.08:
        return 0
    return angle


def _straighten(image, angle):
    h, w = image.shape[:2]
    matrix = cv.getRotationMatrix2D((w / 2, h / 2), angle, 1)
    # Fit all four rotated corners inside the existing rectangle.
    a, b = np.abs(matrix[0, :2])
    scale = min(w / (w * a + h * b), h / (h * a + w * b))
    transform = cv.getRotationMatrix2D((w / 2, h / 2), angle, scale)
    return cv.warpAffine(image, transform, (w, h), borderValue=(255, 255, 255))


def _whiten(image):
    # Estimate illumination from neighbouring paper. Use one gain for all
    # channels, keeping the relative colour of the ink and seals.
    gray = cv.cvtColor(_small(image, 640), cv.COLOR_RGB2GRAY)
    paper = cv.dilate(gray, np.ones((15, 15), dtype=np.uint8))
    paper = cv.GaussianBlur(paper, (25, 25), 0)
    paper = cv.resize(np.maximum(paper, 128), (image.shape[1], image.shape[0]))
    return cv.divide(image, cv.cvtColor(paper, cv.COLOR_GRAY2RGB), scale=255)


def _trim(image):
    gray = cv.cvtColor(image, cv.COLOR_RGB2GRAY)
    x, y, width, height = cv.boundingRect(cv.threshold(gray, 240, 255, cv.THRESH_BINARY_INV)[1])
    if not width or not height:
        return image
    pad = max(2, max(gray.shape) // 80)
    return image[max(0, y-pad):y+height+pad, max(0, x-pad):x+width+pad]


def _raster(page):
    width, height = page.rect.width, page.rect.height
    if min(width, height) < 10 or max(width, height) > min(width, height) * 16:
        raise WorkerError("unsupported scan dimensions", "render_limit")
    dpi = min(200, int(72 * math.sqrt(12_000_000 / (width * height))))
    if dpi < 1:
        raise WorkerError("scan is too large to render", "render_limit")
    pix = render_page(page, dpi=dpi, colorspace=fitz.csRGB, alpha=False)
    return np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width, 3)


def _jpeg(image):
    return cv.imencode(".jpg", cv.cvtColor(image, cv.COLOR_RGB2BGR), [cv.IMWRITE_JPEG_QUALITY, 95])[1].tobytes()


def _replace(doc, page, data):
    # Keep the page object and its destinations, but detach its former resources.
    # The old image may also be referenced by a page outside the selection.
    rect = page.rect
    page.set_rotation(0)
    page.set_mediabox(fitz.Rect(0, 0, rect.width, rect.height))
    content = doc.get_new_xref()
    doc.update_object(content, "<<>>")
    doc.update_stream(content, b"")
    page.set_contents(content)
    doc.xref_set_key(page.xref, "Resources", "<<>>")
    doc.reload_page(page).insert_image(rect, stream=data)


def _comparison(proof, index, before, after):
    sheet = proof.new_page(width=842, height=595)
    for x, title, image in ((15, "Before", before), (429, "After", after)):
        sheet.insert_text((x, 22), f"{title} / {index + 1}", fontsize=12)
        sheet.insert_image(fitz.Rect(x, 34, x + 398, 580), stream=_jpeg(_small(image, 900)))


def _repair(doc, proof, options):
    indices = parse_pages(options.get("pages"), len(doc))
    if not 1 <= len(indices) <= MAX_SELECTED:
        raise WorkerError(f"select 1 to {MAX_SELECTED} pages to repair", "bad_pages")
    mode = options.get("perspective", "off")
    if mode not in ("off", "auto", "manual"):
        raise WorkerError("unknown perspective mode", "bad_options")
    manual = _manual(options.get("corners")) if mode == "manual" else None
    rows = []
    encoded = 0
    for i, index in enumerate(indices):
        progress(90 * i // len(indices), f"{i+1}/{len(indices)}")
        page = doc[index]
        if (page.first_widget or page.first_annot or page.get_links() or page.get_text().strip()
                or not page.get_image_info()):
            rows.append([index + 1, _t("Preserved · native or interactive page", "保留原頁 · 原生內容或互動項目"), "—", "—"])
            continue
        original = _raster(page)
        quad = _detect(cv.cvtColor(original, cv.COLOR_RGB2GRAY)) if mode == "auto" else manual
        result = original
        outcome = _t("Repaired", "已修復")
        if quad is not None:
            result = _warp(result, quad)
            outcome = _t("Perspective corrected", "已校正透視")
        elif mode == "auto":
            outcome = _t("No sheet detected · verify corners", "未偵測紙張 · 請確認四角")
        angle = _skew(result) if options.get("deskew", True) else 0
        # Normalise the original paper before introducing white rotation
        # margins. Otherwise these margins leave diagonal bands of shadow.
        if options.get("whiten", True):
            result = _whiten(result)
        if angle:
            result = _straighten(result, angle)
        if options.get("trimEdges"):
            result = _trim(result)
        if result is original:
            rows.append([index + 1, outcome if mode == "auto" else _t("No change", "無變更"), "0°", "—"])
            continue
        data = _jpeg(result)
        encoded += len(data)
        if encoded > MAX_ENCODED:
            raise WorkerError("choose fewer pages (over 100 MiB of repaired images)", "too_large")
        if options.get("proof"):
            _comparison(proof, index, original, result)
        _replace(doc, page, data)
        rows.append([index + 1, outcome, f"{angle:.1f}°", f"{result.shape[1]} × {result.shape[0]}"])
    return rows


def handle(payload):
    items = payload.get("inputs")
    if payload.get("op") != "repair" or not isinstance(items, list) or len(items) != 1:
        raise WorkerError("choose one PDF or image to repair", "bad_input")
    options = payload.get("options") or {}
    folder = payload.get("outDir")
    if not isinstance(options, dict) or not folder:
        raise WorkerError("invalid repair options", "bad_options")
    with _load(items[0]) as doc, fitz.open() as proof:
        rows = _repair(doc, proof, options)
        path = unique_out_path(folder, force_suffix(options.get("outputName") or "repaired.pdf", "pdf"))
        doc.save(path, garbage=3, deflate=True)
        files = [describe(path)]
        if len(proof):
            path = unique_out_path(folder, "comparison.pdf")
            proof.save(path, deflate=True)
            files.append(describe(path))
    progress(100, "done")
    return {"files": files, "report": {"sections": [
        {"type": "table", "title": _t("Repair review", "掃描修復檢查"),
         "columns": [_t("Page", "頁碼"), _t("Result", "結果"), _t("Deskew", "拉正角度"), _t("Pixels", "輸出像素")],
         "rows": rows},
        {"type": "note", "title": _t("Review", "請核對"),
         "text": _t("Inspect the edges, small type and seals before sharing. Use the repaired PDF for OCR.",
                    "分享前請檢查頁緣、小字和印章。若要辨識文字，請以修復後的 PDF 進行 OCR。")},
    ]}}


if __name__ == "__main__":
    run(handle)
