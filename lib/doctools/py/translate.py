"""Translating a document and setting the translation beside the original.

The point of a bilingual document is checking, not only reading: somebody who
knows both languages has to be able to see what each sentence became. So the
output is a table of original against translation, carrying the spot each
passage came from, rather than a replacement document that reads well and
cannot be audited.

Passages, not lines. A PDF breaks a sentence across as many lines as the column
is wide, so translating a line at a time would hand the model half a sentence at
a time and get half a sentence back. The lines from one spot are put back
together first -- with the same CJK-aware rule the converters use -- and then
cut at sentence ends.
"""

import os
import re
from concurrent.futures import ThreadPoolExecutor

from _docmodel import heading, para, plain, reflow, run, table, to_docx
from _llm import as_json, chat, resolve
from _pdfutil import CJK_RE, describe, force_suffix, out_path
from _readers import read
from _worker import WorkerError, progress
from _worker import run as serve

ROLE = "translate"

# What the model is asked for, and what the option is called in each language.
LANGUAGES = {
    "zh-Hant": ("Traditional Chinese as written in Taiwan", "繁體中文"),
    "zh-Hans": ("Simplified Chinese", "简体中文"),
    "en": ("English", "英文"),
    "ja": ("Japanese", "日文"),
    "vi": ("Vietnamese", "越南文"),
    "es": ("Spanish", "西班牙文"),
}

# A batch is a compromise: too small wastes a round trip on every sentence, too
# large risks the reply running past the output budget and coming back cut off.
BATCH_PASSAGES = 20
BATCH_CHARS = 3000
REPLY_TOKENS = 8000
WORKERS = 4
MAX_PASSAGES = 1500

# How near the widest line on a page a line has to reach before it counts as
# one the column broke rather than one the writer ended.
WRAPPED_AT = 0.75

SYSTEM = """You are a professional translator working on a business document. \
Translate each numbered passage into {language}.

Rules:
- Translate every passage you are given, and only those. Never merge two \
passages, split one in two, or leave one out.
- A passage may be a fragment, a heading or a table cell rather than a whole \
sentence. Translate it as it stands.
- Keep numbers, dates, amounts, file names, e-mail addresses and product codes \
exactly as they are.
- If a passage is already in {language}, repeat it unchanged.
- Add nothing: no notes, no explanations, no pronunciation guides.

Answer with a JSON object whose keys are the passage numbers as strings and \
whose values are the translations, like {{"1": "...", "2": "..."}}."""

# Where a sentence ends. The full-width stops end one on their own; a full stop
# needs whitespace and a fresh start after it, or every decimal point and file
# extension would end a sentence.
BREAK_RE = re.compile(
    r"(?<=[。！？!?…])[」』）)】》”’\"']*\s*"
    r"|(?<=[.!?])[\"'）)\]]*\s+(?=[\"'“(\[A-Z0-9一-鿿])"
)
TAIL_WORD_RE = re.compile(r"([A-Za-z][A-Za-z.]*)\.$")
MEANINGFUL_RE = re.compile(r"[0-9A-Za-z㐀-鿿぀-ヿ가-힯]")

# Words that end in a full stop without ending a sentence.
ABBREVIATIONS = {
    "mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "inc", "ltd", "co",
    "corp", "dept", "fig", "no", "vol", "jr", "sr", "approx", "e.g", "i.e",
    "u.s", "u.k", "min", "max", "est", "ref", "att", "univ",
}


def _t(en, zh):
    return {"en": en, "zh": zh}


def _abbreviated(before):
    """Whether the full stop at the end of `before` belongs to an abbreviation."""
    found = TAIL_WORD_RE.search(before)
    if not found:
        return False
    word = found.group(1).rstrip(".").lower()
    return len(word) == 1 or word in ABBREVIATIONS


