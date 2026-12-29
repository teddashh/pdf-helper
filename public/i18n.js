"use strict";
(function () {
  const STORE_KEY = "pdf-lang";
  const DICT = {
    en: {
      "brand.name": "PDF Helper",
      "dt.intro": "Choose a tool to open its settings and job history.",
      "dt.title": "PDF Helper",
      "brand.source": "Source code · AGPL-3.0",
      "dt.back": "← All tools",
      "dt.pickTool": "Pick a tool from the workspace to get started.",
      "dt.unknownTool": "That tool isn't available. Pick one from the workspace.",
      "dt.dropHere": "Drop files here, or click to choose",
      "dt.accepts": "Accepts {list}",
      "dt.run": "Run",
      "dt.jobs": "My jobs",
      "ink.pad": "Draw your signature here",
      "ink.weight": "Stroke width",
      "ink.undo": "Undo stroke",
      "ink.clear": "Start over",
      "ink.make": "Create PNG",
      "ink.stamp": "Stamp PDF",
      "ink.seam": "Straddle seal",
      "ink.media": "Transparent PNG preview",
      "ink.missing": "Draw a signature first.",
      "ink.date": "Check the date and time.",
      "ink.caption": "A date mark is visible text under the artwork. Leave it off if your image already has one.",
      "dt.studio": "Open in Studio",
      "dt.continue": "Continue with",
      "dt.nextTool": "Next tool",
      "dt.nextOpen": "Open tool",
      "dt.nextLoading": "Preparing the document…",
      "dt.nextLarge": "This PDF exceeds the upload limit. Download it to continue.",
      "dt.nextMissing": "The file expired or is no longer available. Choose it again.",
      "dt.nextFailed": "Could not open this file. Please try again.",
      "dt.noJobs": "Nothing yet.",
      "dt.retryJobs": "Refresh now",
      "dt.jobsOffline": "Could not refresh jobs; trying again…",
      "dt.uploading": "Uploading {name}…",
      "dt.submitUnknown": "Submission unconfirmed. Check My jobs before retrying.",
      "dt.submitting": "Submitting…",
      "dt.queued": "Queued — see “My jobs” below.",
      "dt.pickFirst": "Choose a file first.",
      "dt.oneFileOnly": "This tool takes one file at a time; only the first selected file was added.",
      "dt.notAccepted": "{name} is a {kind} file, which this tool does not accept.",
      "dt.replaced": "{name} replaced the previously selected file.",
      "dt.required": "Fill in “{field}” before running this tool.",
      "dt.number": "“{field}” must be a number.",
      "dt.numberRange": "“{field}” must be {range}.",
      "dt.maxLength": "“{field}” must be at most {max} characters.",
      "dt.moveUp": "Move file up",
      "dt.moveDown": "Move file down",
      "dt.removeFile": "Remove {name}",
      "dt.cancel": "Cancel",
      "dt.cancelFailed": "Could not confirm cancellation. Check the job and retry.",
      "dt.report": "What was found",
      "dt.loadError": "Could not load the tool list.",
      "suite.title": "PDF tools",
      "suite.description": "Only translation and document Q&A / summary can send text to your chosen provider. Both are off by default. Leave them off to keep all text on this device.",
      "suite.convert": "Convert files",
      "suite.search": "Search by task or format",
      "suite.none": "No tool here matches that.",
      "conv.files": "Your files",
      "conv.drop": "Drop files here, or click to choose",
      "conv.to": "Convert to",
      "conv.run": "Convert",
      "conv.jobs": "My conversions",
      "conv.pickFormat": "Choose what it should become.",
      "conv.noRoute": "There is nothing to convert this kind of file into.",
      "conv.replaced": "That is a different kind of file, so it replaced the last one.",
      "conv.sameKind": "{name} was not added; convert one kind of file at a time.",
      "conv.oneFileOnly": "{name} was not added; this conversion takes one file at a time.",
      "conv.pagePictures": "page pictures",
      "conv.slideModes": "page pictures or editable text",
      "conv.ruledTables": "ruled tables with selectable text",
      "conv.fmt.pdfa": "PDF/A-2b",
      "dt.checkFirst": "Run a pre-submission check first",
      "dt.archive": "Need an archival copy? Convert to PDF/A-2b and verify it",
      "conv.fmt.pdf": "PDF",
      "conv.fmt.docx": "Word",
      "conv.fmt.odt": "OpenDocument text",
      "conv.fmt.rtf": "Rich text",
      "conv.fmt.xlsx": "Excel",
      "conv.fmt.ods": "OpenDocument sheet",
      "conv.fmt.pptx": "PowerPoint",
      "conv.fmt.odp": "OpenDocument slides",
      "conv.fmt.md": "Markdown",
      "conv.fmt.png": "PNG images",
      "conv.fmt.jpg": "JPG images",
      "dt.status.queued": "Queued",
      "dt.status.running": "Running",
      "dt.status.done": "Done",
      "dt.status.failed": "Failed",
      "dt.status.cancelled": "Cancelled",
      "dt.status.interrupted": "Interrupted",
      "ed.dropPdf": "Drop a PDF here, or click to choose",
      "ed.pdfOnly": "Choose a PDF to open in the editor.",
      "ed.imageOnly": "Choose a PNG, JPG, GIF, BMP, TIFF or WebP picture.",
      "ed.opening": "Laying the document out…",
      "ed.openFailed": "The document could not be laid out.",
      "ed.colour": "Colour",
      "ed.size": "Size",
      "ed.undo": "Undo",
      "ed.redo": "Redo",
      "ed.delete": "Delete selected",
      "ed.startOver": "Start over",
      "ed.apply": "Apply",
      "ed.page": "Page {n} of {total}",
      "ed.nothing": "Nothing has been placed on the page yet.",
      "ed.placePicture": "Now drag a box on the page to place it.",
      "ed.replaceHint": "Click to replace this text",
      "ed.tool.select": "Select",
      "ed.tool.text": "Text",
      "ed.tool.highlight": "Highlight",
      "ed.tool.rect": "Rectangle",
      "ed.tool.ellipse": "Ellipse",
      "ed.tool.line": "Line",
      "ed.tool.erase": "Erase",
      "ed.tool.image": "Picture",
      "ed.help.select": "Drag anything you have placed to move it. Click text that is already on the page to replace it.",
      "ed.help.text": "Drag a box where the text should go, then type.",
      "ed.help.highlight": "Drag across what you want marked.",
      "ed.help.rect": "Drag to draw a rectangle.",
      "ed.help.ellipse": "Drag to draw an ellipse.",
      "ed.help.line": "Drag from one end of the line to the other.",
      "ed.help.erase": "Drag over what should go. Erasing removes it from the file rather than covering it, along with anything else inside the box.",
      "ed.help.image": "Drag a box where the signature or picture should sit.",
    },
    zh: {
      "conv.fmt.pdfa": "PDF/A-2b",
      "dt.checkFirst": "轉檔前可先做送件前檢核",
      "dt.archive": "需要長期保存嗎？轉成 PDF/A-2b 並驗證",
      "brand.name": "PDF Helper",
      "dt.intro": "選擇工具即可查看設定與工作紀錄。",
      "dt.title": "🧰 文件工具箱",
      "brand.source": "原始碼 · AGPL-3.0",
      "dt.back": "← 所有工具",
      "dt.pickTool": "請從工作區選擇一個工具開始。",
      "dt.unknownTool": "找不到這個工具，請從工作區重新選擇。",
      "dt.dropHere": "將檔案拖曳到這裡，或點擊選擇",
      "dt.accepts": "可接受 {list}",
      "dt.run": "執行",
      "ink.pad": "請在此手寫簽名",
      "ink.weight": "筆觸粗細",
      "ink.undo": "復原一筆",
      "ink.clear": "清除重寫",
      "ink.make": "產生 PNG",
      "ink.stamp": "替 PDF 用印",
      "ink.seam": "蓋騎縫章",
      "ink.media": "透明底 PNG 預覽",
      "ink.missing": "請先在簽名板上簽名。",
      "ink.date": "請檢查日期標記的日期與時間。",
      "ink.caption": "日期標記會以小字印在圖案下方。若圖檔已有日期，請選「不上日期」。",
      "dt.studio": "在工作室開啟",
      "dt.continue": "接續處理",
      "dt.nextTool": "下一個工具",
      "dt.nextOpen": "開啟工具",
      "dt.nextLoading": "正在準備文件…",
      "dt.nextLarge": "這份 PDF 超過上傳限制，請先下載檔案。",
      "dt.nextMissing": "檔案已過期或無法使用，請重新選擇。",
      "dt.nextFailed": "無法開啟這份檔案，請重試。",
      "dt.jobs": "我的作業",
      "dt.noJobs": "目前沒有作業。",
      "dt.retryJobs": "立即重新整理",
      "dt.jobsOffline": "暫時無法更新作業，正在重試…",
      "dt.uploading": "上傳 {name} 中…",
      "dt.submitUnknown": "未能確認是否送出，請先檢查「我的作業」再重試。",
      "dt.submitting": "送出中…",
      "dt.queued": "已排入佇列 —— 請見下方「我的作業」。",
      "dt.pickFirst": "請先選擇檔案。",
      "dt.oneFileOnly": "這個工具一次只能處理一個檔案；本次只加入第一個選取的檔案。",
      "dt.notAccepted": "{name} 是 {kind} 檔，這個工具不接受此格式。",
      "dt.replaced": "{name} 已取代先前選取的檔案。",
      "dt.required": "執行前請填寫「{field}」。",
      "dt.number": "「{field}」必須是數字。",
      "dt.numberRange": "「{field}」必須為 {range}。",
      "dt.maxLength": "「{field}」最多只能有 {max} 個字元。",
      "dt.moveUp": "將檔案上移",
      "dt.moveDown": "將檔案下移",
      "dt.removeFile": "移除 {name}",
      "dt.cancel": "取消",
      "dt.cancelFailed": "無法確認是否已取消，請查看作業狀態後重試。",
      "dt.report": "檢查結果",
      "dt.loadError": "無法載入工具清單。",
      "suite.title": "PDF 工具",
      "suite.description": "只有「逐句翻譯」和「文件問答與摘要」會將文字傳送至您指定的服務。兩者預設關閉，未啟用時所有文字都留在本機。",
      "suite.convert": "快速轉檔",
      "suite.search": "搜尋這些工具",
      "suite.none": "這裡沒有符合的工具。",
      "conv.files": "您的檔案",
      "conv.drop": "將一或多個檔案拖曳到這裡，或點擊選擇",
      "conv.to": "轉換為",
      "conv.run": "開始轉檔",
      "conv.jobs": "我的轉檔",
      "conv.pickFormat": "請選擇要轉成的格式。",
      "conv.noRoute": "這種檔案目前沒有可轉換的輸出格式。",
      "conv.replaced": "這是另一種檔案，已取代前一個檔案。",
      "conv.sameKind": "未加入 {name}；請一次只轉換同一類檔案。",
      "conv.oneFileOnly": "未加入 {name}；這個轉檔一次只能處理一個檔案。",
      "conv.pagePictures": "每頁為圖片",
      "conv.slideModes": "逐頁圖片或可編輯文字",
      "conv.ruledTables": "可選取文字的框線表格",
      "conv.fmt.pdf": "PDF",
      "conv.fmt.docx": "Word 文件",
      "conv.fmt.odt": "ODF 文件",
      "conv.fmt.rtf": "RTF 格式",
      "conv.fmt.xlsx": "Excel 試算表",
      "conv.fmt.ods": "ODF 試算表",
      "conv.fmt.pptx": "PowerPoint 簡報",
      "conv.fmt.odp": "ODF 簡報",
      "conv.fmt.md": "Markdown",
      "conv.fmt.png": "PNG 圖片",
      "conv.fmt.jpg": "JPG 圖片",
      "dt.status.queued": "排隊中",
      "dt.status.running": "執行中",
      "dt.status.done": "完成",
      "dt.status.failed": "失敗",
      "dt.status.cancelled": "已取消",
      "dt.status.interrupted": "已中斷",
      "ed.dropPdf": "將 PDF 拖曳到這裡，或點擊選擇",
      "ed.pdfOnly": "請選擇一份要在編輯器中開啟的 PDF。",
      "ed.imageOnly": "請選擇 PNG、JPG、GIF、BMP、TIFF 或 WebP 圖片。",
      "ed.opening": "正在排版文件…",
      "ed.openFailed": "無法排版此文件。",
      "ed.colour": "顏色",
      "ed.size": "大小",
      "ed.undo": "復原",
      "ed.redo": "重做",
      "ed.delete": "刪除選取",
      "ed.startOver": "重新開始",
      "ed.apply": "套用",
      "ed.page": "第 {n} / {total} 頁",
      "ed.nothing": "頁面上尚未加入任何內容。",
      "ed.placePicture": "請在頁面上拖曳出範圍以放置圖片。",
      "ed.replaceHint": "點擊以取代這段文字",
      "ed.tool.select": "選取",
      "ed.tool.text": "文字",
      "ed.tool.highlight": "螢光筆",
      "ed.tool.rect": "矩形",
      "ed.tool.ellipse": "橢圓",
      "ed.tool.line": "線條",
      "ed.tool.erase": "移除",
      "ed.tool.image": "圖片",
      "ed.help.select": "拖曳已加入的物件即可移動；點擊頁面上原有的文字可直接取代。",
      "ed.help.text": "在要放文字的位置拖曳出方塊，然後輸入內容。",
      "ed.help.highlight": "在要標記的範圍上拖曳。",
      "ed.help.rect": "拖曳以繪製矩形。",
      "ed.help.ellipse": "拖曳以繪製橢圓。",
      "ed.help.line": "從線的一端拖曳到另一端。",
      "ed.help.erase": "在要刪除的範圍上拖曳。刪除為真實移除，並非以白框覆蓋；該範圍內的其他內容亦會一併移除。",
      "ed.help.image": "在要放置簽名或圖片的位置拖曳出方塊。",
    },
  };

  function getLang() {
    return localStorage.getItem(STORE_KEY) === "zh" ? "zh" : "en";
  }

  function setLang(l) {
    localStorage.setItem(STORE_KEY, l === "zh" ? "zh" : "en");
    if (document.getElementById("studio")) {
      applyStatic(document);
      language.textContent = getLang() === "zh" ? "English" : "繁體中文";
      window.dispatchEvent(new Event("pdf-language"));
      return;
    }
    location.reload();
  }

  function tFor(language, key, params) {
    const lang = language === "zh" ? "zh" : "en";
    let s = DICT[lang][key];
    if (s == null) s = DICT.en[key];
    if (s == null) s = key;
    if (params) {
      s = s.replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? params[k] : m));
    }
    return s;
  }

  function t(key, params) {
    return tFor(getLang(), key, params);
  }

  // Swap text/placeholder/title for any element tagged with a data-i18n* attr.
  function applyStatic(root) {
    root = root || document;
    root.querySelectorAll("[data-i18n]").forEach((el) => {
      el.textContent = t(el.getAttribute("data-i18n"));
    });
    root.querySelectorAll("[data-i18n-ph]").forEach((el) => {
      el.setAttribute("placeholder", t(el.getAttribute("data-i18n-ph")));
    });
    root.querySelectorAll("[data-i18n-title]").forEach((el) => {
      el.setAttribute("title", t(el.getAttribute("data-i18n-title")));
    });
    document.documentElement.lang = getLang() === "zh" ? "zh-Hant" : "en";
  }

  const language = document.getElementById("lang");
  language.textContent = getLang() === "zh" ? "English" : "繁體中文";
  language.addEventListener("click", () => setLang(getLang() === "zh" ? "en" : "zh"));

  window.I18N = { getLang, setLang, t, tFor, applyStatic };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", () => applyStatic(document));
  } else {
    applyStatic(document);
  }
})();
