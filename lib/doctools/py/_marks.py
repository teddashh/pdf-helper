"""Offline artwork for the stamp worker. A date travels with the ink as pixels."""

import json
from datetime import datetime
from pathlib import Path

import pymupdf as fitz
from _pdfutil import describe, force_suffix, out_path
from _worker import WorkerError
from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageOps

ROOT = Path(__file__).resolve().parents[1] / "fonts"
FACES = {entry["value"]: entry for entry in json.loads((ROOT / "faces.json").read_text(encoding="utf-8"))}
FONTS = {key: ROOT / entry["file"] for key, entry in FACES.items()}
VERMILION = (188, 36, 23)
PEN = (28, 36, 51)


def date_label(options):
    mode = options.get("dateMark", "none")
    if mode == "none":
        return ""
    value = options.get("dateValue")
    try:
        moment = datetime.fromisoformat(value) if value else datetime.now()
        if value and value not in (moment.date().isoformat(), moment.isoformat(timespec="minutes")):
            raise ValueError
        if mode == "datetime" and value and "T" not in value:
            raise ValueError
    except (TypeError, ValueError):
        raise WorkerError("Invalid date mark / 請確認日期標記的日期與時間", "bad_options") from None
    if options.get("dateFormat") == "roc":
        if moment.year < 1912:
            raise WorkerError("ROC dates start in 1912 / 民國日期請從西元 1912 年起算", "bad_options")
        label = f"{moment.year - 1911}/{moment.month:02}/{moment.day:02}"
    else:
        label = moment.date().isoformat()
    return label + (moment.strftime(" %H:%M") if mode == "datetime" else "")