def _sentences(text):
    """One block of text cut where its sentences end."""
    out = []
    start = 0
    for found in BREAK_RE.finditer(text):
        end = found.end()
        if end <= start or _abbreviated(text[:found.start()]):
            continue
        piece = text[start:end].strip()
        start = end
        if not piece:
            continue
        # A stray closing bracket or a run of dots is not a passage of its own,
        # so it stays with what it followed rather than being dropped.
        if MEANINGFUL_RE.search(piece) or not out:
            out.append(piece)
        else:
            out[-1] += piece
    tail = text[start:].strip()
    if tail:
        if MEANINGFUL_RE.search(tail) or not out:
            out.append(tail)
        else:
            out[-1] += tail
    return out


def _spots(lines):
    """Consecutive lines that came from the same spot, grouped."""
    at = 0
    while at < len(lines):
        where = lines[at][0]
        end = at
        while end < len(lines) and lines[end][0] == where:
            end += 1
        yield where, [text for _, text in lines[at:end]]
        at = end


def _measure(text):
    """Roughly how wide a line is set, counting a Han character as two."""
    return sum(2 if CJK_RE.match(character) else 1 for character in text)


def _unwrap(lines):
    """Lines from one spot, put back into the paragraphs they were set as.

    A page of PDF text arrives as the lines the column broke it into, with
    nothing to say which of those breaks the writer meant. A line that runs to
    the edge of the column was broken by the column and continues into the next
    one; a short line ended its paragraph. That is what keeps a heading from
    being glued to the sentence underneath it.
    """
    if len(lines) < 2:
        return [list(lines)]
    edge = max(_measure(line) for line in lines) * WRAPPED_AT
    out = [[]]
    for line in lines:
        out[-1].append(line)
        if _measure(line) < edge:
            out.append([])
    return [block for block in out if block]


def _passages(lines):
    """The document as (where, sentence) pairs, ready to be translated."""
    out = []
    for where, group in _spots(lines):
        for block in _unwrap(group):
            whole = plain(reflow([[run(line)] for line in block]))
            for sentence in _sentences(whole):
                out.append((where, sentence))
    return out


def _batches(passages):
    batch = []
    size = 0
    for entry in passages:
        if batch and (len(batch) >= BATCH_PASSAGES or size + len(entry[1]) > BATCH_CHARS):
            yield batch
            batch, size = [], 0
        batch.append(entry)
        size += len(entry[1])
    if batch:
        yield batch


def _ask(numbered, language):
    """One call, returning whatever numbered translations came back."""
    listing = "\n".join(f"{number}. {text}" for number, text in numbered)
    reply = chat(
        role=ROLE,
        system=SYSTEM.format(language=language),
        prompt=listing,
        json_out=True,
        max_tokens=REPLY_TOKENS,
        temperature=0,
    )
    answer = as_json(reply)
    if not isinstance(answer, dict):
        raise WorkerError("the model did not answer in the form it was asked for", "llm_garbled")
    out = {}
    for key, value in answer.items():
        text = str(key).strip()
        if text.isdigit() and isinstance(value, str):
            out[int(text)] = value.strip()
    return out


def _translate(batch, language):
    """One batch translated, with a blank left where an answer never came."""
    numbered = list(enumerate((text for _, text in batch), start=1))
    try:
        answers = _ask(numbered, language)
    except WorkerError as exc:
        # A refused key or an unknown role will not come good on a second try;
        # a rate limit or a dropped connection often does.
        if exc.code in ("no_api_key", "bad_role", "bad_provider"):
            raise
        answers = _ask(numbered, language)
    missing = [pair for pair in numbered if not answers.get(pair[0])]
    if missing:
        answers.update(_ask(missing, language))
    return [answers.get(number, "") for number, _ in numbered]


def _output_name(options, source, target):
    wanted = str(options.get("outputName") or "").strip()
    stem = os.path.splitext(os.path.basename(str(source or "document")))[0] or "document"
    return force_suffix(wanted or f"{stem}-{target}.docx", "docx")


CAVEAT = _t(
    "Machine translation, set beside the original for checking. Have a person "
    "read it before it goes out as a formal document.",
    "本文件為機器翻譯，並附原文以供核對。正式對外文件請先經人工校閱。",
)


