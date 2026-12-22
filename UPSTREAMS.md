# PDF dependencies and references

Reviewed on 2026-12-22. The runtime uses released packages. No repository below is a Git submodule. A reference commit records the comparison point, independently of the installed package version.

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

## Feature comparisons

The original toolbox reference, [jt-doc-tools v1.17.87](https://github.com/jasoncheng7115/jt-doc-tools/commit/0790af6f7e06df8315411efcbcb2b508ce3b3433), added language and layout changes. Its document platform runs a different server and frontend. PDF Helper has independent local workers, input checks, cancellation, a bilingual switch and narrow-screen regression tests. Its job runner does not provide the upstream platform's optional antivirus service, operating-system sandbox or multi-user workspace. Treat untrusted documents accordingly.

The following public repositories were active or unarchived at inspection. The new tools use the existing Python worker interface and renderer. No code, interface assets or server components were copied from reference applications.

| Project | Default branch commit | Comparison point |
|---|---|---|
| [Stirling-Tools/Stirling-PDF](https://github.com/Stirling-Tools/Stirling-PDF) | `cb1274f4d695` | Grouping PDF operations and showing required capabilities |
| [alam00000/bentopdf](https://github.com/alam00000/bentopdf) | `892157b8dc04` | Searchable catalogue and local processing |
| [pdfarranger/pdfarranger](https://github.com/pdfarranger/pdfarranger) | `086de613894a` | Page order, rotations and splitting spreads |
| [torakiki/pdfsam](https://github.com/torakiki/pdfsam) | `bb49b8710d16` | Alternating front and back scan stacks |
| [pdfcpu/pdfcpu](https://github.com/pdfcpu/pdfcpu) | `a21a372de686` | Booklet imposition and sheet layout |
| [qpdf/qpdf](https://github.com/qpdf/qpdf) | `007cd91a12f3` | Page selection and structural inspection |
| [ocrmypdf/OCRmyPDF](https://github.com/ocrmypdf/OCRmyPDF) | `aa861978b181` | OCR orientation and searchable text |
| [vslavik/diff-pdf](https://github.com/vslavik/diff-pdf) | `26181db40f57` | Visual comparison and highlighted changes |
| [pymupdf/PyMuPDF](https://github.com/pymupdf/PyMuPDF) | `7a7fabc4efbd` | Rendering, document editing and contiguous page insertion |
| [py-pdf/pypdf](https://github.com/py-pdf/pypdf) | `21e7f851b92b` | Page selection, merging and metadata |
| [pdfme/pdfme](https://github.com/pdfme/pdfme) | `272f7dce3b0f` | Form fields and document generation |
| [LibreOffice/core](https://github.com/LibreOffice/core) | `6eb08a97e771` | Headless Office conversion |
| [tesseract-ocr/tesseract](https://github.com/tesseract-ocr/tesseract) | `86c6c547f937` | OCR language packs |
| [Hopding/pdf-lib](https://github.com/Hopding/pdf-lib) | `93dd36e85aa6` | Browser-facing document manipulation |
| [mozilla/pdf.js](https://github.com/mozilla/pdf.js) | `fee7cd0a70f9` | Page rendering and navigation |


## Rechecking releases

Compare the package lockfiles in a disposable environment. Rebuild the catalogue, then run the [verification commands](README.md#verification-and-publishing), including the local HTTP and browser checks. Compare extracted text, link targets, rotation, bookmarks and rendered pages when changing the merge path. Job IDs and tool IDs must remain stable across upgrades.
