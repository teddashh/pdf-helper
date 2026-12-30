# PDF Helper

[繁體中文](README.zh-TW.md) · [Interactive catalogue](https://teddashh.github.io/pdf-helper/) · [Dependencies and references](UPSTREAMS.md)

Open [Page Studio](https://teddashh.github.io/pdf-helper/) on GitHub Pages to edit PDFs directly in your browser. Try the illustrated field guide or drop in your files. [Install the single-user toolkit](#installation) to run 46 tools locally, including OCR, forms, stamps, visual comparison and Office conversion.

> **Acknowledgments**
>
> Thank you to [Jason Tools Document Toolbox](https://github.com/jasoncheng7115/jt-doc-tools) (jt-doc-tools, AGPL-3.0) for sharing the source code. PDF Helper draws on the project's five tool categories and several feature ideas. We adapted its code for hidden image detection and image-only copies in the local **Hidden content scan** tool. Both modules retain their source notices and AGPL-3.0 license. See [UPSTREAMS.md](UPSTREAMS.md#jason-tools) for the original files and our changes.

![Page Studio showing six illustrated PDF pages, page controls and print settings](docs/studio.png)

## Edit a page, process a batch or check a submission

In **Page Studio**, press Ctrl+K or ⌘K to find an action or enter a page number. Select one page and choose **Annotate & sign**. Draw a signature, place text, highlight, outline a region or move a layer. Undo a stroke inside the editor or undo the entire edit after applying it. Save a project to edit individual layers later. PDF downloads preserve the source text and add a visual overlay. A drawn signature has no digital certificate. Covering text leaves it readable underneath.

**Split & name** can use bookmarks, text, blank separators, a specific QR code or a Patch T sheet. Check the page map and download a part or grouped ZIPs. Each ZIP holds up to 12 parts and 60 MiB. QR decoding and markup work in the browser, including on Pages.

For an **Image-only copy**, choose a range, rotate or annotate the pages, then pick the original size, handout or booklet layout. The browser renders each slot locally at up to 144 DPI with a 4,096 pixel long-edge limit. Visible information can still be read by people and OCR. Redact sensitive text first and review the result. For PDFs with optional layers, use this copy mode. Ordinary export stops to avoid revealing hidden layers.

### Make a seal or signature

**In the browser** open the [seal comparison](https://teddashh.github.io/pdf-helper/#seals) and choose **Use this style**, or choose **Seal & signature** in Studio.

1. Enter 1–4 characters. Pick the shape, carving, reading order and ink. Alternatively, choose **Typed signature** for a font rendering or **Handwritten** to draw, adjust stroke width and undo.
2. The optional **Date mark** supports Gregorian and ROC dates, a 24-hour clock and size adjustment. Leave the value blank to use local time when downloading or placing the mark.
3. Save a transparent PNG, or select **Open my PDF** or use the current document. Choose a page and click **Position on PDF**. Drag the layer, adjust its width, apply and download. Save a project to keep layers editable.

Your PDF, text and strokes stay in this browser. The first use of a typeface fetches its font from the same site. Missing characters are listed with their Unicode values. Drawing requires no font. Keep the full-resolution PNG for reuse. Projects store a bounded monochrome mask. Projects and enabled local drafts include the original documents and artwork, so keep them private.

**Choose a typeface**　[Compare ten impressions](https://teddashh.github.io/pdf-helper/#seals) of 春日平安 in square and round, with red lettering or transparent cutouts. Select **Use this style** and enter a name. Seven faces can render 陳小明印. The picker flags 陳 as missing in Jingfeng. No other font fills in for missing characters.

| Look | Typefaces |
|---|---|
| Seal script | Studio starts with Shuowen Jiezi (`shuowen`). Try LXGW Seal (`lxgwseal`) or Jingfeng Zhongshan (`jingfeng`). Check each historical form against the intended text. |
| Legible regular script | BopoKai (`bopokai`), LXGW WenKai TC (`wenkai`) or Ma Shan Zheng (`mashan`). The installed tool and API retain WenKai as the default. |
| Broad strokes and flared ends | Mobo Li (`mobo`) is a modern clerical interpretation drawn from stroke centerlines. |
| Brush or signature | Bakudai (`bakudai`), ChenYuluoyan (`chenyu`) or Zhi Mang Xing (`zhimang`). |

Shuowen Jiezi credit · 數位發展部，CNS11643中文標準交換碼全字庫網站，https://www.cns11643.gov.tw。 See [sources and licenses](UPSTREAMS.md#seal-and-signature-fonts).

**Measurement**　In nine alternating warm Chromium pairs rendering 春日平安, reusing the ink texture reduced median rendering from 76 to 30 ms, excluding font downloads. Five pairs of PNG files matched byte for byte. Typing four characters separately on a simulated slow connection requested the same font once, down from four requests.

Choose an installed tool below. Download the transparent PNG or click once to carry it into **Stamp & signature** (`pdf-stamp`) or **Straddle seal** (`pdf-seam-stamp`), then add the PDF. Use only authorized artwork and keep reusable images private.

| Tool | What to do |
|---|---|
| [Make a seal](http://127.0.0.1:3000/apps/doctools#seal-generate) | Enter 1–4 characters. Choose a square or circle, columns or rows, and fresh or weathered ink. White letters are transparent cutouts that show the page beneath. Red letters have a red frame. |
| [Type a signature](http://127.0.0.1:3000/apps/doctools#sign-type) | Enter a name of up to 32 characters to make a font signature. Seals and typed signatures share ten bundled typefaces. Switch fonts if a character is missing. |
| [Draw a signature](http://127.0.0.1:3000/apps/doctools#sign-draw) | Write with a mouse, pen or finger. The tool trims the transparent margins. |

For `陳小明印`, columns read down from the right (top row `明陳`, bottom row `印小`). Rows read from the left (`陳小` above `明印`). Set pages, position and width for ordinary stamping. A straddle seal divides one image across the page edges of one PDF. Reduce pages per seal if the strips are too narrow.

**Date mark** is off by default. Add it once, either when making the image or applying it to the PDF. Leave the value blank for local time at execution, or enter a Gregorian date like `2026-12-29` or `2026-12-29T14:30`. The ROC calendar displays the latter as `115/12/29 14:30`. The date mark scales, rotates and splits with the artwork. These images provide no verification of identity or time.

### Batch downloads

Choose multiple documents in `pdf-compress`, `pdf-stamp` or `deident` to apply the same settings to each. Each batch accepts up to 12 documents and 500 PDF pages. The 60 MiB input limit includes one shared image for stamping. Outputs have a separate 60 MiB limit before ZIP compression. Check the per-file report. Only successes appear in the ZIP. A preview or a batch with no successes produces no ZIP.

`deident` can mix PDFs with TXT, CSV, MD, JSON and XML files. Each text file produces a separate UTF-8 `.txt` with a BOM. To keep selected PDF matches using preview codes, reuse the same files in the same order.

### Installed tools

Use the compact catalogue to hide descriptions while keeping warnings visible. The following options work with the local job API below.

| Goal | Tool and options | Verify before sharing |
|---|---|---|
| Recover Excel tables | `pdf-to-doc` with `{"target":"xlsx","pages":"1,3","numbers":true}` | One sheet per ruled table with selectable text. Leading zeros and formula-like strings stay text. Run OCR first on scans. |
| Edit slide text | `pdf-to-doc` with `{"target":"pptx","editableText":true,"notes":false}` | Font and placement may vary. The report identifies pages kept as pictures without notes when visibility is uncertain. |
| Pick attachments | List them in **Extract PDF content** and select files, or use `pdf-extract` with `{"take":"attachments","mode":"save","attachmentNumbers":"1,3-5"}` | On a single PDF, blank means all. Use `strip` to remove document attachments from a copy. Ambiguous associations block removal. Annotation files may remain. |
| Share visible pages | `pdf-hidden-scan` with `{"shareCopy":true,"dpi":144}` | The installed worker reopens the output and reports counts only. Search, signatures, links and original attachments are lost. Handle encrypted files separately. |
| Repair a photograph | `scan-repair` with `{"perspective":"auto","proof":true}` | Drag the four corners for manual correction. Check the comparison before accepting. |
| Read a long scan | `pdf-ocr` with `{"pages":"201-212"}` | Inspect page text and confidence. Retry the ranges in the report. Each file has 500 page attempts within a shared 26-minute job budget. |
| Match revisions after an insertion | `pdf-visual-diff` with `{"anchors":"1=2, 3=4"}` | Compare the excerpts and images. Use `{"align":false}` for positional comparison. |
| Fill a template | `pdf-fill` with one PDF and UTF-8 CSV or JSON, `{"mapping":["name=Customer"],"previewRow":2}` | Supply exact radio export values. Review the sample and row results before setting `"batch":"zip"`. Invalid rows block the archive. Limits are 250 records, 2 MiB of data and 2,500 pages. |
| Remove sensitive text | `deident` with `{"preview":true}`, then the **Redact & check** workflow | Review hits and exceptions. Recheck the output with `submission-check`. Inspect images, missed text, attachments and forms by hand. |
| Inspect unused images | `pdf-hidden-scan` with `{"thumbnails":true}` | Previews may contain private material. Removal requires `"removeImages":true` and checks page renders again. Keep the original. |
| Tile a logo | `pdf-watermark` with one image and PDFs, `{"mode":"image","layout":"tiled","size_mm":40,"gap_mm":20}` | `"flatten":true` makes every page a picture, including pages outside the watermark range. Text search, links and form interactivity are lost. |

### Check a cropped or redacted file

Run **Hidden content scan** on the installed app before sharing. The report counts characters, images and drawings outside each crop box and lists images whose original pixels extend past a clipping path. Image checks use sampling. Small or low-contrast details can be missed. If inspection is incomplete, split the file and check again.

**Remove hidden images** leaves partially visible pictures intact. To discard the original objects, export an **image-only copy** and check every page. OCR can still read visible content. Editor and batch redactions also clear stale embedded page thumbnails.

## Page Studio

1. Search for `coast` in the sample and click **Select matches**. Choose **Selection only** and **A4 booklet · left**. Click a sheet side to inspect the pair. Download the PDF, print duplex with short-edge flip and fold.
2. Adding PDFs replaces the sample. Click a page, use the corner checkboxes, Shift-click a range or enter `1, 3-6`. Drag to move a group or use Earlier and Later. Rotate, reverse, duplicate or remove pages. Undo and redo retain up to 50 edits. Switching languages keeps the layout.
3. For two scan stacks, add fronts first and backs second. Choose whether the backs were scanned in reverse. Allow one extra front for a final single-sided sheet. For unequal stacks use the local `pdf-interleave` tool.
4. **Check blanks & duplicates** flags white pages without text and repeated 720 px previews with matching text and geometry. It skips annotated pages. Inspect candidates side by side before selecting and removing them. A low-resolution preview can miss details. Search requires a text layer. Run OCR first for scans.
5. Select one page and open **Chapter bookmarks** to name it. Use the index to jump to a chapter. With focus on a thumbnail, use the arrow keys, Home or End to move. Hold Shift to extend the selection.
6. Choose **Original size** for individual pages. Studio rebuilds supported internal links and nested bookmarks to pages you keep. If a target appears twice, the first copy receives the link. Choose A4, A3, Letter or Legal for a left or right booklet or a 2, 4, 6 or 9-page handout. Preview a sheet before printing. Booklets and handouts omit navigation and annotations.
7. Use **Save project** to keep an editable `layout.pdfstudio`. **Open project** restores the source files, pages, rotations, chapters, selection, output scope and layout. Undo history starts fresh. A failed import leaves the current layout intact. Cancel opening, inspection or background export without closing the tab.

**Keep projects private.** A project embeds the full original PDF for each source still used, including pages you removed. Export a PDF for distribution. Signatures become invalid when a document is rebuilt. **Never use page selection or cropping for redaction.** Remove sensitive content with a redaction tool and check the output.

Studio accepts up to 12 PDFs, 60 MiB and 500 pages, counting sources kept for undo. Handle locked files and forms with the dedicated tools first.

### From scans to a print-ready PDF

Open **Workflows**. The six-page sample is ready to use. Choose **Rotate & bind**, then **Run workflow**. Compare the same position before and after each step. The booklet has four sides, including two blank slots. Approve it and download the result, or **Append to Studio** and use Undo to remove the addition. Changing the source or starting another run clears the last single-document result.

- **Current document** uses the active page range and layout. Keep **Original size** if you will impose sheets in the workflow. **Choose a batch of separate PDFs** instead starts from each file independently, with up to 12 inputs totalling 60 MiB. Completed outputs share a separate 60 MiB limit. Download ready PDFs together as a ZIP and release finished files to reclaim space. Replace a failed file and choose **Retry unfinished**. A cancelled run keeps completed batch results.
- **Static edition** runs rotation, booklets and 2/4/6/9-up handouts inside your browser. **Installed edition** also offers **Browser only** for the same steps, comparisons and batch ZIPs without server jobs. The tab remembers your choice. Importing a browser-only recipe selects that mode. No recipe can authorize switching to the server. Clear an active batch before switching modes. The default **This server** sends inputs to your own server at run time and adds OCR, paper sizing, page numbers, borders, text watermarks and compression. Start with **Searchable scans** and select the installed OCR languages. Turn off step approval to avoid downloading intermediate PDFs. The server retains intermediate results in job history. If a submission is unconfirmed, check **My jobs** before retrying.
- **Save settings** downloads up to eight ordered steps as JSON. Import validates the entire plan before replacing it. Settings contain no PDF bytes but can include watermark or footer text. The following file runs on both editions.

```json
{"version":1,"steps":[{"tool":"pdf-rotate","options":{"angle":90}},{"tool":"pdf-booklet","options":{"binding":"left","paper":"a4"}}]}
```

### Local recovery

Add a real PDF and expand **Local recovery**. Autosave starts only after **Enable autosave** or **Restore & resume autosave**. Pick 1 hour, 24 hours or 7 days after the last save. The panel reports draft size, expiry and estimated browser space when available. **Delete draft** stops saving and keeps the open document. Expired drafts are cleaned up during use or on the next visit.

One draft lives in IndexedDB per account and browser profile. It contains full source files. Avoid shared devices. This storage is not encrypted by the app. Clearing browser data or losing the standalone owner cookie can prevent recovery. Save a project file for a durable copy. A changed login blocks draft access and handoffs from the old tab. Reload after signing in. Browser-only printing remains available when the installed catalogue times out.

### Continue in the local app

Save the project before leaving. **Continue with** sends the composed PDF to a compatible local tool. Reopen a result in Studio or stage it for another job without uploading it again. Cancel a slow editor load, or use Undo and Redo for up to 50 edits, including text replacements. An interrupted drag rolls back.

**My jobs** pauses refresh in hidden tabs. Failed refreshes retry at increasing intervals up to 30 seconds. Use **Refresh now** to check immediately. If submission times out, check job history before submitting again. Staged inputs remain available while a job waits, runs or finishes cancelling. Expired inputs are eligible for cleanup after the worker exits.

## Installation

Use Node.js 24 and Python 3.14. Once installed, stamping, signing and basic PDF tools work offline without an API key. Skip the first two Debian or Ubuntu commands if you do not need Office conversion or OCR.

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

### Optional PDF/A-2b setup

Install Ghostscript, Java and the veraPDF CLI on Linux. Choose a new installation directory. To reuse a [downloaded installer](UPSTREAMS.md#pdfa-2b), set `VERAPDF_ARCHIVE` to its ZIP path first. Keep `gs`, `java` and `verapdf` on PATH when starting the app.

```sh
sudo apt-get install -y ghostscript openjdk-21-jre-headless curl unzip
mkdir -p "$HOME/.local"
bash scripts/install-verapdf.sh "$HOME/.local/vera"
export PATH="$HOME/.local/vera:$PATH"
npm start
```

Choose one PDF in [PDF to PDF/A-2b](http://127.0.0.1:3000/apps/doctools#pdf-to-pdfa) or **Convert files**. Ghostscript converts locally. Only a file that passes veraPDF’s 2b profile is available as `*-pdfa-2b.pdf`. Keep the original. Conversion invalidates digital signatures and can flatten forms. Review the report, page count and appearance before running **Pre-submission check**. Test with `REQUIRE_PDFA=1 node --test test/pdfa.test.js` and `node scripts/check-pdfa.js`. The latter needs the Chromium setup below.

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

For the next job, send an empty `POST /jobs/{id}/files/{name}/stage` for a completed PDF result. The server checks ownership, filename, size and PDF signature, then makes an independent staged copy. Inspect its metadata with `GET /uploads/{id}`. Pass the returned upload ID in the next job's `uploadIds`. The same staging route accepts PNG results exclusively from `seal-generate`, `sign-type` and `sign-draw`. Use the PNG upload ID alongside the PDF IDs in the next stamp job. Both endpoints require the original session. An expired result must be regenerated. Insert these commands at the end of `docs/booklet.sh` before the cookie jar is removed.

```sh
next=$(curl -fsS -b "$jar" -X POST "$api/jobs/$job/files/booklet.pdf/stage" | jq -er .id)
curl -fsS -b "$jar" "$api/uploads/$next"
curl -fsS -b "$jar" --json "$(jq -nc --arg id "$next" '{tool:"pdf-wordcount",uploadIds:[$id],options:{}}')" "$api/jobs"
```

For example, send this body to `POST /jobs` to make a square seal with an ROC date mark. No upload is needed.

```json
{"tool":"seal-generate","uploadIds":[],"options":{"text":"陳小明印","font":"wenkai","dateMark":"date","dateFormat":"roc","dateValue":"2026-12-29"}}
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

### Optional text services

**Only sentence translation and document Q&A / summary can send text to your chosen provider. Both are independently off by default. With both off, all text stays on your device.** Transmission happens only when you enable and run the corresponding tool. Use documents you can share. Provider charges may apply. Questions and reports also stay in local job history.

Supply your own API key in the process environment and choose one start command below. The default is `openai:gpt-4o` with `OPENAI_API_KEY`. Set `PPTX_ROLE_DOC_ASK` or `PPTX_ROLE_TRANSLATE` independently to `provider:model`. Other [configured providers](lib/ai/agents.config.json) are `anthropic` (`ANTHROPIC_API_KEY`) and `google` (`GOOGLE_API_KEY`). Point endpoint overrides like `LLM_BASE_OPENAI` only at a trusted service. Redirects are refused.

```sh
PDF_ENABLE_DOC_ASK=1 npm start
PDF_ENABLE_TRANSLATION=1 npm start
```

[Document Q&A and summary](http://127.0.0.1:3000/apps/doctools#doc-ask) accepts one PDF. Use `{"mode":"summary","language":"en"}` or `{"mode":"ask","question":"When is payment due?","language":"en"}` (up to 1,000 characters). The tool sends extracted text, PDF page numbers and your question in batches. Long documents can need extra calls to combine answers. If more than 32 batches of up to 12,000 characters are needed, processing stops before transmission. Split the PDF first. The report lists skipped pages without text. Run OCR on scans. The tool checks each excerpt against its PDF page, starting at 1. Verify the model’s interpretation yourself.

## Verification and publishing

```sh
python -m pip install -r requirements-dev.txt
npx playwright install --with-deps chromium
npm run build
npm run typecheck
npm run lint
npm test
npm run smoke
node scripts/check-marks.js
node scripts/check-impression.js
node scripts/check-maker.js
node scripts/check-batch.js
node scripts/browser-doc-ask.js
node scripts/check-chain.js
node scripts/check-editor.js
node scripts/check-studio.js
node scripts/check-drafts.js
node scripts/check-browser-pipeline.js
node scripts/check-workflow.js
node scripts/check-scan.js
node scripts/check-packet.js
node scripts/check-markup.js
node scripts/check-share.js
node scripts/check-attachments.js
node scripts/check-sheets.js
node scripts/check-editable-slides.js
node scripts/check-repair.js
node scripts/check-forms.js
node scripts/check-watermark.js
node scripts/check-recovery.js
node scripts/check-restart.js
npm run site:check
python scripts/benchmark_merge.py
```

Independent checks reopen the PDF, verify navigation and the 24 print layouts, and compare annotated pixels on a rotated duplicate. Browser tests exercise project restoration, QR packet splitting and real downloads at mobile and desktop widths. See the [release](https://github.com/teddashh/pdf-helper/releases/tag/v1.6.1) for the test counts. The benchmarks below were recorded for version 1.2.0.

The two-part scan and print check exercised all nine operations with two uploads, seven server-side handoffs and nine approvals. Downloads matched approved previews byte for byte. Twelve concurrent submissions covered cancellation, a process restart and exact retrieval of a completed PDF.

Each benchmark used one warm-up and seven alternating measured pairs on this host. The values are medians. Other hardware and documents will give different results.

| Operation | Earlier | Current | Output check |
|---|---:|---:|---|
| Select 24 times in a 500-page A4 booklet | 469.0 ms | 42.4 ms | Same page indices, checkboxes, accessibility states and print sides. Only changed tiles update. |
| Repeat a text search for `coast` across 30 pages in Chromium | 166.7 ms | 2.4 ms | Five copies of the field guide returned identical matches. Only text up to 8,192 UTF-16 code units per page is cached. |
| Rotate one of six visible pages in Chromium | 86.1 ms | 29.1 ms | Reused five thumbnails. All six images matched pixel for pixel. |
| Submit and cancel 40 jobs with 2,500 archived and 100 pending | 176.49 ms | 76.18 ms | Matching job states and ordering with separate SQLite indexes for pending work. |
| Merge two 96-page PDFs on PyMuPDF 2.3 | 4,436.5 ms | 1,103.5 ms | Contiguous inserts preserved text, rotation, bookmarks, links and 36 dpi renders. |

Use a checkout that contains the earlier Studio revision to reproduce the browser comparison.

```sh
node scripts/benchmark_queue.js
selection_base=$(mktemp -d)
git archive v1.1.0 public | tar -x -C "$selection_base"
node scripts/benchmark_selection.js "$selection_base"
before=$(mktemp -d)
git archive 4565aa3 public | tar -x -C "$before"
node scripts/benchmark_studio.js "$before"
search_base=$(mktemp -d)
git archive 2c0173b public | tar -x -C "$search_base"
node scripts/benchmark_studio.js "$search_base" --search
```

`npm run site` builds the [catalogue](lib/doctools/registry.js) and the same browser Studio under `_site/`. Preview with `python -m http.server 8000 --bind 127.0.0.1 --directory _site`. The site has no document server. After merging to `main`, publish with `gh workflow run pages.yml --repo teddashh/pdf-helper --ref main`. The manual workflow deploys only the generated static files.

## License and source

The original PDF Helper code in this repository is licensed under the [GNU Affero General Public License version 3 only](LICENSE) (AGPL-3.0-only). Download the [v1.6.1 source](https://github.com/teddashh/pdf-helper/tree/v1.6.1), including build scripts and dependency locks. The local tools and the static demo link to that source. When deploying a modified version, update those links to offer the corresponding source of your version.

Bundled third-party software, fonts and data retain their own licenses. See [third-party notices](UPSTREAMS.md) and the license files distributed with each resource. The license above does not apply to documents you process.
