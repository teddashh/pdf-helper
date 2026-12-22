"""Run LibreOffice headlessly to convert between office formats.

LibreOffice comes apart into modules: Writer opens text documents, Calc
spreadsheets, Impress presentations, Draw vector art. Installing the suite does
not install them all, and a missing one does not announce itself -- the
conversion just says the source could not be loaded, whatever the real reason
was. So what is installed is checked before anything is attempted, and a file
needing a module that is absent is refused by name.

Every run gets its own user profile directory. LibreOffice keeps a lock on the
profile it is using, so two conversions sharing one would serialise at best and
deadlock at worst.
"""

import os
import shutil
import subprocess
import tempfile

from _worker import WorkerError

__all__ = ["MODULES", "installed", "module_for", "require", "convert", "SUFFIX"]

# Which module has to be present to open each format.
MODULES = {
    "writer": ["doc", "docx", "odt", "rtf", "txt", "html", "htm", "md"],
    "calc": ["xls", "xlsx", "ods", "csv", "tsv"],
    "impress": ["ppt", "pptx", "odp"],
    "draw": ["odg"],
}

BY_EXTENSION = {ext: name for name, exts in MODULES.items() for ext in exts}

PACKAGES = {
    "writer": "libreoffice-writer",
    "calc": "libreoffice-calc",
    "impress": "libreoffice-impress",
    "draw": "libreoffice-draw",
}

# LibreOffice writes the result beside the input with a new extension, except
# where the extension it picks is not the one asked for.
SUFFIX = {"html": "html", "htm": "html"}

# Long enough for a heavy deck on a busy box; short enough that a wedged
# conversion frees its lane rather than holding it until the job is cancelled.
TIMEOUT_SECONDS = 240


def _program_dir():
    """Where the LibreOffice modules live, following however soffice is linked."""
    soffice = shutil.which("soffice") or shutil.which("libreoffice")
    if not soffice:
        return None
    return os.path.dirname(os.path.realpath(soffice))


def installed():
    """The set of LibreOffice modules present on this machine.

    DOCTOOLS_LO_MODULES names them instead, comma separated or empty for none.
    What a tool does when a module is absent is the part most worth testing, and
    it cannot be reached on a machine where everything happens to be installed.
    """
    forced = os.environ.get("DOCTOOLS_LO_MODULES")
    if forced is not None:
        return {name.strip() for name in forced.split(",") if name.strip() in MODULES}
    directory = _program_dir()
    if not directory:
        return set()
    return {name for name in MODULES if os.path.exists(os.path.join(directory, "s" + name))}


def module_for(extension):
    return BY_EXTENSION.get(str(extension or "").lower().lstrip("."))


def require(extension, what="this file"):
    """Refuse a format whose module is not installed, saying how to fix it."""
    if not _program_dir():
        raise WorkerError(
            "LibreOffice is not installed on the server, so office files cannot be "
            "converted -- ask an administrator to install it",
            "no_libreoffice",
        )
    module = module_for(extension)
    if module is None:
        raise WorkerError(f"'{extension}' is not a format this can convert", "bad_format")
    if module not in installed():
        raise WorkerError(
            f"the server cannot open {what}: LibreOffice {module.title()} is not "
            f"installed -- ask an administrator for '{PACKAGES[module]}'",
            "missing_module",
        )
    return module


def convert(path, to, out_dir, timeout=TIMEOUT_SECONDS):
    """Convert one file, returning where the result landed.

    `to` may carry an explicit filter after a colon, as LibreOffice spells it:
    "pdf" picks a default, "docx:MS Word 2007 XML" forces one.
    """
    target = str(to).split(":")[0].lower()
    profile = tempfile.mkdtemp(prefix="lo-")
    try:
        command = [
            shutil.which("soffice") or "soffice",
            f"-env:UserInstallation=file://{profile}",
            "--headless",
            "--norestore",
            "--invisible",
            "--convert-to",
            str(to),
            "--outdir",
            out_dir,
            path,
        ]
        try:
            done = subprocess.run(
                command,
                capture_output=True,
                text=True,
                timeout=timeout,
                # HOME points into the throwaway profile so nothing is written
                # to the account the server runs as.
                env={**os.environ, "HOME": profile},
                check=False,
            )
        except subprocess.TimeoutExpired as exc:
            raise WorkerError(
                "converting this file took too long and was stopped -- it may be "
                "very large or damaged",
                "convert_timeout",
            ) from exc

        stem = os.path.splitext(os.path.basename(path))[0]
        produced = os.path.join(out_dir, f"{stem}.{SUFFIX.get(target, target)}")
        if not os.path.isfile(produced):
            message = (done.stderr or done.stdout or "").strip().splitlines()
            detail = message[-1] if message else "no reason given"
            raise WorkerError(
                f"LibreOffice could not convert this file ({detail})", "convert_failed"
            )
        return produced
    finally:
        shutil.rmtree(profile, ignore_errors=True)
