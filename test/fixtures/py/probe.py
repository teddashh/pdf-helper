"""Fixture worker exercising every branch of the worker protocol."""

import os
import signal
import subprocess
import sys
import time

sys.path.insert(
    0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "..", "lib", "doctools", "py")
)

from _worker import WorkerError, progress, run


def handle(payload):
    mode = payload.get("mode")
    if mode == "expected":
        raise WorkerError("you asked for a clean failure", "bad_input")
    if mode == "crash":
        raise ValueError("this traceback must not reach the user")
    if mode == "noisy":
        print("a stray print that must not break the stream")
        return {"ok": True}
    if mode == "resistant":
        child = subprocess.Popen([sys.executable, "-c", """
import signal, sys, time
signal.signal(signal.SIGTERM, signal.SIG_IGN)
print('ready', flush=True)
time.sleep(5.5)
with open(sys.argv[1], 'w') as marker:
    marker.write('survived')
""", payload["marker"]], stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        if child.stdout.readline():
            progress(1, "ready")
        child.wait()
    if mode == "tree":
        child = subprocess.Popen([sys.executable, "-c", """
import signal, sys, time
def cancel(*args):
    with open(sys.argv[1], 'w') as marker:
        marker.write('stopped')
    sys.exit(0)
signal.signal(signal.SIGTERM, cancel)
print('ready', flush=True)
time.sleep(2)
""", payload["marker"]], stdout=subprocess.PIPE)
        if child.stdout.readline():
            progress(1, "ready")
        child.wait()
    if mode == "hang":
        time.sleep(30)
    if mode == "slow_term":
        def finish_term(_signum, _frame):
            time.sleep(0.2)
            with open(payload["marker"], "w", encoding="utf-8") as handle:
                handle.write("closed")
            raise SystemExit(0)

        signal.signal(signal.SIGTERM, finish_term)
        progress(1, "ready")
        while True:
            time.sleep(1)
    progress(10, "starting")
    progress(90, "almost")
    return {"echo": payload.get("msg"), "keys": len(payload)}


if __name__ == "__main__":
    run(handle)
