# PDF Helper

[繁體中文](README.zh-TW.md) · [Interactive catalogue](https://teddashh.github.io/pdf-helper/) · [Dependencies and references](UPSTREAMS.md)

Edit PDFs in [Page Studio](https://teddashh.github.io/pdf-helper/). Try the illustrated field guide or drop in your files. The static site reads and writes PDFs in your browser. [Install locally](#installation) to run the 40 document tools, including OCR, forms, stamps, visual comparison and Office conversion.

![Page Studio showing six illustrated PDF pages, page controls and print settings](docs/studio.png)

## Page Studio

1. Search for `coast` in the sample and click **Select matches**. Choose **Selection only** and **A4 booklet · left**. Click a sheet side to inspect the pair. Download the PDF, print duplex with short-edge flip and fold.
2. Adding PDFs replaces the sample. Click a page, use the corner checkboxes, Shift-click a range or enter `1, 3-6`. Drag to move a group or use Earlier and Later. Rotate, reverse, duplicate or remove pages. Undo and redo retain up to 50 edits. Switching languages keeps the layout.
3. For two scan stacks, add fronts first and backs second. Choose whether the backs were scanned in reverse. Allow one extra front for a final single-sided sheet. For unequal stacks use the local `pdf-interleave` tool.
4. **Check blanks & duplicates** flags white pages without text and repeated 720 px previews with matching text and geometry. It skips annotated pages. Inspect candidates side by side before selecting and removing them. A low-resolution preview can miss details. Search requires a text layer. Run OCR first for scans.
5. Choose original page size or an A4 or Letter booklet with left or right binding. In the installed app, **Continue with** sends just the composed PDF to the selected tool server. Save your layout first. Navigating away clears browser history for these edits. Job results can reopen in Studio or continue to a compatible tool without another browser upload.

Studio accepts up to 12 files, 60 MiB and 500 pages in total, including retained sources for undo. Clear to start over. Use the dedicated tools for locked PDFs and form fields. Exports rebuild pages and omit internal destinations. Bookmarks and signatures may be lost. Booklets omit annotations. **Page selection and cropping are unsuitable for redaction.** Use the redaction tool to remove confidential content and verify the result.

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

For the next job, send an empty `POST /jobs/{id}/files/{name}/stage` for a completed PDF result. The server checks ownership, filename, size and PDF signature, then makes an independent staged copy. Inspect its metadata with `GET /uploads/{id}`. Pass the returned upload ID in the next job's `uploadIds`. Both endpoints require the original session. An expired result must be regenerated. Insert these commands at the end of `docs/booklet.sh` before the cookie jar is removed.

```sh
next=$(curl -fsS -b "$jar" -X POST "$api/jobs/$job/files/booklet.pdf/stage" | jq -er .id)
curl -fsS -b "$jar" "$api/uploads/$next"
curl -fsS -b "$jar" --json "$(jq -nc --arg id "$next" '{tool:"pdf-wordcount",uploadIds:[$id],options:{}}')" "$api/jobs"
```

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
node scripts/check-chain.js
node scripts/check-studio.js
npm run site:check
python scripts/benchmark_merge.py
```

The release passed 602 tests. Chromium submitted all 27 PDF and 5 conversion tools and read back their files or reports. Pages passed English and Traditional Chinese checks at 320, 390, 768, 1,024 and 1,440 px. The app has 102 message pairs, 120,721 bytes of top-level assets and 5,235,020 bytes in Studio, including the browser engines and font resources.

Each benchmark used one warm-up and seven alternating measured pairs on this host. The values are medians. Other hardware and documents will give different results.

| Operation | Earlier | Current | Output check |
|---|---:|---:|---|
| Rotate one of six visible pages in Chromium | 86.1 ms | 29.1 ms | Reused five thumbnails. All six images matched pixel for pixel. |
| Submit and cancel 40 jobs with 2,500 archived and 100 pending | 176.49 ms | 76.18 ms | Matching job states and ordering with separate SQLite indexes for pending work. |
| Merge two 96-page PDFs on PyMuPDF 2.3 | 4,436.5 ms | 1,103.5 ms | Contiguous inserts preserved text, rotation, bookmarks, links and 36 dpi renders. |

Use a checkout that contains the earlier Studio revision to reproduce the browser comparison.

```sh
node scripts/benchmark_queue.js
before=$(mktemp -d)
git archive 4565aa3 public | tar -x -C "$before"
node scripts/benchmark_studio.js "$before"
```

`npm run site` builds the [catalogue](lib/doctools/registry.js) and the same browser Studio under `_site/`. Preview with `python -m http.server 8000 --bind 127.0.0.1 --directory _site`. The site has no document server. After merging to `main`, publish with `gh workflow run pages.yml --repo teddashh/pdf-helper --ref main`. The manual workflow deploys only the generated static files.

## License and source

The original PDF Helper code in this repository is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (AGPL-3.0-only). Download the [v1.0.0 source](https://github.com/teddashh/pdf-helper/tree/v1.0.0), including build scripts and dependency locks. The local tools and the static demo link to that source. When deploying a modified version, update those links to offer the corresponding source of your version.

Bundled third-party software, fonts and data retain their own licenses. See [third-party notices](UPSTREAMS.md#browser-engines) and the license files distributed with each resource. The license above does not apply to documents you process.
