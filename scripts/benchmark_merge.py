"""Run with the project Python. Compare merge workers on the same two PDFs."""

import hashlib
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from statistics import median

import pymupdf as pdf

WORKERS = Path(__file__).resolve().parents[1] / "lib" / "doctools" / "py"


def single_pages(target, source, pages):
    for index in pages:
        target.insert_pdf(source, from_page=index, to_page=index)


def fixture(path, count):
    with pdf.open() as doc:
        for index in range(count):
            page = doc.new_page()
            page.insert_text((60, 80), f"{path.stem} {index + 1}")
            page.draw_rect(pdf.Rect(60, 100, 310, 320), fill=(0.25, 0.3, 0.7))
            page.insert_link({
                "kind": pdf.LINK_URI,
                "from": pdf.Rect(60, 70, 220, 90),
                "uri": f"https://example.org/{index}",
            })
            page.set_rotation(90 * (index % 4))
        doc.save(path)
    return {"name": path.name, "path": str(path)}


def snapshot(path):
    with pdf.open(path) as doc:
        return doc.get_toc(), [
            (
                p.get_text(), p.rotation,
                [link["uri"] for link in p.get_links()],
                hashlib.sha256(p.get_pixmap(dpi=36).samples).digest(),
            )
            for p in doc
        ]


def benchmark(folder, pages=96, rounds=7):
    payload = {
        "op": "merge", "outDir": str(folder),
        "inputs": [fixture(folder / f"{label}.pdf", pages) for label in ("one", "two")],
        "options": {"bookmarkPerFile": True},
    }
    times = {"single": [], "batched": []}
    expected = None
    for pair in range(rounds + 1):
        for variant in (times if pair % 2 == 0 else reversed(times)):
            start = time.perf_counter()
            subprocess.run(
                [sys.executable, __file__, variant], input=json.dumps(payload),
                text=True, check=True, stdout=subprocess.DEVNULL,
            )
            elapsed = (time.perf_counter() - start) * 1000
            merged = folder / "merged.pdf"
            actual = snapshot(merged)
            merged.unlink()
            if expected is None:
                expected = actual
                assert len(actual[1]) == 2 * pages
                assert actual[0] == [[1, "one", 1], [1, "two", pages + 1]]
            if actual != expected:
                raise ValueError(f"{variant} output changed in pair {pair}")
            if pair:
                times[variant].append(elapsed)
    for variant, values in times.items():
        print(f"{variant}: {median(values):.1f} ms median, samples {[round(v, 1) for v in values]}")
    print(f"PyMuPDF {pdf.__version__}, {2 * pages} pages, {rounds} measured pairs, 0 mismatches")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        with tempfile.TemporaryDirectory() as directory:
            benchmark(Path(directory))
    else:
        sys.path.insert(0, str(WORKERS))
        import pdf_pages

        if sys.argv[1] == "single":
            pdf_pages._insert_pages = single_pages
        pdf_pages.run(pdf_pages.handle)
