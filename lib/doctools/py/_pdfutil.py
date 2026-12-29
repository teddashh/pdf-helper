"""Shared PDF helpers for the document-toolbox workers."""

import math
import os
import re
from collections import Counter

import pymupdf as fitz
from _worker import WorkerError

__all__ = [
    "BOLD",
    "body_size",
    "describe",
    "discard_redacted_thumbnails",
    "font_for",
    "force_suffix",
    "heading_level",
    "hidden_text_spans",
    "lines_of",
    "open_pdf",
    "out_path",
    "parse_pages",
    "render_page",
    "show_visual_page",
    "to_page_point",
    "to_page_rect",
    "to_visual_rect",
    "unique_out_path",
]

_RANGE_RE = re.compile(r"^\s*(\d+)?\s*(?:(-)\s*(\d+)?)?\s*$")

# The "bold" bit in a span's font flags.
BOLD = 1 << 4

CJK_RE = re.compile("[぀-ヿ㐀-䶿一-鿿豈-﫿ｦ-ﾟ가-힯]")


def font_for(text):
    """Pick a built-in font that can actually draw `text`.

    Helvetica has no CJK glyphs and renders them as dots, but the Chinese font
    draws Latin full-width, so a run of ASCII in it comes out spaced like a
    telegram. Neither is a safe default: the text has to choose.
    """
    return "china-t" if CJK_RE.search(text or "") else "helv"


def open_pdf(path, password=None):
    """Open a PDF, turning every failure mode into a message a user can act on."""
    if not path or not os.path.isfile(path):
        raise WorkerError("the file is missing", "missing_input")
    try:
        doc = fitz.open(path)
    except Exception as exc:
        raise WorkerError(f"this file is not a readable PDF ({exc})", "bad_pdf") from exc
    if doc.needs_pass and (not password or not doc.authenticate(password)):
        doc.close()
        raise WorkerError("this PDF is password protected", "encrypted")
    if doc.page_count == 0:
        doc.close()
        raise WorkerError("this PDF has no pages", "empty_pdf")
    return doc


def discard_redacted_thumbnails(doc, redacted):
    """Drop pre-redaction previews, including the same preview cached on another page."""
    stale = set()
    for page_ref in redacted:
        kind, value = doc.xref_get_key(page_ref, "Thumb")
        if kind == "null":
            continue
        if kind == "xref":
            stale.add(value)
        doc.xref_set_key(page_ref, "Thumb", "null")
    if not stale:
        return

    # Remove only thumbnail pointers. A referenced image may still be part of
    # visible artwork. The full save discards streams that became unreachable.
    for index in range(doc.page_count):
        page_ref = doc.page_xref(index)
        if page_ref not in redacted:
            kind, value = doc.xref_get_key(page_ref, "Thumb")
            if kind == "xref" and value in stale:
                doc.xref_set_key(page_ref, "Thumb", "null")


def render_page(page, *, dpi, **kwargs):
    """Reject extreme dimensions before allocating a page-sized pixel buffer."""
    pixels = [side * dpi / 72 for side in (page.rect.width, page.rect.height)]
    if not all(0 < side <= 32768 for side in pixels) or math.prod(map(math.ceil, pixels)) > 64_000_000:
        raise WorkerError(
            f"page {page.number + 1} is too large to render at {dpi} dpi; reduce its size or resolution",
            "render_limit",
        )
    return page.get_pixmap(dpi=dpi, **kwargs)


def to_page_point(page, point):
    """Turn a point seen on the rotated page into PDF content coordinates.

    ``page.rect`` and rendered pixmaps describe what the reader sees after the
    page's /Rotate entry. PyMuPDF's insert / draw methods, however, take the
    unrotated content coordinate system. Keeping this conversion in one place
    prevents every page-furniture worker from solving the same easy-to-miss
    problem differently.
    """
    return fitz.Point(point) * page.derotation_matrix


def to_page_rect(page, rect):
    """Turn a visual rectangle into unrotated PDF content coordinates."""
    return fitz.Rect(rect) * page.derotation_matrix


def to_visual_rect(page, rect):
    """Turn an extracted content rectangle into rendered-page coordinates."""
    return fitz.Rect(rect) * page.rotation_matrix


def show_visual_page(target, rect, source_doc, page_number, *, clip=None, keep_proportion=True):
    """Place what a reader sees on a source page into a target rectangle.

    ``show_pdf_page`` ignores the source page's /Rotate and, while that rotation
    is set, also clamps an unrotated clip against the rotated page rectangle.
    Temporarily exposing the raw page avoids losing part of 90° / 270° pages;
    the opposite placement rotation then recreates the source's visual result.
    The source mutation is restored synchronously before this helper returns.
    """
    source = source_doc[page_number]
    visual_clip = fitz.Rect(clip) if clip is not None else fitz.Rect(source.rect)
    page_clip = to_page_rect(source, visual_clip)
    rotation = source.rotation % 360
    if rotation:
        source.set_rotation(0)
    try:
        return target.show_pdf_page(
            rect,
            source_doc,
            page_number,
            clip=page_clip,
            rotate=(-rotation) % 360,
            keep_proportion=keep_proportion,
        )
    finally:
        if rotation:
            source.set_rotation(rotation)


