"""Test helper: build fixture PDFs and read back their page text/rotation."""

import io
import os
import re
import sys

import pymupdf as fitz

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "lib", "doctools", "py")
)

from _worker import run

# 中文編碼參數, as the 財政部 spec numbers them.
ITEM_ENCODINGS = {"0": "big5", "1": "utf-8", "2": "utf-8", "3": "utf-8"}


def einvoice_items(detail):
    """The item region of a 證明聯's two QR codes, as bytes for each code.

    Laid out the way the spec says rather than the way the parser reads it:
    the seller's own area, how many items the codes carry, how many the
    invoice has, the encoding flag, then 品名:數量:單價 repeated. `split` is a
    byte offset into the item stream, so a test can cut a Chinese name in half
    across the two codes the way a long receipt really does. Under Base64 each
    code carries its own chunk, encoded separately.
    """
    flag = detail.get("flag", "0")
    fields = []
    for name, quantity, price in detail["items"]:
        fields += [str(name), str(quantity), str(price)]
    text = ":".join(fields)
    if detail.get("extra"):
        text += ":" + detail["extra"]

    body = text.encode(ITEM_ENCODINGS[flag])
    at = detail.get("split", len(body))
    left, right = body[:at], body[at:]
    if flag == "2":
        import base64

        left, right = base64.b64encode(left), base64.b64encode(right)

    prefix = ":{}:{}:{}:{}:".format(
        detail.get("sellerUse", "*" * 10),
        detail.get("carried", len(detail["items"])),
        detail.get("onInvoice", len(detail["items"])),
        flag,
    )
    return prefix.encode() + left, right


