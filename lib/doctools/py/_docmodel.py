"""A plain document model, and the readers and writers that meet at it.

Markdown, a PDF's typography and a Word file all say the same handful of
things -- headings, paragraphs, lists, quotes, code and tables -- so the
converters between them meet here instead of each knowing about the others.
A block is a dict with a "type"; the text inside one is a list of runs, each
a piece of text with the marks that apply to it.
"""

import html
import re

import pymupdf as fitz
from _pdfutil import body_size, heading_level, lines_of
from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.oxml.shared import OxmlElement
from docx.shared import Pt, RGBColor

# The font Word should reach for when a run turns out to be Chinese. Word does
# fall back on its own, but it picks by system rather than by locale, so a
# Traditional Chinese face is named rather than left to chance.
EAST_ASIAN_FONT = "Microsoft JhengHei"
MONO_FONT = "Consolas"
LINK_COLOUR = RGBColor(0x1A, 0x4F, 0xC4)

# Word only ships three indent levels of each list style, so a list nested
# deeper than that has to flatten there. Nothing else has that limit.
MAX_LIST_LEVEL = 3


def run(text, bold=False, italic=False, mono=False, strike=False, href=None):
    return {
        "text": text,
        "bold": bold,
        "italic": italic,
        "mono": mono,
        "strike": strike,
        "href": href,
    }


def plain(runs):
    """A run list flattened back to bare text."""
    return "".join(piece["text"] for piece in runs)


def heading(level, runs):
    return {"type": "heading", "level": max(1, min(6, level)), "runs": runs}


def para(lines):
    """A paragraph. `lines` is how the source broke it, not how it must be set."""
    return {"type": "para", "lines": lines}


def item(runs, ordered=False, indent=0):
    return {"type": "item", "runs": runs, "ordered": ordered, "indent": indent}


def quote(runs):
    return {"type": "quote", "runs": runs}


def code(text, language=""):
    return {"type": "code", "text": text, "language": language}


def rule():
    return {"type": "rule"}


def table(head, rows):
    return {"type": "table", "head": head, "rows": rows}


def _width(block):
    """How many columns a table needs to hold its widest row."""
    return max([len(block["head"])] + [len(row) for row in block["rows"]], default=0)


# Characters a line may break either side of without a space having been there.
# Wider than the font test in _pdfutil: full-width punctuation needs a CJK font
# to draw, but the question here is only whether a space went missing.
NO_SPACE_RE = re.compile(
    "[⺀-〿぀-鿿가-힯豈-﫿︰-﹏＀-￯]"
)


def _needs_space(before, after):
    """Whether a line break inside a paragraph was standing in for a space.

    A Latin line broken mid-sentence lost a space at the break, so putting the
    lines back together needs one. Chinese wraps between any two characters and
    never had one, and inserting it would space the text out like a telegram.
    """
    if not before or not after:
        return False
    return not NO_SPACE_RE.match(before[-1]) and not NO_SPACE_RE.match(after[0])


def reflow(lines):
    """A paragraph's lines run back together into one line of runs."""
    joined = []
    for line in lines:
        text = plain(line)
        if not text:
            continue
        if joined and _needs_space(plain(joined), text):
            joined.append(run(" "))
        joined.extend(line)
    return joined


# --- reading Markdown ---------------------------------------------------------

_MARKS = {
    "strong": "bold",
    "em": "italic",
    "s": "strike",
}


def _inline(token):
    """An inline token's children as lines of runs, split where it broke."""
    lines = [[]]
    marks = {"bold": False, "italic": False, "strike": False}
    href = None
    for child in token.children or []:
        if child.type in ("softbreak", "hardbreak"):
            lines.append([])
        elif child.type == "text":
            if child.content:
                lines[-1].append(run(child.content, href=href, **marks))
        elif child.type == "code_inline":
            lines[-1].append(run(child.content, mono=True, href=href, **marks))
        elif child.type == "image":
            # The picture itself was not uploaded with the Markdown, so what it
            # was meant to show is kept rather than a broken reference.
            label = child.content or child.attrs.get("alt") or child.attrs.get("src") or ""
            if label:
                lines[-1].append(run(label, italic=True))
        elif child.type == "link_open":
            href = child.attrs.get("href")
        elif child.type == "link_close":
            href = None
        elif child.type.endswith("_open") and child.type[:-5] in _MARKS:
            marks[_MARKS[child.type[:-5]]] = True
        elif child.type.endswith("_close") and child.type[:-6] in _MARKS:
            marks[_MARKS[child.type[:-6]]] = False
    return [line for line in lines if line] or [[]]