def parse_pages(spec, page_count):
    """Resolve a 1-based page selection into a list of 0-based indices.

    Accepts "all", "odd", "even", and comma-separated terms: "3", "2-5", "7-"
    (to the end) and "-4" (from the start). Order is preserved and duplicates
    are dropped, so "5,1-2,5" selects pages 5, 1, 2 in that order -- callers
    like "reorder" depend on that, so this must not sort.
    """
    if spec is None or spec == "" or spec == "all":
        return list(range(page_count))
    if not isinstance(spec, str):
        raise WorkerError("the page range is invalid", "bad_pages")

    text = spec.strip().lower()
    if text == "odd":
        return [i for i in range(page_count) if i % 2 == 0]
    if text == "even":
        return [i for i in range(page_count) if i % 2 == 1]

    picked = []
    seen = set()
    for term in text.split(","):
        if not term.strip():
            continue
        match = _RANGE_RE.match(term)
        if not match:
            raise WorkerError(f"'{term.strip()}' is not a valid page range", "bad_pages")
        start_s, dash, end_s = match.groups()
        if start_s is None and end_s is None:
            raise WorkerError(f"'{term.strip()}' is not a valid page range", "bad_pages")
        if dash:
            start = int(start_s) if start_s else 1
            end = int(end_s) if end_s else page_count
        else:
            start = end = int(start_s)
        if start < 1 or end < 1:
            raise WorkerError("page numbers start at 1", "bad_pages")
        if start > page_count or end > page_count:
            raise WorkerError(
                f"this document has {page_count} pages, so '{term.strip()}' is out of range",
                "bad_pages",
            )
        step = 1 if end >= start else -1
        for page in range(start, end + step, step):
            index = page - 1
            if index not in seen:
                seen.add(index)
                picked.append(index)

    if not picked:
        raise WorkerError("that page range selects no pages", "bad_pages")
    return picked


MAX_BASENAME_BYTES = 240


def _utf8_prefix(value, byte_limit):
    encoded = str(value).encode("utf-8")
    if len(encoded) <= byte_limit:
        return str(value)
    return encoded[:byte_limit].decode("utf-8", errors="ignore")


def _bounded_name(name, byte_limit=MAX_BASENAME_BYTES):
    """Trim a basename by UTF-8 bytes while keeping its extension."""
    basename = os.path.basename(str(name)).strip() or "output"
    if len(basename.encode("utf-8")) <= byte_limit:
        return basename
    stem, suffix = os.path.splitext(basename)
    suffix_bytes = len(suffix.encode("utf-8"))
    if not suffix or suffix_bytes >= byte_limit:
        return _utf8_prefix(basename, byte_limit)
    return _utf8_prefix(stem, byte_limit - suffix_bytes) + suffix


def out_path(out_dir, name):
    """Build a path inside `out_dir`, refusing anything that escapes it."""
    os.makedirs(out_dir, exist_ok=True)
    safe = _bounded_name(name)
    full = os.path.realpath(os.path.join(out_dir, safe))
    if os.path.commonpath([full, os.path.realpath(out_dir)]) != os.path.realpath(out_dir):
        raise WorkerError("invalid output name", "bad_output")
    return full


_UNIQUE_NAMES = {}


