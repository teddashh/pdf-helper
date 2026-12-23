"""Build the six vector plates in the Studio sample, without external images or fonts."""

from math import pi, sin
from pathlib import Path

import pymupdf as pdf

INK, BLUE, TEAL, FOAM = "102837", "175061", "07877F", "8FDED2"
PAPER, SUN, AMBER, PINK = "FFF3D9", "FF633E", "FFC45E", "FFBA96"


def rgb(value):
    return tuple(channel / 255 for channel in bytes.fromhex(value))


def path(page, color, start, *segments, stroke=0):
    """Draw a line to each pair, or a cubic through two controls to its endpoint."""
    shape = page.new_shape()
    for segment in segments:
        if len(segment) == 2:
            shape.draw_line(start, segment)
        else:
            shape.draw_bezier(start, segment[:2], segment[2:4], segment[4:])
        start = segment[-2:]
    if stroke:
        shape.finish(color=rgb(color), width=stroke, closePath=False)
    else:
        shape.finish(color=None, fill=rgb(color))
    shape.commit()


def circle(page, color, x, y, radius):
    page.draw_circle((x, y), radius, color=None, fill=rgb(color))


def text(page, x, y, words, size, color, font="hebo"):
    page.insert_text((x, y), words, fontsize=size, fontname=font, color=rgb(color))


def plate(doc, background, ink, label):
    page = doc.new_page(width=480, height=600)
    page.draw_rect(page.rect, color=None, fill=rgb(background))
    text(page, 30, 34, label, 12, ink)
    text(page, 383, 34, f"PL.   {len(doc):02d}", 14, ink, "cour")
    path(page, ink, (30, 47), (450, 47), stroke=1)
    return page


def note(page, heading, lines, ink):
    path(page, ink, (30, 494), (450, 494), stroke=1)
    text(page, 30, 521, heading, 14, ink)
    text(page, 30, 547, lines, 17, ink, "helv")


def cover(doc):
    p = plate(doc, PAPER, INK, "A PACIFIC FIELD GUIDE")
    circle(p, SUN, 371, 226, 143)
    text(p, 24, 154, "WILD", 132, INK)
    text(p, 24, 252, "COAST", 123, INK)
    path(p, FOAM, (0, 342), (480, 342), (480, 600), (0, 600))
    for i in range(5):
        path(p, PAPER, (309 + i * 7, 350 + 9 * i), (458 - i * 11, 350 + 9 * i), stroke=3)
    path(p, TEAL, (0, 276), (112, 306), (150, 329), (171, 339), (187, 368),
         (224, 372), (251, 390), (0, 390))
    path(p, BLUE, (480, 285), (454, 316), (451, 352), (407, 395), (393, 441), (480, 456))
    path(p, PAPER, (285, 404), (43, 446, 356, 494, 480, 501), (480, 600), (0, 600),
         (0, 455), (76, 426, 146, 419, 285, 404))
    path(p, TEAL, (0, 442), (121, 417, 159, 420, 210, 412),
         (60, 445, 191, 481, 480, 517), (480, 600), (0, 600))
    path(p, INK, (0, 339), (66, 367), (110, 404), (117, 453), (140, 462),
         (178, 505), (221, 510), (265, 557), (287, 557), (345, 600), (0, 600))
    for i in range(3):
        path(p, FOAM, (279, 506 + 9 * i), (347, 520 + 12 * i, 422, 530 + 15 * i, 480, 533 + 19 * i), stroke=2)
    text(p, 30, 568, "ISLAND NOTES    /    VOL. 01", 12, PAPER)


