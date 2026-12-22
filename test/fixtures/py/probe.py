"""Fixture worker exercising every branch of the worker protocol."""

import os
import signal
import sys
import time

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "lib", "doctools", "py")
)

from _worker import WorkerError, progress, run  # noqa: E402


def handle(payload):
    mode = payload.get("mode")
    if mode == "expected":
        raise WorkerError("you asked for a clean failure", "bad_input")
    if mode == "crash":
        raise ValueError("this traceback must not reach the user")
    if mode == "noisy":
        print("a stray print that must not break the stream")
        return {"ok": True}
    if mode == "hang":
        time.sleep(30)
    if mode == "slow_term":
        def finish_term(_signum, _frame):
            time.sleep(0.2)
            with open(payload["marker"], "w", encoding="utf-8") as handle:
                handle.write("closed")
            raise SystemExit(0)

        signal.signal(signal.SIGTERM, finish_term)
        while True:
            time.sleep(1)
    progress(10, "starting")
    progress(90, "almost")
    return {"echo": payload.get("msg"), "keys": len(payload)}


if __name__ == "__main__":
    run(handle)
