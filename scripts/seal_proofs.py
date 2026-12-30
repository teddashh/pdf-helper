"""Generate on-device coverage hints and the fixed 春日平安 seal swatches."""

import base64
import json
import sys
from pathlib import Path

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "lib/doctools/py"))
from _marks import FACES, FONTS, _seal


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


def main():
    index = {}
    samples = ROOT / "docs/seals"
    for name, path in FONTS.items():
        face = pymupdf.Font(fontfile=str(path))
        index[name] = coverage(face, FACES[name].get("blank", ""))
        for shape in ("square", "round"):
            for style in ("white", "red"):
                mark = _seal("春日平安", face, {"shape": shape, "style": style})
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
    main()