def chart(doc):
    p = plate(doc, BLUE, PAPER, "01    /    THE ISLANDS")
    text(p, 26, 127, "Cape loop", 78, PAPER)
    for x in range(30, 470, 42):
        path(p, TEAL, (x, 157), (x, 450), stroke=0.65)
    for y in range(157, 452, 42):
        path(p, TEAL, (30, y), (450, y), stroke=0.65)
    coast = [(0, 11), (25, 6), (53, 24), (73, 17), (99, 34), (92, 65),
             (133, 73), (154, 93), (153, 116), (121, 106), (83, 143),
             (78, 192), (52, 231), (33, 229), (21, 180), (31, 146),
             (24, 112), (-18, 75), (-17, 49), (-33, 21)]
    for scale, color in [(1.19, TEAL), (1, FOAM), (0.85, PAPER), (0.56, AMBER)]:
        coords = [(200 + (x-54)*scale, 304 + (y-117)*scale) for x, y in coast]
        path(p, color, *coords)
    path(p, FOAM, (336, 193), (352, 204), (342, 235), (323, 228))
    path(p, PAPER, (334, 198), (348, 205), (340, 229), (327, 225))
    ports = [(98, 201), (233, 239), (237, 331), (191, 411), (141, 311)]
    path(p, INK, *ports, ports[0], stroke=9)
    path(p, SUN, *ports, ports[0], stroke=5)
    for x, y in ports:
        circle(p, INK, x, y, 10)
        circle(p, PAPER, x, y, 6)
        circle(p, SUN, x, y, 4)
    text(p, 44, 184, "START", 12, PAPER)
    text(p, 276, 419, "EAST BAY", 12, PAPER)
    text(p, 407, 181, "N", 12, PAPER)
    path(p, PAPER, (412, 190), (424, 223), (412, 215), (400, 223))
    note(p, "FIVE STOPS    /    ILLUSTRATED ROUTE",
         "Follow the coast from the north point. At East Bay,\nturn inland and cross the saddle back to the cape.", PAPER)


def swell(doc):
    p = plate(doc, FOAM, INK, "02    /    THE WATER")
    text(p, 25, 125, "Long swell", 78, INK)
    circle(p, AMBER, 353, 263, 100)
    path(p, PAPER, (365, 180), (365, 312), (310, 312))
    path(p, INK, (372, 214), (417, 312), (372, 312))
    path(p, SUN, (299, 320), (428, 320), (407, 342), (317, 342))
    path(p, TEAL, (0, 213), (103, 112, 236, 139, 275, 252),
         (219, 181, 149, 276, 228, 321), (311, 367, 418, 294, 480, 324), (480, 600), (0, 600))
    path(p, PAPER, (0, 212), (105, 106, 232, 133, 275, 252),
         (233, 195, 195, 210, 177, 242), (178, 198, 126, 217, 119, 223),
         (132, 193, 72, 210, 66, 232), (49, 214, 32, 233, 0, 255))
    for i in range(13):
        path(p, FOAM, (0, 320 + 11 * i), (130, 217 - i * 2, 149, 436 + i * 8, 329, 362 + i * 7),
             (383, 341 + i * 6, 413, 337 + i * 7, 480, 348 + i * 8), stroke=2)
    for x, y, r in [(258, 271, 6), (221, 255, 11), (203, 292, 4), (286, 219, 8), (274, 181, 4)]:
        circle(p, PAPER, x, y, r)
    path(p, INK, (0, 375), (165, 303, 159, 538, 480, 376), (480, 600), (0, 600))
    note(p, "LISTEN    /    THE BREAK",
         "Watch one swell lift the hull. When the crest reaches\nthe reef, a bright seam of foam traces the shallows.", PAPER)


def flight(doc):
    p = plate(doc, SUN, INK, "03    /    THE SKY")
    text(p, 24, 127, "Terns", 88, INK)
    circle(p, AMBER, 311, 304, 151)
    for offset in [0, 22, 45]:
        path(p, PINK, (0, 404 + offset), (134, 350 + offset, 367, 486 + offset, 480, 369 + offset), stroke=2)
    for x, y, k, body, shadow in [(346, 122, .32, INK, BLUE), (194, 284, 1, PAPER, FOAM),
                                   (86, 406, .42, INK, BLUE)]:
        def bird(fill, *points, x=x, y=y, k=k):
            path(p, fill, *((x + dx * k, y + dy * k) for dx, dy in points))
        bird(shadow, (-5, -7), (95, -95), (213, -118), (106, -70), (48, 16))
        bird(body, (-24, 10), (-100, -79), (-170, -113), (-116, -56), (-59, 25),
             (-99, 48), (-68, 43), (-93, 68), (-14, 36), (46, 25), (69, 9), (49, -7), (17, -4))
        bird(INK, (49, -7), (63, 4), (37, 5), (23, -4))
        bird(INK, (62, 4), (102, 9), (61, 13))
    note(p, "IDENTIFY    /    IN FLIGHT",
         "Look for long, pointed wings and a forked tail. A tern\ncan hold its place above a ripple before diving.", INK)


