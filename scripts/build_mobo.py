"""Rebuild Mobo Li from the Arphic-licensed Make Me a Hanzi stroke medians.

Run with Python 3.13, fonttools 4.69.1 and pyclipper 1.4.0.
The font, including its modifications dated 2026-12-29, is distributed under
the 1999 Arphic Public License. Keep the unmodified ARPHICPL.TXT with the font.
"""

import itertools
import json
from hashlib import sha256
from pathlib import Path
from sys import argv

import pyclipper as clip
from fontTools.fontBuilder import FontBuilder
from fontTools.pens.ttGlyphPen import TTGlyphPen

SOURCE = "https://raw.githubusercontent.com/skishore/makemeahanzi/00a40192cc20ebf7d44fcd2978fba3a72cee798a/graphics.txt"
HASH = "a28c478b5178e98f67f510b2d52fde08a69dc664654ef43498253b9b764d46ee"


def outline(strokes):
    # Keep the median's bends, but settle rising horizontals near the baseline.
    strokes = [[(x, y - 0.078 * (x - 512)) for x, y in line] for line in strokes]
    x0, y0 = map(min, zip(*(p for stroke in strokes for p in stroke)))
    x1, y1 = map(max, zip(*(p for stroke in strokes for p in stroke)))
    scale = min(1.22, 840 / max(1, x1 - x0), 898 / max(1, y1 - y0))
    lines = [
        [
            (
                round(512 + (x - (x0 + x1) / 2) * scale),
                round(418 + (y - (y0 + y1) / 2) * 0.79 * scale),
            )
            for x, y in line
        ]
        for line in strokes
    ]
    weight = max(14, 32 - 1.15 * max(0, len(strokes) - 4))
    # Stretch before stroking to give horizontal and vertical marks different
    # weights. The main long horizontal gets the silkworm head and swallow tail.
    main = max(
        range(len(lines)),
        key=lambda i: (
            lines[i][-1][0]
            - lines[i][0][0]
            - 1.7 * abs(lines[i][-1][1] - lines[i][0][1])
        ),
    )
    paths = []
    for i, line in enumerate(lines):
        x, y = line[0]
        u, v = line[-1]
        if (
            i == main
            and u - x > 235
            and abs(v - y) < (u - x) * 0.22
            and max(q[1] for q in line) - min(q[1] for q in line) < (u - x) * 0.22
            and all(a[0] - b[0] < 40 for a, b in itertools.pairwise(line))
        ):
            length = u - x
            c = (v + y) * 0.5
            r = 1.5 * weight
            paths.append(
                [
                    (x - r, c),
                    (x - 0.6 * r, c + r),
                    (x + 0.4 * r, c + 1.1 * r),
                    (x + length * 0.2, c + 0.70 * r),
                    (x + length * 0.60, c + 0.58 * r),
                    (u - 1.7 * r, c + 0.62 * r),
                    (u + 0.65 * r, c + 1.47 * r),
                    (u, c - 0.51 * r),
                    (u - 1.2 * r, c - 1.22 * r),
                    (x + length * 0.58, c - 0.8 * r),
                    (x + length * 0.27, c - 0.53 * r),
                    (x + 0.2 * r, c - 0.83 * r),
                ]
            )
        else:
            offset = clip.PyclipperOffset(miter_limit=1.6)
            offset.AddPath(
                [(round(x * 1.42), y) for x, y in line],
                clip.JT_MITER,
                clip.ET_OPENSQUARE,
            )
            paths.extend(
                [(x / 1.42, y) for x, y in poly]
                for poly in offset.Execute(weight * 1.42)
            )
    union = clip.Pyclipper()
    for points in paths:
        path = [(round(x), round(y)) for x, y in points]
        if clip.Area(path):
            union.AddPath(
                path if clip.Orientation(path) else path[::-1], clip.PT_SUBJECT
            )
    return union.Execute(clip.CT_UNION, clip.PFT_NONZERO)


def glyph(paths):
    pen = TTGlyphPen(None)
    for path in paths:
        ring = clip.CleanPolygon(path, 2)
        if len(ring) < 3:
            continue
        pen.moveTo(tuple(ring[-1]))
        for point in reversed(ring[:-1]):
            pen.lineTo(tuple(point))
        pen.closePath()
    return pen.glyph()


def build():
    raw = Path("graphics.txt").read_bytes()
    if sha256(raw).hexdigest() != HASH:
        raise ValueError("Download " + SOURCE)
    data = {r["character"]: r["medians"] for r in map(json.loads, raw.splitlines())}
    # Compose the missing traditional surname 鄺 with 廣 at the left and
    # the right-hand 邑 component taken from the final two strokes of 鄧.
    data["鄺"] = [
        [(49 + round(0.64 * x), y) for x, y in line] for line in data["廣"]
    ] + [[(x + 28, y + 17) for x, y in line] for line in data["鄧"][-2:]]
    chars = sorted(c for c in data if 0x3400 <= ord(c) <= 0x9FFF)
    if len(argv) > 1:
        chars = sorted(set(argv[1]).intersection(chars))
    cmap = {ord(c): f"uni{ord(c):04X}" for c in chars}
    glyphs = {
        ".notdef": glyph(
            [
                [(123, 16), (123, 800), (900, 800), (900, 16)],
                [(165, 58), (858, 58), (858, 758), (165, 758)],
            ]
        ),
        "space": glyph([]),
    }
    for c in chars:
        g = glyph(outline(data[c]))
        assert g.numberOfContours, c
        glyphs[cmap[ord(c)]] = g
    fb = FontBuilder(1024, isTTF=True)
    fb.setupGlyphOrder(list(glyphs))
    fb.setupCharacterMap({32: "space", **cmap})
    fb.setupGlyf(glyphs)
    fb.setupHorizontalMetrics(
        {
            name: (512 if name == "space" else 1024, getattr(g, "xMin", 0))
            for name, g in glyphs.items()
        }
    )
    fb.setupHorizontalHeader(ascent=920, descent=-104, lineGap=0)
    fb.setupNameTable(
        {
            "familyName": "Mobo Li",
            "styleName": "Regular",
            "fullName": "Mobo Li Regular",
            "psName": "MoboLi-Regular",
            "uniqueFontIdentifier": "MoboLi-Regular-1.000",
            "version": "Version 1.000",
            "copyright": "Copyright 1999 Arphic Technology Co., Ltd. Stroke medians by Make Me a Hanzi contributors. Modified 2026-12-29 for PDF Helper: new clerical-style ink contours, weights, wave terminals, metrics and composed U+913A.",
            "licenseDescription": "Arphic Public License 1999. Retain ARPHICPL.TXT with copies of this font.",
            "licenseInfoURL": SOURCE.replace(
                "graphics.txt", "APL/english/ARPHICPL.TXT"
            ),
        }
    )
    fb.setupOS2(
        sTypoAscender=920,
        sTypoDescender=-104,
        usWinAscent=920,
        usWinDescent=104,
        fsType=0,
    )
    fb.setupPost()
    fb.setupMaxp()
    fb.font["head"].created = fb.font["head"].modified = 3881347200
    fb.font.recalcTimestamp = False
    fb.save("MoboLi-Regular.ttf")
    print("Han characters:", len(chars))


if __name__ == "__main__":
    build()
