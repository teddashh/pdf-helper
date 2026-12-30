# PDF 小幫手

[English](README.md) · [互動展示](https://teddashh.github.io/pdf-helper/) · [上游版本與參考來源](UPSTREAMS.md)

在 GitHub Pages 開啟[頁面工作台（Page Studio）](https://teddashh.github.io/pdf-helper/)，就能直接在瀏覽器裡編輯 PDF。可以先試六頁插畫圖鑑，或拖入自己的檔案。[本機版](#安裝)是單人使用的工具箱，提供 46 項文件工具，包含 OCR、填表、用印、版本比對與 Office 轉檔。

> **致謝**
>
> 感謝 [Jason Tools 文件工具箱](https://github.com/jasoncheng7115/jt-doc-tools)（jt-doc-tools，AGPL-3.0）開放原始碼。PDF 小幫手的五大工具分類與部分功能構想參考了這個專案。本機版「隱藏內容掃描」中的隱藏影像檢查與純影像副本功能，改編自該專案的程式碼。兩個模組均沿用 AGPL-3.0 並保留來源註記，詳見 [UPSTREAMS.md 的改編紀錄](UPSTREAMS.md#jason-tools)。

![頁面工作台顯示六頁插畫圖鑑、選頁工具與列印設定](docs/studio.zh-TW.png)

## 標註、分件與送件檢查

在**頁面工作台**按 Ctrl+K 或 ⌘K，搜尋指令或輸入頁碼。選一頁按「標註與簽名」，即可手寫、加字、畫螢光筆、圈選或移動圖層。可復原單筆標註，套用後也可復原整次編輯。要再修改圖層請儲存專案。下載的 PDF 會保留原文並疊加標註。手寫簽名沒有數位憑證，塗黑文字仍可讀取底下的原文。

「智慧分件」可依書籤、文字、空白頁、指定 QR 碼或 Patch T 分隔頁切分。核對頁碼對照表後可逐份下載或分批打包，每個 ZIP 最多 12 份、60 MiB。Pages 上也能直接標註與辨識分隔頁。

**純影像副本**會依選頁、旋轉、手寫標記與列印版面，直接從瀏覽器產生新的 PDF。原始檔不會上傳。每個版位以最高 144 DPI 繪製，長邊上限 4,096 像素。紙面上的內容仍可被人閱讀或用 OCR 辨識。需要遮蔽時，請先清除敏感文字並逐頁核對。含可切換圖層的 PDF 請用這個選項，普通匯出會停止，以免隱藏圖層意外顯示。

### 製作印章與簽名

**在瀏覽器直接用印**　開啟[製章範例](https://teddashh.github.io/pdf-helper/#seals)，按「用此款式製章」，或在工作台按「製章與簽名」。

1. 輸入一至四字印文，選方章或圓章、朱文或白文、排列與印泥。也可選「字型簽名」輸入姓名，或選「手寫簽名」調整筆觸、書寫並復原。
2. 日期標記預設關閉。選日期或日期與時間，可切換西元、民國並調整大小。留空會在下載或定位時套用本機時間。
3. 可直接下載透明底 PNG。要蓋在文件上，請按「開啟我的 PDF」或沿用已載入的文件，指定頁碼後按「定位用印」。拖曳圖層並調整寬度，按「套用」，再下載 PDF。儲存專案可保留可編輯圖層。

文字、筆跡與 PDF 在瀏覽器處理。首次使用某款字型時，瀏覽器會從本站下載該字型，缺字會列出字元及編碼。手寫不需載入字型。原尺寸 PNG 適合重複使用，專案內則保存有大小上限的單色透明圖層。專案和已啟用的本機草稿含原始文件與用印圖樣，請妥善保管。

**選字型**　點選[十款印樣](https://teddashh.github.io/pdf-helper/#seals)，可以「春日平安」比較方章、圓章各自的白文與朱文。按「用此款式製章」後換成自己的姓名，選單會標出每款缺少的字。例如「陳小明印」有 7 款可用，敬峰中山王篆缺「陳」。程式不會自行換字或替換字型。

| 想要的效果 | 可試的字型 |
|---|---|
| 古典篆印 | 工作台預設全字庫《說文解字》(`shuowen`)。另有霞鶩篆書 (`lxgwseal`) 和敬峰中山王篆 (`jingfeng`)。古今字形有別，請逐字核對。 |
| 易辨讀的楷書 | 波波標楷 (`bopokai`)、霞鶩文楷 TC (`wenkai`)、馬善政毛筆楷書 (`mashan`)。安裝版與 API 仍預設文楷。 |
| 橫勢與波磔 | 墨波隸 (`mobo`) 依筆畫中線重繪，呈現現代隸意。 |
| 筆觸與簽名 | 莫大毛筆 (`bakudai`)、辰宇落雁體 (`chenyu`)、志莽行書 (`zhimang`)。 |

《說文解字》字型來源為數位發展部，CNS11643中文標準交換碼全字庫網站，https://www.cns11643.gov.tw。詳見[字型與授權](UPSTREAMS.md#seal-and-signature-fonts)。

**實測**　Chromium 暖機後交錯製作「春日平安」九組，重用印泥紋理後，繪製中位數由 76 降至 30 毫秒。五組 PNG 的位元組一致。此數據不含字型下載。模擬慢速連線分四次輸入時，同一字型請求由四次降至一次。

在本機版選擇下列工具。執行後可下載透明底 PNG，或按一下將成品帶到「用印與簽名」(`pdf-stamp`) 或「騎縫章」(`pdf-seam-stamp`)，再選 PDF。請只使用獲授權的印章與簽名，妥善保管可重複使用的圖檔。

| 工具 | 操作 |
|---|---|
| [製作印章](http://127.0.0.1:3000/apps/doctools#seal-generate) | 輸入 1 至 4 字，選方章或圓章、直排或橫排、飽滿或斑駁。白文的字形挖空透明，會透出紙面內容。朱文為紅字紅框。 |
| [打字簽名](http://127.0.0.1:3000/apps/doctools#sign-type) | 輸入最多 32 字的姓名，產生字型簽名。與印章共用十款內附字型，遇缺字請換字型。 |
| [手寫簽名](http://127.0.0.1:3000/apps/doctools#sign-draw) | 用滑鼠、觸控筆或手指書寫。程式會裁掉四周透明空白。 |

「陳小明印」直排從右欄往下讀（上排「明陳」，下排「印小」），橫排從左往右讀（上排「陳小」，下排「明印」）。用印時可指定頁碼、位置與寬度。騎縫章將一張圖分切到同一份 PDF 的頁緣，切片過細時請減少每枚跨頁數。

**日期標記**預設關閉。製圖或套用到 PDF 時擇一加入，避免重複。留白使用執行時的本機時間，或輸入西元日期 `2026-12-29` 或日期與時間 `2026-12-29T14:30`。選民國格式可顯示 `115/12/29 14:30`。日期標記隨圖片縮放、旋轉或分切。這些圖像不提供身分或時間驗證。

### 批次下載

在 `pdf-compress`、`pdf-stamp` 或 `deident` 選多份文件，即可用同一組設定逐檔處理。每批最多 12 份文件，PDF 合計 500 頁，輸入共 60 MiB（含用印共用的一張圖片），壓縮成 ZIP 前的輸出另限 60 MiB。核對逐檔報告，ZIP 只含成功項目。僅預覽或全部失敗時不產生 ZIP。

`deident` 可混選 PDF 和 TXT、CSV、MD、JSON、XML。每份文字檔各自輸出為 UTF-8（含 BOM）的 `.txt`。沿用 PDF 預覽保留代碼時，檔案和順序須與預覽時相同。

### 安裝版工具

可在目錄切換精簡模式，收合說明並保留警告。下列參數也適用於本機作業 API。

| 目的 | 工具與參數 | 分享前的檢查 |
|---|---|---|
| 匯出 Excel | `pdf-to-doc` 搭配 `{"target":"xlsx","pages":"1,3","numbers":true}` | 每個有文字層的框線表格各一張工作表。保留前導零，公式字串只存文字。掃描稿請先 OCR。 |
| 編輯簡報文字 | `pdf-to-doc` 搭配 `{"target":"pptx","editableText":true,"notes":false}` | 文字方塊的字型與位置可能有差異。無法確認可見性的頁面會列入報告，保留整頁圖片並略過備忘稿。 |
| 挑選附件 | 在「擷取 PDF 內容」列出附件並勾選，或用 `pdf-extract` 搭配 `{"take":"attachments","mode":"save","attachmentNumbers":"1,3-5"}` | 單檔留空代表全部。`strip` 只從副本移除文件附件。無法安全分離的關聯附件會停止輸出。註解附件可能仍在。 |
| 只分享畫面 | `pdf-hidden-scan` 搭配 `{"shareCopy":true,"dpi":144}` | 安裝版會重開檢查，報告只列數量。副本不保留搜尋、簽章、連結或原始附件。加密文件請先另行處理。 |
| 修復翻拍 | `scan-repair` 搭配 `{"perspective":"auto","proof":true}` | 可拖曳紙張四角手動校正，先比對前後畫面。 |
| 長文件辨識 | `pdf-ocr` 搭配 `{"pages":"201-212"}` | 檢查每頁文字與信心值，依報表列出的範圍重試。每檔最多嘗試 500 頁，單次作業共用 26 分鐘。 |
| 插頁後比對 | `pdf-visual-diff` 搭配 `{"anchors":"1=2, 3=4"}` | 對照文字摘錄和差異圖。使用 `{"align":false}` 可按原始頁次比對。 |
| 批次填表 | `pdf-fill` 加一份 PDF 及 UTF-8 CSV 或 JSON，設定 `{"mapping":["name=Customer"],"previewRow":2}` | 單選欄位須使用精確選項值。預覽後改用 `"batch":"zip"`。有錯就不輸出整批。上限 250 筆、資料 2 MiB、合計 2,500 頁。 |
| 清除敏感文字 | `deident` 搭配 `{"preview":true}`，再使用遮蔽與複檢流程 | 逐項核對偵測與排除結果，以 `submission-check` 複檢成品。圖片、漏辨文字、表單與附件仍需人工複核。 |
| 檢查未顯示圖片 | `pdf-hidden-scan` 搭配 `{"thumbnails":true}` | 縮圖可能含隱私資料。另開 `"removeImages":true` 才會移除並複檢畫面。請保留原稿。 |
| 平鋪圖片浮水印 | `pdf-watermark` 加一張圖片及 PDF，設定 `{"mode":"image","layout":"tiled","size_mm":40,"gap_mm":20}` | `"flatten":true` 會把整份文件壓成圖片，包括未加浮水印的頁面，文字搜尋、連結與表單功能會消失。 |

### 檢查裁切或塗銷過的文件

分享前，在安裝版執行「隱藏內容掃描」。報告會逐頁統計裁切框外的字元、圖片與圖形，並列出原始像素超出裁切路徑的圖片。影像採抽樣檢查，細小或低對比內容可能漏報。若顯示「檢查未完成」，請分割檔案再試。

「清除未顯示圖片」會保留局部可見的圖。要捨棄原始物件，請匯出「純影像副本」並逐頁確認。畫面上的資訊仍可用 OCR 讀取。編輯器與批次塗銷也會清除過時的內嵌頁面縮圖。

## 頁面工作台

1. 在範例搜尋 `coast`，按「選取符合頁面」，選「只匯出選取頁」及「A4 小冊 · 左裝訂」。按任一面查看兩頁並排的內容。下載後雙面列印，沿短邊翻頁，再對摺成冊。
2. 加入 PDF 會取代範例。可用角落勾選框、Shift 連選或輸入 `1, 3-6`。拖曳整組頁面，也可用前移、後移、旋轉、反序、複製和移除。保留最近 50 次編輯以便復原或重做，切換語言也會保留編排。
3. 兩疊掃描稿依序加入正面、背面。若第二疊是倒序，勾選「背面為反序掃描」再交錯合併。最後一張單面可多一頁正面。其他不等長的組合請用本機工具 `pdf-interleave`。
4. 「檢查空白與重複頁」找出無文字的全白頁，以及長邊 720 像素預覽、文字與幾何資訊均相符的頁面。含註解的頁面會略過。預覽可能漏掉細節，請並排核對後再選取移除。搜尋需要文字層，掃描稿請先做 OCR。
5. 選取單頁，開啟「章節書籤」命名，之後可從章節索引跳頁。焦點在縮圖上時，用方向鍵、Home 或 End 移動，按住 Shift 延伸選取。
6. 選「原頁面尺寸」會重建指向保留頁的內部連結與階層書籤。目標頁重複時，連結指向第一份。列印可用 A4、A3、Letter 或 Legal，選左裝訂、右裝訂小冊，或每張 2、4、6、9 頁的講義。按紙張預覽核對版面。小冊與講義會省略書籤、連結及註解。
7. 按「儲存專案」下載 `layout.pdfstudio`。用「開啟專案」還原來源檔、頁序、旋轉、章節、選頁、匯出範圍與版面。復原紀錄會重新開始。讀取失敗時保留目前編排，開檔、檢查和背景匯出都可以取消。

**請妥善保管專案檔。** 專案會內嵌仍有使用的每一份完整來源 PDF，包括已從排版移除的頁面。對外分享請匯出 PDF，重建文件會使數位簽章失效。**選頁或裁切無法保證清除機密資訊。** 請用遮蔽工具實際移除內容並核對成品。

工作台最多容納 12 份 PDF，合計 60 MiB、500 頁，包含為復原保留的來源。加密文件與互動表單請先使用專用工具處理。

### 從掃描件到可列印的 PDF

在六頁範例按「多步流程」，選「旋轉後裝訂」並執行。每一步都能翻頁比對處理前後的同一位置。小冊共有四個印刷面，補兩個空白頁位。確認後可直接下載，或按「附加至工作台」，再用「復原」撤銷附加。更動來源或開始新流程時，上一份單檔結果會失效。

- **目前文件**沿用工作台的頁面範圍與版面。若流程內還要排成小冊或講義，先選「原頁面尺寸」。按「選取多份 PDF 分別處理」會逐檔從原始頁面開始，一次最多 12 份、合計 60 MiB。已完成的結果另有 60 MiB 空間。可先下載 ZIP，再釋放已完成檔案。失敗的檔案可以更換，再按「只重跑未完成的檔案」。取消時保留已完成的批次結果。
- **展示頁**直接在瀏覽器旋轉、排小冊或製作每張 2、4、6、9 頁的講義。**安裝版**可改選「僅限瀏覽器」，使用相同操作、逐步比對及批次 ZIP，不建立主機作業。目前分頁會記住模式。匯入純瀏覽器設定會選取此模式，匯入其他設定不會擅自切回主機。批次開始後需先清空批次才能切換。預設的「此主機」會將檔案送至自己的主機，另支援 OCR、調整紙張、編頁、框線、文字浮水印及壓縮。可套用「掃描件辨識與編頁」，選擇已安裝的辨識語言。取消勾選逐步比對可省下下載中間檔的流量。主機會在作業紀錄保留中間結果。若無法確認送出狀態，重試前先查「我的作業」。
- **下載設定**可保存最多八個步驟。匯入 JSON 會先驗證整份設定，成功才取代現有流程。設定檔不含 PDF，可能含有浮水印及頁尾文字。以下設定可在兩個版本使用。

```json
{"version":1,"steps":[{"tool":"pdf-rotate","options":{"angle":90}},{"tool":"pdf-booklet","options":{"binding":"left","paper":"a4"}}]}
```

### 本機草稿

加入自己的 PDF，展開「本機草稿」。按「啟用自動儲存」或「還原並續存」才會寫入。最後儲存後可保留 1 小時、24 小時或 7 天。面板會顯示大小、到期時間及瀏覽器能提供的剩餘容量估計。按「刪除草稿」同時停止自動儲存，保留畫面上的排版。工作台開啟時或下次造訪時會清除過期草稿。

每個瀏覽器設定檔與帳號在 IndexedDB 保留一份草稿，含完整來源檔。程式未加密這份本機資料，請勿在共用裝置啟用。清除瀏覽器資料或遺失本機版的帳號 Cookie 可能導致無法還原。長期保留請下載專案。切換帳號後，舊分頁無法讀取草稿或傳送文件，請重新登入並載入頁面。主機工具清單逾時時仍可使用瀏覽器列印。

### 在本機版接續處理

離開前先儲存專案。「接著處理」只把編排後的 PDF 送到工具伺服器。可從作業結果開回工作台，或直接轉到相容工具，無須重新上傳。開啟編輯器時可取消等待。註解與文字替換可復原或重做最近 50 次編輯，拖曳中斷會還原位置。

分頁隱藏時「我的作業」暫停更新。連線失敗時逐步延長重試間隔，最長 30 秒。可按「立即重新整理」查詢。送出逾時請先查作業紀錄，避免重複送件。排隊、執行與取消收尾期間，清理程式會保留作業使用中的輸入檔，待工作程序結束後才清理到期檔案。

## 安裝

使用 Node.js 24 和 Python 3.14。基本安裝完成後即可離線用印、簽名與處理 PDF，無須 API 金鑰。若不需 Office 轉檔與 OCR，可略過前兩行 Debian 或 Ubuntu 套件安裝指令。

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

### 選用的 PDF/A-2b 安裝步驟

在 Linux 安裝 Ghostscript、Java 和 veraPDF 命令列工具。以下範例需要一個尚不存在的安裝目錄。若已下載[指定版本的安裝檔](UPSTREAMS.md#pdfa-2b)，可先將 `VERAPDF_ARCHIVE` 設成 ZIP 路徑。啟動前請確認 `gs`、`java`、`verapdf` 都在 PATH。

```sh
sudo apt-get install -y ghostscript openjdk-21-jre-headless curl unzip
mkdir -p "$HOME/.local"
bash scripts/install-verapdf.sh "$HOME/.local/vera"
export PATH="$HOME/.local/vera:$PATH"
npm start
```

在[PDF 轉 PDF/A-2b](http://127.0.0.1:3000/apps/doctools#pdf-to-pdfa)或「文件轉檔」選一份 PDF。Ghostscript 在本機轉檔，veraPDF 依 2b 驗證，通過才提供 `*-pdfa-2b.pdf`。請保留原檔，轉檔會使數位簽章失效，表單可能無法再填寫。確認報告、頁數與版面，再做「送件前檢核」。安裝後可執行 `REQUIRE_PDFA=1 node --test test/pdfa.test.js` 與 `node scripts/check-pdfa.js` 驗證流程，後者需先安裝下方的 Chromium 測試環境。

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

要接續處理，對已完成的 PDF 結果送出空的 `POST /jobs/{id}/files/{name}/stage`。伺服器核對擁有者、檔名、大小與 PDF 檔頭，建立獨立暫存副本。以 `GET /uploads/{id}` 讀取暫存資訊，把回傳的 ID 放進下一筆作業的 `uploadIds`。同一端點也接受 PNG，但僅限 `seal-generate`、`sign-type`、`sign-draw` 的成品。用印時把 PNG 與 PDF 的暫存 ID 一起放進 `uploadIds`。兩個端點都沿用原工作階段，過期的結果需重新產生。可把以下指令放在 `docs/booklet.sh` 末尾，沿用尚未移除的 cookie 檔。

```sh
next=$(curl -fsS -b "$jar" -X POST "$api/jobs/$job/files/booklet.pdf/stage" | jq -er .id)
curl -fsS -b "$jar" "$api/uploads/$next"
curl -fsS -b "$jar" --json "$(jq -nc --arg id "$next" '{tool:"pdf-wordcount",uploadIds:[$id],options:{}}')" "$api/jobs"
```

例如，以下 `POST /jobs` 內容可產生附民國日期標記的方章，無須先上傳檔案。

```json
{"tool":"seal-generate","uploadIds":[],"options":{"text":"陳小明印","font":"wenkai","dateMark":"date","dateFormat":"roc","dateValue":"2026-12-29"}}
```

## 執行環境與隱私

伺服器綁定 127.0.0.1，請在可信任的電腦執行。能讀取資料目錄的人也能讀取檔案。瀏覽器用 30 天有效的 Cookie 區隔作業。伺服器先檢查檔案特徵、輸入組合與欄位型別。PDF 密碼選項只留在程序記憶體，其他設定與報告可能含文件文字。

| 設定 | 預設值與作用 |
|---|---|
| `PORT`、`PDF_DATA_DIR`、`PYTHON` | 連接埠 3000、`~/.pdf-helper`、專案虛擬環境或 `python3`。同時啟動多個實例時請分開資料目錄。 |
| `DOCTOOLS_MAX_UPLOAD` | 每檔 60 MB，每次最多 60 檔，各工具另有限制。 |
| `DOCTOOLS_UPLOAD_TTL_MS`、`DOCTOOLS_JOB_TTL_MS` | 暫存輸入保留 12 小時，已結束作業與輸出保留 7 天。啟動時與每隔 10 分鐘清理。 |
| `DOCTOOLS_LANE_GENERAL`、`DOCTOOLS_LANE_OFFICE`、`DOCTOOLS_LANE_OCR` | SQLite 記錄作業。預設一般作業可同時執行 3 個，Office 和 OCR 各 1 個。Office 請維持循序執行。 |
| `DOCTOOLS_WORKER_TIMEOUT_MS` | 預設 300,000 毫秒，個別工具可另訂。POSIX 環境取消作業會先終止衍生程序，再釋出名額。 |

### 選用的文字服務

**只有「逐句翻譯」和「文件問答與摘要」會將文字傳送給您指定的供應商。兩者各自預設關閉，未啟用時所有文字都留在本機。** 只有啟用並執行該工具才會傳送。請確認內容可分享，供應商可能按次計費。問題與報告也會保存在本機作業紀錄。

透過環境變數提供自己的 API 金鑰，選擇以下一行啟動。預設為 `openai:gpt-4o` 和 `OPENAI_API_KEY`。可各自設定 `PPTX_ROLE_DOC_ASK` 或 `PPTX_ROLE_TRANSLATE` 為 `provider:model`。另支援 `anthropic`（`ANTHROPIC_API_KEY`）、`google`（`GOOGLE_API_KEY`）。請參閱[設定檔](lib/ai/agents.config.json)。自訂 `LLM_BASE_OPENAI` 等端點時，只能指定可信任的服務，程式不跟隨重新導向。

```sh
PDF_ENABLE_DOC_ASK=1 npm start
PDF_ENABLE_TRANSLATION=1 npm start
```

[文件問答與摘要](http://127.0.0.1:3000/apps/doctools#doc-ask)接受一份 PDF。摘要用 `{"mode":"summary"}`，提問用 `{"mode":"ask","question":"何時付款？"}`（最多 1,000 字）。程式會將擷取的文字、頁碼與問題分批傳送，長文件另需整合答案。超過 32 批（每批約 12,000 字）會在傳送前停止，請先分割。沒有文字的頁面會略過並列入報告，掃描稿請先 OCR。程式按 PDF 實際頁序（從 1 起）核對引文，仍需自行確認模型的解讀。

## 驗證與發布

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

獨立 PDF 引擎會重開檔案，檢查跳頁、24 種列印版面與複製旋轉頁面的標註像素。瀏覽器測試涵蓋專案重開、QR 分件、手機與桌面下載。測試數量詳見[發行說明](https://github.com/teddashh/pdf-helper/releases/tag/v1.6.1)。下列效能數據量測於 1.2.0。

掃描與列印實測分兩條流程執行九項操作，共上傳兩次、主機內交接七次、核准九次，下載檔與核准的預覽逐位元相同。另以十二份文件併發送出，驗證取消、重啟與已完成檔案的內容一致性。

每項測試先暖機一組，再交錯量測七組。表中為本機耗時中位數，實際時間依裝置與文件而異。

| 操作 | 原版 | 新版 | 輸出核對 |
|---|---:|---:|---|
| 在 500 頁 A4 小冊連選 24 次 | 469.0 毫秒 | 42.4 毫秒 | 僅更新改變的縮圖。選頁、核取方塊、輔助功能狀態與印刷面一致。 |
| 在 Chromium 重複搜尋 30 頁的 `coast` | 166.7 毫秒 | 2.4 毫秒 | 五份範例的命中頁相同。每頁文字超過 8,192 個 UTF-16 碼元時仍完整搜尋，但不快取。 |
| 在 Chromium 旋轉六頁中一頁 | 86.1 毫秒 | 29.1 毫秒 | 沿用五張縮圖，六張像素均一致 |
| 已封存 2,500 筆、待處理 100 筆時，送出並取消 40 次 | 176.49 毫秒 | 76.18 毫秒 | SQLite 待處理作業獨立索引，作業狀態及順序一致 |
| 用 PyMuPDF 2.3 合併兩份各 96 頁的 PDF | 4,436.5 毫秒 | 1,103.5 毫秒 | 整段插入，文字、旋轉、書籤、連結與 36 dpi 畫面一致 |

要重跑瀏覽器效能比對，請在包含舊版工作台提交的版本庫執行。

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

`npm run site` 會依[工具登錄表](lib/doctools/registry.js)產生目錄，並把共用的工作台放入 `_site/`。執行 `python -m http.server 8000 --bind 127.0.0.1 --directory _site` 可預覽。靜態展示頁沒有文件處理伺服器。合併至 `main` 後，執行 `gh workflow run pages.yml --repo teddashh/pdf-helper --ref main`，原有手動工作流程只會部署建置產生的靜態檔。

## 授權與原始碼

本儲存庫的 PDF Helper 自有程式碼採用 [GNU Affero 通用公眾授權條款第 3 版](LICENSE)（AGPL-3.0-only）。[下載 v1.6.1 原始碼](https://github.com/teddashh/pdf-helper/tree/v1.6.1)，內含建置腳本及鎖定相依版本的檔案。本機工具和展示頁均提供原始碼連結。部署修改版時，請更新連結，提供對應版本的完整原始碼。

隨附的第三方程式、字型和資料各自保留原授權，請參閱[第三方聲明](UPSTREAMS.md)及資源目錄內的授權檔。工具授權不適用於您處理的文件。
