"""Run python docs/seals/render.py to rebuild coverage and the 春日平安 samples."""

import base64
import json
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "lib/doctools/py"))
from _marks import FACES, FONTS, generate


def coverage(font, blank):
    # Pack 256-codepoint blocks, omitting empty blocks (especially for CJK extensions).
    blocks = {}
    for cp in font.valid_codepoints():
        if chr(cp) in blank:
            continue
        bits = blocks.setdefault(cp >> 8, bytearray(32))
        bits[(cp & 255) >> 3] |= 1 << (cp & 7)
    return {
        block: base64.b64encode(bits).decode() for block, bits in sorted(blocks.items())
    }


def render():
    index = {}
    samples = ROOT / "docs/seals"
    with TemporaryDirectory() as folder:
        for name, path in FONTS.items():
            face = pymupdf.Font(fontfile=str(path))
            index[name] = coverage(face, FACES[name].get("blank", ""))
            for shape in ("square", "round"):
                for style in ("white", "red"):
                    options = {
                        "text": "春日平安",
                        "font": name,
                        "shape": shape,
                        "style": style,
                    }
                    result = generate(
                        {"op": "seal-generate", "options": options}, folder
                    )
                    with Image.open(result["files"][0]["path"]) as source:
                        mark = source.convert("RGBA")
                    mark.thumbnail((320, 320), Image.Resampling.LANCZOS)
                    paper = Image.new("RGB", mark.size, "white")
                    paper.paste(mark, mask=mark.getchannel("A"))
                    paper.save(
                        samples / f"{name}-{shape}-{style}.webp", quality=24, method=6
                    )
    (ROOT / "lib/doctools/fonts/coverage.json").write_text(
        json.dumps(index, separators=(",", ":")) + "\n"
    )


if __name__ == "__main__":
    render()
