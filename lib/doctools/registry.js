"use strict";

// The document toolbox catalogue.
//
// One entry per tool, in the order the portal shows them. Every tool is listed
// from the start — including the ones not built yet — so the catalogue doubles
// as the roadmap and the UI can show an honest "under development" pill instead
// of silently omitting things.
//
// Fields:
//   id        stable slug, used in URLs and job rows; never renumber
//   category  one of CATEGORIES below
//   en / zh   display name; desc.en / desc.zh a one-line explanation
//   accepts   upload kinds this tool takes (see doctools/uploads.js sniff())
//   multiple  true if it operates on a set of files rather than one
//   lane      job queue lane: general | office | ocr
//   needs     external capabilities required: office | ocr | llm | data | pdfa
//   worker    { script, op } when implemented; absent while `ready` is false
//   ready     false until the tool actually works end to end
//   options   form schema the browser renders, so a new tool needs no UI code:
//             { key, type: select|number|text|password|lines|checkbox, en, zh, default,
//               choices?, min?, max?, placeholder?, placeholderBy?, placeholderByKind?,
//               showIf?, showIfAny?, hideIf?,
//               required?, singleOnly?, multipleOnly? }
//             `showIf: { mode: "every" }` hides the field unless that value is
//             chosen; `lines` collects a textarea into an array of strings,
//             split on newlines and semicolons and trimmed -- unless the
//             field sets `verbatim`, which keeps each line as typed.

const CATEGORIES = [
  { id: "form", en: "Forms & stamping", zh: "填單用印" },
  { id: "edit", en: "File editing", zh: "檔案編輯" },
  { id: "content", en: "Content processing", zh: "內容處理" },
  { id: "convert", en: "Format conversion", zh: "格式轉換" },
  { id: "security", en: "Security & privacy", zh: "資安處理" },
];

// Two assistants gather the tools that belong to one job of work, so the portal
// offers a door rather than a wall of cards. Membership lives here rather than
// on each tool because what belongs together is a statement about the set.
const SUITES = [
  {
    id: "pdf",
    en: "PDF Editing Assistant",
    zh: "PDF 編輯小幫手",
    desc: {
      en: "Fill, stamp, merge, split, protect and read PDFs.",
      zh: "填單、用印、合併、分割、保護與讀取 PDF。",
    },
    tools: [
      "pdf-fill", "seal-generate", "sign-type", "sign-draw", "pdf-stamp", "pdf-seam-stamp", "pdf-watermark",
      "pdf-merge", "pdf-pages", "pdf-rotate", "pdf-editor", "pdf-pageno",
      "pdf-nup", "pdf-border", "pdf-page-size", "pdf-bookmark", "pdf-compress",
      "scan-merge", "scan-repair", "pdf-visual-diff", "pdf-clean-pages",
      "pdf-booklet", "pdf-interleave", "pdf-split-spreads",
      "pdf-extract", "pdf-annotations", "pdf-ocr", "pdf-wordcount",
      "pdf-password", "pdf-metadata", "pdf-hidden-scan",
    ],
  },
  {
    id: "convert",
    en: "Document Conversion Assistant",
    zh: "文件轉檔小幫手",
    desc: {
      en: "Drop a file and pick what it should become.",
      zh: "丟進檔案，選擇要轉成什麼格式。",
    },
    tools: ["office-convert", "pdf-to-image", "image-to-pdf", "pdf-to-doc", "pdf-to-pdfa", "markdown-to-doc"],
  },
];

const SUITE_OF = new Map(
  SUITES.flatMap((suite) => suite.tools.map((id) => [id, suite.id]))
);

const PDF = ["pdf"];
const IMAGES = ["png", "jpg", "gif", "bmp", "tif", "webp"];
// Batch tools list documents in the first input group and shared assets
// (one stamp image) after it. All uploads count toward the same byte budget.
const BATCH_BYTES = 60 * 1024 * 1024;
const OFFICE = ["docx", "xlsx", "pptx", "odt", "ods", "odp", "doc", "xls", "ppt", "rtf"];
const TEXTISH = ["txt", "csv", "md", "json", "xml"];
// The plain formats LibreOffice knows how to lay out. It has no idea what to do
// with JSON or XML, so a tool that converts rather than reads must not offer them.
const LAYABLE_TEXT = ["txt", "csv", "md"];

// The two de-identification tools drive the same worker, so they have to offer
// the same choices; sharing the fields is what stops the two forms drifting.
const DETECT = {
  key: "detect",
  type: "multi",
  en: "Look for",
  zh: "偵測項目",
  default: ["id", "vat", "card", "mobile", "phone", "email"],
  choices: [
    { value: "id", en: "National ID", zh: "身分證字號" },
    { value: "vat", en: "Company number", zh: "統一編號" },
    { value: "card", en: "Payment card", zh: "信用卡號" },
    { value: "mobile", en: "Mobile number", zh: "手機號碼" },
    { value: "phone", en: "Landline", zh: "市話號碼" },
    { value: "email", en: "Email address", zh: "電子郵件" },
    { value: "address", en: "Address", zh: "地址" },
    { value: "passport", en: "Passport number", zh: "護照號碼" },
    { value: "plate", en: "Vehicle plate", zh: "車牌號碼" },
  ],
};

const STYLE = {
  key: "style",
  type: "select",
  en: "Replace with",
  zh: "取代方式",
  default: "mask",
  choices: [
    { value: "mask", en: "Stars, keeping the first and last few", zh: "星號，保留頭尾數碼" },
    { value: "label", en: "What kind of data it was", zh: "資料類型標示" },
    { value: "remove", en: "Nothing", zh: "直接刪除" },
  ],
};

const DATE_FIELDS = [
  { key: "dateMark", type: "select", en: "Date mark", zh: "日期標記", default: "none", choices: [
    { value: "none", en: "Off", zh: "不上日期" },
    { value: "date", en: "Date", zh: "日期" },
    { value: "datetime", en: "Date and time (24 h)", zh: "日期＋時間（24 小時制）" },
  ] },
  { key: "dateFormat", type: "select", en: "Calendar", zh: "日期格式", default: "gregorian",
    hideIf: { dateMark: "none" }, choices: [
      { value: "gregorian", en: "Gregorian · 2026-12-29", zh: "西元 · 2026-12-29" },
      { value: "roc", en: "ROC · 115/12/29", zh: "民國 · 115/12/29" },
    ] },
  { key: "dateValue", type: "text", en: "Custom date (leave blank for local time when you run)", zh: "指定日期（留白使用執行當下的本機時間）",
    hideIf: { dateMark: "none" }, maxLength: 16 },
  { key: "dateSize", type: "number", en: "Date size (% of image width)", zh: "日期字級（圖寬百分比）",
    default: 6, min: 3, max: 10, hideIf: { dateMark: "none" } },
];

const MARK_FONT = {
  key: "font", type: "select", en: "Typeface", zh: "字型", default: "wenkai",
  choices: [
    { value: "wenkai", en: "LXGW WenKai TC · regular script", zh: "霞鶩文楷 TC・繁中楷書" },
    { value: "chenyu", en: "ChenYuluoyan · thin pen", zh: "辰宇落雁體・繁中細筆" },
    { value: "mashan", en: "Ma Shan Zheng · brush", zh: "馬善政毛筆楷書" },
    { value: "zhimang", en: "Zhi Mang Xing · running script", zh: "志莽行書" },
  ],
};
const MARK_NAME = { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "signature.png" };