def op_translate(payload, out_dir):
    items = payload.get("inputs") or []
    if not items:
        raise WorkerError("choose a document to translate", "missing_input")
    item = items[0]
    name = os.path.basename(str(item.get("name") or "the file"))
    options = payload.get("options") or {}

    target = str(options.get("target") or "zh-Hant")
    if target not in LANGUAGES:
        raise WorkerError(f"'{target}' is not a language this translates into", "bad_option")
    language, target_zh = LANGUAGES[target]

    work = os.path.join(out_dir, "_read")
    os.makedirs(work, exist_ok=True)
    progress(5, name)
    passages = _passages(read(item, work))
    if not passages:
        raise WorkerError(
            f"'{name}' has no text in it to translate -- if it is a scan, run it "
            "through 文字辨識 (OCR) first",
            "no_text",
        )

    cut = len(passages) > MAX_PASSAGES
    passages = passages[:MAX_PASSAGES]
    batches = list(_batches(passages))

    translated = []
    with ThreadPoolExecutor(max_workers=WORKERS) as pool:
        answers = pool.map(lambda batch: _translate(batch, language), batches)
        for done, (batch, replies) in enumerate(zip(batches, answers), start=1):
            for (where, original), rendered in zip(batch, replies):
                translated.append((where, original, rendered))
            progress(5 + int(85 * done / len(batches)), f"{len(translated)}/{len(passages)}")

    progress(92, "writing")
    head = [
        [run("出處 (Where)")],
        [run("原文 (Original)")],
        [run(f"譯文 ({target_zh})")],
    ]
    rows = [
        [[run(where.get("zh") or where.get("en") or "")], [run(original)], [run(rendered)]]
        for where, original, rendered in translated
    ]
    stem = os.path.splitext(name)[0] or "document"
    blocks = [
        heading(1, [run(f"{stem}　{target_zh}對照")]),
        para([[run(CAVEAT["zh"])]]),
        table(head, rows),
    ]
    path = out_path(out_dir, _output_name(options, name, target))
    to_docx(blocks, path)

    provider, model = resolve(ROLE)
    sections = [
        {
            "title": _t("Result", "結果"),
            "type": "pairs",
            "rows": [
                [_t("Passages", "段落數"), str(len(translated))],
                [_t("Translated into", "譯入語言"), _t(language, target_zh)],
                [_t("Translated by", "翻譯模型"), f"{provider} {model}"],
            ],
        },
        {"title": _t("Machine translation", "機器翻譯"), "type": "note", "text": CAVEAT},
    ]

    blank = sum(1 for _, _, rendered in translated if not rendered)
    if blank:
        sections.append({
            "title": _t("Some passages came back empty", "部分段落未譯出"),
            "type": "note",
            "text": _t(
                f"{blank} of {len(translated)} passages have no translation beside "
                "them. Their rows are in the file and empty, so they are easy to "
                "find; running the tool again usually fills them.",
                f"共 {len(translated)} 段中有 {blank} 段未取得譯文。該列在檔案中保留為"
                "空白，便於辨識；重新執行一次通常即可補齊。",
            ),
        })
    if cut:
        sections.append({
            "title": _t("Only the first part was translated", "僅翻譯前段"),
            "type": "note",
            "text": _t(
                f"This document runs past the {MAX_PASSAGES} passages a single run "
                "translates, so it stops there. Split the file and run the rest "
                "separately.",
                f"本文件超過單次可翻譯的 {MAX_PASSAGES} 段上限，因此僅翻譯至此。"
                "請將檔案分割後分次執行。",
            ),
        })

    return {"files": [describe(path)], "report": {"sections": sections}}


OPS = {"translate": op_translate}


def handle(payload):
    op = payload.get("op")
    if op not in OPS:
        raise WorkerError(f"unknown operation: {op}", "bad_op")
    out_dir = payload.get("outDir")
    if not out_dir:
        raise WorkerError("no output directory", "bad_request")
    result = OPS[op](payload, out_dir)
    progress(100, "done")
    return result


if __name__ == "__main__":
    serve(handle)