def handle(payload):
    op = payload["op"]
    if op == "hidden_picture":
        with fitz.open() as doc:
            page = doc.new_page()
            page.insert_text((70, 72), "Visible")
            pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 100, 100), False)
            pix.clear_with(145)
            page.insert_image(fitz.Rect(600, 0, 700, 100), pixmap=pix)
            doc.save(payload["path"])
        return {}
    if op == "associated_attachment":
        # A PDF/A document may point at the same Filespec via /Names and /AF.
        kind = payload["kind"]
        with fitz.open() as doc:
            page = doc.new_page()
            stream = doc.embfile_add("Private.txt", b"private invoice bytes")
            spec = doc.get_new_xref()
            relationship = "/AFRelationship /Data" if kind == "catalog" else ""
            doc.update_object(spec, f"<</Type/Filespec/F(Private.txt)/EF<</F {stream} 0 R>>{relationship}>>")
            root = doc.pdf_catalog()
            entries = f"(Private.txt) {spec} 0 R"
            if kind == "shared":
                entries += f"(Same.txt) {spec} 0 R"
            if kind == "duplicate":
                duplicate = doc.get_new_xref()
                other = doc.embfile_add("other.txt", b"other bytes")
                doc.update_object(duplicate, f"<</Type/Filespec/F(other.txt)/EF<</F {other} 0 R>>>>")
                entries += f"(Private.txt) {duplicate} 0 R"
            doc.xref_set_key(root, "Names/EmbeddedFiles/Names", f"[{entries}]")
            if kind in {"catalog", "page"}:
                doc.xref_set_key(page.xref if kind == "page" else root, "AF", f"[{spec} 0 R]")
            if kind == "alias":
                doc.xref_set_key(page.xref, "Extra", f"{stream} 0 R")
            doc.save(payload["path"])
        return {}
    if op == "nav_sample":
        with fitz.open() as doc:
            for _ in range(3):
                doc.new_page()
            doc.set_toc([[1, "Chapter", 1], [2, "Details", 3]])
            doc[0].insert_link({"kind": fitz.LINK_GOTO, "from": fitz.Rect(12, 18, 60, 30),
                                "page": 2, "to": fitz.Point(0, 0)})
            for index, filename in enumerate(payload.get("attachments", [])):
                doc.embfile_add(f"key-{index}", f"body-{index}".encode(), filename=filename)
            doc.save(payload["path"])
        return {}
    if op == "nav_dump":
        with fitz.open(payload["path"]) as doc:
            return {"toc": doc.get_toc(), "links": [[p.number + 1, link["page"] + 1] for p in doc
                    for link in p.get_links() if link["kind"] == fitz.LINK_GOTO]}
    if op == "unique_names":
        from _pdfutil import unique_out_path

        paths = [unique_out_path(payload["outDir"], payload["name"]) for _ in range(payload.get("count", 2))]
        return {"names": [os.path.basename(path) for path in paths]}
    if op == "make_rich":
        # A document carrying everything the security tools look for.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 100), "Visible text", fontsize=20)
        page.insert_text((72, 200), "INVISIBLE WHITE", fontsize=12, color=(1, 1, 1))
        annot = page.add_text_annot((300, 300), "please review")
        annot.set_info(title="Reviewer A")
        annot.update()
        annot2 = page.add_highlight_annot(fitz.Rect(72, 90, 200, 110))
        annot2.set_info(title="Reviewer B")
        annot2.update()
        page.insert_link(
            {"kind": fitz.LINK_URI, "from": fitz.Rect(72, 320, 200, 340), "uri": "https://example.com/x"}
        )
        doc.new_page()
        doc.set_metadata(
            {"title": "Q3 Plan", "author": "Alex Doe", "subject": "internal", "keywords": "confidential"}
        )
        doc.set_toc([[1, "Chapter 1", 1]])
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_offpage_launch":
        # Two things a hidden-content audit must not trust the high-level page
        # API to classify: text wholly beyond the media box, and a raw Launch
        # action that current PyMuPDF reads back as LINK_GOTOR rather than
        # LINK_LAUNCH.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 100), "VISIBLE", fontsize=12)
        page.insert_text((700, 100), "OFFPAGE SECRET", fontsize=12)
        xref = doc.get_new_xref()
        doc.update_object(
            xref,
            "<< /Type /Annot /Subtype /Link /Rect [72 677 180 702] "
            "/Border [0 0 0] /A << /S /Launch /F (payload.exe) >> >>",
        )
        doc.xref_set_key(page.xref, "Annots", f"[{xref} 0 R]")
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_action_edges":
        # Launch may sit in an indirect /A or behind another action's /Next.
        # A literal mention in /Contents is not an action and must not count.
        doc = fitz.open()
        page = doc.new_page()
        indirect = doc.get_new_xref()
        doc.update_object(indirect, "<< /S /Launch /F (indirect.exe) >>")
        next_launch = doc.get_new_xref()
        doc.update_object(next_launch, "<< /S /Launch /F (next.exe) >>")
        safe_then_launch = doc.get_new_xref()
        doc.update_object(
            safe_then_launch,
            f"<< /S /GoToR /F (manual.pdf) /Next {next_launch} 0 R >>",
        )
        uri_launch = doc.get_new_xref()
        doc.update_object(uri_launch, "<< /S /Launch /F (uri-next.exe) >>")
        uri_then_launch = doc.get_new_xref()
        doc.update_object(
            uri_then_launch,
            f"<< /S /URI /URI (https://example.com/action) /Next {uri_launch} 0 R >>",
        )
        inline_launch = doc.get_new_xref()
        doc.update_object(
            inline_launch,
            "<< /S /GoToR /F (appendix.pdf) "
            "/Next [ << /S /Launch /F (inline.exe) >> ] >>",
        )
        string_reference = doc.get_new_xref()
        doc.update_object(
            string_reference,
            f"<< /S /GoToR /F (safe.pdf) /Next [({indirect} 0 R)] >>",
        )
        harmless = doc.get_new_xref()
        doc.update_object(harmless, "<< /S /GoToR /F (guide.pdf) >>")
        annotations = []
        for index, (action, contents) in enumerate(
            [
                (indirect, "indirect action"),
                (safe_then_launch, "next action"),
                (uri_then_launch, "URI with a next action"),
                (inline_launch, "inline next action"),
                (string_reference, "an xref written inside a string"),
                (harmless, "this text mentions /S /Launch but does not run it"),
            ]
        ):
            annot = doc.get_new_xref()
            top = 700 - index * 30
            doc.update_object(
                annot,
                f"<< /Type /Annot /Subtype /Link /Rect [72 {top} 220 {top + 20}] "
                f"/A {action} 0 R /Contents ({contents}) >>",
            )
            annotations.append(annot)
        doc.xref_set_key(page.xref, "Annots", "[" + " ".join(f"{xref} 0 R" for xref in annotations) + "]")
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "inspect":
        doc = fitz.open(payload["path"])
        # needs_pass stays set after a successful authenticate, so the only
        # reliable "can I read this" signal is authenticate's own return value.
        needs_pass = bool(doc.needs_pass)
        readable = not needs_pass
        if needs_pass and payload.get("password"):
            readable = bool(doc.authenticate(payload["password"]))
        info = {"needsPassword": needs_pass, "readable": readable}
        if readable:
            info.update(
                {
                    "metadata": {k: v for k, v in (doc.metadata or {}).items() if v},
                    "toc": len(doc.get_toc()),
                    "permissions": int(doc.permissions),
                    "annots": sum(1 for page in doc for _ in page.annots()),
                    "pages": doc.page_count,
                }
            )
        doc.close()
        return info
    if op == "make_content":
        # A document the content tools can chew on: bilingual text, a real
        # embedded image, two attachments and a comment on a marked phrase.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 100), "Hello world", fontsize=20)
        page.insert_text((72, 140), "MARKED PHRASE here", fontsize=14)
        big = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 64, 48), False)
        big.set_rect(big.irect, (10, 200, 30))
        page.insert_image(fitz.Rect(300, 80, 364, 128), pixmap=big)
        tiny = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, 8, 8), False)
        tiny.set_rect(tiny.irect, (200, 10, 10))
        page.insert_image(fitz.Rect(300, 200, 308, 208), pixmap=tiny)
        annot = page.add_highlight_annot(fitz.Rect(72, 130, 220, 150))
        annot.set_info(title="Reviewer A", content="please reword")
        annot.update()
        second = doc.new_page()
        second.insert_text((72, 100), "second page", fontsize=20)
        doc.embfile_add("notes.txt", b"attached notes", desc="reviewer notes")
        doc.embfile_add("data.csv", b"a,b\n1,2\n", desc="raw numbers")
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_empty_text":
        # Pages with no text layer at all, like a stack of scans.
        doc = fitz.open()
        doc.new_page()
        doc.new_page()
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_structured":
        # Headings at three sizes, body text, and a ruled table the detector
        # can find, so the Markdown converter has something to keep.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((72, 90), "Quarterly Report", fontsize=24)
        page.insert_text((72, 130), "Revenue", fontsize=17)
        page.insert_text((72, 160), "Body text runs at twelve point.", fontsize=12)
        page.insert_text((72, 180), "A second body line, also twelve point.", fontsize=12)
        left, top, width, height = 72, 220, 150, 22
        headers = ["Region", "Sales"]
        data = [["North", "120"], ["South", "95"]]
        for row, cells in enumerate([headers] + data):
            for col, value in enumerate(cells):
                box = fitz.Rect(
                    left + col * width, top + row * height,
                    left + (col + 1) * width, top + (row + 1) * height,
                )
                page.draw_rect(box, color=(0, 0, 0), width=0.7)
                page.insert_text((box.x0 + 5, box.y1 - 7), value, fontsize=11)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_image":
        # A flat colour image of a given size, written straight to disk.
        pix = fitz.Pixmap(fitz.csRGB, fitz.IRect(0, 0, payload["width"], payload["height"]), False)
        pix.set_rect(pix.irect, tuple(payload.get("color", (10, 120, 200))))
        pix.save(payload["path"])
        return {"path": payload["path"]}
    if op == "make_chop":
        # A red disc on white paper, the way a scanned company chop arrives.
        from PIL import Image, ImageDraw

        width = payload.get("width", 200)
        height = payload.get("height", 200)
        image = Image.new("RGB", (width, height), (255, 255, 255))
        draw = ImageDraw.Draw(image)
        draw.ellipse([4, 4, width - 5, height - 5], outline=(210, 20, 20), width=8)
        draw.rectangle(
            [width * 0.3, height * 0.4, width * 0.7, height * 0.6], fill=(210, 20, 20)
        )
        image.save(payload["path"])
        return {"path": payload["path"], "width": width, "height": height}
    if op == "make_scan":
        # What a scanner produces: a small card adrift on a full page of white.
        doc = fitz.open()
        page = doc.new_page()
        box = fitz.Rect(
            payload.get("x", 120), payload.get("y", 200),
            payload.get("x", 120) + payload.get("w", 250),
            payload.get("y", 200) + payload.get("h", 160),
        )
        page.draw_rect(box, color=(0, 0, 0), width=1.5, fill=payload.get("fill"))
        page.insert_text((box.x0 + 12, box.y0 + 30), payload.get("label", "CARD"), fontsize=18)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"], "box": [box.x0, box.y0, box.x1, box.y1]}
    if op == "write_text":
        # Write text in a named encoding, so a legacy Big5 export can be built
        # with a real codec rather than a hand-made byte table.
        with open(payload["path"], "wb") as handle:
            handle.write(payload["text"].encode(payload.get("encoding", "utf-8")))
        return {"path": payload["path"]}
    if op == "make_blank":
        doc = fitz.open()
        for _ in range(payload.get("pages", 1)):
            kwargs = {}
            if payload.get("width"):
                kwargs = {"width": payload["width"], "height": payload["height"]}
            page = doc.new_page(**kwargs)
            page.set_rotation(int(payload.get("rotation", 0)) % 360)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_markers":
        # An asymmetric page whose two coloured corners make clipping and
        # orientation mistakes obvious after a page has been placed elsewhere.
        doc = fitz.open()
        page = doc.new_page(
            width=payload.get("width", 595),
            height=payload.get("height", 842),
        )
        page.draw_rect(fitz.Rect(20, 20, 260, 160), color=None, fill=(1, 0, 0))
        page.draw_rect(fitz.Rect(300, 600, 570, 820), color=None, fill=(0, 0, 1))
        page.set_rotation(int(payload.get("rotation", 0)) % 360)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_heavy":
        # A page carrying a large noisy image, so compression has something
        # real to bite on -- flat colour would deflate to nothing by itself.
        import random

        from PIL import Image

        random.seed(7)
        size = payload.get("size", 900)
        photo = Image.new("RGB", (size, size))
        photo.putdata(
            [
                (random.randrange(256), random.randrange(256), random.randrange(256))
                for _ in range(size * size)
            ]
        )
        raw = io.BytesIO()
        photo.save(raw, format="PNG")
        doc = fitz.open()
        page = doc.new_page()
        page.insert_image(page.rect, stream=raw.getvalue())
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_block":
        # A page filled with a dark block, so anything pasted over it shows
        # whether it let the page through or painted it out.
        doc = fitz.open()
        page = doc.new_page()
        page.draw_rect(page.rect, color=None, fill=(0, 0, 0))
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_lines":
        # Pages of chosen text, so a tool that rewrites words in place can be
        # given exactly the wording a test is about.
        doc = fitz.open()
        for lines in payload["pages"]:
            size = {}
            if payload.get("width"):
                size = {"width": payload["width"], "height": payload["height"]}
            page = doc.new_page(**size)
            y = payload.get("y", 90)
            for line in lines:
                page.insert_text(
                    (payload.get("x", 60), y),
                    line,
                    fontsize=payload.get("size", 13),
                    fontname=payload.get("font", "helv"),
                )
                y += 26
            page.set_rotation(int(payload.get("rotation", 0)) % 360)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_notes_deck":
        # A deck with speaker notes on some slides and none on others, so the
        # count is of slides that really carry notes.
        from pptx import Presentation

        deck = Presentation()
        for note in payload["notes"]:
            slide = deck.slides.add_slide(deck.slide_layouts[5])
            slide.shapes.title.text = "Slide"
            if note:
                slide.notes_slide.notes_text_frame.text = note
        deck.save(payload["path"])
        return {"path": payload["path"]}
    if op == "make_photo":
        # A photograph as a camera leaves one: EXIF, and optionally the place
        # it was taken.
        from PIL import Image

        picture = Image.new("RGB", (payload.get("width", 64), payload.get("height", 48)), (10, 120, 200))
        exif = Image.Exif()
        exif[0x010F] = payload.get("make", "Example")
        if payload.get("gps"):
            exif[0x8825] = {1: "N", 2: (25.0, 2.0, 0.0), 3: "E", 4: (121.0, 33.0, 0.0)}
        picture.save(payload["path"], exif=exif)
        return {"path": payload["path"]}
    if op == "taint_office":
        # Put back into an Office file what a careless author leaves behind:
        # tracked changes, a comment part, a hidden sheet. Written into the zip
        # directly, because python-docx and openpyxl will not author them.
        import shutil
        import zipfile

        shutil.copy(payload["source"], payload["path"])
        parts = {}
        with zipfile.ZipFile(payload["path"]) as archive:
            for name in archive.namelist():
                parts[name] = archive.read(name)
        if payload.get("tracked"):
            body = parts["word/document.xml"].decode()
            body = body.replace(
                "<w:body>",
                '<w:body><w:p><w:ins w:id="1" w:author="Reviewer"><w:r><w:t>added</w:t>'
                "</w:r></w:ins></w:p>",
                1,
            )
            parts["word/document.xml"] = body.encode()
        if payload.get("comments"):
            parts["word/comments.xml"] = (
                b'<?xml version="1.0"?><w:comments xmlns:w="http://schemas.'
                b'openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1">'
                b"<w:p><w:r><w:t>fix this before sending</w:t></w:r></w:p>"
                b"</w:comment></w:comments>"
            )
        with zipfile.ZipFile(payload["path"], "w", zipfile.ZIP_DEFLATED) as archive:
            for name, blob in parts.items():
                archive.writestr(name, blob)
        return {"path": payload["path"]}
    if op == "make_paper":
        # Pages on named paper, so a bundle can mix A4 and Letter on purpose.
        sizes = {"a4": (595, 842), "a3": (842, 1191), "letter": (612, 792), "legal": (612, 1008)}
        doc = fitz.open()
        for name in payload["pages"]:
            turn = name.endswith("-landscape")
            width, height = sizes[name.replace("-landscape", "")]
            page = doc.new_page(width=height if turn else width, height=width if turn else height)
            page.insert_text((60, 80), payload.get("text", "page"), fontsize=12, fontname="helv")
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_font_pdf":
        # A page set in a font that really is embedded, beside one that is not,
        # so "not embedded" is asserted against a file where both are true.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((60, 80), "base fourteen", fontsize=12, fontname="helv")
        if payload.get("embed"):
            page.insert_text(
                (60, 120), "embedded", fontsize=12, fontname="F0", fontfile=payload["embed"]
            )
        if payload.get("loose"):
            page.insert_text((60, 160), "外部字型", fontsize=12, fontname="china-t")
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_transit":
        # A rail travel proof laid out the way an operator prints one: a run of
        # 標籤：值 lines, or -- when a row is given as a pair -- a label with its
        # value across the page from it, so the reader is tested against real
        # two-column geometry rather than against a pre-flattened string.
        doc = fitz.open()
        for rows in payload["pages"]:
            page = doc.new_page()
            y = 70
            for row in rows:
                if isinstance(row, list):
                    page.insert_text((60, y), str(row[0]), fontsize=11, fontname="china-t")
                    page.insert_text((260, y), str(row[1]), fontsize=11, fontname="china-t")
                else:
                    page.insert_text((60, y), str(row), fontsize=11, fontname="china-t")
                y += 22
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "to_legacy":
        # Turn a modern office file into the old binary format, so a test has a
        # real DOC or XLS rather than a file with the extension changed.
        import _office

        return {"path": _office.convert(payload["path"], payload["to"], payload["outDir"])}
    if op == "lo_modules":
        # Which LibreOffice modules this machine has, so tests that need one can
        # say so rather than failing on a box where it was never installed.
        import _office

        return {"modules": sorted(_office.installed())}
    if op == "make_deck":
        from pptx import Presentation

        deck = Presentation()
        for title in payload["titles"]:
            slide = deck.slides.add_slide(deck.slide_layouts[5])
            slide.shapes.title.text = title
        deck.save(payload["path"])
        return {"path": payload["path"], "slides": len(payload["titles"])}
    if op == "make_einvoice":
        # A 證明聯 as scanned: the two QR codes on a sheet, one row per receipt
        # so several can share a page the way a photocopied claim sheet does.
        import cv2
        import einvoice as reader
        import numpy as np

        receipts = payload.get("receipts") or [
            {
                "invoice": payload["invoice"],
                "detail": payload.get("detail"),
                "leftOnly": payload.get("leftOnly"),
            }
        ]
        rows = []
        headers = []
        for receipt in receipts:
            spec = receipt["invoice"]
            header = (
                f"{spec['number']:<10}"
                f"{spec['date']:0>7}"
                f"{spec.get('random', '1234'):0>4}"
                f"{spec['sales']:08X}"
                f"{spec['total']:08X}"
                f"{spec.get('buyer', '00000000'):0>8}"
                f"{spec['seller']:0>8}"
                f"{'A' * 24}"
            )
            # The parser reads the header by field width; if the fixture and it
            # ever disagreed about the total, every test would still pass.
            assert len(header) == reader.HEADER_LENGTH, len(header)
            headers.append(header)
            detail = receipt.get("detail")
            if detail:
                left_tail, right_tail = einvoice_items(detail)
            else:
                left_tail, right_tail = spec.get("tail", "").encode(), b"x:1:1"
            codes = [header.encode() + left_tail]
            if not receipt.get("leftOnly"):
                codes.append(b"**" + right_tail)
            rows.append(codes)

        encoder = cv2.QRCodeEncoder.create()
        tile, gap = 320, 80
        sheet = np.full((len(rows) * (tile + gap) + gap, 760), 255, np.uint8)
        for row, codes in enumerate(rows):
            top = gap + row * (tile + gap)
            for i, text in enumerate(codes):
                square = cv2.resize(
                    encoder.encode(text), (tile, tile), interpolation=cv2.INTER_NEAREST
                )
                sheet[top : top + tile, 20 + i * 400 : 20 + tile + i * 400] = square
        turn = payload.get("rotate")
        if turn:
            sheet = cv2.rotate(
                sheet,
                {90: cv2.ROTATE_90_CLOCKWISE, 180: cv2.ROTATE_180, 270: cv2.ROTATE_90_COUNTERCLOCKWISE}[turn],
            )
        cv2.imwrite(payload["path"], sheet)
        return {
            "path": payload["path"],
            "header": headers[0],
            "headerLength": len(headers[0]),
            "height": int(sheet.shape[0]),
            "width": int(sheet.shape[1]),
        }
    if op == "sheet_to_pdf":
        # The same sheet as a PDF page, for the PDF reading path.
        doc = fitz.open()
        rect = fitz.Rect(0, 0, 760, 460)
        page = doc.new_page(width=rect.width, height=rect.height)
        page.insert_image(rect, filename=payload["image"])
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_radio_group":
        with fitz.open() as doc:
            page = doc.new_page()
            def add(obj):
                x = doc.get_new_xref()
                doc.update_object(x, obj)
                return x
            parent = add("<</FT/Btn/T(Region)/Ff 32768/V/Off>>")
            off = add("<</Type/XObject/Subtype/Form/BBox[0 0 16 16]>>")
            doc.update_stream(off, b"q Q")
            on = add("<</Type/XObject/Subtype/Form/BBox[0 0 16 16]>>")
            doc.update_stream(on, b"0 0 16 16 re f")
            kids = []
            for name, x in [("North", 20), ("South", 60)]:
                child = add(f"<</Type/Annot/Subtype/Widget/Rect[{x} 30 {x+16} 46]/Parent {parent} 0 R"
                            f"/AS/Off/AP<</N<</{name} {on} 0 R/Off {off} 0 R>>>>>>")
                kids.append(f"{child} 0 R")
            refs = "[" + " ".join(kids) + "]"
            doc.xref_set_key(parent, "Kids", refs)
            doc.xref_set_key(page.xref, "Annots", refs)
            doc.xref_set_key(doc.pdf_catalog(), "AcroForm", f"<</Fields[{parent} 0 R]>>")
            doc.save(payload["path"])
        return {}
    if op == "radio_state":
        with fitz.open(payload["path"]) as doc:
            states = [doc.xref_get_key(w.xref, "AS")[1][1:] for page in doc for w in page.widgets()]
            return {"selected": [s for s in states if s != "Off"]}
    if op == "make_form":
        # An AcroForm with one of each kind of field worth filling in.
        doc = fitz.open()
        page = doc.new_page()
        specs = [
            ("name", fitz.PDF_WIDGET_TYPE_TEXT, "", None),
            ("company", fitz.PDF_WIDGET_TYPE_TEXT, "", None),
            ("agreed", fitz.PDF_WIDGET_TYPE_CHECKBOX, False, None),
            ("dept", fitz.PDF_WIDGET_TYPE_COMBOBOX, "", ["Sales", "Finance", "會計部"]),
        ]
        top = 80
        for name, kind, value, choices in specs:
            widget = fitz.Widget()
            widget.field_name = name
            widget.field_type = kind
            widget.rect = fitz.Rect(150, top, 400, top + 24)
            if choices:
                widget.choice_values = choices
            widget.field_value = value
            page.insert_text((60, top + 16), name, fontsize=11)
            page.add_widget(widget)
            top += 50
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "form_fields":
        # Every field read straight back out of the file.
        doc = fitz.open(payload["path"])
        fields = []
        for page in doc:
            for widget in page.widgets():
                fields.append({
                    "name": widget.field_name,
                    "type": widget.field_type,
                    "value": widget.field_value,
                })
        out = {"fields": fields, "isForm": bool(doc.is_form_pdf), "text": doc[0].get_text()}
        doc.close()
        return out
    if op == "make_office":
        # A small document in whichever office format is asked for, holding
        # the lines given, so a comparison can be run across formats.
        kind = payload["kind"]
        lines = payload["lines"]
        if kind == "docx":
            import docx

            document = docx.Document()
            for line in lines:
                document.add_paragraph(line)
            document.core_properties.author = payload.get("author") or ""
            document.save(payload["path"])
        elif kind == "pptx":
            from pptx import Presentation

            deck = Presentation()
            for line in lines:
                slide = deck.slides.add_slide(deck.slide_layouts[5])
                slide.shapes.title.text = line
            deck.save(payload["path"])
        elif kind == "xlsx":
            import openpyxl

            book = openpyxl.Workbook()
            sheet = book.active
            for i, line in enumerate(lines, start=1):
                sheet.cell(row=i, column=1, value=line)
            if payload.get("hidden"):
                book.create_sheet(payload["hidden"]).sheet_state = "hidden"
            book.save(payload["path"])
        elif kind in ("odt", "odp", "ods"):
            # An ODF file is a zip with the text in content.xml; writing one
            # directly keeps the fixture independent of LibreOffice.
            import zipfile

            ns = "urn:oasis:names:tc:opendocument:xmlns:text:1.0"
            body = "".join(
                f'<text:p>{line.replace("&", "&amp;").replace("<", "&lt;")}</text:p>'
                for line in lines
            )
            content = (
                f'<?xml version="1.0" encoding="UTF-8"?>'
                f'<office:document-content '
                f'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
                f'xmlns:text="{ns}"><office:body>{body}</office:body>'
                f"</office:document-content>"
            )
            with zipfile.ZipFile(payload["path"], "w") as archive:
                archive.writestr("content.xml", content)
        else:
            raise ValueError(kind)
        return {"path": payload["path"]}
    if op == "docx":
        # A Word file read back: every paragraph with the style it was given
        # and the marks on its runs, plus the tables and any real hyperlinks.
        import docx

        document = docx.Document(payload["path"])
        paragraphs = []
        for paragraph in document.paragraphs:
            paragraphs.append({
                "style": paragraph.style.name,
                "text": paragraph.text,
                "runs": [
                    {
                        "text": piece.text,
                        "bold": bool(piece.bold),
                        "italic": bool(piece.italic),
                        "strike": bool(piece.font.strike),
                        "font": piece.font.name,
                    }
                    for piece in paragraph.runs
                ],
            })
        links = [
            rel.target_ref
            for rel in document.part.rels.values()
            if rel.reltype.endswith("/hyperlink")
        ]
        return {
            "paragraphs": paragraphs,
            "tables": [
                {
                    "style": table.style.name,
                    "rows": [[cell.text for cell in row.cells] for row in table.rows],
                }
                for table in document.tables
            ],
            "links": links,
            "eastAsia": document.styles["Normal"].element.rPr.rFonts.get(
                "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}eastAsia"
            ),
        }
    if op == "make_report":
        # A report-shaped PDF: a title, a subheading, a paragraph that wraps,
        # and a ruled table, so structure can be read back out of typography.
        doc = fitz.open()
        page = doc.new_page()
        page.insert_text((60, 80), payload.get("title", "Quarterly Report"), fontsize=24)
        page.insert_text((60, 130), payload.get("subhead", "Revenue"), fontsize=17)
        for i, line in enumerate(payload.get("body", ["first line", "second line"])):
            page.insert_text((60, 160 + i * 18), line, fontsize=12, fontname=payload.get("font", "helv"))
        rows = payload.get("table", [["Region", "Sales"], ["North", "120"], ["South", "95"]])
        top = 220
        for r, row in enumerate(rows):
            for c, cell in enumerate(row):
                page.insert_text((66 + c * 140, top + r * 24 + 16), str(cell), fontsize=12)
        for i in range(len(rows) + 1):
            page.draw_line(fitz.Point(60, top + i * 24), fitz.Point(340, top + i * 24))
        for x in (60, 200, 340):
            page.draw_line(fitz.Point(x, top), fitz.Point(x, top + len(rows) * 24))
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_sized":
        # Pages of chosen sizes, each saying which page it is, so a converter
        # can be checked for both shape handling and page order.
        doc = fitz.open()
        for i, (width, height) in enumerate(payload["pages"]):
            page = doc.new_page(width=width, height=height)
            page.insert_text((40, 60), f"this is page {i + 1}", fontsize=14)
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "deck":
        # A PowerPoint file read back: slide size, and for each slide where its
        # picture sits and what is in its notes. Points, not EMU.
        from pptx import Presentation

        deck = Presentation(payload["path"])
        emu = 12700
        slides = []
        for slide in deck.slides:
            picture = next((s for s in slide.shapes if s.shape_type == 13), None)
            slides.append({
                "picture": picture
                and [round(v / emu, 1) for v in (picture.left, picture.top, picture.width, picture.height)],
                "notes": slide.notes_slide.notes_text_frame.text.strip()
                if slide.has_notes_slide
                else "",
            })
        return {
            "width": round(deck.slide_width / emu, 2),
            "height": round(deck.slide_height / emu, 2),
            "slides": slides,
        }
    if op == "spans":
        # Each run of text with the size it is set in and the baseline it sits
        # on, so replaced words can be checked against the ones around them.
        doc = fitz.open(payload["path"])
        pages = []
        for page in doc:
            runs = []
            for block in page.get_text("dict").get("blocks", []):
                for line in block.get("lines", []):
                    for span in line.get("spans", []):
                        if (span.get("text") or "").strip():
                            visual_box = fitz.Rect(span["bbox"]) * page.rotation_matrix
                            runs.append({
                                "text": span["text"],
                                "size": round(span["size"], 2),
                                "x": round(span["origin"][0], 1),
                                "baseline": round(span["origin"][1], 1),
                                "bbox": [round(value, 1) for value in span["bbox"]],
                                "visualBBox": [round(value, 1) for value in visual_box],
                            })
            pages.append(runs)
        doc.close()
        return {"pages": pages}
    if op == "text_boxes":
        # Where each run of text sits, so scaling and placement can be checked.
        doc = fitz.open(payload["path"])
        pages = [
            [
                [round(v, 1) for v in block[:4]]
                for block in page.get_text("blocks")
                if block[4].strip()
            ]
            for page in doc
        ]
        doc.close()
        return {"pages": pages}
    if op == "page_images":
        # Where each placed image landed, so placement can be asserted directly
        # rather than inferred from a rendering.
        doc = fitz.open(payload["path"])
        pages = [
            [[round(v, 1) for v in info["bbox"]] for info in page.get_image_info()]
            for page in doc
        ]
        doc.close()
        return {"pages": pages, "count": len(pages)}
    if op == "render_bbox":
        # Bounding box of rendered red, blue or dark pixels. Normalised visual
        # coordinates let one assertion work for portrait and rotated pages.
        doc = fitz.open(payload["path"])
        page = doc[payload.get("page", 0)]
        pix = page.get_pixmap(dpi=payload.get("dpi", 96), alpha=False)
        wanted = payload.get("colour", "ink")
        points = []
        for y in range(pix.height):
            for x in range(pix.width):
                red, green, blue = pix.pixel(x, y)[:3]
                if wanted == "red":
                    match = red > 180 and green < 120 and blue < 120
                elif wanted == "blue":
                    match = blue > 180 and red < 120 and green < 120
                else:
                    match = max(red, green, blue) < payload.get("threshold", 180)
                if match:
                    points.append((x, y))
        if points:
            box = [
                min(x for x, _ in points),
                min(y for _, y in points),
                max(x for x, _ in points) + 1,
                max(y for _, y in points) + 1,
            ]
            normalised = [
                box[0] / pix.width,
                box[1] / pix.height,
                box[2] / pix.width,
                box[3] / pix.height,
            ]
        else:
            box = None
            normalised = None
        doc.close()
        return {
            "count": len(points),
            "bbox": box,
            "normalised": normalised,
            "size": [pix.width, pix.height],
        }
    if op == "pixel":
        # The colour at a fractional position on a rendered page.
        doc = fitz.open(payload["path"])
        page = doc[payload.get("page", 0)]
        pix = page.get_pixmap(dpi=payload.get("dpi", 72))
        x = min(pix.width - 1, max(0, int(pix.width * payload["x"])))
        y = min(pix.height - 1, max(0, int(pix.height * payload["y"])))
        colour = pix.pixel(x, y)
        doc.close()
        return {"colour": list(colour), "size": [pix.width, pix.height]}
    if op == "page_sizes":
        doc = fitz.open(payload["path"])
        sizes = [[round(p.rect.width), round(p.rect.height)] for p in doc]
        doc.close()
        return {"sizes": sizes, "count": len(sizes)}
    if op == "attachments":
        doc = fitz.open(payload["path"])
        names = [doc.embfile_info(i).get("filename") for i in range(doc.embfile_count())]
        doc.close()
        return {"count": len(names), "names": names}
    if op == "make":
        doc = fitz.open()
        size = {}
        if payload.get("width"):
            size = {"width": payload["width"], "height": payload["height"]}
        at = payload.get("at") or [72, 100]
        for i in range(payload["pages"]):
            page = doc.new_page(**size)
            page.insert_text(tuple(at), f"{payload['label']}{i + 1}", fontsize=24)
            page.set_rotation(int(payload.get("rotation", 0)) % 360)
        if payload.get("metadata"):
            doc.set_metadata(payload["metadata"])
        doc.save(payload["path"])
        doc.close()
        return {"path": payload["path"]}
    if op == "make_page_scan":
        # What a scanner really hands over: a picture of a page, at the
        # resolution an office scanner uses, with no text in the file at all.
        # `turn` feeds it in crooked, the way a stack of paper arrives.
        from PIL import Image, ImageDraw, ImageFont

        dpi = payload.get("dpi", 300)
        width = int(8.27 * dpi)
        height = int(11.69 * dpi)
        picture = Image.new("RGB", (width, height), (255, 255, 255))
        draw = ImageDraw.Draw(picture)
        latin = ImageFont.truetype(
            "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", int(dpi * 0.19)
        )
        han = ImageFont.truetype(
            "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc", int(dpi * 0.19)
        )
        CJK = re.compile(r"[㐀-鿿豈-﫿]")
        at = dpi
        for line in payload.get("lines", ["PURCHASE ORDER 2026-0417"]):
            draw.text((dpi, at), line, font=han if CJK.search(line) else latin, fill=(0, 0, 0))
            at += int(dpi * 0.36)
        turn = payload.get("turn", 0)
        if turn:
            picture = picture.rotate(turn, expand=True)
        image_path = payload["path"] + ".png"
        picture.save(image_path)

        if payload.get("imageOnly"):
            os.replace(image_path, payload["path"])
            return {"path": payload["path"], "width": picture.width, "height": picture.height}

        doc = fitz.open()
        for _ in range(payload.get("pages", 1)):
            page = doc.new_page(
                width=picture.width * 72 / dpi, height=picture.height * 72 / dpi
            )
            page.insert_image(page.rect, filename=image_path)
            page.set_rotation(int(payload.get("pageRotation", 0)) % 360)
        # A page that was typed rather than scanned, so it is covered in its own
        # text the way a real one is.
        for lines in payload.get("textPages", []):
            page = doc.new_page()
            for at, line in enumerate(lines):
                page.insert_text((72, 100 + at * 18), line, fontsize=13)
        doc.save(payload["path"])
        doc.close()
        os.remove(image_path)
        return {"path": payload["path"]}
    if op == "write_on":
        # Stamp a line of real text onto a page that is otherwise a picture.
        doc = fitz.open(payload["path"])
        page = doc[payload.get("page", 1) - 1]
        page.insert_text((40, 30), payload["text"], fontsize=9)
        doc.save(payload["path"], incremental=True, encryption=fitz.PDF_ENCRYPT_KEEP)
        doc.close()
        return {"path": payload["path"]}
    if op == "find_ink":
        # Where a phrase was found, and how much of that rectangle is actually
        # marked. Invisible OCR text can be searched wherever it was put, so
        # only the ink underneath proves it was put in the right place.
        from PIL import Image

        doc = fitz.open(payload["path"])
        page = doc[payload.get("page", 1) - 1]
        pixmap = page.get_pixmap(dpi=150)
        picture = Image.frombytes(
            "RGB", (pixmap.width, pixmap.height), pixmap.samples
        ).convert("L")
        # Search rectangles are in unrotated PDF content coordinates, while
        # the pixmap is the page as a reader sees it after /Rotate.  Convert a
        # search hit before using it to crop rendered pixels.  An explicit
        # rectangle is already a visual measurement supplied by the caller.
        boxes = (
            [fitz.Rect(payload["rect"])]
            if payload.get("rect")
            else [fitz.Rect(box) * page.rotation_matrix for box in page.search_for(payload["text"])]
        )
        out = []
        for box in boxes[:1]:
            rect = fitz.Rect(box)
            crop = picture.crop(
                tuple(int(v * 150 / 72) for v in (rect.x0, rect.y0, rect.x1, rect.y1))
            )
            pixels = crop.width * crop.height
            out.append(
                {
                    "rect": [rect.x0, rect.y0, rect.x1, rect.y1],
                    "ink": sum(1 for p in crop.getdata() if p < 128) / pixels if pixels else 0.0,
                }
            )
        doc.close()
        return {"found": out}
    if op == "dump":
        doc = fitz.open(payload["path"])
        pages = [
            {"text": page.get_text().strip().replace("\n", ""), "rotation": page.rotation}
            for page in doc
        ]
        toc = [[entry[0], entry[1], entry[2]] for entry in doc.get_toc()]
        doc.close()
        return {"pages": pages, "count": len(pages), "toc": toc}
    raise ValueError(op)


if __name__ == "__main__":
    run(handle)