def with_date(image, label, options):
    if not label:
        return image
    # The font size is relative to the artwork, so scaling / rotating / slicing
    # a stamp cannot separate the label from it. Upsample tiny scans first.
    if image.width < 640 and image.height / image.width <= 8:
        image = image.resize((640, max(1, round(image.height * 640 / image.width))), Image.Resampling.LANCZOS)
    width, height = image.size
    size = round(width * max(3, min(10, float(options.get("dateSize", 6)))) / 100)
    font = ImageFont.truetype(str(FONTS["wenkai"]), max(size, 1))
    left, top, right, bottom = font.getbbox(label)
    pad = max(2, size // 5)
    result = Image.new("RGBA", (max(width, right - left + pad * 2), height + bottom - top + pad * 2))
    result.paste(image, ((result.width - width) // 2, 0))
    x = (result.width - right + left) // 2 - left
    ImageDraw.Draw(result).text((x, height + pad - top), label, font=font, fill=PEN)
    return result


def _letters(text, key):
    if not isinstance(key, str) or key not in FONTS:
        raise WorkerError("Unknown font / 請選擇字型", "bad_options")
    path = FONTS[key]
    face = fitz.Font(fontfile=str(path))
    # A few historical code points have cmap entries but no visible contours.
    blank = FACES[key].get("blank", "")
    missing = [c for c in dict.fromkeys(text) if c in blank or not face.has_glyph(ord(c), fallback=False)]
    if missing:
        names = "、".join(f"{c!s} (U+{ord(c):04X})" if c.isprintable() else f"U+{ord(c):04X}" for c in missing)
        raise WorkerError(f"Missing glyphs / 此字型缺字：{names}。請改選字型 / Choose another font.", "missing_glyph")
    return face


def _mask(text, font, size, stroke=0):
    # Use the same face for coverage and outlines. Some releases of FreeType
    # reject the hint program in ChenYuluoyan, even for large unhinted artwork.
    width = font.text_length(text, fontsize=size) + size * 2
    with fitz.open() as doc:
        page = doc.new_page(width=width, height=size * 2)
        writer = fitz.TextWriter(page.rect)
        writer.append((size, size * 1.35), text, font=font, fontsize=size)
        writer.write_text(page)
        pix = page.get_pixmap(colorspace=fitz.csGRAY)
        alpha = ImageOps.invert(Image.frombytes("L", (pix.width, pix.height), pix.samples))
        if stroke:
            from PIL import ImageFilter
            alpha = alpha.filter(ImageFilter.MaxFilter(stroke * 2 + 1))
    if not alpha.getbbox():
        raise WorkerError("No visible ink / 請輸入可見文字", "bad_options")
    return alpha.crop(alpha.getbbox())


def _boxes(count, across):
    # A three-character name gives the surname its own full column.
    if count == 1:
        return [(0, 0, 2, 2)]
    if count == 2:
        return [(0, 0, 1, 2), (1, 0, 1, 2)] if across else [(1, 0, 1, 2), (0, 0, 1, 2)]
    if count == 3:
        return [(0, 0, 2, 1), (0, 1, 1, 1), (1, 1, 1, 1)] if across else [
            (1, 0, 1, 2), (0, 0, 1, 1), (0, 1, 1, 1)]
    return [(i % 2, i // 2, 1, 1) if across else (1 - i // 2, i % 2, 1, 1) for i in range(4)]


def _ink(alpha, worn):
    # Low-frequency uneven pressure, paper grain and a small edge displacement.
    # A fixed seed keeps the same settings reproducible for repeat print runs.
    import numpy as np

    rng = np.random.default_rng(117)
    edge = 32
    mesh = []
    for y in range(0, alpha.height, edge):
        for x in range(0, alpha.width, edge):
            a, b = x + edge, y + edge
            points = np.array([x, y, x, b, a, b, a, y]) + rng.normal(0, 1.7 if worn else .85, 8)
            mesh.append(((x, y, a, b), tuple(points)))
    alpha = alpha.transform(alpha.size, Image.Transform.MESH, mesh, Image.Resampling.BILINEAR)
    pressure = Image.fromarray(rng.integers(215 if worn else 232, 256, (16, 16), dtype=np.uint8))
    grain = rng.integers(0, 256, alpha.size, dtype=np.uint8)
    grain = np.where(grain < (10 if worn else 3), 36, 255 - grain // 14).astype(np.uint8)
    flecks = rng.random((390, 390)) < (.025 if worn else .006)
    paper = Image.fromarray(np.where(flecks, 12, 255).astype(np.uint8))
    for layer in (pressure, paper, Image.fromarray(grain)):
        alpha = ImageChops.multiply(alpha, layer.resize(alpha.size, Image.Resampling.BICUBIC))
    return alpha


def _paint(alpha, colour):
    image = Image.new("RGBA", alpha.size, colour)
    image.putalpha(alpha)
    return image


def _seal(text, font, options):
    size = 1152
    circle = options.get("shape") == "round"
    white = options.get("style", "white") == "white"
    face = Image.new("L", (size, size))
    draw = ImageDraw.Draw(face)
    border = (26, 26, size - 27, size - 27)
    args = {"fill": 255 if white else 0, "outline": 255, "width": 38}
    if circle:
        draw.ellipse(border, **args)
    else:
        draw.rounded_rectangle(border, radius=28, **args)
    # Inscribe the square of glyph cells in a circle to keep the frame intact.
    inset = (201 if white else 223) if circle else (76 if white else 95)
    unit = (size - 2 * inset) // 2
    boxes = _boxes(len(text), options.get("order") == "rows")
    glyphs = Image.new("L", face.size)
    for char, (x, y, w, h) in zip(text, boxes, strict=True):
        mark = _mask(char, font, 480, stroke=3)
        # Preserve simple marks such as 一 instead of stretching a stroke into a solid block.
        width, height = w * unit - 30, h * unit - 30
        scale = min(width / mark.width, height / mark.height)
        mark = mark.resize((min(width, round(mark.width * scale * 1.45)),
                            min(height, round(mark.height * scale * 1.45))), Image.Resampling.LANCZOS)
        glyphs.paste(mark, (inset + x * unit + (w * unit - mark.width) // 2,
                            inset + y * unit + (h * unit - mark.height) // 2))
    alpha = ImageChops.subtract(face, glyphs) if white else ImageChops.lighter(face, glyphs)
    return _paint(_ink(alpha, options.get("texture") == "worn"), VERMILION)


def _drawn(inputs):
    if len(inputs) != 1 or inputs[0].get("kind") != "png":
        raise WorkerError("Draw a signature / 請先手寫簽名", "no_input")
    try:
        with Image.open(inputs[0]["path"], formats=["PNG"]) as image:
            if image.width > 4096 or image.height > 4096 or image.width * image.height > 4_194_304:
                raise WorkerError("Signature canvas too large / 簽名板過大", "bad_image")
            image = image.convert("RGBA")
    except (OSError, Image.DecompressionBombError) as exc:
        raise WorkerError("Invalid signature PNG / 簽名圖無法讀取", "bad_image") from exc
    box = image.getchannel("A").getbbox()
    if not box:
        raise WorkerError("Draw a signature / 請先手寫簽名", "no_ink")
    return ImageOps.expand(image.crop(box), 14, (0, 0, 0, 0))


def generate(payload, out_dir):
    op = payload["op"]
    options = payload.get("options") or {}
    if op == "sign-draw":
        image = _drawn(payload.get("inputs") or [])
    else:
        text = (options.get("text") or "").strip()
        seal = op == "seal-generate"
        limit = 4 if seal else 32
        if not 1 <= len(text) <= limit or (seal and any(c.isspace() for c in text)):
            raise WorkerError(f"Enter 1–{limit} characters / 請輸入 1 至 {limit} 個字", "bad_options")
        font = _letters(text, options.get("font", "wenkai"))
        if seal:
            image = _seal(text, font, options)
        else:
            mask = _mask(text, font, min(440, 4800 // len(text)))
            mask.thumbnail((2800, 520), Image.Resampling.LANCZOS)
            image = _paint(ImageOps.expand(mask, 22), PEN)
    name = options.get("outputName") or ("seal" if op == "seal-generate" else "signature")
    file = out_path(out_dir, force_suffix(name, "png"))
    label = date_label(options)
    with_date(image, label, options).save(file, format="PNG")
    result = {"files": [describe(file)]}
    if label:
        result["report"] = {"sections": [{"type": "note", "title": {"en": "Date mark", "zh": "日期標記"}, "text": {"en": label, "zh": label}}]}
    return result