const TOOLS = [
  // --- 填單用印 ------------------------------------------------------------
  {
    id: "pdf-fill",
    category: "form",
    en: "Fill in a form",
    zh: "填寫表單",
    desc: {
      en: "Inspect fields, fill one PDF or make a ZIP of personalised forms using CSV or JSON.",
      zh: "列出欄位、填寫一份 PDF，或以 CSV、JSON 批次填表並下載 ZIP。",
    },
    accepts: [...PDF, "csv", "json"],
    multiple: true,
    inputs: {
      en: "Choose one PDF form. For a batch, add UTF-8 CSV with headers or a JSON array of objects (up to 250 records, 2 MiB).",
      zh: "選一份 PDF 表單。批次填寫時另加含標題列的 UTF-8 CSV 或 JSON 物件陣列（最多 250 筆，2 MiB）。",
      groups: [{ kinds: PDF, count: 1 }, { kinds: ["csv", "json"], max: 1 }],
    },
    worker: { script: "pdf_form.py", op: "fill" },
    // The first run is deliberately a discovery pass: its field list matters
    // more than the copy it also produces.
    reportPrimary: true,
    ready: true,
    options: [
      {
        key: "batch", type: "select", multipleOnly: true, default: "preview",
        en: "Batch output", zh: "批次輸出",
        choices: [
          { value: "preview", en: "Validate all rows and preview one PDF", zh: "檢查所有資料並試填一筆" },
          { value: "zip", en: "Create ZIP if all rows pass", zh: "所有資料通過後產生 ZIP" },
        ],
      },
      { key: "previewRow", type: "number", multipleOnly: true, min: 1, max: 250, default: 1,
        en: "Record to preview (first data row is 1)", zh: "試填第幾筆（不含標題列）", showIf: { batch: "preview" } },
      { key: "mapping", type: "lines", multipleOnly: true, verbatim: true,
        en: "PDF field = data column, one per line. Matching names connect automatically.",
        zh: "PDF 欄位 = 資料欄，每行一組。同名自動對應，先試填即可查看欄位。", placeholder: "name = 姓名" },
      {
        key: "values",
        singleOnly: true,
        type: "lines",
        verbatim: true,
        en: "What to fill in, one 'field = value' per line",
        zh: "填寫內容，每行一個「欄位 = 內容」",
        placeholder: "run it once with this empty to see the field names",
      },
      {
        key: "flatten",
        type: "checkbox",
        en: "Lock the answers so the form can no longer be edited",
        zh: "鎖定答案，使表單無法再被修改",
        default: false,
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "filled.pdf",
        singleOnly: true, batchIf: { batch: "zip" }, placeholderBy: { batch: { zip: "forms.zip" } } },
    ],
  },
  {
    id: "seal-generate", category: "form", en: "Make a seal", zh: "製作印章",
    desc: {
      en: "Set one to four characters in red ink. Save the transparent PNG or use it on a PDF.",
      zh: "輸入一至四個字，選擇印面與印泥質感。可下載透明底 PNG 或接著替 PDF 用印。",
    },
    accepts: [], worker: { script: "pdf_stamp.py", op: "seal-generate" }, ready: true,
    options: [
      { key: "text", type: "text", en: "Seal text (1–4 characters)", zh: "印文（1 至 4 字）", required: true, maxLength: 4, placeholder: "陳小明印" },
      MARK_FONT,
      { key: "shape", type: "select", en: "Shape", zh: "形狀", default: "square", choices: [
        { value: "square", en: "Square", zh: "方章" }, { value: "round", en: "Round", zh: "圓章" },
      ] },
      { key: "style", type: "select", en: "Carving", zh: "印文樣式", default: "white", choices: [
        { value: "white", en: "White cutouts in red", zh: "白文・紅底留白" },
        { value: "red", en: "Red letters and frame", zh: "朱文・紅字紅框" },
      ] },
      { key: "order", type: "select", en: "Reading order", zh: "排列方式", default: "columns", choices: [
        { value: "columns", en: "Columns, right to left", zh: "直排・由右至左" },
        { value: "rows", en: "Rows, left to right", zh: "橫排・由左至右" },
      ] },
      { key: "texture", type: "select", en: "Ink impression", zh: "印泥質感", default: "fresh", choices: [
        { value: "fresh", en: "Fresh ink", zh: "飽滿" }, { value: "worn", en: "Weathered", zh: "斑駁" },
      ] },
      ...DATE_FIELDS, { ...MARK_NAME, placeholder: "seal.png" },
    ],
  },
  {
    id: "sign-type", category: "form", en: "Type a signature", zh: "打字簽名",
    desc: {
      en: "A font signature made from your name. Save a transparent PNG or use it on a PDF.",
      zh: "輸入姓名，使用選定的字型製作字型簽名。可下載透明底 PNG 或接著替 PDF 用印。",
    },
    accepts: [], worker: { script: "pdf_stamp.py", op: "sign-type" }, ready: true,
    options: [
      { key: "text", type: "text", en: "Name", zh: "姓名", required: true, maxLength: 32, placeholder: "陳小明" },
      MARK_FONT, ...DATE_FIELDS, MARK_NAME,
    ],
  },
  {
    id: "sign-draw", category: "form", en: "Draw a signature", zh: "手寫簽名",
    desc: {
      en: "Sign with your mouse, pen or finger. Save a transparent PNG or use it on a PDF.",
      zh: "用滑鼠、觸控筆或手指簽名。可下載透明底 PNG 或接著替 PDF 用印。",
    },
    accepts: ["png"], worker: { script: "pdf_stamp.py", op: "sign-draw" }, ready: true,
    options: [...DATE_FIELDS, MARK_NAME],
  },
  {
    id: "pdf-stamp",
    category: "form",
    en: "Stamp & signature",
    zh: "用印與簽名",
    desc: {
      en: "Add the PDF and an image of your chop, signature or logo.",
      zh: "上傳 PDF 與印章、簽名或標誌圖檔即可套用。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    inputs: {
      en: "Choose 1–12 PDFs and one stamp image. Batch limit of 60 MiB and 500 pages total. Download stamped PDFs as a ZIP.",
      zh: "請選 1 至 12 份 PDF 和一張印章圖。每批合計上限 60 MiB、500 頁，多份結果以 ZIP 下載。",
      batchBytes: BATCH_BYTES,
      groups: [{ kinds: PDF, min: 1, max: 12 }, { kinds: IMAGES, count: 1 }],
    },
    worker: { script: "pdf_stamp.py", op: "stamp" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages", zh: "頁面", default: "all", placeholder: "all, 1-3, 2, odd" },
      {
        key: "position",
        type: "select",
        en: "Position",
        zh: "位置",
        default: "bottom-right",
        choices: [
          { value: "top-left", en: "Top left", zh: "左上" },
          { value: "top-center", en: "Top centre", zh: "上方置中" },
          { value: "top-right", en: "Top right", zh: "右上" },
          { value: "middle-left", en: "Middle left", zh: "左側置中" },
          { value: "middle-center", en: "Centre", zh: "正中央" },
          { value: "middle-right", en: "Middle right", zh: "右側置中" },
          { value: "bottom-left", en: "Bottom left", zh: "左下" },
          { value: "bottom-center", en: "Bottom centre", zh: "下方置中" },
          { value: "bottom-right", en: "Bottom right", zh: "右下" },
        ],
      },
      { key: "size", type: "number", en: "Width (mm)", zh: "寬度（公釐）", default: 30, min: 5, max: 200 },
      { key: "margin", type: "number", en: "Margin (mm)", zh: "邊界（公釐）", default: 15, min: 0, max: 100 },
      { key: "opacity", type: "number", en: "Opacity (%)", zh: "不透明度（%）", default: 100, min: 10, max: 100 },
      { key: "rotate", type: "number", en: "Rotation (°)", zh: "旋轉角度（°）", default: 0, min: -180, max: 180 },
      {
        key: "keepBackground",
        type: "checkbox",
        en: "Keep the image background",
        zh: "保留圖片背景",
        default: false,
      },
      {
        key: "whiteLevel",
        type: "number",
        en: "Background brightness to drop",
        zh: "去背亮度門檻",
        default: 235,
        min: 120,
        max: 254,
        showIf: { keepBackground: false },
      },
      ...DATE_FIELDS,
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", singleOnly: true, placeholder: "stamped.pdf" },
    ],
  },
  {
    id: "pdf-seam-stamp",
    category: "form",
    en: "Straddle seal",
    zh: "騎縫章",
    desc: {
      en: "Slice one chop across consecutive page edges so a swapped page shows.",
      zh: "將一枚印章切片蓋在連續頁緣，抽換或掉頁一眼看得出來。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    inputs: {
      en: "Two files: the PDF, and an image of the chop to slice across the edges.",
      zh: "請選兩個檔案：要蓋騎縫章的 PDF，以及要切片蓋在頁緣的印章圖檔。",
      groups: [{ kinds: PDF, count: 1 }, { kinds: IMAGES, count: 1 }],
    },
    worker: { script: "pdf_stamp.py", op: "seam-stamp" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages", zh: "頁面", default: "all", placeholder: "all, 1-3, 2, odd" },
      {
        key: "edge",
        type: "select",
        en: "Edge",
        zh: "頁緣",
        default: "right",
        choices: [
          { value: "right", en: "Right", zh: "右側" },
          { value: "left", en: "Left", zh: "左側" },
          { value: "top", en: "Top", zh: "上緣" },
          { value: "bottom", en: "Bottom", zh: "下緣" },
        ],
      },
      { key: "size", type: "number", en: "Chop size (mm)", zh: "印章尺寸（公釐）", default: 40, min: 10, max: 200 },
      { key: "offset", type: "number", en: "Position along the edge (%)", zh: "沿頁緣位置（%）", default: 50, min: 0, max: 100 },
      {
        key: "groupSize",
        type: "number",
        en: "Pages per seal (0 = one across all)",
        zh: "每枚印章跨頁數（0 = 全文件一枚）",
        default: 0,
        min: 0,
        max: 200,
      },
      { key: "opacity", type: "number", en: "Opacity (%)", zh: "不透明度（%）", default: 100, min: 10, max: 100 },
      {
        key: "keepBackground",
        type: "checkbox",
        en: "Keep the image background",
        zh: "保留圖片背景",
        default: false,
      },
      ...DATE_FIELDS,
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "sealed.pdf" },
    ],
  },
  {
    id: "pdf-watermark",
    category: "form",
    en: "Watermark",
    zh: "浮水印",
    desc: {
      en: "Centre or tile text or a logo on selected pages across multiple PDFs.",
      zh: "在指定頁面置中或平鋪文字、圖像浮水印，支援多份 PDF。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    inputs: {
      en: "Add one or more PDFs. For image mode, also add exactly one image (up to 16 MP, 10,000 px per side).",
      zh: "加入一份以上的 PDF。圖片模式需另加一張圖片（最多 1,600 萬畫素，單邊不超過 10,000 像素）。",
      groups: [{ kinds: PDF, min: 1 }, { kinds: IMAGES, count: 1, showIf: { mode: "image" } }],
    },
    worker: { script: "pdf_layout.py", op: "watermark" },
    ready: true,
    options: [
      {
        key: "mode", type: "select", en: "Watermark source", zh: "浮水印來源", default: "text",
        choices: [
          { value: "text", en: "Text", zh: "文字" },
          { value: "image", en: "Uploaded image or logo", zh: "上傳圖片或標誌" },
        ],
      },
      {
        key: "text",
        showIf: { mode: "text" },
        type: "text",
        en: "Watermark text",
        zh: "浮水印文字",
        placeholder: "機密 / CONFIDENTIAL",
        required: true,
      },
      {key:"flatten",type:"checkbox",default:false,en:"Flatten all pages into images (loses text search, fields, links and bookmarks)",zh:"整份壓平成圖片（失去文字搜尋、表單、連結與書籤）"},
      {key:"dpi",type:"number",min:100,max:300,default:200,en:"Resolution (DPI)",zh:"解析度（DPI）",showIf:{flatten:true}},
      {
        key: "layout",
        type: "select",
        en: "Layout",
        zh: "排列方式",
        default: "diagonal",
        choices: [
          { value: "diagonal", en: "One in the centre", zh: "單一置中" },
          { value: "tiled", en: "Tiled over the page", zh: "整頁平鋪" },
        ],
      },
      {
        key: "size_mm", type: "number", en: "Image long edge (mm)", zh: "圖片長邊（公釐）",
        default: 60, min: 10, max: 200, showIf: { mode: "image" },
      },
      {
        key: "gap_mm", type: "number", en: "Gap between images (mm)", zh: "圖片間距（公釐）",
        default: 30, min: 0, max: 200, showIf: { mode: "image", layout: "tiled" },
      },
      {
        key: "colour",
        showIf: { mode: "text" },
        type: "select",
        en: "Colour",
        zh: "顏色",
        default: "grey",
        choices: [
          { value: "grey", en: "Grey", zh: "灰色" },
          { value: "red", en: "Red", zh: "紅色" },
          { value: "blue", en: "Blue", zh: "藍色" },
          { value: "black", en: "Black", zh: "黑色" },
        ],
      },
      { key: "opacity", type: "number", en: "Opacity (%)", zh: "不透明度（%）", default: 15, min: 3, max: 100 },
      { key: "angle", type: "number", en: "Angle (degrees)", zh: "傾斜角度", default: 45, min: -90, max: 90 },
      {
        key: "size",
        type: "number",
        en: "Text size, tiled layout",
        zh: "文字大小（平鋪時）",
        default: 24,
        min: 6,
        max: 200,
        showIf: { mode: "text", layout: "tiled" },
      },
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
    ],
  },

  // --- 檔案編輯 ------------------------------------------------------------
  {
    id: "pdf-merge",
    category: "edit",
    en: "Merge files",
    zh: "檔案合併",
    desc: {
      en: "Join several PDFs into one, optionally bookmarking each source.",
      zh: "將多個 PDF 合併成一份，可依檔名建立書籤。",
    },
    accepts: PDF,
    multiple: true,
    ordered: true,
    inputs: {
      en: "Choose at least two PDFs, in the order they should be joined.",
      zh: "請選至少兩份 PDF，並依合併順序排列。",
      groups: [{ kinds: PDF, min: 2, max: 60 }],
    },
    worker: { script: "pdf_pages.py", op: "merge" },
    ready: true,
    options: [
      {
        key: "bookmarkPerFile",
        type: "checkbox",
        en: "Add a bookmark for each source file",
        zh: "為每個來源檔案建立書籤",
        default: true,
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", default: "merged.pdf" },
    ],
  },
  {
    id: "pdf-pages",
    category: "edit",
    en: "Organise pages",
    zh: "頁面整理",
    desc: {
      en: "Reorder, keep or drop pages, or split the file into several.",
      zh: "重新排序、保留或刪除頁面，也可分拆成多個檔案。",
    },
    accepts: PDF,
    worker: {
      script: "pdf_pages.py",
      op: "reorder",
      from: "mode",
      calls: {
        reorder: { op: "reorder" },
        keep: { op: "select" },
        drop: { op: "delete" },
        split: { op: "split" },
      },
    },
    ready: true,
    options: [
      {
        key: "mode",
        type: "select",
        en: "What to do",
        zh: "處理方式",
        default: "reorder",
        choices: [
          { value: "reorder", en: "Reorder the pages", zh: "重新排序頁面" },
          { value: "keep", en: "Keep only some pages", zh: "只保留指定頁面" },
          { value: "drop", en: "Drop some pages", zh: "刪除指定頁面" },
          { value: "split", en: "Split into several files", zh: "分拆成多個檔案" },
        ],
      },
      {
        key: "order",
        type: "text",
        en: "Move these pages to the front, in this order",
        zh: "將這些頁面移到最前面（依此順序）",
        placeholder: "3,1,2",
        showIf: { mode: "reorder" },
        required: true,
      },
      {
        key: "pages",
        type: "text",
        en: "Which pages — kept in the order given, or dropped",
        zh: "指定頁面：保留時依此順序，刪除時即刪除這些頁",
        placeholder: "1-3, 7",
        showIf: { mode: ["keep", "drop"] },
        required: true,
      },
      {
        key: "splitBy",
        type: "select",
        en: "Split by",
        zh: "分拆方式",
        default: "each",
        choices: [
          { value: "each", en: "One file per page", zh: "逐頁一個檔案" },
          { value: "every", en: "Fixed number of pages", zh: "固定頁數" },
          { value: "ranges", en: "Page ranges", zh: "指定頁面範圍" },
        ],
        showIf: { mode: "split" },
      },
      {
        key: "size",
        type: "number",
        en: "Pages per file",
        zh: "每個檔案的頁數",
        default: 2,
        min: 1,
        showIf: { mode: "split", splitBy: "every" },
      },
      {
        key: "ranges",
        type: "lines",
        en: "One range per line",
        zh: "每行一個範圍",
        placeholder: "1-3\n4-6\n7",
        showIf: { mode: "split", splitBy: "ranges" },
        required: true,
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        showIf: { mode: ["reorder", "keep", "drop"] },
      },
    ],
  },
  {
    id: "pdf-rotate",
    category: "edit",
    en: "Rotate & crop",
    zh: "旋轉與裁切",
    desc: {
      en: "Turn selected pages or trim space from their edges.",
      zh: "旋轉指定頁面，或裁去頁面邊緣。",
    },
    accepts: PDF,
    worker: {
      script: "pdf_pages.py",
      op: "rotate",
      from: "mode",
      calls: {
        rotate: { op: "rotate" },
        crop: { op: "crop" },
      },
    },
    requirements: [
      {
        keys: ["top", "bottom", "left", "right"],
        nonZero: true,
        showIf: { mode: "crop" },
        en: "Enter a non-zero trim on at least one edge.",
        zh: "請至少在一側輸入非零的裁切尺寸。",
      },
    ],
    ready: true,
    options: [
      {
        key: "mode",
        type: "select",
        en: "Action",
        zh: "處理方式",
        default: "rotate",
        choices: [
          { value: "rotate", en: "Rotate", zh: "旋轉" },
          { value: "crop", en: "Crop", zh: "裁切" },
        ],
      },
      {
        key: "angle",
        type: "select",
        en: "Turn by",
        zh: "旋轉角度",
        default: 90,
        showIf: { mode: "rotate" },
        choices: [
          { value: 90, en: "90° clockwise", zh: "順時針 90°" },
          { value: 180, en: "180°", zh: "180°" },
          { value: 270, en: "90° anticlockwise", zh: "逆時針 90°" },
        ],
      },
      {
        key: "pages",
        type: "text",
        en: "Pages (blank = all)",
        zh: "頁面範圍（留空 = 全部）",
        placeholder: "1-3,5,8-",
      },
      {
        key: "absolute",
        type: "checkbox",
        en: "Set this angle instead of adding to the current one",
        zh: "設為此角度，而非在現有角度上累加",
        default: false,
        showIf: { mode: "rotate" },
      },
      { key: "top", type: "number", en: "Trim from top (mm)", zh: "上方裁切（公釐）", default: 0, min: 0, showIf: { mode: "crop" } },
      { key: "bottom", type: "number", en: "Trim from bottom (mm)", zh: "下方裁切（公釐）", default: 0, min: 0, showIf: { mode: "crop" } },
      { key: "left", type: "number", en: "Trim from left (mm)", zh: "左側裁切（公釐）", default: 0, min: 0, showIf: { mode: "crop" } },
      { key: "right", type: "number", en: "Trim from right (mm)", zh: "右側裁切（公釐）", default: 0, min: 0, showIf: { mode: "crop" } },
      {
        key: "sameBox",
        type: "checkbox",
        en: "Use the first selected page's crop box for every selected page",
        zh: "所有指定頁面套用第一個指定頁面的裁切框",
        default: false,
        showIf: { mode: "crop" },
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名" },
    ],
  },
  {
    id: "pdf-editor",
    category: "edit",
    en: "Page editor",
    zh: "頁面編輯器",
    desc: {
      en: "Add text, shapes, highlights and signatures — and edit what's already there.",
      zh: "加入文字、圖形、螢光筆與簽名，也能修改原有內容。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    // The editor lays the document out first and draws on it afterwards, so it
    // is the one tool that runs more than one operation. See app-editor.js.
    worker: {
      script: "pdf_editor.py",
      op: "apply",
      ops: ["open", "apply"],
      // The tool accepts both kinds overall, but laying a document out and
      // applying edits do not accept the same combinations.  These rules stay
      // server-side with the worker wiring; the custom editor UI has its own
      // purpose-built prompts.
      inputs: {
        open: {
          en: "Choose one PDF to open in the editor.",
          zh: "請選擇一份要在編輯器中開啟的 PDF。",
          groups: [{ kinds: PDF, count: 1 }],
        },
        apply: {
          en: "The editor needs one PDF, plus any pictures placed on its pages.",
          zh: "編輯器需要一份 PDF，以及實際放到頁面上的圖片。",
          groups: [{ kinds: PDF, count: 1 }, { kinds: IMAGES, min: 0, max: 59 }],
        },
      },
      optionLists: {
        apply: {
          key: "items",
          min: 1,
          max: 500,
          en: "Place at least one edit on the page before applying it.",
          zh: "套用前請先在頁面上放置至少一個編輯項目。",
        },
      },
    },
    ui: "editor",
    ready: true,
    options: [
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "edited.pdf" },
    ],
  },
  {
    id: "pdf-pageno",
    category: "edit",
    en: "Header & footer",
    zh: "頁首頁尾",
    desc: {
      en: "Add text in six positions using {n}, {total}, {date}, {time}, {title} and {filename}.",
      zh: "在六個位置加入文字，可用 {n}、{total}、{date}、{time}、{title} 與 {filename}。",
    },
    accepts: PDF,
    multiple: true,
    ordered: true,
    worker: { script: "pdf_layout.py", op: "page-numbers" },
    ready: true,
    options: [
      {
        key: "headerLeft",
        type: "text",
        en: "Header — left",
        zh: "頁首 — 靠左",
        placeholder: "{title}",
      },
      {
        key: "headerCenter",
        type: "text",
        en: "Header — centre",
        zh: "頁首 — 置中",
        placeholder: "{date}",
      },
      { key: "headerRight", type: "text", en: "Header — right", zh: "頁首 — 靠右", placeholder: "{time}" },
      { key: "footerLeft", type: "text", en: "Footer — left", zh: "頁尾 — 靠左", placeholder: "{filename}" },
      {
        key: "footerCenter",
        type: "text",
        en: "Footer — centre",
        zh: "頁尾 — 置中",
        default: "{n}",
        placeholder: "{n} / {total}",
      },
      { key: "footerRight", type: "text", en: "Footer — right", zh: "頁尾 — 靠右" },
      { key: "startAt", type: "number", en: "Start at", zh: "起始號碼", default: 1 },
      {
        key: "skipFirst",
        type: "checkbox",
        en: "Leave the first page unnumbered",
        zh: "第一頁不加頁碼",
        default: false,
      },
      { key: "size", type: "number", en: "Text size", zh: "文字大小", default: 10, min: 5, max: 48 },
      { key: "margin", type: "number", en: "Distance from the edge", zh: "距離邊界", default: 12, min: 0, max: 80 },
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", singleOnly: true },
    ],
    requirements: [
      {
        keys: ["headerLeft", "headerCenter", "headerRight", "footerLeft", "footerCenter", "footerRight"],
        en: "Enter text in at least one header or footer position.",
        zh: "請至少在一個頁首或頁尾位置輸入文字。",
      },
    ],
  },
  {
    id: "pdf-split-spreads",
    category: "edit",
    en: "Split two-page scans",
    zh: "拆分跨頁掃描",
    desc: {
      en: "Cut each spread at a vertical fold, up to 2,000 spreads. Fields and notes become page content. Cropping leaves the hidden half in the file.",
      zh: "沿垂直中線拆開每張跨頁掃描，最多 2,000 張。欄位與註記將轉為固定內容。裁切後檔案仍保有隱藏的另一半內容。",
    },
    accepts: PDF,
    worker: { script: "pdf_print.py", op: "split-spreads" },
    ready: true,
    options: [
      {
        key: "order", type: "select", en: "Read first", zh: "先讀哪一側", default: "left",
        choices: [
          { value: "left", en: "Left page", zh: "左頁" },
          { value: "right", en: "Right page", zh: "右頁" },
        ],
      },
      {
        key: "splitPercent", type: "number", default: 50, min: 10, max: 90,
        en: "Fold position from the left (%)", zh: "分割線距左側的百分比（%）",
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", default: "pages.pdf" },
    ],
  },
  {
    id: "pdf-interleave",
    category: "edit",
    en: "Interleave scans",
    zh: "正反面交錯合併",
    desc: {
      en: "Alternate front and back scans, keeping extra pages at the end. Up to 2,000 pages in total.",
      zh: "將正面與背面的掃描頁交錯合併，多出的頁面接在末尾。合計最多 2,000 頁。",
    },
    accepts: PDF,
    multiple: true,
    ordered: true,
    inputs: {
      en: "Choose two PDFs, fronts first and backs second.",
      zh: "請選擇兩份 PDF，正面在前，背面在後。",
      groups: [{ kinds: PDF, count: 2 }],
    },
    worker: { script: "pdf_print.py", op: "interleave" },
    ready: true,
    options: [
      {
        key: "reverseBacks", type: "checkbox", default: false,
        en: "Reverse the second file (backs scanned last to first)",
        zh: "反轉第二份檔案的頁序（背面由後往前掃描）",
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", default: "interleaved.pdf" },
    ],
  },
  {
    id: "pdf-booklet",
    category: "edit",
    en: "Print a booklet",
    zh: "騎馬釘小冊子",
    desc: {
      en: "Arrange up to 2,000 pages for folding, padding the end with blanks. Print duplex, flip on the short edge. Fields and notes become page content.",
      zh: "將最多 2,000 頁排成對摺小冊，末尾自動補白。請用雙面短邊翻頁列印。欄位與註記將轉為固定內容。",
    },
    accepts: PDF,
    worker: { script: "pdf_print.py", op: "booklet" },
    ready: true,
    options: [
      {
        key: "binding", type: "select", en: "Binding edge", zh: "裝訂方向", default: "left",
        choices: [
          { value: "left", en: "Left", zh: "左側" },
          { value: "right", en: "Right", zh: "右側" },
        ],
      },
      {
        key: "paper", type: "select", en: "Sheet size", zh: "紙張尺寸", default: "a4",
        choices: ["A4", "Letter", "Legal", "A3"].map((name) => ({ value: name.toLowerCase(), en: name, zh: name })),
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", default: "booklet.pdf" },
    ],
  },
  {
    id: "pdf-nup",
    category: "edit",
    en: "N-up",
    zh: "多頁合併",
    desc: {
      en: "Print several pages onto one sheet.",
      zh: "將多頁排到同一張紙上。",
    },
    accepts: PDF,
    worker: { script: "pdf_layout.py", op: "nup" },
    ready: true,
    options: [
      {
        key: "perSheet",
        type: "select",
        en: "Pages per sheet",
        zh: "每張紙頁數",
        default: 4,
        choices: [2, 4, 6, 8, 9, 16].map((n) => ({ value: n, en: String(n), zh: String(n) })),
      },
      {
        key: "paper",
        type: "select",
        en: "Paper size",
        zh: "紙張尺寸",
        default: "a4",
        choices: [
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "legal", en: "Legal", zh: "Legal" },
          { value: "a3", en: "A3", zh: "A3" },
        ],
      },
      { key: "margin", type: "number", en: "Margin (mm)", zh: "邊界（公釐）", default: 8, min: 0, max: 40 },
      { key: "gap", type: "number", en: "Gap between pages (mm)", zh: "頁面間距（公釐）", default: 4, min: 0, max: 30 },
      {
        key: "frames",
        type: "checkbox",
        en: "Draw a line around each page",
        zh: "在每頁周圍加上外框線",
        default: false,
      },
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
    ],
  },
  {
    id: "pdf-border",
    category: "edit",
    en: "Page borders",
    zh: "頁面加框",
    desc: {
      en: "Draw a frame on each page — width, colour, style, rounded or doubled.",
      zh: "為每頁加上框線，可設粗細、顏色、線型、圓角與雙框。",
    },
    accepts: PDF,
    multiple: true,
    worker: { script: "pdf_layout.py", op: "border" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages", zh: "頁面", default: "all", placeholder: "all, 1-3, 2, odd" },
      {
        key: "style",
        type: "select",
        en: "Line style",
        zh: "線型",
        default: "solid",
        choices: [
          { value: "solid", en: "Solid", zh: "實線" },
          { value: "dashed", en: "Dashed", zh: "虛線" },
          { value: "dotted", en: "Dotted", zh: "點線" },
          { value: "double", en: "Double", zh: "雙框" },
        ],
      },
      {
        key: "colour",
        type: "select",
        en: "Colour",
        zh: "顏色",
        default: "black",
        choices: [
          { value: "black", en: "Black", zh: "黑" },
          { value: "grey", en: "Grey", zh: "灰" },
          { value: "red", en: "Red", zh: "紅" },
          { value: "blue", en: "Blue", zh: "藍" },
        ],
      },
      { key: "width", type: "number", en: "Line width (pt)", zh: "線寬（pt）", default: 1.5, min: 0.25, max: 20 },
      { key: "inset", type: "number", en: "Distance from edge (mm)", zh: "距頁緣（公釐）", default: 10, min: 0, max: 50 },
      { key: "radius", type: "number", en: "Corner rounding (mm)", zh: "圓角（公釐）", default: 0, min: 0, max: 30 },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "framed.pdf", singleOnly: true },
    ],
  },
  {
    id: "pdf-page-size",
    category: "edit",
    en: "Unify page size",
    zh: "頁面尺寸統一",
    desc: {
      en: "Normalise mixed page sizes to one paper size, keeping text selectable.",
      zh: "把混合尺寸的頁面統一成同一種紙張，內容維持向量、文字仍可選取。",
    },
    accepts: PDF,
    worker: { script: "pdf_layout.py", op: "page-size" },
    ready: true,
    options: [
      {
        key: "paper",
        type: "select",
        en: "Paper size",
        zh: "紙張尺寸",
        default: "a4",
        choices: [
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "legal", en: "Legal", zh: "Legal" },
          { value: "a3", en: "A3", zh: "A3" },
        ],
      },
      {
        key: "orientation",
        type: "select",
        en: "Orientation",
        zh: "紙張方向",
        default: "auto",
        choices: [
          { value: "auto", en: "Follow each page", zh: "依原頁面決定" },
          { value: "portrait", en: "Portrait", zh: "直式" },
          { value: "landscape", en: "Landscape", zh: "橫式" },
        ],
      },
      {
        key: "fit",
        type: "select",
        en: "How to place the page",
        zh: "頁面擺放方式",
        default: "fit",
        choices: [
          { value: "fit", en: "Scale to fit the paper", zh: "縮放至符合紙張" },
          { value: "center", en: "Keep the original size, centred", zh: "維持原尺寸並置中" },
        ],
      },
      {
        key: "margin",
        type: "number",
        en: "Margin (mm)",
        zh: "邊界（公釐）",
        default: 0,
        min: 0,
        max: 50,
        showIf: { fit: "fit" },
      },
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
    ],
  },
  {
    id: "pdf-bookmark",
    category: "edit",
    en: "Bookmarks & contents",
    zh: "書籤與目錄",
    desc: {
      en: "Build the bookmark outline, read off the headings or typed by hand.",
      zh: "建立書籤導覽，可自動偵測標題或自行輸入目錄。",
    },
    accepts: PDF,
    worker: { script: "pdf_doc.py", op: "bookmark" },
    ready: true,
    options: [
      {
        key: "source",
        type: "select",
        en: "Where the outline comes from",
        zh: "目錄來源",
        default: "auto",
        choices: [
          { value: "auto", en: "Read it off the headings", zh: "自動偵測標題" },
          { value: "typed", en: "Type it myself", zh: "自行輸入" },
        ],
      },
      {
        key: "depth",
        type: "number",
        en: "How many heading levels to pick up",
        zh: "偵測標題層數",
        default: 3,
        min: 1,
        max: 4,
        showIf: { source: "auto" },
      },
      {
        key: "pages",
        type: "text",
        en: "Pages",
        zh: "頁面",
        default: "all",
        placeholder: "all, 1-3, 2, odd",
        showIf: { source: "auto" },
      },
      {
        key: "outline",
        type: "lines",
        verbatim: true,
        en: "One per line: Title | page. Indent for sub-headings.",
        zh: "每行一筆：標題 | 頁碼。縮排代表子層級。",
        placeholder: "Introduction | 1\n  Background | 2\nResults | 7",
        showIf: { source: "typed" },
        required: true,
      },
      {
        key: "replace",
        type: "checkbox",
        en: "Replace any bookmarks already in the file",
        zh: "取代檔案中既有的書籤",
        default: true,
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "bookmarked.pdf" },
    ],
  },
  {
    id: "pdf-compress",
    category: "edit",
    en: "Compress",
    zh: "PDF 壓縮",
    desc: {
      en: "Shrink a PDF by downsampling images and subsetting fonts.",
      zh: "透過影像降階與字型子集化縮小 PDF。",
    },
    accepts: PDF,
    multiple: true,
    inputs: {
      en: "Choose 1–12 PDFs. Batch limit of 60 MiB and 500 pages total. Download compressed PDFs as a ZIP.",
      zh: "請選 1 至 12 份 PDF。每批合計上限 60 MiB、500 頁，多份壓縮結果以 ZIP 下載。",
      batchBytes: BATCH_BYTES,
      groups: [{ kinds: PDF, min: 1, max: 12 }],
    },
    worker: { script: "pdf_doc.py", op: "compress" },
    ready: true,
    options: [
      {
        key: "imageDpi",
        type: "number",
        en: "Image resolution (dpi, 0 leaves images alone)",
        zh: "影像解析度（dpi，0 表示不處理影像）",
        default: 150,
        min: 0,
        max: 600,
      },
      { key: "quality", type: "number", en: "Image quality (%)", zh: "影像品質（%）", default: 70, min: 20, max: 95, hideIf: { imageDpi: 0 } },
      { key: "grayscale", type: "checkbox", en: "Convert images to greyscale", zh: "影像轉為灰階", default: false, hideIf: { imageDpi: 0 } },
      { key: "subsetFonts", type: "checkbox", en: "Subset fonts", zh: "字型子集化", default: true },
      {
        key: "stripMetadata",
        type: "checkbox",
        en: "Strip title, author and other metadata",
        zh: "移除標題、作者等中繼資料",
        default: false,
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", singleOnly: true, placeholder: "small.pdf" },
    ],
  },
  {
    id: "pdf-clean-pages",
    category: "edit",
    en: "Find blank and duplicate pages",
    zh: "找出空白頁與重複頁",
    desc: {
      en: "Preview white pages and matching renders with identical text. Review before removal. Forms, notes and links are skipped.",
      zh: "比對全白頁及畫面與文字相同的頁面。請先預覽再移除，含表單、註解或連結的頁面會保留。",
    },
    accepts: PDF,
    ready: true,
    reportPrimary: true,
    worker: { script: "pdf_review.py", op: "clean" },
    options: [
      { key: "mode", type: "select", en: "Look for", zh: "尋找", default: "both",
        choices: [
          { value: "both", en: "Blank and duplicate pages", zh: "空白頁與重複頁" },
          { value: "blanks", en: "Blank pages", zh: "空白頁" },
          { value: "duplicates", en: "Duplicate nonblank pages", zh: "重複的非空白頁" },
        ] },
      { key: "apply", type: "checkbox", en: "Save a copy without these pages", zh: "另存移除後的副本", default: false },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "cleaned.pdf", showIf: { apply: true } },
    ],
  },
  {
    id: "pdf-visual-diff",
    category: "content",
    en: "Compare PDF pages visually",
    zh: "PDF 頁面視覺比對",
    desc: {
      en: "Align revisions by content or position, up to 100 pages each. Highlight changed pixels in pink on the newer page and flag added, removed or resized pages.",
      zh: "依內容或頁碼比對兩份文件，每份最多 100 頁。在新版以粉紅色標示變動像素，並列出新增、移除或尺寸改變的頁面。",
    },
    accepts: PDF,
    multiple: true,
    ordered: true,
    inputs: {
      en: "Choose the original PDF first, then the revised PDF.",
      zh: "先選原稿，再選修訂版 PDF。",
      groups: [{ kinds: PDF, min: 2, max: 2 }],
    },
    ready: true,
    reportPrimary: true,
    worker: { script: "pdf_review.py", op: "compare" },
    options: [
      { key: "align", type: "checkbox", default: true, en: "Align matching pages across insertions", zh: "跨越插頁，依內容配對" },
      { key: "anchors", type: "text", en: "Fixed pairs (old=new)", zh: "指定配對（舊頁碼=新頁碼）",
        placeholder: "1=2, 4=5", showIf: { align: true } },
      { key: "threshold", type: "number", en: "Ignore channel differences up to", zh: "忽略不超過此值的色頻差異", min: 0, max: 254, default: 12 },
      { key: "changedOnly", type: "checkbox", en: "Export only changed pages", zh: "僅匯出有差異的頁面", default: false },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "comparison.pdf" },
    ],
  },
  {
    id: "scan-repair",
    category: "edit",
    en: "Repair scans & photos",
    zh: "掃描與翻拍修復",
    desc: {
      en: "Straighten scans, flatten shadows and correct perspective. Pages with text, links or annotations stay intact. Inspect the comparison before sharing.",
      zh: "微調歪斜、去除陰影與校正透視。保留含文字、連結或註解的頁面，分享前請核對修復前後的內容。",
    },
    accepts: [...PDF, ...IMAGES],
    worker: { script: "pdf_repair.py", op: "repair" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages to repair", zh: "要修復的頁面", default: "all", placeholder: "1, 3-5" },
      { key: "perspective", type: "select", en: "Paper corners", zh: "紙張四角", default: "off", choices: [
        { value: "off", en: "Keep the full page", zh: "保留整頁" },
        { value: "auto", en: "Detect a sheet in a photo", zh: "自動偵測翻拍紙張" },
        { value: "manual", en: "Specify four corners", zh: "手動指定四角" },
      ] },
      { key: "corners", type: "text", en: "Corners in % from top left (x,y clockwise, starting top left)",
        zh: "四角百分比（x,y 由左上角開始，依順時針順序）", placeholder: "10,5 92,8 96,95 4,90",
        showIf: { perspective: "manual" }, required: true, maxLength: 160 },
      { key: "deskew", type: "checkbox", en: "Straighten tilted text", zh: "自動拉正歪斜文字", default: true },
      { key: "whiten", type: "checkbox", en: "Even out paper shading", zh: "均勻紙張底色", default: true },
      { key: "trimEdges", type: "checkbox", en: "Trim empty margins", zh: "裁掉空白邊緣", default: false },
      { key: "proof", type: "checkbox", en: "Also save a before / after comparison PDF", zh: "另存修復前後對照 PDF", default: true },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "repaired.pdf" },
    ],
  },
  {
    id: "scan-merge",
    category: "edit",
    en: "Scan compositing",
    zh: "掃描拼合",
    desc: {
      en: "Detect the content on each scan and lay them onto one white A4.",
      zh: "自動抓出掃描件的內容區塊，合成到同一張 A4 白底。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    ordered: true,
    worker: { script: "pdf_scan.py", op: "merge" },
    ready: true,
    options: [
      {
        key: "layout",
        type: "select",
        en: "Arrangement",
        zh: "排列方式",
        default: "stack",
        choices: [
          { value: "stack", en: "One above the other", zh: "上下排列" },
          { value: "row", en: "Side by side", zh: "左右排列" },
          { value: "grid", en: "Grid", zh: "格狀排列" },
        ],
      },
      { key: "perSheet", type: "number", en: "Scans per sheet", zh: "每張放幾份", default: 2, min: 1, max: 9 },
      {
        key: "paper",
        type: "select",
        en: "Paper size",
        zh: "紙張尺寸",
        default: "a4",
        choices: [
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "legal", en: "Legal", zh: "Legal" },
          { value: "a3", en: "A3", zh: "A3" },
        ],
      },
      {
        key: "orientation",
        type: "select",
        en: "Orientation",
        zh: "紙張方向",
        default: "portrait",
        choices: [
          { value: "portrait", en: "Portrait", zh: "直式" },
          { value: "landscape", en: "Landscape", zh: "橫式" },
        ],
      },
      { key: "margin", type: "number", en: "Margin (mm)", zh: "邊界（公釐）", default: 12, min: 0, max: 60 },
      { key: "gap", type: "number", en: "Gap between scans (mm)", zh: "間距（公釐）", default: 6, min: 0, max: 40 },
      {
        key: "trim",
        type: "checkbox",
        en: "Trim the blank scanner border away",
        zh: "自動裁掉掃描空白邊",
        default: true,
      },
      {
        key: "threshold",
        type: "number",
        en: "How dark counts as content",
        zh: "內容判定亮度",
        default: 240,
        min: 100,
        max: 254,
        showIf: { trim: true },
      },
      { key: "frames", type: "checkbox", en: "Outline each scan", zh: "為每份加上外框", default: false },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "combined.pdf" },
    ],
  },

  // --- 內容處理 ------------------------------------------------------------
  {
    id: "pdf-extract",
    category: "content",
    en: "Extract from a PDF",
    zh: "擷取 PDF 內容",
    desc: {
      en: "Pull out the text, the embedded images, or the files attached to it.",
      zh: "取出 PDF 的文字、內嵌圖片或附加檔案。",
    },
    accepts: PDF,
    multiple: true,
    worker: {
      script: "pdf_extract.py",
      op: "text",
      from: "take",
      calls: { text: { op: "text" }, images: { op: "images" }, attachments: { op: "attachments" } },
    },
    ready: true,
    options: [
      {
        key: "take",
        type: "select",
        en: "What to take out",
        zh: "擷取項目",
        default: "text",
        choices: [
          { value: "text", en: "The text", zh: "文字" },
          { value: "images", en: "The embedded images", zh: "內嵌圖片" },
          { value: "attachments", en: "The attached files", zh: "附加檔案" },
        ],
      },
      {
        key: "pages",
        type: "text",
        en: "Pages",
        zh: "頁面範圍",
        default: "all",
        placeholder: "all, 1-3, 5",
        showIf: { take: "text" },
      },
      {
        key: "readingOrder",
        type: "checkbox",
        en: "Read the page in visual order",
        zh: "依版面閱讀順序擷取",
        default: true,
        showIf: { take: "text" },
      },
      {
        key: "perPage",
        type: "checkbox",
        en: "One file per page",
        zh: "每頁一個檔案",
        default: false,
        showIf: { take: "text" },
      },
      {
        key: "pageMarkers",
        type: "checkbox",
        en: "Mark where each page starts",
        zh: "標示每頁起始位置",
        default: true,
        showIf: { take: "text" },
      },
      {
        key: "minSide",
        type: "number",
        en: "Skip images smaller than this, in pixels",
        zh: "略過小於此尺寸的圖片（像素）",
        default: 32,
        min: 0,
        showIf: { take: "images" },
      },
      {
        key: "mode",
        type: "select",
        en: "What to do with them",
        zh: "附件處理方式",
        default: "list",
        choices: [
          { value: "list", en: "Just list them", zh: "只列出清單" },
          { value: "save", en: "Save them as files", zh: "另存成檔案" },
          { value: "strip", en: "Remove them from the PDF", zh: "從 PDF 移除" },
        ],
        showIf: { take: "attachments" },
      },
      {
        key: "attachmentNumbers",
        type: "text",
        en: "Attachment numbers (leave blank for all)",
        zh: "附件編號（留空處理全部附件）",
        placeholder: "1, 3-5",
        maxLength: 4096,
        singleOnly: true,
        showIf: { take: "attachments", mode: ["save", "strip"] },
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        showIfAny: [
          { take: "text", perPage: false },
          { take: "attachments", mode: "strip" },
        ],
        singleOnly: true,
      },
    ],
  },
  {
    id: "pdf-annotations",
    category: "content",
    en: "Annotations",
    zh: "註解處理",
    desc: {
      en: "List every comment as a review sheet, burn them into the page, or delete them.",
      zh: "將所有註解整理成審閱清單、燒進頁面內容，或直接刪除。",
    },
    accepts: PDF,
    worker: {
      script: "pdf_extract.py",
      op: "annotations",
      from: "mode",
      calls: {
        report: { op: "annotations" },
        flatten: { script: "pdf_security.py", op: "annotations-flatten" },
        remove: { script: "pdf_security.py", op: "annotations-strip" },
      },
    },
    ready: true,
    options: [
      {
        key: "mode",
        type: "select",
        en: "What to do",
        zh: "處理方式",
        default: "report",
        choices: [
          { value: "report", en: "List them for review", zh: "整理成審閱清單" },
          { value: "flatten", en: "Burn them into the page", zh: "燒進頁面內容" },
          { value: "remove", en: "Delete them", zh: "刪除註解" },
        ],
      },
      {
        key: "saveCsv",
        type: "checkbox",
        en: "Also save the list as a CSV",
        zh: "同時輸出 CSV 檔",
        default: false,
        showIf: { mode: "report" },
      },
      {
        key: "includeFormFields",
        type: "checkbox",
        en: "Also flatten form fields (they stop being fillable)",
        zh: "同時平面化表單欄位（將無法再填寫）",
        default: false,
        showIf: { mode: "flatten" },
      },
      {
        key: "types",
        type: "text",
        en: "Only these types (blank = all)",
        zh: "僅限這些類型（留空 = 全部）",
        placeholder: "Highlight, Text, FreeText",
        showIf: { mode: "remove" },
      },
      {
        key: "authors",
        type: "text",
        en: "Only these authors (blank = all)",
        zh: "僅限這些作者（留空 = 全部）",
        placeholder: "Reviewer A, Reviewer B",
        showIf: { mode: "remove" },
      },
    ],
  },
  {
    id: "pdf-ocr",
    category: "content",
    en: "OCR",
    zh: "文字辨識",
    desc: {
      en: "Make a scanned PDF searchable and selectable.",
      zh: "讓掃描的 PDF 變成可搜尋、可選取。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    needs: ["ocr"],
    lane: "ocr",
    // Leave the worker enough time to save partial results and exact retry ranges.
    worker: { script: "pdf_ocr.py", op: "ocr", timeoutMs: 1_800_000 },
    ready: true,
    reportPrimary: true,
    options: [
      { key: "pages", type: "text", en: "Pages to recognize", zh: "辨識範圍",
        default: "all", placeholder: "all, 1-3, 7, 201-", maxLength: 4096 },
      {
        key: "languages",
        type: "multi",
        en: "Languages to look for",
        zh: "要辨識的語言",
        default: ["chi_tra", "eng"],
        required: true,
        choices: [
          { value: "chi_tra", en: "Traditional Chinese", zh: "繁體中文" },
          { value: "chi_sim", en: "Simplified Chinese", zh: "简体中文" },
          { value: "eng", en: "English", zh: "英文" },
        ],
      },
      {
        key: "skipPagesWithText",
        type: "checkbox",
        en: "Leave pages that can already be searched",
        zh: "略過原本即可搜尋的頁面",
        default: true,
      },
      {
        key: "saveText",
        type: "checkbox",
        en: "Also save the text on its own",
        zh: "另存純文字檔",
        default: false,
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "searchable.pdf",
        singleOnly: true,
      },
    ],
  },
  {
    id: "pdf-wordcount",
    category: "content",
    en: "Word count",
    zh: "字數統計",
    desc: {
      en: "Count characters, Western words and CJK characters, page by page.",
      zh: "統計字元、西文詞數與中日韓字元，並提供逐頁分佈。",
    },
    accepts: [...PDF, ...TEXTISH],
    multiple: true,
    worker: { script: "pdf_extract.py", op: "wordcount" },
    ready: true,
    options: [
      {
        key: "saveCsv",
        type: "checkbox",
        en: "Also save the breakdown as a CSV",
        zh: "同時輸出 CSV 檔",
        default: false,
      },
    ],
  },
  {
    id: "text-list",
    category: "content",
    en: "List processing",
    zh: "清單處理",
    desc: {
      en: "Sort, de-duplicate, filter and reshape a list, one item per line.",
      zh: "對逐行清單做排序、去重、篩選與轉換。",
    },
    accepts: [...TEXTISH, ...PDF],
    multiple: true,
    worker: { script: "text_tools.py", op: "list" },
    ready: true,
    options: [
      {
        key: "sort",
        type: "select",
        en: "Sort",
        zh: "排序",
        default: "none",
        choices: [
          { value: "none", en: "Leave the order alone", zh: "維持原順序" },
          { value: "asc", en: "A to Z (Chinese by radical and strokes)", zh: "由小到大（中文依部首筆劃）" },
          { value: "desc", en: "Z to A", zh: "由大到小" },
          { value: "numeric", en: "By the number in the line", zh: "依行內數字" },
          { value: "length", en: "By length", zh: "依長度" },
        ],
      },
      { key: "dedupe", type: "checkbox", en: "Remove duplicates", zh: "移除重複項目", default: false },
      { key: "trim", type: "checkbox", en: "Trim spaces at both ends", zh: "去除首尾空白", default: true },
      { key: "dropEmpty", type: "checkbox", en: "Drop blank lines", zh: "移除空白行", default: true },
      {
        key: "case",
        type: "select",
        en: "Letter case",
        zh: "英文大小寫",
        default: "keep",
        choices: [
          { value: "keep", en: "Leave as is", zh: "維持原樣" },
          { value: "upper", en: "UPPER CASE", zh: "全部大寫" },
          { value: "lower", en: "lower case", zh: "全部小寫" },
        ],
      },
      { key: "contains", type: "text", en: "Keep only lines containing", zh: "只保留含有此字串的行" },
      { key: "excludes", type: "text", en: "Drop lines containing", zh: "移除含有此字串的行" },
      { key: "prefix", type: "text", en: "Add to the start of each line", zh: "每行前面加上" },
      { key: "suffix", type: "text", en: "Add to the end of each line", zh: "每行後面加上" },
      { key: "number", type: "checkbox", en: "Number the lines", zh: "加上行號", default: false },
      {
        key: "format",
        type: "select",
        en: "Output as",
        zh: "輸出格式",
        default: "lines",
        choices: [
          { value: "lines", en: "One per line", zh: "每行一筆" },
          { value: "comma", en: "Comma separated", zh: "逗號分隔" },
          { value: "json", en: "JSON array", zh: "JSON 陣列" },
        ],
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "list.txt",
        placeholderBy: {
          format: { lines: "list.txt", comma: "list.txt", json: "list.json" },
        },
      },
    ],
  },
  {
    id: "doc-ask",
    category: "content",
    en: "Document Q&A and summary",
    zh: "文件問答與摘要",
    desc: {
      en: "Summarize a PDF or ask a question with page citations. Running sends extracted text and your question to your provider. Long PDFs may require multiple paid requests.",
      zh: "摘要整份 PDF 或提問，附出處頁碼。執行時會將擷取的文字與問題傳給您指定的服務。長文件可能分多次計費。",
    },
    accepts: PDF,
    needs: ["llm"],
    worker: { script: "doc_ask.py", op: "doc_ask", timeoutMs: 900_000 },
    ready: true,
    options: [
      {
        key: "mode", type: "select", en: "Task", zh: "功能", default: "summary",
        choices: [
          { value: "summary", en: "Summarize the whole document", zh: "整份文件摘要" },
          { value: "ask", en: "Ask a question", zh: "針對文件提問" },
        ],
      },
      {
        key: "question", type: "text", en: "Question", zh: "問題",
        required: true, maxLength: 1000, showIf: { mode: "ask" },
      },
      {
        key: "language", type: "select", en: "Answer in", zh: "回覆語言", default: "zh-Hant",
        choices: [
          { value: "zh-Hant", en: "Traditional Chinese", zh: "繁體中文" },
          { value: "en", en: "English", zh: "英文" },
        ],
      },
    ],
  },
  {
    id: "translate-doc",
    category: "content",
    en: "Sentence translation",
    zh: "逐句翻譯",
    desc: {
      en: "Translate a document sentence by sentence, side by side. The text is sent to an outside translation service.",
      zh: "逐句翻譯文件，並以對照方式呈現。文字內容會送至外部翻譯服務處理。",
    },
    accepts: [...PDF, ...OFFICE, ...TEXTISH],
    needs: ["llm", "office-legacy"],
    worker: { script: "translate.py", op: "translate", timeoutMs: 900_000 },
    ready: true,
    options: [
      {
        key: "target",
        type: "select",
        en: "Translate into",
        zh: "譯入語言",
        default: "zh-Hant",
        choices: [
          { value: "zh-Hant", en: "Traditional Chinese", zh: "繁體中文" },
          { value: "en", en: "English", zh: "英文" },
          { value: "zh-Hans", en: "Simplified Chinese", zh: "简体中文" },
          { value: "ja", en: "Japanese", zh: "日文" },
          { value: "vi", en: "Vietnamese", zh: "越南文" },
          { value: "es", en: "Spanish", zh: "西班牙文" },
        ],
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "translated.docx" },
    ],
  },
  {
    id: "einvoice-scan",
    category: "content",
    en: "Taiwan e-invoice",
    zh: "電子發票處理",
    desc: {
      en: "Read the QR codes on Taiwan e-invoices into an expense table, with what was bought.",
      zh: "掃描台灣電子發票 QR Code，整理成報帳表格，並列出品項明細。",
    },
    accepts: [...PDF, ...IMAGES],
    multiple: true,
    worker: { script: "einvoice.py", op: "scan" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages (in PDFs)", zh: "頁面範圍（PDF）", default: "all", placeholder: "all, 1-3" },
      {
        key: "dpi",
        type: "number",
        en: "Scanning detail (dpi)",
        zh: "掃描解析度（dpi）",
        default: 200,
        min: 100,
        max: 400,
      },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "einvoices.csv" },
    ],
  },
  {
    id: "transit-proof",
    category: "content",
    en: "Travel receipts",
    zh: "乘車證明整理",
    desc: {
      en: "Turn a pile of rail ticket proofs into one expense table.",
      zh: "將一批高鐵、台鐵乘車證明整理成單一報帳表格。",
    },
    accepts: PDF,
    multiple: true,
    worker: { script: "transit.py", op: "collect" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3" },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "transit.csv" },
    ],
  },


  // --- 格式轉換 ------------------------------------------------------------
  {
    id: "office-convert",
    category: "convert",
    en: "Office file conversion",
    zh: "辦公文件轉換",
    desc: {
      en: "Convert Word, Excel and PowerPoint files to PDF, or between formats of the same kind.",
      zh: "將 Word、Excel、PowerPoint 轉成 PDF，或在同類文件之間互轉格式。",
    },
    // PDF is the only target a plain text or Markdown file has, so those kinds
    // are accepted and the conversion targets rule themselves out per file.
    accepts: [...OFFICE, ...LAYABLE_TEXT],
    multiple: true,
    ordered: true,
    needs: ["office"],
    lane: "office",
    worker: {
      script: "office.py",
      op: "to_pdf",
      from: "target",
      calls: {
        pdf: { op: "to_pdf" },
        docx: { op: "convert" },
        odt: { op: "convert" },
        rtf: { op: "convert" },
        xlsx: { op: "convert" },
        ods: { op: "convert" },
        pptx: { op: "convert" },
        odp: { op: "convert" },
      },
    },
    ready: true,
    options: [
      {
        key: "target",
        type: "select",
        en: "Convert to",
        zh: "轉換為",
        default: "pdf",
        choices: [
          { value: "pdf", en: "PDF", zh: "PDF" },
          { value: "docx", en: "Word (.docx)", zh: "Word（.docx）" },
          { value: "odt", en: "OpenDocument text (.odt)", zh: "ODF 文件（.odt）" },
          { value: "rtf", en: "Rich text (.rtf)", zh: "RTF 格式（.rtf）" },
          { value: "xlsx", en: "Excel (.xlsx)", zh: "Excel（.xlsx）" },
          { value: "ods", en: "OpenDocument sheet (.ods)", zh: "ODF 試算表（.ods）" },
          { value: "pptx", en: "PowerPoint (.pptx)", zh: "PowerPoint（.pptx）" },
          { value: "odp", en: "OpenDocument slides (.odp)", zh: "ODF 簡報（.odp）" },
        ],
      },
      {
        key: "combine",
        type: "checkbox",
        en: "Join them into one PDF",
        zh: "合併成單一 PDF",
        default: false,
        showIf: { target: "pdf" },
        multipleOnly: true,
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "combined.pdf",
        placeholderBy: {
          target: {
            pdf: "combined.pdf",
            docx: "converted.docx",
            odt: "converted.odt",
            rtf: "converted.rtf",
            xlsx: "converted.xlsx",
            ods: "converted.ods",
            pptx: "converted.pptx",
            odp: "converted.odp",
          },
        },
        singleOnly: true,
        batchIf: { target: "pdf", combine: true },
      },
    ],
  },
  {
    id: "pdf-to-pdfa",
    category: "convert",
    en: "PDF to PDF/A-2b",
    zh: "PDF 轉 PDF/A-2b",
    desc: {
      en: "Convert with Ghostscript and verify with veraPDF. Keep the original. Digital signatures will be invalidated and forms may be flattened.",
      zh: "用 Ghostscript 轉檔並由 veraPDF 驗證。轉檔會使數位簽章失效，表單可能無法再填寫，請保留原檔。",
    },
    accepts: PDF,
    needs: ["pdfa"],
    worker: { script: "pdfa.py", op: "convert" },
    reportPrimary: true,
    ready: true,
    options: [],
  },
  {
    id: "pdf-to-image",
    category: "convert",
    en: "PDF to image",
    zh: "PDF 轉圖片",
    desc: {
      en: "Render each page as a picture, at the resolution you choose.",
      zh: "將每一頁轉成圖片，解析度可自行選擇。",
    },
    accepts: PDF,
    worker: { script: "pdf_convert.py", op: "to-image" },
    ready: true,
    options: [
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
      {
        key: "format",
        type: "select",
        en: "Image format",
        zh: "圖片格式",
        default: "png",
        choices: [
          { value: "png", en: "PNG (sharp text)", zh: "PNG（文字銳利）" },
          { value: "jpg", en: "JPG (smaller files)", zh: "JPG（檔案較小）" },
        ],
      },
      {
        key: "dpi",
        type: "number",
        en: "Resolution (dpi)",
        zh: "解析度（dpi）",
        default: 150,
        min: 36,
        max: 600,
      },
      {
        key: "quality",
        type: "number",
        en: "JPG quality",
        zh: "JPG 品質",
        default: 90,
        min: 40,
        max: 100,
        showIf: { format: "jpg" },
      },
    ],
  },
  {
    id: "image-to-pdf",
    category: "convert",
    en: "Images to PDF",
    zh: "圖片轉 PDF",
    desc: {
      en: "Combine images into a PDF, with your choice of paper size.",
      zh: "將多張圖片合成 PDF，紙張尺寸可選。",
    },
    accepts: IMAGES,
    multiple: true,
    ordered: true,
    worker: { script: "pdf_convert.py", op: "from-images" },
    ready: true,
    options: [
      {
        key: "pageSize",
        type: "select",
        en: "Paper size",
        zh: "紙張尺寸",
        default: "auto",
        choices: [
          { value: "auto", en: "Match each image", zh: "與圖片相同" },
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "legal", en: "Legal", zh: "Legal" },
          { value: "a3", en: "A3", zh: "A3" },
        ],
      },
      { key: "margin", type: "number", en: "Margin (mm)", zh: "邊界（公釐）", default: 0, min: 0, max: 50 },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", default: "images.pdf" },
    ],
  },
  {
    id: "pdf-to-doc",
    category: "convert",
    en: "PDF to Word, slides, Markdown or Excel",
    zh: "PDF 轉 Word、投影片、Markdown 或 Excel",
    desc: {
      en: "Recover text as Word or Markdown, create slides with optional editable text, or export each ruled table with selectable text to an Excel sheet.",
      zh: "轉成可編輯的 Word 或 Markdown、轉成圖片或可編輯文字投影片，或將每個可選取文字的框線表格匯出成獨立的 Excel 工作表。",
    },
    accepts: PDF,
    worker: {
      script: "documents.py",
      op: "from_pdf",
      from: "target",
      calls: {
        docx: { op: "from_pdf" },
        pptx: { script: "slides.py", op: "from_pdf" },
        md: { script: "pdf_convert.py", op: "to-markdown" },
        xlsx: { script: "pdf_tables.py", op: "tables" },
      },
    },
    ready: true,
    options: [
      {
        key: "target",
        type: "select",
        en: "Convert to",
        zh: "輸出格式",
        default: "docx",
        choices: [
          { value: "docx", en: "Word (.docx)", zh: "Word（.docx）" },
          { value: "pptx", en: "PowerPoint (.pptx), pictures or editable text", zh: "PowerPoint（.pptx），圖片或可編輯文字" },
          { value: "md", en: "Markdown (.md)", zh: "Markdown（.md）" },
          { value: "xlsx", en: "Excel (.xlsx), ruled tables", zh: "Excel（.xlsx），框線表格" },
        ],
      },
      { key: "pages", type: "text", en: "Pages", zh: "頁面範圍", default: "all", placeholder: "all, 1-3, 5" },
      {
        key: "numbers",
        type: "checkbox",
        en: "Convert numbers and percentages to numeric cells (keep leading zeros as text)",
        zh: "將數字及百分比轉成可計算的儲存格（保留前導零為文字）",
        default: true,
        showIf: { target: "xlsx" },
      },
      {
        key: "tables",
        type: "checkbox",
        en: "Keep ruled tables as tables",
        zh: "將框線表格轉為表格",
        default: true,
        showIf: { target: ["docx", "md"] },
      },
      {
        key: "dpi",
        type: "number",
        en: "Rendering quality (dpi)",
        zh: "輸出解析度（dpi）",
        default: 150,
        min: 72,
        max: 300,
        showIf: { target: "pptx" },
      },
      {
        key: "editableText",
        type: "checkbox",
        en: "Use editable text boxes where possible. Other pages stay pictures without notes.",
        zh: "將可辨識的可見文字轉為可編輯文字方塊。其餘頁面保留為圖片，不附備忘稿。",
        default: false,
        showIf: { target: "pptx" },
      },
      {
        key: "notes",
        type: "checkbox",
        en: "Include speaker notes. In picture mode, these can contain hidden PDF text.",
        zh: "加入講者備忘稿。圖片模式可能帶入 PDF 隱藏文字。",
        default: true,
        showIf: { target: "pptx" },
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "report.docx",
        placeholderBy: {
          target: { docx: "report.docx", pptx: "report.pptx", md: "report.md", xlsx: "report.xlsx" },
        },
      },
    ],
  },
  {
    id: "markdown-to-doc",
    category: "convert",
    en: "Markdown to document",
    zh: "Markdown 轉辦公文件",
    desc: {
      en: "Set Markdown as a Word document or a laid-out PDF.",
      zh: "將 Markdown 排版輸出成 Word 文件或 PDF。",
    },
    accepts: ["md", "txt"],
    multiple: true,
    worker: { script: "documents.py", op: "from_markdown" },
    ready: true,
    options: [
      {
        key: "target",
        type: "select",
        en: "Convert to",
        zh: "輸出格式",
        default: "docx",
        choices: [
          { value: "docx", en: "Word (.docx)", zh: "Word（.docx）" },
          { value: "pdf", en: "PDF", zh: "PDF" },
        ],
      },
      {
        key: "pageSize",
        type: "select",
        en: "Paper size",
        zh: "紙張大小",
        default: "a4",
        showIf: { target: "pdf" },
        choices: [
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "legal", en: "Legal", zh: "Legal" },
          { value: "a3", en: "A3", zh: "A3" },
        ],
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "notes.docx",
        placeholderBy: { target: { docx: "notes.docx", pdf: "notes.pdf" } },
        singleOnly: true,
      },
    ],
  },

  // --- 資安處理 ------------------------------------------------------------
  {
    id: "deident",
    category: "security",
    en: "De-identification",
    zh: "去識別化",
    desc: {
      en: "Find personal data and take it out — redacted out of a PDF, masked or labelled in a text file.",
      zh: "偵測個人資料並移除：PDF 直接自檔案塗銷，文字檔則遮蔽或標示。",
    },
    // The file says whether it is a PDF or text, so the worker follows the file
    // rather than making the user answer a question they have already answered.
    accepts: [...PDF, ...TEXTISH],
    multiple: true,
    inputs: {
      en: "Choose 1–12 files (PDF, TXT, CSV, MD, JSON, XML). Batch limit of 60 MiB and 500 PDF pages total. Download separate results as a ZIP.",
      zh: "請選 1 至 12 份 PDF 或文字檔（TXT、CSV、MD、JSON、XML），可混選。每批合計上限 60 MiB、PDF 共 500 頁，多份結果以 ZIP 下載。",
      batchBytes: BATCH_BYTES,
      groups: [{ kinds: [...PDF, ...TEXTISH], min: 1, max: 12 }],
    },
    worker: { script: "deident.py", op: "run" },
    ready: true,
    reportPrimary: true,
    options: [
      DETECT,
      { key: "clearProperties", type: "checkbox", default: false, showIf: { preview: false },
        en: "Clear PDF properties and XMP", zh: "清除 PDF 屬性與 XMP" },
      { key: "preview", type: "checkbox", default: false,
        en: "Preview matches only, without writing a file", zh: "只預覽偵測結果，不產生檔案" },
      { key: "preserve", type: "lines", showIf: { preview: false },
        en: "Keep selected matches (PDF only, one preview code per line)",
        zh: "保留指定項目（限 PDF，每行一個預覽代碼）" },
      STYLE,
      { key: "pages", type: "text", en: "Pages (PDF only)", zh: "頁面範圍（僅 PDF）", default: "all", placeholder: "all, 1-3, 5" },
      {
        key: "blackBars",
        type: "checkbox",
        en: "Black bars instead of white space (PDF only)",
        zh: "以黑色色塊取代留白（僅 PDF）",
        default: false,
      },
      {
        key: "outputName",
        type: "text",
        en: "Output name",
        zh: "輸出檔名",
        placeholder: "masked.pdf",
        placeholderByKind: Object.fromEntries([
          ...PDF.map((kind) => [kind, "masked.pdf"]),
          ...TEXTISH.map((kind) => [kind, "masked.txt"]),
        ]),
        singleOnly: true,
      },
    ],
    requirements: [
      {
        keys: ["detect"],
        en: "Choose at least one kind of personal data to look for.",
        zh: "請至少選擇一種要偵測的個人資料。",
      },
    ],
  },
  {
    id: "pdf-password",
    category: "security",
    en: "Password & permissions",
    zh: "密碼與權限",
    desc: {
      en: "Set an open password and restrict printing, copying or editing — or take an existing password off.",
      zh: "設定開啟密碼並限制列印、複製或編輯，或解除既有的密碼保護。",
    },
    accepts: PDF,
    multiple: true,
    worker: {
      script: "pdf_security.py",
      op: "encrypt",
      from: "mode",
      calls: { add: { op: "encrypt" }, remove: { op: "decrypt" } },
    },
    ready: true,
    options: [
      {
        key: "mode",
        type: "select",
        en: "What to do",
        zh: "處理方式",
        default: "add",
        choices: [
          { value: "add", en: "Protect with a password", zh: "加上密碼保護" },
          { value: "remove", en: "Take the password off", zh: "解除密碼保護" },
        ],
      },
      {
        key: "userPassword",
        type: "password",
        en: "Password needed to open the file",
        zh: "開啟檔案所需的密碼",
        maxLength: 40,
        showIf: { mode: "add" },
      },
      {
        key: "ownerPassword",
        type: "password",
        en: "Owner password, needed to lift the limits below (optional)",
        zh: "擁有者密碼，日後解除下列限制時需要（選填）",
        maxLength: 40,
        showIf: { mode: "add" },
      },
      { key: "allowPrint", type: "checkbox", en: "Allow printing", zh: "允許列印", default: false, showIf: { mode: "add" } },
      { key: "allowCopy", type: "checkbox", en: "Allow copying text", zh: "允許複製文字", default: false, showIf: { mode: "add" } },
      { key: "allowModify", type: "checkbox", en: "Allow editing", zh: "允許編輯", default: false, showIf: { mode: "add" } },
      { key: "allowAnnotate", type: "checkbox", en: "Allow commenting", zh: "允許加註解", default: false, showIf: { mode: "add" } },
      {
        key: "allowAccessibility",
        type: "checkbox",
        en: "Allow screen readers",
        zh: "允許螢幕閱讀器",
        default: true,
        showIf: { mode: "add" },
      },
      {
        key: "password",
        type: "password",
        en: "Current password",
        zh: "目前的密碼",
        showIf: { mode: "remove" },
        required: true,
      },
    ],
    requirements: [
      {
        keys: ["userPassword", "ownerPassword"],
        showIf: { mode: "add" },
        en: "Enter an open password or an owner password.",
        zh: "請輸入開啟密碼或擁有者密碼。",
      },
    ],
  },
  {
    id: "pdf-metadata",
    category: "security",
    en: "Document properties",
    zh: "文件內容資訊",
    desc: {
      en: "Inspect, set or clear title, author and other PDF metadata.",
      zh: "檢視、設定或清除標題、作者及其他 PDF 中繼資料。",
    },
    accepts: PDF,
    worker: {
      script: "pdf_security.py",
      op: "metadata",
      from: "mode",
      calls: {
        clear: { op: "metadata" },
        set: { op: "metadata-set" },
      },
    },
    ready: true,
    requirements: [
      {
        keys: ["title", "author", "subject", "keywords"],
        showIf: { mode: "set" },
        en: "Fill in at least one document property.",
        zh: "請至少填寫一項文件內容資訊。",
      },
    ],
    options: [
      {
        key: "mode",
        type: "select",
        en: "Action",
        zh: "處理方式",
        default: "clear",
        choices: [
          { value: "clear", en: "Inspect and clear", zh: "檢視並清除" },
          { value: "set", en: "Set properties", zh: "設定內容資訊" },
        ],
      },
      {
        key: "clearInfo",
        type: "checkbox",
        en: "Clear document properties (title, author, keywords)",
        zh: "清除文件內容資訊（標題、作者、關鍵字）",
        default: true,
        showIf: { mode: "clear" },
      },
      { key: "clearXmp", type: "checkbox", en: "Clear XMP metadata", zh: "清除 XMP 中繼資料", default: true, showIf: { mode: "clear" } },
      { key: "clearBookmarks", type: "checkbox", en: "Clear bookmarks", zh: "清除書籤", default: false, showIf: { mode: "clear" } },
      { key: "title", type: "text", en: "Title", zh: "標題", showIf: { mode: "set" } },
      { key: "author", type: "text", en: "Author", zh: "作者", showIf: { mode: "set" } },
      { key: "subject", type: "text", en: "Subject", zh: "主旨", showIf: { mode: "set" } },
      { key: "keywords", type: "text", en: "Keywords", zh: "關鍵字", showIf: { mode: "set" } },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名" },
    ],
  },
  {
    id: "pdf-hidden-scan",
    category: "security",
    en: "Hidden content scan",
    zh: "隱藏內容掃描",
    desc: {
      en: "Inspect scripts, attachments, clipped images and content outside the crop box. Export just the visible pages.",
      zh: "檢查腳本、附件、局部被裁切的圖片與裁切框外內容，或只輸出可見畫面。",
    },
    accepts: PDF,
    worker: { script: "pdf_security.py", op: "hidden-scan" },
    options: [
      {key:"shareCopy",type:"checkbox",default:false,en:"Export visible pages only. Removes search, links, attachments and signatures. Review visible content before sharing.",zh:"輸出純影像副本。移除搜尋、連結、附件與數位簽章。分享前請檢查可見內容。"},
      {key:"dpi",type:"number",min:100,max:300,default:144,en:"Resolution (DPI)",zh:"解析度（DPI）",showIf:{shareCopy:true}},
      {key:"thumbnails", hideIf:{shareCopy:true}, type:"checkbox", default:false, en:"Save up to 8 previews in the job report (may contain private material)",zh:"在作業報告保存最多 8 張縮圖（可能包含私人內容）"},
      {key:"removeImages", hideIf:{shareCopy:true}, type:"checkbox", default:false, en:"Remove detected hidden images in a copy and recheck. Inspect the copy before sharing.",zh:"清除偵測到的未顯示圖片並複驗副本。分享前請核對畫面。"},
    ],
    ready: true,
  },
  {
    id: "doc-diff",
    category: "security",
    en: "Document comparison",
    zh: "文件差異比對",
    desc: {
      en: "Compare two documents side by side, down to the character.",
      zh: "並排比對兩份文件的差異，細至字元層級。",
    },
    accepts: [...PDF, ...OFFICE, ...TEXTISH],
    multiple: true,
    ordered: true,
    inputs: {
      en: "Choose exactly two files: the original first, then the revised version.",
      zh: "請選擇兩份檔案：原始版本在前，修訂版本在後。",
      groups: [{ kinds: [...PDF, ...OFFICE, ...TEXTISH], count: 2 }],
    },
    needs: ["office-legacy"],
    worker: { script: "text_tools.py", op: "documents" },
    ready: true,
    options: [
      { key: "ignoreSpace", type: "checkbox", en: "Ignore spacing changes", zh: "忽略空白差異", default: true },
      { key: "ignoreCase", type: "checkbox", en: "Ignore upper and lower case", zh: "忽略大小寫", default: false },
      { key: "outputName", type: "text", en: "Output name", zh: "輸出檔名", placeholder: "comparison.diff" },
    ],
  },
  {
    id: "text-diff",
    category: "security",
    en: "Compare pasted text",
    zh: "貼上文字比對",
    desc: {
      en: "Compare two blocks of text you paste in, rather than two files.",
      zh: "直接貼上兩段文字比對差異，不需上傳檔案。",
    },
    accepts: [],
    worker: { script: "text_tools.py", op: "diff" },
    ready: true,
    options: [
      {
        key: "left",
        type: "lines",
        verbatim: true,
        en: "Before",
        zh: "修改前",
        placeholder: "Paste the original version here",
        required: true,
      },
      {
        key: "right",
        type: "lines",
        verbatim: true,
        en: "After",
        zh: "修改後",
        placeholder: "Paste the new version here",
        required: true,
      },
      {
        key: "ignoreSpace",
        type: "checkbox",
        en: "Ignore differences in spacing",
        zh: "忽略空白差異",
        default: true,
      },
      { key: "ignoreCase", type: "checkbox", en: "Ignore letter case", zh: "忽略英文大小寫", default: false },
    ],
  },
  {
    id: "submission-check",
    category: "security",
    en: "Pre-submission check",
    zh: "送件前檢核",
    desc: {
      en: "Batch-verify a bundle: page sizes, fonts, blank fields, leftover data.",
      zh: "批次驗收送件文件：頁面尺寸、字型嵌入、欄位完整、敏感資料殘留。",
    },
    accepts: [...PDF, ...OFFICE, ...IMAGES],
    multiple: true,
    needs: ["office-legacy"],
    worker: { script: "submission.py", op: "check" },
    ready: true,
    options: [
      { ...DETECT, en: "Check PDF text for", zh: "檢查 PDF 文字層" },
      {
        key: "pageSize",
        type: "select",
        en: "Page size",
        zh: "頁面尺寸",
        default: "same",
        choices: [
          { value: "same", en: "Same as the first file", zh: "與第一個檔案一致" },
          { value: "a4", en: "A4", zh: "A4" },
          { value: "letter", en: "Letter", zh: "Letter" },
          { value: "a3", en: "A3", zh: "A3" },
          { value: "legal", en: "Legal", zh: "Legal" },
        ],
      },
    ],
  },
];