def _cells(tokens, at, closing):
    """One table row's cells, and where the row ended."""
    cells = []
    while at < len(tokens) and tokens[at].type != closing:
        if tokens[at].type == "inline":
            cells.append(reflow(_inline(tokens[at])))
        at += 1
    return cells, at


def from_markdown(text):
    """Markdown as blocks. Needs markdown-it, which is a CommonMark parser."""
    from markdown_it import MarkdownIt

    parser = MarkdownIt("commonmark").enable("table").enable("strikethrough")
    tokens = parser.parse(text)

    blocks = []
    lists = []  # the kind of list at each depth
    at = 0
    while at < len(tokens):
        token = tokens[at]
        if token.type == "heading_open":
            level = int(token.tag[1:])
            blocks.append(heading(level, reflow(_inline(tokens[at + 1]))))
            at += 3
            continue
        if token.type in ("bullet_list_open", "ordered_list_open"):
            lists.append(token.type == "ordered_list_open")
        elif token.type in ("bullet_list_close", "ordered_list_close"):
            lists.pop()
        elif token.type == "paragraph_open":
            lines = _inline(tokens[at + 1])
            if lists:
                # A list item's text arrives as a paragraph inside it; only the
                # first one is the bullet, the rest are its continuation.
                if blocks and blocks[-1].get("_pending"):
                    blocks[-1].pop("_pending")
                    blocks[-1]["runs"] = reflow(lines)
                else:
                    blocks.append(para(lines))
            else:
                blocks.append(para(lines))
            at += 3
            continue
        elif token.type == "list_item_open":
            blocks.append({**item([], lists[-1], len(lists) - 1), "_pending": True})
        elif token.type in ("fence", "code_block"):
            blocks.append(code(token.content.rstrip("\n"), token.info.strip()))
        elif token.type == "hr":
            blocks.append(rule())
        elif token.type == "blockquote_open":
            depth = at + 1
            said = []
            while depth < len(tokens) and tokens[depth].type != "blockquote_close":
                if tokens[depth].type == "inline":
                    said.append(reflow(_inline(tokens[depth])))
                depth += 1
            blocks.append(quote(reflow([line for line in said])))
            at = depth + 1
            continue
        elif token.type == "table_open":
            head, rows = [], []
            depth = at + 1
            while depth < len(tokens) and tokens[depth].type != "table_close":
                if tokens[depth].type == "tr_open":
                    heading_row = tokens[depth + 1].type == "th_open"
                    cells, depth = _cells(tokens, depth + 1, "tr_close")
                    (head if heading_row else rows).append(cells)
                depth += 1
            blocks.append(table(head[0] if head else [], rows))
            at = depth + 1
            continue
        at += 1

    for block in blocks:
        block.pop("_pending", None)
    return blocks


# --- reading a PDF ------------------------------------------------------------


def from_pdf(doc, indices, want_tables=True, on_page=None):
    """A PDF's structure, inferred from how big and bold its text is.

    A PDF records no headings, only glyphs at sizes, so the outline is read the
    way a reader reads it: whatever is larger or bolder than the bulk of the
    text is a heading. Text that sits inside a detected table belongs to the
    table, so it is not also emitted as prose.
    """
    body = body_size(doc, indices)
    blocks = []
    tables_found = 0

    for count, index in enumerate(indices):
        if on_page:
            on_page(count, index)
        page = doc[index]

        tables = []
        if want_tables:
            try:
                # Prefer actual rulings. Layout boxes can turn a border into
                # two parallel lines and produce a spurious empty column.
                if int(fitz.VersionBind.split(".")[0]) >= 2:
                    tables = list(page.find_tables(use_layout=False).tables)
                    if not tables:
                        tables = list(page.find_tables().tables)
                else:
                    tables = list(page.find_tables().tables)
            except Exception:  # noqa: BLE001 - detection is best-effort
                tables = []
        boxes = [fitz.Rect(found.bbox) for found in tables]

        pieces = []
        for block in page.get_text("dict").get("blocks", []):
            if block.get("type") != 0:
                continue
            rect = fitz.Rect(block["bbox"])
            if any(rect.intersects(box) for box in boxes):
                continue
            made = []
            for text, size, bold in lines_of(block):
                level = heading_level(size, bold, body)
                if level and len(text) <= 120:
                    made.append(heading(level, [run(text, bold=bold)]))
                elif made and made[-1]["type"] == "para":
                    made[-1]["lines"].append([run(text)])
                else:
                    made.append(para([[run(text)]]))
            if made:
                pieces.append((rect.y0, made))

        for found in tables:
            try:
                grid = found.extract()
            except Exception:  # noqa: BLE001
                grid = None
            # A cell that wrapped in the PDF is still one cell, so its line
            # breaks are closed up rather than allowed to break the row.
            grid = [
                [" ".join(str(cell or "").split()) for cell in line] for line in (grid or [])
            ]
            grid = [line for line in grid if any(line)]
            if not grid:
                continue
            tables_found += 1
            head = [[run(cell)] for cell in grid[0]]
            rows = [[[run(cell)] for cell in line] for line in grid[1:]]
            pieces.append((fitz.Rect(found.bbox).y0, [table(head, rows)]))

        # Reading order down the page, so a table lands where it was drawn.
        pieces.sort(key=lambda pair: pair[0])
        for _, made in pieces:
            blocks.extend(made)

    return blocks, tables_found, body


