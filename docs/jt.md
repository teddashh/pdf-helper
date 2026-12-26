# Optional local tools · 選用的本機文件工具

[JT Doc Tools 1.17.97](https://github.com/jasoncheng7115/jt-doc-tools/tree/cb41f55b310c8a5252dd6bd42972bcec9fcca599)
runs as a separate application. Use it for workflows such as PDF to slides, Office conversion or attachment review. The CPU build includes LibreOffice and Tesseract. Tool availability follows the pinned source, which disables AES ZIP. Features requiring external services, additional models or GPUs need their own setup.

若需要將 PDF 轉成投影片、轉換 Office 格式或檢查附件，可選用獨立執行的 JT Doc Tools。CPU 版本內含 LibreOffice 和 Tesseract。工具開放範圍沿用鎖定版本的設定，AES ZIP 依上游設定停用。需要外部服務、其他模型或 GPU 的功能須另行設定。

PDF Helper never starts this service or forwards documents, credentials or sessions. Open the companion yourself and select the files you want it to process. Keep authentication on. The container can reach the network, so review the upstream settings before connecting any external provider.

PDF Helper 不會自動啟動此服務，也不會傳送文件、帳號密碼或登入狀態。請自行開啟工具並挑選檔案，保持登入驗證開啟。容器能連外，接入外部服務前請先檢查上游設定。

## First run · 首次啟動

Use Docker Compose with Linux containers and support for `up --wait`. In an interactive terminal at the repository root, build from the pinned source. The first build downloads dependencies. Set a unique password for `jtdt-admin` at the two prompts. Initialisation publishes no ports.

請使用支援 Linux 容器與 `up --wait` 的 Docker Compose。在專案根目錄的互動式終端執行下列指令。首次建置會從鎖定的來源下載程式及相依套件。依提示輸入兩次 `jtdt-admin` 專用密碼。初始化期間不會開放連接埠。

```sh
docker compose -f compose.jt.yml build jt
docker compose -f compose.jt.yml run --rm jt init
docker compose -f compose.jt.yml up -d --no-build --wait jt
```

Open [JT Doc Tools on this computer](http://127.0.0.1:17961/) and sign in. The address works only on the computer hosting Docker. A different browser profile keeps cookies separate from other tools on the same host.

請在執行 Docker 的電腦上[開啟本機工具](http://127.0.0.1:17961/)並登入。建議使用獨立瀏覽器設定檔，避免與同主機其他工具共用 Cookie。

## Stop and resume · 停止與重新啟動

The named volume `jt-data` at `/data` retains accounts, settings, jobs and history. Back it up before upgrades. To stop, then resume later with the same login, run the commands below separately. Avoid `down -v` unless you intend to delete that data.

掛載於 `/data` 的 `jt-data` 資料卷會保留帳號、設定、作業與歷史。升級前請備份。以下兩行分別用於停止與日後重新啟動，可沿用原登入帳號。使用 `down -v` 會刪除資料卷。

```sh
docker compose -f compose.jt.yml down
docker compose -f compose.jt.yml up -d --no-build --wait jt
```

[Build configuration · 建置設定](../compose.jt.yml) · [Upstream guide · 上游指南](https://github.com/jasoncheng7115/jt-doc-tools/blob/cb41f55b310c8a5252dd6bd42972bcec9fcca599/README.md)