def unique_out_path(out_dir, name):
    """Reserve a collision-free display name in a job's output directory.

    Uploads are content-addressed, so two unrelated source files may legitimately
    arrive with the same display name.  Workers process a batch serially; looking
    at the files already written is therefore enough to keep every result instead
    of silently replacing the earlier one.  Compare case-insensitively as well so
    downloads remain distinct on Windows and macOS.
    """
    wanted = out_path(out_dir, name)
    directory = os.path.realpath(out_dir)
    # A worker owns one output directory and writes serially. Seed its name set
    # once, then reserve each answer before returning it; repeated page/image
    # output stays O(n) instead of rescanning an ever-growing directory O(n²).
    state = _UNIQUE_NAMES.get(directory)
    if state is None:
        state = {"names": {entry.lower() for entry in os.listdir(directory)}, "next": {}}
        _UNIQUE_NAMES[directory] = state
    existing = state["names"]
    basename = os.path.basename(wanted)
    base_key = basename.lower()
    if base_key not in existing:
        existing.add(base_key)
        state["next"][base_key] = 2
        return wanted

    stem, suffix = os.path.splitext(basename)
    # Remember where this base name's suffix search stopped. A thousand copies
    # then take about a thousand membership checks, not 1 + ... + 1000.
    number = state["next"].get(base_key, 2)
    while True:
        marker = f" ({number})"
        marker_bytes = len(marker.encode("utf-8"))
        # A hostile attachment can have an extension almost as long as the
        # whole basename. Keep the collision marker authoritative, trimming the
        # extension too when necessary, then compare the *bounded* result that
        # will actually reach the filesystem.
        suffix_budget = max(0, MAX_BASENAME_BYTES - marker_bytes - 1)
        kept_suffix = _utf8_prefix(suffix, suffix_budget)
        stem_budget = MAX_BASENAME_BYTES - marker_bytes - len(kept_suffix.encode("utf-8"))
        candidate = f"{_utf8_prefix(stem, max(1, stem_budget))}{marker}{kept_suffix}"
        candidate_path = out_path(out_dir, candidate)
        actual = os.path.basename(candidate_path).lower()
        if actual not in existing:
            existing.add(actual)
            state["next"][base_key] = number + 1
            return candidate_path
        number += 1


def force_suffix(name, suffix):
    """Make a user-facing output name match the bytes a worker will write."""
    wanted = os.path.basename(str(name or "output")).strip() or "output"
    suffix = "." + str(suffix).lstrip(".").lower()
    stem, current = os.path.splitext(wanted)
    if current.lower() == suffix:
        return wanted
    return (stem if current else wanted) + suffix


def describe(path):
    """Metadata the Node side records against a produced file."""
    return {"path": path, "name": os.path.basename(path), "bytes": os.path.getsize(path)}


# --- reading a document's structure back out of its typography ---------------
#
# A PDF records no headings, only glyphs at sizes, so anything that needs an
# outline (Markdown conversion, bookmarks) has to infer one the way a reader
# does: whatever is bigger or bolder than the bulk of the text is a heading.


def body_size(doc, indices):
    """The most common rounded font size, which is the body text by definition."""
    sizes = Counter()
    for index in indices:
        for block in doc[index].get_text("dict").get("blocks", []):
            for line in block.get("lines", []):
                for span in line.get("spans", []):
                    if (span.get("text") or "").strip():
                        sizes[round(span.get("size", 0))] += len(span["text"])
    return sizes.most_common(1)[0][0] if sizes else 12


def heading_level(size, bold, body):
    """How prominent a line is: 1 is the loudest, 0 is ordinary text."""
    if body <= 0:
        return 0
    ratio = size / body
    if ratio >= 1.6:
        return 1
    if ratio >= 1.3:
        return 2
    if ratio >= 1.12:
        return 3
    # Plenty of corporate PDFs set headings in body-sized bold, so treat a
    # short, wholly bold line as one rather than losing the structure.
    return 4 if bold else 0


def hidden_text_spans(page):
    """Text a reader won't see: white, off-page, or effectively zero-sized.

    Both the tool that audits one file and the one that checks a whole bundle
    before it is sent ask this same question, so it lives here rather than in
    either of them.
    """
    found = []
    rect = page.rect
    try:
        # The default extraction clip is the visible page rectangle, which is
        # precisely the wrong boundary for an audit of off-page text: a span
        # wholly outside it disappears before we can classify it.  Ask for the
        # full content stream and compare every returned box to the real page.
        data = page.get_text("dict", clip=fitz.INFINITE_RECT())
    except Exception:  # noqa: BLE001 - a damaged page shouldn't abort the scan
        return found
    for block in data.get("blocks", []):
        for line in block.get("lines", []):
            for span in line.get("spans", []):
                text = (span.get("text") or "").strip()
                if not text:
                    continue
                reason = None
                if span.get("color") == 0xFFFFFF:
                    reason = {"en": "white text", "zh": "白色文字"}
                elif span.get("size", 12) < 0.5:
                    reason = {"en": "zero-sized text", "zh": "極小字級"}
                else:
                    box = to_visual_rect(page, span.get("bbox"))
                    if not box.intersects(rect):
                        reason = {"en": "positioned outside the page", "zh": "位於頁面之外"}
                if reason:
                    found.append([str(page.number + 1), reason, text[:60]])
    return found


def lines_of(block):
    """Collapse a text block's spans into (text, size, all-bold) lines."""
    out = []
    for line in block.get("lines", []):
        spans = [s for s in line.get("spans", []) if (s.get("text") or "").strip()]
        if not spans:
            continue
        text = "".join(s["text"] for s in spans).strip()
        size = max(s.get("size", 0) for s in spans)
        bold = all(s.get("flags", 0) & BOLD for s in spans)
        out.append((text, size, bold))
    return out