const BY_ID = new Map(TOOLS.map((t) => [t.id, t]));

function get(id) {
  return BY_ID.get(id) || null;
}

class ToolModeError extends Error {
  statusCode = 400;
}

// Which worker call a job makes. Most tools make the same one every time, but a
// tool that offers several modes says so with `from` (the option that chooses)
// and `calls` (what each choice runs) — that is what lets one entry reach ops
// that used to need a tool each. A call may name its own `script`, so a mode can
// live in a different worker from its neighbours.
function call(tool, options) {
  const worker = tool && tool.worker;
  if (!worker) return null;
  if (!worker.from) return { script: worker.script, op: worker.op };

  const field = (tool.options || []).find((o) => o.key === worker.from);
  const given = options ? options[worker.from] : undefined;
  const mode = String(given === undefined || given === "" ? field && field.default : given);
  if (!Object.hasOwn(worker.calls, mode)) {
    throw new ToolModeError("this tool cannot do that");
  }
  const chosen = worker.calls[mode];
  return { script: chosen.script || worker.script, op: chosen.op };
}

// The catalogue as the browser needs it: no worker wiring, no server paths.
function catalogue() {
  return {
    categories: CATEGORIES,
    suites: SUITES.map(({ id, en, zh, desc }) => ({ id, en, zh, desc })),
    tools: TOOLS.map((t) => ({
      id: t.id,
      category: t.category,
      // Which assistant owns this tool, so the portal knows to offer the
      // assistant instead of the tool. Absent means it stands on its own.
      ...(SUITE_OF.has(t.id) ? { suite: SUITE_OF.get(t.id) } : {}),
      en: t.en,
      zh: t.zh,
      desc: t.desc,
      accepts: t.accepts || [],
      multiple: !!t.multiple,
      ...(t.ordered ? { ordered: true } : {}),
      // A tool wanting a particular combination rather than any of `accepts`
      // says so, so the page can ask for it before the upload.
      ...(t.inputs ? { inputs: t.inputs } : {}),
      needs: t.needs || [],
      ready: !!t.ready,
      options: t.options || [],
      ...(t.requirements ? { requirements: t.requirements } : {}),
      ...(t.reportPrimary ? { reportPrimary: true } : {}),
      // A tool whose interface is not the standard form-and-run panel names it.
      ...(t.ui ? { ui: t.ui } : {}),
    })),
  };
}

module.exports = { CATEGORIES, SUITES, TOOLS, get, call, catalogue, ToolModeError };
