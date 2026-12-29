"""Shared plumbing for document-toolbox workers.

A worker is a script that reads one JSON request from stdin and writes
newline-delimited JSON events to stdout. Wrap the real work in ``run`` and the
protocol, error reporting and exit codes are handled here:

    from _worker import run, progress

    def handle(payload):
        progress(50, "halfway")
        return {"pages": 12}

    if __name__ == "__main__":
        run(handle)

Anything a worker prints to stderr is captured by Node for diagnostics, so
tracebacks survive. Nothing can print to stdout: ``run`` keeps the real handle
to itself and points ``sys.stdout`` at stderr for the duration, because a
library that writes a friendly note to stdout -- PyMuPDF suggests an add-on
package when it analyses a page for tables -- would otherwise drop a line of
prose into the middle of the event stream.
"""

import json
import sys
import traceback
from contextlib import contextmanager

__all__ = ["WorkerError", "progress", "read_payload", "run"]


class WorkerError(Exception):
    """Raised for an expected failure that the user should see verbatim.

    Anything else that escapes the handler is reported as an internal error with
    the traceback kept on stderr, so we never leak a file path or a library
    internal into the UI.
    """

    def __init__(self, message, code="tool_failed"):
        super().__init__(message)
        self.code = code


_events = sys.stdout


def _emit(event):
    _events.write(json.dumps(event, ensure_ascii=False) + "\n")
    _events.flush()


_range = None


@contextmanager
def progress_range(number, count):
    """Scale a serial worker's progress to its part of a batch."""
    global _range
    _range = (number, count)
    try:
        yield
    finally:
        _range = None


def progress(percent=None, message=None):
    """Report progress. `percent` is 0-100; either field may be omitted."""
    if _range:
        number, count = _range
        if percent is not None:
            percent = ((number - 1) * 100 + percent) / count
        message = f"{number}/{count} · {message or ''}"
    event = {"type": "progress"}
    if percent is not None:
        event["percent"] = max(0, min(100, int(percent)))
    if message is not None:
        event["message"] = str(message)[:200]
    _emit(event)


def read_payload():
    raw = sys.stdin.read()
    if not raw.strip():
        return {}
    try:
        payload = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise WorkerError(f"malformed request: {exc}", "bad_request") from exc
    if not isinstance(payload, dict):
        raise WorkerError("request must be a JSON object", "bad_request")
    return payload


def run(handler):
    """Read the request, call `handler(payload)`, emit its return value."""
    sys.stdout = sys.stderr
    try:
        result = handler(read_payload())
    except WorkerError as exc:
        _emit({"type": "error", "error": str(exc), "code": exc.code})
        sys.exit(1)
    except MemoryError:
        _emit({"type": "error", "error": "the file is too large to process", "code": "out_of_memory"})
        sys.exit(1)
    except Exception:  # noqa: BLE001 - protocol boundary hides tracebacks from clients
        traceback.print_exc(file=sys.stderr)
        _emit({"type": "error", "error": "the tool failed unexpectedly", "code": "internal"})
        sys.exit(1)
    _emit({"type": "result", "result": result if result is not None else {}})