def flukes(doc):
    p = plate(doc, PAPER, INK, "04    /    THE DEEP")
    text(p, 26, 127, "Flukes", 86, INK)
    circle(p, FOAM, 241, 318, 155)
    circle(p, SUN, 273, 247, 59)
    path(p, INK, (253, 427), (223, 248, 108, 399, 35, 180),
         (110, 225, 168, 178, 236, 270), (292, 194, 349, 257, 450, 187),
         (383, 349, 265, 264, 288, 414))
    path(p, BLUE, (35, 180), (163, 340, 206, 208, 253, 427),
         (223, 248, 108, 399, 35, 180))
    for i in range(6):
        path(p, TEAL, (72 + 23 * i, 287 + 8 * i), (62 + 23 * i, 313 + 9 * i), stroke=2)
        path(p, TEAL, (340 + 16 * i, 307 - 9 * i), (347 + 16 * i, 333 - 9 * i), stroke=2)
    path(p, TEAL, (0, 376), (130, 327, 217, 452, 480, 352), (480, 600), (0, 600))
    path(p, BLUE, (0, 394), (165, 369, 219, 493, 480, 395), (480, 600), (0, 600))
    for i in range(3):
        path(p, FOAM, (0, 423 + 10 * i), (134, 385 + i * 14, 282, 513 + i * 10, 480, 420 + i * 9), stroke=1.4)
    note(p, "SKETCH    /    A TAIL PRINT",
         "Draw the notch in the tail before it sinks. Then look\nfor a smooth oval left behind on the water.", PAPER)


def beacon(doc):
    p = plate(doc, INK, PAPER, "05    /    AFTER DARK")
    text(p, 26, 126, "Last light", 84, PAPER)
    for n in range(48):
        x, y = (41 + n * 79) % 460 + 10, (72 + n * 13 + n * n * 7) % 191 + 149
        circle(p, PAPER, x, y, 1.9 if n % 8 == 0 else 1)
    circle(p, AMBER, 116, 237, 61)
    circle(p, INK, 136, 218, 57)
    path(p, AMBER, (329, 251), (480, 178), (480, 253))
    path(p, SUN, (0, 359), (480, 359), (480, 600), (0, 600))
    path(p, BLUE, (0, 380), (480, 380), (480, 600), (0, 600))
    for n in range(8):
        span = 38 + sin(n * pi / 3) * 21
        path(p, AMBER, (91 - span, 386 + n * 10), (91 + span, 386 + n * 10), stroke=2)
    path(p, PAPER, (313, 271), (347, 271), (365, 410), (295, 410))
    for n in range(3):
        y = 280 + n * 41
        path(p, SUN, (311-n*5, y), (349+n*5, y), (352+n*5, y+20), (308-n*5, y+20))
    path(p, SUN, (301, 236), (330, 211), (359, 236))
    path(p, PAPER, (313, 239), (347, 239), (347, 261), (313, 261))
    path(p, INK, (303, 265), (357, 265), stroke=7)
    path(p, INK, (0, 478), (151, 452), (186, 430), (246, 429), (281, 394),
         (373, 380), (392, 401), (448, 423), (480, 420), (480, 600), (0, 600))
    note(p, "RECORD    /    A LIGHT PATTERN",
         "On the return along the coast, count the flashes.\nMark the pause before the pattern starts again.", PAPER)


if __name__ == "__main__":
    destination = Path(__file__).resolve().parents[1] / "public/studio/sample.pdf"
    destination.parent.mkdir(parents=True, exist_ok=True)
    with pdf.open() as book:
        for draw in (cover, chart, swell, flight, flukes, beacon):
            draw(book)
        book.set_metadata({"title": "Wild Coast", "subject": "A Pacific field guide"})
        book.save(destination, garbage=4, clean=True, deflate=True, no_new_id=True)
