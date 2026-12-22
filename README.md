# PDF Helper

[繁體中文](README.zh-TW.md) · [Interactive catalogue](https://teddashh.github.io/pdf-helper/) · [Dependencies and references](UPSTREAMS.md)

Run 40 document tools on your computer. Reorder scanned pages, fill forms, add stamps, extract text with OCR, convert Office files, compare two revisions or prepare a folded booklet. The [catalogue](https://teddashh.github.io/pdf-helper/#catalogue) lets you try the page layout without sending a file anywhere.

## Installation

Use Node.js 24 and Python 3.14. The tested Linux setup uses LibreOffice for Office conversion and Tesseract for OCR. Install the following packages for full coverage on Debian or Ubuntu.

```sh
sudo apt-get update
sudo apt-get install -y libreoffice fonts-dejavu-core fonts-noto-cjk tesseract-ocr tesseract-ocr-chi-tra tesseract-ocr-chi-sim tesseract-ocr-eng
git clone https://github.com/teddashh/pdf-helper.git
cd pdf-helper
python3.14 -m venv .venv
. .venv/bin/activate
python -m pip install -r requirements.txt
npm ci
npm start
```

Open [PDF Helper](http://127.0.0.1:3000/apps/pdf). Search in English or Traditional Chinese. The catalogue flags missing prerequisites. Open [conversion](http://127.0.0.1:3000/apps/convert) to choose a format based on the file you select. Each tool has a direct link, such as [the page editor](http://127.0.0.1:3000/apps/doctools#pdf-editor). Keep the same browser profile to see previous jobs.

## Scanning and printing

Choose a tool, select files in the indicated order, set its options and run it. Check the report or download the result. Keep the original until you have checked the output.

| Tool ID | Inputs and behavior | Example API options |
|---|---|---|
| `pdf-interleave` | Select fronts, then backs. Reverse the second stack if your scanner feeds it backwards. Extra pages stay at the end. | `{"reverseBacks":true}` |
| `pdf-split-spreads` | Choose which half comes first. Measure the fold from the left, between 10% and 90%. | `{"order":"right","splitPercent":48}` |
| `pdf-clean-pages` | Preview up to 1,000 pages. Choose `blanks`, `duplicates` or `both`. Run again with `apply` enabled to save a copy. | `{"mode":"both","apply":false}` |
| `pdf-visual-diff` | Select old and new files, up to 100 pages each. The report flags added, removed and resized pages. Pink marks show pixel differences by page position. Use a threshold of 0–254. | `{"threshold":12,"changedOnly":true}` |
| `pdf-booklet` | Bind on the left or right. Choose `a4`, `a3`, `letter` or `legal`. The tool pads to a multiple of four. Print duplex with short-edge flip. | `{"binding":"left","paper":"a4"}` |

Interleaving, splitting spreads and booklet layout accept up to 2,000 input pages in total per job. The latter two flatten forms and notes. **Cropping can leave the hidden half in the file.** Never rely on it to remove confidential information.

Cleanup skips links, form fields and annotations. It looks for white pages without text or repeated renders with matching text, size and rotation. Renders are limited to roughly 1,440 pixels on the long side. Fine details may be lost. Review candidates first. Visual comparison can miss nonvisual changes. With `changedOnly` enabled and no visible changes, the job returns a report without a file.

## Local HTTP API

Run [the Bash example](docs/booklet.sh) with curl 7.82+ and jq. Put `input.pdf` in the current directory and leave `booklet.pdf` available for the result.

```sh
bash docs/booklet.sh
```

Under `/api/apps/doctools`, keep the same cookie jar for every request.

1. Read `GET /catalogue` for supported file kinds, options and capabilities. Send raw bytes with `POST /uploads?name=input.pdf` and store the returned `id`.
2. Send JSON to `POST /jobs` with `{"tool":"pdf-booklet","uploadIds":["<id>"],"options":{"paper":"a4"}}`. Use real booleans and numbers. The response contains a job `id`.
3. Poll `GET /jobs/{id}` while status is `queued` or `running`. On `done`, read `result.report` and `result.files`. Download each URL-encoded filename from `GET /jobs/{id}/files/{name}`. Other terminal states are `failed`, `cancelled` and `interrupted`.
4. List recent jobs with `GET /jobs`, cancel with `POST /jobs/{id}/cancel` or remove a staged input after processing with `DELETE /uploads/{id}`.

## Runtime and privacy

The server binds to 127.0.0.1. Use it on a trusted computer. Anyone with access to the data directory can read local files. A 30-day browser cookie scopes requests. The server checks file signatures, input combinations and schema types before dispatch. PDF password options stay in process memory. Other job settings and reports can contain document text.

| Setting | Default and effect |
|---|---|
| `PORT`, `PDF_DATA_DIR`, `PYTHON` | Port 3000, `~/.pdf-helper`, project virtual environment or `python3`. Give each running instance a separate data directory. |
| `DOCTOOLS_MAX_UPLOAD` | 60 MB per file. Each job accepts up to 60 files, subject to tool limits. |
| `DOCTOOLS_UPLOAD_TTL_MS`, `DOCTOOLS_JOB_TTL_MS` | 12 hours for staged inputs and 7 days for completed jobs and outputs. Cleanup runs at startup and every 10 minutes. |
| `DOCTOOLS_LANE_GENERAL`, `DOCTOOLS_LANE_OFFICE`, `DOCTOOLS_LANE_OCR` | SQLite tracks three general workers, one Office worker and one OCR worker by default. Keep Office serialized. |
| `DOCTOOLS_WORKER_TIMEOUT_MS` | 300,000 ms unless a tool sets its own deadline. On POSIX, cancellation also stops subprocesses before reusing the slot. |

Translation is optional. It sends text to the selected provider and may incur charges. Only enable it for documents you can share. Supply the provider key through the process environment and start with `PDF_ENABLE_TRANSLATION=1 npm start`. The default is `openai:gpt-4o` with `OPENAI_API_KEY`. Set `PPTX_ROLE_TRANSLATE=provider:model` to change it. See [provider settings](lib/ai/agents.config.json). A provider endpoint override such as `LLM_BASE_OPENAI` must point to a trusted service. Tests use local fixtures.

## Verification and publishing

```sh
python -m pip install -r requirements-dev.txt
npx playwright install --with-deps chromium
npm run build
npm run typecheck
npm run lint
npm test
npm run smoke
npm run site:check
python scripts/benchmark_merge.py
```

The release passed 584 tests. Chromium verified six PDF downloads, the editor and the converter. The application serves 110,402 static bytes and 92 paired messages. [The benchmark](scripts/benchmark_merge.py) merges two 96-page PDFs on PyMuPDF 2.3. One warm-up pair preceded seven measured pairs with alternating order. On the test host under load, batching contiguous page ranges reduced median process time from 4,436.5 to 1,103.5 ms (75.1%). Text, rotation, bookmarks, links and 36 dpi renders matched in all runs. Times depend on hardware and input.

`npm run site` builds the static catalogue into `_site/` from [the tool registry](lib/doctools/registry.js) and [the application stylesheet](public/teams.css). The site contains no processing server. With Pages configured for GitHub Actions, publish the default branch using `gh workflow run pages.yml --ref main`. The workflow publishes only the static build.
