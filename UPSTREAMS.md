# PDF dependencies and references

Runtime review on 2026-12-26. PDF privacy follow-up on 2026-12-29. The runtime uses released packages. No repository below is a Git submodule. A reference commit records the comparison point, independently of the installed package version.

## Runtime

[requirements.in](requirements.in) lists direct Python dependencies. [requirements.txt](requirements.txt) freezes the tested Python 3.14 environment. [package-lock.json](package-lock.json) pins the Node.js dependency tree.

| Component | Earlier environment | Tested release | Integration |
|---|---|---|---|
| [PyMuPDF](https://github.com/pymupdf/PyMuPDF/releases/tag/2.3) | 1.27.2.3 | 2.3 | Import `pymupdf` directly. Use geometric detection for ruled tables, preserve the earlier API fallback and check page rotations after OCR. |
| [Pillow](https://pypi.org/project/pillow/13.0.0/) | 12.1.1 | 13.0.0 | Image handling, page comparisons and scan compositing. |
| [OpenCV headless](https://pypi.org/project/opencv-python-headless/5.1.0.95/) | 5.0.0.93 | 5.1.0.95 | QR extraction on rotated and multi-receipt inputs. |
| [markdown-it-py](https://pypi.org/project/markdown-it-py/4.4.0/) | 3.x | 4.4.0 | Parse Markdown into the document model. |
| NumPy and pytesseract | Direct imports | 2.5.5 and 0.3.13 | Explicit requirements for image processing and OCR. The Tesseract executable and trained languages are separate. |

PyMuPDF identifies its licensing options in [the upstream project](https://github.com/pymupdf/PyMuPDF#license-and-copyright) and [Artifex licensing information](https://artifex.com/licensing/). Check the applicable dependency terms before redistribution or network deployment. No commercial license or service access is bundled here.

## Seal and signature fonts

The [ten bundled fonts](lib/doctools/fonts/) are shared by the [stamp worker](lib/doctools/py/_marks.py) and [browser renderer](public/studio/impression.mjs). The Pages build copies the unmodified fonts and licenses into `studio/fonts/`. Studio loads only the selected font from its own origin, checks the Unicode mapping and renders locally. No remote font service is used. OFL refers to the SIL Open Font License 1.1. Keep each copyright and license notice with its font. ChenYuluoyan reserves the names 辰宇落雁 and Chenyuluoyan. The following hashes cover the TTF files, with release and internal versions identified where they differ.

| Font and source | Notice | SHA-256 |
|---|---|---|
| [LXGW WenKai TC Medium 1.530](https://github.com/lxgw/LxgwWenkaiTC/releases/tag/v1.530) | [OFL](lib/doctools/fonts/LXGWWenKaiTC-OFL.txt) | `649efd8516f42d36eacc05480d5dbd2713fb28fbd2bbee8ea76fc40875045c49` |
| [ChenYuluoyan 2.0 Thin](https://github.com/Chenyu-otf/chenyuluoyan_thin/releases/tag/v2.0), internal version 2.100 | [OFL](lib/doctools/fonts/ChenYuluoyan-OFL.txt) | `1289e42a6d1ec995d0cb23aee89efc69fc95749fbd54a610057a3e992dc453db` |
| [Ma Shan Zheng Regular 2.003](https://github.com/google/fonts/tree/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/mashanzheng) | [OFL](lib/doctools/fonts/MaShanZheng-OFL.txt) | `6d2546bb189c732a8ca29af9e22457b152387d158aa459e4ac2ce1e51788b7fb` |
| [Zhi Mang Xing Regular 2.001](https://github.com/google/fonts/tree/d50d12f162efc7bde4ce60f64b03949c56c9f317/ofl/zhimangxing) | [OFL](lib/doctools/fonts/ZhiMangXing-OFL.txt) | `644e0cae9b40f0b10ab729a01bd32032e3973bac22be3dccae01bf6ae7fde969` |
| [CNS11643 Shuowen Jiezi 001.000](https://www.cns11643.gov.tw/downloadList.jsp?ID=2&ID2=20) | [OGDL 1.0 and OFL 1.1](lib/doctools/fonts/EBAS-NOTICE.txt) | `e8501dc9747190936a222576c9b0b6f918ff335afa5696c3fda3acba1a9574e2` |
| [LXGW Seal v0.001-alpha.10.8](https://github.com/lxgw/LxgwSeal/releases/tag/v0.001-alpha.10.8) | [OFL](lib/doctools/fonts/LxgwSeal-OFL.txt) | `06100c9d0afd79612dc0cf7ef8ddef997cce4ec22bf7d93f7cf238ca08bac29e` |
| [Jingfeng Zhongshan V3.5 (internal 2.0)](https://github.com/SuperMate-Ai/JFZSKSealScript/releases/tag/V3.5) | [OFL](lib/doctools/fonts/JFZSKSealScript-OFL.txt) | `e54e442249c9f9d3423c32346ce68dc0fa2abc28b8707768217b40127b8882b5` |
| [BopoKai 1.100, BopoDoc v1.5.0](https://github.com/cutecave/bopodoc-font/releases/tag/v1.5.0) | [OFL](lib/doctools/fonts/BopoKai-OFL.txt) | `38c512b307071681a081390b615a23daf450b70592f04cb31f9f83959c2d2a9f` |
| [Mobo Li · Make Me a Hanzi](https://github.com/skishore/makemeahanzi/tree/00a40192cc20ebf7d44fcd2978fba3a72cee798a) | [Arphic Public License 1999](lib/doctools/fonts/ARPHICPL.TXT) | `11fca673ffc375b755073cabbdcc8648ce48b15fe269dc7fe12a3f69ab601600` |
| [Bakudai 1.48](https://github.com/max32002/bakudaifont/tree/f1eb195cfd665d95311f2fd720068ef5b1cf6115) | [OFL](lib/doctools/fonts/Bakudai-OFL.txt) | `19fad0c294f3d3013bdee7471cd5e79015ee7a03acb2c47d9955937fc3dc8e4e` |

數位發展部，CNS11643中文標準交換碼全字庫網站，https://www.cns11643.gov.tw。 See [CNS11643 terms](https://www.cns11643.gov.tw/pageView.jsp?ID=59&la=0&lang=tw). The original Shuowen font is unchanged. Its historical forms have incomplete Unicode correspondence. The [manifest](lib/doctools/fonts/faces.json) excludes mapped characters with empty outlines from the local index and both renderers. The [100-surname sample](test/doctools-marks.test.js) covers 94 names in Shuowen, 47 in Jingfeng, 17 in LXGW Seal and 100 each in BopoKai, WenKai, Mobo Li, Bakudai and ChenYuluoyan. These results apply to this sample only.

Mobo Li is a new interpretation of clerical strokes dated 2026-12-29. It uses only the stroke medians in [graphics.txt](https://github.com/skishore/makemeahanzi/blob/00a40192cc20ebf7d44fcd2978fba3a72cee798a/graphics.txt), derived from Arphic PL KaitiM GB and UKai. Retain [the source notice](lib/doctools/fonts/MoboLi-COPYING.txt) and the unmodified license with the font. The generator builds new contours, stroke terminals and a composite 鄺. The dictionary is unused.

To reproduce the TTF, put the pinned graphics.txt in a scratch directory. With Python 3.13, [fontTools 4.69.1](https://github.com/fonttools/fonttools/blob/main/LICENSE) and [pyclipper 1.4.0](https://github.com/fonttools/pyclipper/blob/main/LICENSE) (both MIT, rebuild only), run [build_mobo.py](scripts/build_mobo.py) in that directory. It verifies the input digest and writes MoboLi-Regular.ttf. Run `python docs/seals/render.py` at the repository root with the normal worker dependencies to regenerate coverage.json and 40 previews.

## PDF/A-2b

The [conversion worker](lib/doctools/py/pdfa.py) runs two optional command-line programs locally. Neither is bundled. See [installation](README.md#optional-pdfa-2b-setup).

- [Ghostscript](https://ghostscript.readthedocs.io/en/latest/VectorDevices.html) uses `pdfwrite` with an sRGB output intent generated by Pillow ImageCms. Tested with Ubuntu amd64 `ghostscript` 10.06.0~dfsg-3ubuntu1.2 (package SHA-256 `072bd72e537233d3e813388879729088eac87dd9d73f8f360008193781268907`). This is a reference build. Use your distribution’s maintained package. The Ubuntu package lists AGPL-3.0-or-later for the core and separate resource terms. Artifex also offers [commercial licensing](https://ghostscript.com/faq/).
- [veraPDF Greenfield CLI 1.30.4](https://software.verapdf.org/releases/1.30/verapdf-greenfield-1.30.4-installer.zip) was tested with OpenJDK 21. The [installer script](scripts/install-verapdf.sh) checks the ZIP against SHA-256 `04415ef3f149526a3048b9889723e81320ddf013bd891bcc7f0f297f3eadcc23`. The [applications](https://github.com/veraPDF/veraPDF-apps) offer GPLv3+ or MPLv2+. The worker requires the [2b validation profile](https://docs.verapdf.org/cli/validation/) to pass on the exact output before publishing it.

## Browser engines

Studio loads these files from the same origin under `public/studio/vendor/`. Browser editing uses no CDN. The illustrated [sample](public/studio/sample.pdf) is generated by [scripts/sample.py](scripts/sample.py).

| Package | Files and role | License |
|---|---|---|
| [pdfjs-dist 6.5.438](https://www.npmjs.com/package/pdfjs-dist/v/6.5.438) | PDF.js viewer core, worker, character maps, standard fonts, ICC profiles and decoder resources. Renders on demand, with at most two thumbnail paints in flight. | [Apache 2.0](public/studio/vendor/LICENSE-pdfjs) and included resource notices |
| [pdf-lib 1.17.1](https://www.npmjs.com/package/pdf-lib/v/1.17.1) | The ESM distribution copies grouped source pages and draws booklet sheets without rasterizing text. Internal page destinations are removed before copying. | [MIT](public/studio/vendor/LICENSE-pdf-lib.md) |

Keep the [character map notice](public/studio/vendor/cmaps/LICENSE), [ICC profile terms](public/studio/vendor/iccs/LICENSE), [Foxit](public/studio/vendor/standard_fonts/LICENSE_FOXIT) and [Liberation](public/studio/vendor/standard_fonts/LICENSE_LIBERATION) font licenses with the files. The [WebAssembly directory](public/studio/vendor/wasm/) includes the OpenJPEG, JBIG2, QCMS and QuickJS license files and their PDF.js adapter notices. The static build copies these resources and notices together.

For each upgrade, fetch the pinned npm tarball with `npm pack --ignore-scripts` and compare its SHA-512 integrity to `npm view <package>@<version> dist.integrity`. Update the matching worker and resource files together. Run the export regression for linked appendices and the Studio browser checks in both server and static modes.

## Jason Tools

Thank you to [Jason Tools 文件工具箱 (jt-doc-tools)](https://github.com/jasoncheng7115/jt-doc-tools) for the five tool categories and ideas for several document workflows. PDF Helper also uses two adaptations of its AGPL-3.0 code in the installed **Hidden content scan** tool. Both files retain the upstream references, license identifiers and change notes.

| PDF Helper module | Upstream source | What changed |
|---|---|---|
| [Hidden image inspection](lib/doctools/py/pdf_hidden_images.py) | [JT Doc Tools 1.17.97](https://github.com/jasoncheng7115/jt-doc-tools/blob/cb41f55b310c8a5252dd6bd42972bcec9fcca599/app/core/pdf_hidden_images.py) and [1.18.0 clipping changes](https://github.com/jasoncheng7115/jt-doc-tools/compare/cb41f55b310c8a5252dd6bd42972bcec9fcca599...5ab04431876da69fd7740ad415aeaa85f4d31db7) | Made path tracking optional, bounded inspection work and adapted PyMuPDF imports and local file handling. |
| [Image-only copies](lib/doctools/py/pdf_flatten.py) | [JT Doc Tools 1.17.97](https://github.com/jasoncheng7115/jt-doc-tools/blob/cb41f55b310c8a5252dd6bd42972bcec9fcca599/app/core/pdf_flatten.py) | Added resource limits and adapted PyMuPDF imports and local file handling for page rendering. |

The scanner checks repeated image placements, clipping paths and form boundaries. The [crop inspector](lib/doctools/py/pdf_crop_audit.py) measures page margins on disposable copies. These findings are advisory. Image removal stays limited to fully hidden resources.

## Feature comparisons

[pdfcraft #11418](https://github.com/storytold/pdfcraft/pull/11418) prompted a regression test for stale PDF page thumbnails. Both editing and batch redaction now discard old thumbnail references, including shared references on other pages. Tests reopen the saved document and check both recovered resources and visible artwork. [Stirling-PDF #9209](https://github.com/Stirling-Tools/Stirling-PDF/pull/9209) informed the rotation checks. [BentoPDF #1051](https://github.com/alam00000/bentopdf/pull/1051) was compared with the existing per-page scan repair path.

[jsQR 1.4.0](https://www.npmjs.com/package/jsqr/v/1.4.0) powers the isolated QR worker. The [decoder](public/studio/vendor/jsQR.js) has SHA-256 `bc40c8a15196236b2314db0856f72ca0b49980cd5413b8c852a7349f5fee0859` and an [Apache-2.0 license](public/studio/vendor/LICENSE-jsQR).

The following projects provided implementation comparisons. The Studio workflow uses a constrained operation list, page references are remapped on export and the browser worker owns the output file.

| Project | Default branch commit | Comparison point |
|---|---|---|
| [storytold/pdfcraft](https://github.com/storytold/pdfcraft) | `82d2a9414b99` | Command routing and carrying links and bookmarks across imports |
| [Stirling-Tools/Stirling-PDF](https://github.com/Stirling-Tools/Stirling-PDF) | `affceefd8c75` | Grouping PDF operations and showing required capabilities |
| [alam00000/bentopdf](https://github.com/alam00000/bentopdf) | `e31d002bd77b` | Searchable catalogue and local processing |
| [pdfarranger/pdfarranger](https://github.com/pdfarranger/pdfarranger) | `086de613894a` | Page order, rotations and splitting spreads |
| [torakiki/pdfsam](https://github.com/torakiki/pdfsam) | `bb49b8710d16` | Alternating front and back scan stacks |
| [pdfcpu/pdfcpu](https://github.com/pdfcpu/pdfcpu) | `a21a372de686` | Booklet imposition and sheet layout |
| [qpdf/qpdf](https://github.com/qpdf/qpdf) | `007cd91a12f3` | Page selection and structural inspection |
| [ocrmypdf/OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) | `67f3b3d512a5` | OCR orientation and searchable text |
| [vslavik/diff-pdf](https://github.com/vslavik/diff-pdf) | `26181db40f57` | Visual comparison and highlighted changes |
| [pymupdf/PyMuPDF](https://github.com/pymupdf/PyMuPDF) | `cd8be6339b0a` | Rendering, document editing and contiguous page insertion |
| [py-pdf/pypdf](https://github.com/py-pdf/pypdf) | `efd8b5e46d40` | Page selection, merging and metadata |
| [pdfme/pdfme](https://github.com/pdfme/pdfme) | `272f7dce3b0f` | Form fields and document generation |
| [LibreOffice/core](https://github.com/LibreOffice/core) | `b45288a16f14` | Headless Office conversion |
| [tesseract-ocr/tesseract](https://github.com/tesseract-ocr/tesseract) | `86c6c547f937` | OCR language packs |
| [Hopding/pdf-lib](https://github.com/Hopding/pdf-lib) | `93dd36e85aa6` | Browser-facing document manipulation |
| [mozilla/pdf.js](https://github.com/mozilla/pdf.js) | `720481433193` | Page rendering and navigation |


## 1.2.0 integration checks

Checked 16 comparison repositories. Recent changes included PDF.js accessibility tests, pypdf clipping, OCRmyPDF 17.16, LibreOffice HTML import and Stirling PDF dependencies. These projects inform feature comparisons. The nine direct Python packages, pdf-lib and pdfjs-dist matched their released versions at inspection. The development toolchain now runs ESLint 10 with its recommended rules.

[Workflow validation](public/studio/pipeline.mjs) restricts each operation to one PDF input and one output. The [browser implementation](public/studio/browser-pipeline.mjs) uses the same page plan and assembly worker as direct export. Installed workflows stage intermediate results under the current owner. A request using `X-Studio-Scope` must match the signed-in owner. The header never grants access. `GET /api/apps/doctools/studio-scope` returns 204 for a match. Browser drafts never travel with that check.

The [scan test](scripts/check-scan.js) checks OCR text, page geometry, numbering, watermark, border pixels, compression and download bytes. The [restart test](scripts/check-restart.js) checks interrupted work in a fresh process using the same temporary SQLite database. Python zipfile independently checks the browser archive format.

## 1.1.0 integration checks

All nine direct Python dependencies matched their published releases on the review date. The installed versions of PDF.js and pdf-lib remain pinned. Changes to the comparison branches covered BentoPDF contributor paperwork, OCRmyPDF text quality experiments, PyMuPDF builds and diagnostics, pypdf image decoding and LibreOffice accessibility. These branch tips are comparison points. The runtime uses the released packages above.

Studio uses PDF.js for preview and text extraction. A dedicated browser worker uses pdf-lib to rebuild internal destinations and nested bookmarks for original-size output. Preview and print export share the same sheet plan. A separate reader checked all 24 paper and layout combinations. Browser tests exercise project recovery, editor cancellation, output downloads and transfer to the job queue.

[Pillow advisory GHSA-rr9w-vmjp-9cg9](https://github.com/advisories/GHSA-rr9w-vmjp-9cg9) lists 13.0.0 as affected and lists no patched version. The application does not call the affected ImageMath operations. The advisory remains open.

## Rechecking releases

Compare the package lockfiles in a disposable environment. Rebuild the catalogue, then run the [verification commands](README.md#verification-and-publishing), including the local HTTP and browser checks. Compare extracted text, link targets, rotation, bookmarks and rendered pages when changing the merge path. Job IDs and tool IDs must remain stable across upgrades.
