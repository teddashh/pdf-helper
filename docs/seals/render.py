"""Rebuild the static samples with PYTHONPATH=lib/doctools/py python docs/seals/render.py.

Run manually with the app's Python environment. Pages copies only the WebPs.
"""

from pathlib import Path
from tempfile import TemporaryDirectory

from _marks import FONTS, generate
from PIL import Image


def render():
    destination = Path(__file__).parent
    with TemporaryDirectory(dir=destination) as folder:
        for font in FONTS:
            for shape in ("square", "round"):
                for style in ("white", "red"):
                    options = {"text": "春日平安", "font": font, "shape": shape, "style": style}
                    result = generate({"op": "seal-generate", "options": options}, folder)
                    with Image.open(result["files"][0]["path"]) as source:
                        paper = Image.new("RGB", source.size, "white")
                        paper.paste(source, mask=source.getchannel("A"))
                    sample = paper.resize((320, 320), Image.Resampling.LANCZOS)
                    sample.save(destination / f"{font}-{shape}-{style}.webp", quality=84, method=6)


if __name__ == "__main__":
    render()
