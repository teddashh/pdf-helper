# SPDX-License-Identifier: AGPL-3.0-only
# Adapted 2026-12-26 from Jason Tools jt-doc-tools v1.17.97:
# https://github.com/jasoncheng7115/jt-doc-tools/blob/cb41f55b310c8a5252dd6bd42972bcec9fcca599/app/core/pdf_flatten.py
# Changes: PyMuPDF imports, resource bounds and local I/O.
"""整頁壓平：每一頁畫成一張圖，重新組成新的 PDF。

新檔只有每頁一張圖，沒有原檔的物件（文字、圖片、註解、連結、書籤、中繼資料都不帶過去），
所以文字不能選取、搜尋；檔案也會比較大。
"""
from __future__ import annotations

import math
from pathlib import Path

import pymupdf as fitz
from _worker import WorkerError

DEFAULT_DPI = 200
MIN_DPI, MAX_DPI = 100, 300
#: 單頁最多幾個像素；超大圖紙會自動降低解析度
MAX_PIXELS = 40_000_000
JPEG_QUALITY = 90


def clamp_dpi(v) -> int:
    try:
        n = int(float(v))
    except (TypeError, ValueError, OverflowError):
        return DEFAULT_DPI
    return max(MIN_DPI, min(MAX_DPI, n))


def flatten(src: Path, dst: Path, dpi: int = DEFAULT_DPI, budget=100 * 1024 * 1024) -> int:
    """`src` 每一頁壓成一張圖存到 `dst`（可以是同一個檔）；回剩餘位元組預算。頁面大小與方向跟畫面看到的一樣。"""
    with fitz.open(str(src)) as doc:
        return render_copy(doc, dst, dpi, budget)


def render_copy(doc, dst: Path, dpi: int, budget=100 * 1024 * 1024) -> int:
    """Render from an already-open document, never copying its object tree."""
    zoom = clamp_dpi(dpi) / 72.0
    with fitz.open() as out:
        for page in doc:
            w, h = page.rect.width, page.rect.height
            if not 0 < min(w, h) or not max(w, h) <= 1_000_000:
                raise WorkerError("invalid page dimensions", "render_limit")
            z = min(zoom, (MAX_PIXELS / max(1.0, w * h)) ** 0.5)
            if max(w, h) * z > 32768:
                raise WorkerError("page too wide or tall to flatten", "render_limit")
            if math.ceil(w * z) * math.ceil(h * z) > MAX_PIXELS:
                z *= 0.99
            if math.ceil(w * z) * math.ceil(h * z) > MAX_PIXELS:
                raise WorkerError("page too large to flatten", "render_limit")
            pix = page.get_pixmap(matrix=fitz.Matrix(z, z), alpha=False, annots=True)
            data = pix.tobytes("jpeg", jpg_quality=JPEG_QUALITY)
            del pix
            budget -= len(data)
            if budget < 0:
                raise WorkerError("split this batch or reduce the flattening resolution", "render_limit")
            new = out.new_page(width=w, height=h)
            new.insert_image(new.rect, stream=data, keep_proportion=False)
        out.save(dst, garbage=4, deflate=True)
    return budget
