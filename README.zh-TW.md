# PDF 小幫手

[English](README.md) · [互動展示](https://teddashh.github.io/pdf-helper/) · [上游版本與參考來源](UPSTREAMS.md)

在自己的電腦使用 40 項文件工具。可以整理掃描頁、填表用印、OCR 辨識、轉換 Office 檔案、比對改稿或排版小冊。[展示頁](https://teddashh.github.io/pdf-helper/#catalogue)只用頁碼模擬排版，無須提供文件。

## 安裝

使用 Node.js 24 和 Python 3.14。Linux 實測環境以 LibreOffice 轉換 Office 文件，以 Tesseract 辨識文字。在 Debian 或 Ubuntu 可執行以下指令。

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

開啟[工具首頁](http://127.0.0.1:3000/apps/pdf)，用中文或英文搜尋。缺少外部程式或語言包時，目錄會提示。[文件轉檔](http://127.0.0.1:3000/apps/convert)依輸入檔案提供可選格式。也能直接開啟[頁面編輯器](http://127.0.0.1:3000/apps/doctools#pdf-editor)。請使用同一個瀏覽器設定檔查看歷史作業。

## 掃描與列印

依序選取檔案，設定參數後執行，再查看報告或下載成品。確認輸出前請保留原稿。

| 工具 ID | 操作方式 | API 選項範例 |
|---|---|---|
| `pdf-interleave` | 先選正面，再選背面。若送紙順序相反，可將背面反序。多出的頁面留在最後。 | `{"reverseBacks":true}` |
| `pdf-split-spreads` | 選擇先讀左頁或右頁，從左邊量出書脊位置，範圍為 10% 到 90%。 | `{"order":"right","splitPercent":48}` |
| `pdf-clean-pages` | 最多 1,000 頁。選 `blanks`、`duplicates` 或 `both`，先預覽，再開啟 `apply` 另存副本。 | `{"mode":"both","apply":false}` |
| `pdf-visual-diff` | 依序選舊版與新版，每份最多 100 頁。依頁碼比對，粉紅色標示像素差異，另列新增、移除及尺寸變動。門檻可設 0 到 254。 | `{"threshold":12,"changedOnly":true}` |
| `pdf-booklet` | 可左右裝訂，支援 `a4`、`a3`、`letter` 與 `legal`。末尾自動補白至四的倍數，雙面列印請沿短邊翻頁。 | `{"binding":"left","paper":"a4"}` |

交錯合併、拆跨頁和小冊排版每次輸入合計最多 2,000 頁。後兩項會將表單和註解固定在頁面。**裁切後，檔案裡仍可能保留另一半內容。** 請勿用裁切遮蔽機密。

清理時會保留含連結、表單欄位與註解的頁面。空白頁須全白且無文字。重複頁則比較畫面、文字、尺寸與旋轉角度。比對影像長邊上限約 1,440 像素，可能漏掉微小細節，請先核對清單。視覺比對無法檢出所有非視覺變動。啟用 `changedOnly` 且畫面相同時只會回傳報告。

## 本機 HTTP API

[小冊範例](docs/booklet.sh)使用 Bash、curl 7.82 以上和 jq。將 `input.pdf` 放在目前目錄，確保沒有同名的輸出檔 `booklet.pdf`，再執行以下指令。

```sh
bash docs/booklet.sh
```

所有端點都在 `/api/apps/doctools` 下，整個流程須沿用同一份 Cookie。

1. 用 `GET /catalogue` 讀取格式、選項及可用功能。向 `POST /uploads?name=input.pdf` 傳送檔案原始位元組，保留回傳的 `id`。
2. 向 `POST /jobs` 送出 JSON，例如 `{"tool":"pdf-booklet","uploadIds":["<id>"],"options":{"paper":"a4"}}`。布林及數值欄位應使用原生型別。記下回傳的作業 `id`。
3. 作業為 `queued` 或 `running` 時定期查詢 `GET /jobs/{id}`。完成後狀態為 `done`，讀取 `result.report` 和 `result.files`，將檔名做 URL 編碼，再用 `GET /jobs/{id}/files/{name}` 下載。其他終止狀態為 `failed`、`cancelled`、`interrupted`。
4. 以 `GET /jobs` 查詢近期作業，`POST /jobs/{id}/cancel` 取消作業，處理完畢可用 `DELETE /uploads/{id}` 刪除暫存輸入。

## 執行環境與隱私

伺服器綁定 127.0.0.1，請在可信任的電腦執行。能讀取資料目錄的人也能讀取檔案。瀏覽器用 30 天有效的 Cookie 區隔作業。伺服器先檢查檔案特徵、輸入組合與欄位型別。PDF 密碼選項只留在程序記憶體，其他設定與報告可能含文件文字。

| 設定 | 預設值與作用 |
|---|---|
| `PORT`、`PDF_DATA_DIR`、`PYTHON` | 連接埠 3000、`~/.pdf-helper`、專案虛擬環境或 `python3`。同時啟動多個實例時請分開資料目錄。 |
| `DOCTOOLS_MAX_UPLOAD` | 每檔 60 MB，每次最多 60 檔，各工具另有限制。 |
| `DOCTOOLS_UPLOAD_TTL_MS`、`DOCTOOLS_JOB_TTL_MS` | 暫存輸入保留 12 小時，已結束作業與輸出保留 7 天。啟動時與每隔 10 分鐘清理。 |
| `DOCTOOLS_LANE_GENERAL`、`DOCTOOLS_LANE_OFFICE`、`DOCTOOLS_LANE_OCR` | SQLite 記錄作業。預設一般作業可同時執行 3 個，Office 和 OCR 各 1 個。Office 請維持循序執行。 |
| `DOCTOOLS_WORKER_TIMEOUT_MS` | 預設 300,000 毫秒，個別工具可另訂。POSIX 環境取消作業會先終止衍生程序，再釋出名額。 |

翻譯預設關閉。啟用後會將文字送到指定服務，可能產生費用，請先確認可分享文件內容。透過環境變數提供金鑰，再以 `PDF_ENABLE_TRANSLATION=1 npm start` 啟動。預設使用 `openai:gpt-4o` 與 `OPENAI_API_KEY`。可用 `PPTX_ROLE_TRANSLATE=provider:model` 切換[供應商與模型](lib/ai/agents.config.json)。自訂 `LLM_BASE_OPENAI` 等端點時，請僅使用可信任的服務。測試使用本機模擬端點。

## 驗證與發布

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

本版通過 584 項測試。Chromium 另驗證 6 種 PDF 下載流程、編輯器與轉檔入口。應用程式靜態檔合計 110,402 位元組，含 92 組雙語訊息。[效能量測](scripts/benchmark_merge.py)以 PyMuPDF 2.3 合併兩份各 96 頁的檔案。暖機一組後，交錯執行七組。這次主機有其他工作同時執行，逐頁插入改為整段插入，程序耗時中位數從 4,436.5 降到 1,103.5 毫秒，減少 75.1%。文字、旋轉、書籤、連結與 36 dpi 畫面均一致。實際時間依硬體及文件而異。

`npm run site` 從[工具登錄表](lib/doctools/registry.js)與[應用程式樣式](public/teams.css)產生 `_site/`。靜態展示頁沒有文件處理伺服器。GitHub Pages 選用 GitHub Actions 後，以 `gh workflow run pages.yml --ref main` 發布預設分支的靜態檔。