# --- writing Markdown ---------------------------------------------------------

def _md_runs(runs):
    out = []
    for piece in runs:
        text = piece["text"]
        if piece["mono"]:
            out.append(f"`{text}`")
            continue
        if piece["strike"]:
            text = f"~~{text}~~"
        if piece["bold"]:
            text = f"**{text}**"
        if piece["italic"]:
            text = f"*{text}*"
        if piece["href"]:
            text = f"[{text}]({piece['href']})"
        out.append(text)
    return "".join(out)


def to_markdown(blocks):
    """The blocks as Markdown.

    Nothing is escaped: this writes out text lifted from a PDF, which never
    held Markdown to begin with, and peppering a report with backslashes reads
    worse than the rare asterisk that survives as emphasis.
    """
    out = []
    for index, block in enumerate(blocks):
        kind = block["type"]
        if kind == "heading":
            out.append("#" * block["level"] + " " + _md_runs(block["runs"]))
        elif kind == "para":
            out.append("\n".join(_md_runs(line) for line in block["lines"]))
        elif kind == "item":
            marker = "1. " if block["ordered"] else "- "
            text = "  " * block["indent"] + marker + _md_runs(block["runs"])
            previous = blocks[index - 1] if index else None
            if previous and previous["type"] == "item" and previous["ordered"] == block["ordered"]:
                out[-1] += "\n" + text
            else:
                out.append(text)
        elif kind == "quote":
            out.append("> " + _md_runs(block["runs"]))
        elif kind == "code":
            out.append(f"```{block['language']}\n{block['text']}\n```")
        elif kind == "rule":
            out.append("---")
        elif kind == "table":
            width = _width(block)
            if not width:
                continue

            def cells(row, width=width):
                # A pipe inside a cell would end the cell, so it is spelled out.
                filled = [_md_runs(cell).replace("|", "\\|") or " " for cell in row]
                return "| " + " | ".join(filled + [" "] * (width - len(filled))) + " |"

            lines = [cells(block["head"] or [[] for _ in range(width)])]
            lines.append("| " + " | ".join(["---"] * width) + " |")
            lines += [cells(row) for row in block["rows"]]
            out.append("\n".join(lines))
    return "\n\n".join(out).strip() + "\n"


# --- writing HTML -------------------------------------------------------------


def _html_runs(runs):
    out = []
    for piece in runs:
        text = html.escape(piece["text"])
        if piece["mono"]:
            text = f"<code>{text}</code>"
        if piece["strike"]:
            text = f"<s>{text}</s>"
        if piece["bold"]:
            text = f"<b>{text}</b>"
        if piece["italic"]:
            text = f"<i>{text}</i>"
        if piece["href"]:
            text = f'<a href="{html.escape(piece["href"], quote=True)}">{text}</a>'
        out.append(text)
    return "".join(out)


def to_html(blocks):
    """The blocks as HTML, for laying out into pages.

    A nested list belongs inside the item it hangs off, so an item's <li> is
    left open until something turns up that is not a deeper list.
    """
    out = []
    lists = []  # whether the list open at each depth is a numbered one

    def close_to(depth):
        while len(lists) > depth:
            out.append("</li>")
            out.append("</ol>" if lists.pop() else "</ul>")

    for block in blocks:
        kind = block["type"]
        if kind != "item":
            close_to(0)
        if kind == "heading":
            out.append(f"<h{block['level']}>{_html_runs(block['runs'])}</h{block['level']}>")
        elif kind == "para":
            out.append(f"<p>{_html_runs(reflow(block['lines']))}</p>")
        elif kind == "item":
            depth = block["indent"] + 1
            close_to(depth)
            # A numbered list following a bulleted one at the same depth is a
            # new list, not more of the old one.
            if len(lists) == depth and lists[-1] != block["ordered"]:
                close_to(depth - 1)
            elif len(lists) == depth:
                out.append("</li>")
            while len(lists) < depth:
                lists.append(block["ordered"])
                out.append("<ol>" if block["ordered"] else "<ul>")
            out.append(f"<li>{_html_runs(block['runs'])}")
        elif kind == "quote":
            out.append(f"<blockquote>{_html_runs(block['runs'])}</blockquote>")
        elif kind == "code":
            out.append(f"<pre>{html.escape(block['text'])}</pre>")
        elif kind == "rule":
            out.append("<hr>")
        elif kind == "table":
            width = _width(block)
            if not width:
                continue

            def row(cells, tag, width=width):
                filled = list(cells) + [[]] * (width - len(cells))
                return "<tr>" + "".join(
                    f"<{tag}>{_html_runs(cell)}</{tag}>" for cell in filled
                ) + "</tr>"

            body = [row(block["head"], "th")] if block["head"] else []
            body += [row(line, "td") for line in block["rows"]]
            out.append("<table>" + "".join(body) + "</table>")
    close_to(0)
    return "\n".join(out)


