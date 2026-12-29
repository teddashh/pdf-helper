"""Report what this server can actually do, so the UI can say so before an upload.

Several tools lean on something outside Python: LibreOffice to open an office
file, Tesseract to read a scan, a model provider's key to translate. None of
those are guaranteed to be installed, and a machine missing one still lists the
tool as ready -- the person finds out only after choosing a file and waiting.

This reports each of those as either working or not, with a sentence naming what
an administrator would have to install. It is deliberately cheap: nothing here
opens a file, spawns LibreOffice or calls a model service.
"""

import os
import shutil
import subprocess

import _office
import _readers
from _worker import WorkerError, run

# Reading a scan needs both the program and a language pack; the program alone
# recognises nothing.
OCR_LANGUAGES = {
    "chi_tra": "tesseract-ocr-chi-tra",
    "chi_sim": "tesseract-ocr-chi-sim",
    "eng": "tesseract-ocr-eng",
}

LLM_ROLES = ["translate"]


def _office_state():
    present = sorted(_office.installed())
    missing = sorted(set(_office.MODULES) - set(present))
    unusable = sorted(ext for name in missing for ext in _office.MODULES[name])
    return {
        "ok": bool(present),
        "installed": bool(shutil.which("soffice") or shutil.which("libreoffice")),
        "modules": present,
        "missing": missing,
        # The formats that cannot be opened at all, so the UI can name them
        # rather than naming a LibreOffice module nobody outside IT knows.
        "unusable": unusable,
        # Of those, the old binary formats. A tool that reads a document with
        # Python only reaches for LibreOffice to modernise one of these, so it
        # loses far less than a tool that converts everything through it -- and
        # the reader can fix it alone by saving the file as DOCX.
        "legacy": sorted(set(unusable) & set(_readers.MODERNISE)),
        "packages": [_office.PACKAGES[name] for name in missing],
    }


def _ocr_state():
    program = shutil.which("tesseract")
    if not program:
        return {"ok": False, "installed": False, "languages": [], "packages": ["tesseract-ocr"]}
    try:
        listed = subprocess.run(
            [program, "--list-langs"], check=True, capture_output=True, text=True, timeout=20
        )
        # The first line is a header ("List of available languages (4):"), the
        # rest are the codes.
        found = {line.strip() for line in listed.stdout.splitlines()[1:] if line.strip()}
    except (OSError, subprocess.SubprocessError):
        found = set()
    missing = [package for code, package in OCR_LANGUAGES.items() if code not in found]
    return {
        "ok": bool(found & set(OCR_LANGUAGES)),
        "installed": True,
        "languages": sorted(found),
        "packages": missing,
    }


def _llm_state():
    # Import here: a server with no model configuration at all should report
    # that as an answer rather than fail the whole probe.
    try:
        import _llm

        settings = _llm._settings()
    except (ImportError, WorkerError):
        return {"ok": False, "keys": [], "missing": []}

    providers = settings.get("providers") or {}
    keys, missing = set(), set()
    for role in LLM_ROLES:
        try:
            name, _ = _llm.resolve(role)
        except WorkerError:
            return {"ok": False, "keys": [], "missing": []}
        variable = (providers.get(name) or {}).get("api_key_env") or ""
        (keys if variable and os.environ.get(variable) else missing).add(variable or name)
    return {"ok": bool(keys) and not missing, "keys": sorted(keys), "missing": sorted(missing)}


def handle(_payload):
    programs = {"gs": "Ghostscript", "verapdf": "veraPDF CLI", "java": "Java"}
    missing = [name for cmd, name in programs.items() if not shutil.which(cmd)]
    return {
        "office": _office_state(), "ocr": _ocr_state(), "llm": _llm_state(),
        "pdfa": {"ok": not missing, "missing": missing},
    }


if __name__ == "__main__":
    run(handle)