# --- writing Word -------------------------------------------------------------


def _style(document, name, fallback=None):
    try:
        return document.styles[name].name
    except KeyError:
        return fallback


def _add_link(paragraph, url):
    """A real Word hyperlink, which python-docx has no API for."""
    part = paragraph.part
    relationship = part.relate_to(
        url,
        "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink",
        is_external=True,
    )
    link = OxmlElement("w:hyperlink")
    link.set(qn("r:id"), relationship)
    paragraph._p.append(link)
    return link


def _add_runs(paragraph, runs):
    for piece in runs:
        if not piece["text"]:
            continue
        holder = paragraph
        if piece["href"]:
            link = _add_link(paragraph, piece["href"])
            written = paragraph.add_run(piece["text"])
            link.append(written._r)
        else:
            written = holder.add_run(piece["text"])
        written.bold = piece["bold"] or None
        written.italic = piece["italic"] or None
        written.font.strike = piece["strike"] or None
        if piece["mono"]:
            written.font.name = MONO_FONT
            written._r.rPr.rFonts.set(qn("w:eastAsia"), MONO_FONT)
        if piece["href"]:
            written.font.color.rgb = LINK_COLOUR
            written.font.underline = True


def _add_rule(document):
    paragraph = document.add_paragraph()
    borders = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    bottom.set(qn("w:val"), "single")
    bottom.set(qn("w:sz"), "6")
    bottom.set(qn("w:color"), "AAAAAA")
    borders.append(bottom)
    paragraph._p.get_or_add_pPr().append(borders)


def _list_style(document, block):
    base = "List Number" if block["ordered"] else "List Bullet"
    level = min(block["indent"], MAX_LIST_LEVEL - 1)
    name = base if level == 0 else f"{base} {level + 1}"
    return _style(document, name, base)


def to_docx(blocks, path):
    """Write the blocks as a Word file."""
    document = Document()
    normal = document.styles["Normal"]
    normal.font.size = Pt(11)
    normal.element.get_or_add_rPr().get_or_add_rFonts().set(
        qn("w:eastAsia"), EAST_ASIAN_FONT
    )

    for block in blocks:
        kind = block["type"]
        if kind == "heading":
            paragraph = document.add_paragraph(style=f"Heading {block['level']}")
            _add_runs(paragraph, block["runs"])
        elif kind == "para":
            paragraph = document.add_paragraph()
            _add_runs(paragraph, reflow(block["lines"]))
        elif kind == "item":
            paragraph = document.add_paragraph(style=_list_style(document, block))
            _add_runs(paragraph, block["runs"])
        elif kind == "quote":
            paragraph = document.add_paragraph(style=_style(document, "Quote"))
            _add_runs(paragraph, block["runs"])
        elif kind == "code":
            paragraph = document.add_paragraph(style=_style(document, "No Spacing"))
            _add_runs(paragraph, [run(block["text"], mono=True)])
        elif kind == "rule":
            _add_rule(document)
        elif kind == "table":
            width = _width(block)
            if not width:
                continue
            rows = ([block["head"]] if block["head"] else []) + block["rows"]
            grid = document.add_table(rows=len(rows), cols=width)
            grid.style = _style(document, "Table Grid", "Normal Table")
            # Row by row, never grid.cell(y, x): that rebuilds a _Cell for every
            # cell in the whole table on each call, so filling one in turns
            # quadratic and a long document takes minutes to write.
            for y, (written_row, row) in enumerate(zip(grid.rows, rows)):
                for cell, runs in zip(written_row.cells, row):
                    cell.text = ""
                    _add_runs(cell.paragraphs[0], runs)
                    if block["head"] and y == 0:
                        for written in cell.paragraphs[0].runs:
                            written.bold = True
            if block["head"]:
                grid.rows[0].cells[0].paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.LEFT

    document.save(path)
    return path
