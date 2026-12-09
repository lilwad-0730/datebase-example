# 活動教室使用登記系統

使用同一個 Express 網站查教室、登記時段、修改或取消。Express 提供 HTML／CSS／JavaScript 與 JSON API，後端透過 mysql2 連到 MySQL。2026-11-26 已部署到 Railway Trial 並通過公開網址的模擬驗收；手機實機仍未測。

公開網站：[活動教室使用登記](https://web-production-d5e52955.up.railway.app)。展示請使用虛構資料。

## 本機啟動

1. 安裝 Node.js 22.9 或更新版本及 MySQL 8.0.16 或更新版本。進入專案根目錄，執行 `npm ci`。
2. 用有權限的 MySQL 帳號建立新資料庫。在 MySQL 客戶端執行下列指令，路徑以專案根目錄為準。

   ```sql
   CREATE DATABASE activity_room_booking CHARACTER SET utf8mb4;
   USE activity_room_booking;
   SOURCE database/migrations/001_initial.sql;
   ```

   依 [資料庫說明](docs/schema.md) 套用其餘遷移。以 `SHOW COLUMNS FROM bookings LIKE 'management_code_hash';` 檢查管理碼欄位，若沒有結果，執行 `SOURCE database/migrations/002_management_code.sql;`。不要再重複套用相同定義的 `server/management-code.sql`。也可在下一步設定連線後執行 `npm run db:migrate`，由程式檢查三表與管理碼欄位後補齊，已存在的遷移會略過；部分初始化失敗則停止，須先檢查資料庫。空白展示庫可執行 `npm run db:migrate -- --demo`，有任何資料時略過示範匯入。範例時段用查詢頁選 `2030-01-15` 查看。
3. 在專案根目錄建立本機 `.env`。以下是欄位範例，請填入自己的 MySQL 連線與管理者密碼。部署時由服務環境設定。

   ```dotenv
   DB_HOST=127.0.0.1
   DB_PORT=3306
   DB_NAME=activity_room_booking
   DB_USER=你的MySQL帳號
   DB_PASSWORD=你的MySQL密碼
   ADMIN_PASSWORD=自行設定的長隨機ASCII字串
   HOST=127.0.0.1
   PORT=3000
   ```

4. 執行 `npm start`，開啟 [本機登記網站](http://127.0.0.1:3000)。`GET /api/health` 可檢查是否連上已初始化的資料庫。Windows 若阻擋 `npm.ps1`，可使用 `npm.cmd`。

`ADMIN_PASSWORD` 未設定時，公開查詢與預約仍可用，教室管理與登記者查詢會關閉。試用與展示請填展示代號與虛構聯絡資料。將 `.env` 和 `node_modules/` 排除於版控與發布之外。

## 操作

- 選日期、時間範圍及教室，查看可用及占用時段。點「選用時段」會帶入第一個可登記的半小時。
- 教室 A／B 課表接同一真實 API，可切單日／一週，點空白格帶入教室、日期和半小時。登記、修改、取消和教室異動後刷新；查詢清單保留。週課表先取得第一天，再並行取得其餘六天。
- 課表日期、查詢日期與新預約表單日期雙向同步，前後一天／週及週表跨日點格也會更新；查詢卡片顯示所查日期。瀏覽日期不會更動已查回的既有登記修改表單。
- 填活動名稱、預計人數及登記者資料。送出成功時保存登記編號和管理碼。管理碼只在建立時回傳。
- 以編號與管理碼查找、修改或取消。已取消登記保留在資料庫，時段即恢復可用。
- 「教室管理與登記者查詢」可新增／修改／停用教室、建立／查詢登記者及代為取消登記。停用教室的既有登記清單會顯示尚未結束的有效登記，可將編號填入取消表單。
- 開啟「教室配置示意」可看靜態圖，再選擇載入 3D。圖示為配置概念。減少動態、WebGL 2 不可用或視覺模組載入失敗時，仍可使用登記流程。
- 外觀由 `/visuals/theme.css` 統一套用。初版參考 [ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)，後續依 [taste-skill](https://github.com/Leonxlnx/taste-skill) 與使用者要求調整為深色、黃色強調的動態版。Motion 與 Three.js 的執行檔皆隨網站本機提供，不走 CDN。
- 第三版在首頁提供可暫停的粒子背景、標題入場、捲動進場、浮動導覽及收據回饋；減少動態偏好會改用靜態內容，不下載 Motion 或 Three.js。動畫載入或初始化失敗時保留可操作內容。外觀與動態不取代容量、時段及資料庫交易驗證。

目前依需求文件的暫定規則實作。台灣時間 08:00–22:00、半小時粒度、同一天且開始時間須在未來。停用教室保留既有登記，既有登記可取消。容量下修會檢查尚未結束的有效登記。相鄰時段允許。容量、停用與重疊在 MySQL 交易內重查，寫入時鎖同一列教室資料。

## API

頁面等待伺服器回覆最多約 15 秒。建立登記若未收到結果，會保留輸入並提示先查詢時段，再決定是否重送。

公開的日期為 `YYYY-MM-DD`，預約起迄為台灣時間 `YYYY-MM-DDTHH:mm`，資料庫以 UTC 儲存。失敗回覆含 `error`，例如 `400` 欄位錯誤、`401` 憑證錯誤、`409` 容量、時段或狀態衝突。

| 路徑與方法 | 用途 |
| --- | --- |
| `GET /api/rooms`、`GET /api/rooms/:id` | 查啟用教室 |
| `GET /api/availability?date=…&room_id=…&from=…&to=…` | 查可用與占用時段，只有日期必填 |
| `GET /api/bookings?date=…&room_id=…` | 查有效預約的活動名稱及時段 |
| `POST /api/bookings` | 送入 `room_id`、`activity_name`、`start_at`、`end_at`、`expected_attendees`、`registrant: { name, contact }`，回傳 `id` 和 `management_code` |
| `GET /api/bookings/:id`、`PUT /api/bookings/:id`、`DELETE /api/bookings/:id` | 查詢、修改、取消，使用 `X-Booking-Code`。修改欄位同建立，省略登記者 |
| `GET /api/rooms?all=1`、`POST /api/rooms`、`PUT /api/rooms/:id`、`DELETE /api/rooms/:id` | 含停用教室的查詢，新增、修改及停用。寫入接受 `name`、`location`、`capacity`、`equipment`、`is_active`（布林值，新增省略時啟用，修改省略時保留原狀態） |
| `GET /api/admin/bookings/inactive-rooms` | 查詢停用教室尚未結束的有效登記，回傳編號、教室、活動與時段 |
| `GET /api/registrants`、`POST /api/registrants` | 管理者查詢與建立登記者 |

管理 API 及代為取消使用 `X-Admin-Password`。管理者建立預約時也可以指定既有 `registrant_id`。變更請求有 JSON 本文時需使用 `Content-Type: application/json`。公開查詢只回傳占用活動名稱及時段，管理碼在資料庫中以 SHA-256 雜湊儲存。

## 驗證

- `npm test` 驗證日期、時間與空檔計算。
- `npm run test:mysql` 測試實際 API、MySQL 寫入與重啟持久化。先建立專用空白資料庫並依啟動步驟套用資料表與管理碼遷移，將 `DB_NAME` 指向 `activity_room_test` 或 `activity_room_test_<後綴>`。測試會建立虛構資料，請使用可丟棄的測試資料庫。
- 本機使用 MySQL 8.4.13。實測同時 10 筆搶同一時段，共 5 輪，每輪 1 筆成功，其他請求回 409；兩筆同時移入同一時段也只有 1 筆成功。獨立 SQL 查詢驗證外鍵關聯、UTC 與管理碼雜湊，重啟 Express 後可再查得登記。
- Chromium 窄版已操作查詢、超額錯誤與保留輸入、登記、修改及取消。開啟減少動態效果時，選用 3D 會顯示靜態示意，並未下載 Three.js。關閉減少動態後，桌面 Chromium 窄版可載入 3D。iOS 與 Android 實體手機仍待驗證；Railway 公開網址結果見下節。
- Railway 部署將 `HOST` 設為 `0.0.0.0`，使用 Railway 提供的 `PORT`，以及其同專案 MySQL 的私人 `MYSQL_URL` 或 `MYSQLHOST`、`MYSQLPORT`、`MYSQLUSER`、`MYSQLPASSWORD`、`MYSQLDATABASE`。請先以資料庫遷移帳號初始化，再由 Web Service 使用具讀寫權限的資料庫帳號。[Railway MySQL 設定](https://docs.railway.com/databases/mysql) [Railway 網路設定](https://docs.railway.com/networking/troubleshooting/application-failed-to-respond)

## Railway 免費方案（休眠）

- 網站不做保活輪詢；`/healthz` 不查資料庫。連線池閒置 15 秒後釋放連線（`idleTimeout`），喚醒後首次請求可能較慢或短暫失敗。
- 讀取與查詢失敗時會自動重試；預約寫入只在取得連線前重試，交易本體與 COMMIT 每次連線只執行一次，避免重複登記。送出無回應時前端不自動重送。
- 前端在連線超過約 650 毫秒時顯示「服務可能正在喚醒」。
- 本機實測（MySQL 8.4.13 加 `database/mysql-low-memory.cnf`，Node 單一程序）：閒置約 mysqld 42 MB、Node 68–72 MB；600 筆 `GET /api/rooms`、併發 20 時 Node 峰值約 84 MB，閒置後回落至約 68 MB。資料目錄初始化後約 135 MB（含 32 MB 重做日誌），備份為純文字 SQL，示範資料約不足 0.1 MB。這些數字只代表本機，Railway 實際用量未驗證。
- 備份：`mysqldump --single-transaction --routines --databases activity_room_booking --result-file=backup.sql`；還原：先建立空白資料庫，再匯入 `backup.sql`。本機已以 SQL 文字匯入到新資料庫，資料列數相符（未使用 `mysql` 命令列工具）。

## Railway Trial 部署交接（2026-11-26 已執行）

範圍僅一個網站服務加一個私人 MySQL，不綁卡、不升級、不付費、不公開 GitHub。使用者確認「現在開始」後，以下步驟已執行。Trial 的額度、期限與可用功能以該帳號介面為準，不把先前 Free 方案數字當成 Trial 保證。

### 使用者先做的操作（由需求規劃員安排）

1. 在 Railway 登入已驗證的帳號，確認 Trial 額度；遇到要求綁卡、升級或付款的畫面先停止。
2. 部署開始時，於本機 Railway CLI 完成 `railway login` 的瀏覽器驗證。登入不需要把任何憑證貼到聊天或指令中。
3. 於網站服務的 Variables 直接設定 `ADMIN_PASSWORD` 為長隨機 ASCII 字串。只在 Railway 的受保護欄位輸入；不要貼到聊天、寫進檔案或放在 CLI 參數。未設定時管理功能會關閉，公開查詢與預約仍可用。

### 建立與設定（開始部署時才執行）

1. 建立同一個 project／environment 內的 `web` 與 `MySQL` 兩個服務。MySQL 必須有持久磁碟區，保留官方映像的 `/var/lib/mysql` 掛載設定；不要產生公開 TCP Proxy 或使用 `MYSQL_PUBLIC_URL`。確認只有網站會產生公開網域。
2. MySQL 映像固定為本機已測的 `mysql:8.4.13`；以 [資料庫部署規格](docs/schema.md#mysql-啟動指令) 的低記憶體啟動指令取代範本預設值，勿使用 1G buffer pool。Linux 加 `--innodb-use-native-aio=0`。該指令及參數在 Windows MySQL 已測，Railway／Linux 容器尚未測。磁碟區不可隨重新部署刪除。
3. 在 `web` 設定下表。`MySQL` 是服務名稱；實際名稱不同時調整變數參照。密碼值由 Railway 參照，不要複製顯示值。

   | 變數 | 設定 |
   | --- | --- |
   | `HOST` | `0.0.0.0` |
   | `PORT` | 使用 Railway 注入值，不在程式寫死 |
   | `NODE_ENV` | `production` |
   | `MYSQL_URL` | `${{MySQL.MYSQL_URL}}`，核對其主機為同環境私人網路名稱 |
   | `ADMIN_PASSWORD` | 由使用者於受保護欄位輸入 |

   不要同時殘留本機 `DB_HOST`／`DB_PORT` 等 `DB_*`，因為它們的優先序高於 `MYSQL_URL`。也可改用 `MYSQLHOST`、`MYSQLPORT`、`MYSQLUSER`、`MYSQLPASSWORD`、`MYSQLDATABASE` 五個私人變數參照。
4. 網站 Build 使用 Railpack 的 Node 偵測與 `npm ci`；Start Command 設為 `npm start`，Healthcheck Path 設為 `/healthz`。`/healthz` 只確認 Node 可回覆，不查 DB；部署後另外手動驗證 `/api/health` 與預約。不要設定週期性查 DB 的保活。
5. Pre-deploy Command 設 `npm run db:migrate`，逾時上限設 120 秒。它在私人網路內執行、失敗即停止發布；執行帳號需要建表與加欄位權限。第一次需要假資料展示時，改為 `npm run db:migrate -- --demo`，部署成功後改回不帶 `--demo`。重跑會檢查既有三表與管理碼欄位，使用 MySQL 命名鎖避免同時遷移；非空資料庫不會再灌示範資料。不在 build 階段連 DB，不從本機開公開 DB 連接埠套用 SQL。
6. 使用準備好的乾淨上傳目錄（只含 package、執行用 server、database 遷移與 seed、web 與本機 vendor 授權；不含 `.env`、個資、node_modules、提案、測試、截圖）。在該目錄執行以下命令，選定既有專案、環境和 `web` 服務，避免誤建第三個服務。

   ```powershell
   railway link
   railway up --service web
   ```

   CLI 直接上傳本機程式，不需要公開 GitHub。[CLI 上傳文件](https://docs.railway.com/cli/deploying)
7. 部署成功後只為 `web` 產生 HTTPS 網域。手動檢查 `/healthz` 回 200、`/api/health` 回 200，查 `2030-01-15` 的 A／B 課表，新增假資料預約後重新整理並核對占用格，修改、取消、管理者登入、容量／重疊拒絕；重啟網站後資料保留。檢查 MySQL 沒有公開 endpoint、私人連線正常、低記憶體參數實際生效與用量。未通過前不稱已上線驗收。

示範匯入的登記沒有使用者管理碼，須由管理頁代取消。備份／還原沿用資料庫文件的 SQL 方法，但本次授權不開公開 DB 埠：須在 Railway 私人網路中的服務環境執行，不採文件中的暫時 TCP Proxy 步驟。

依官方文件：[私人網路](https://docs.railway.com/networking/private-networking)、[部署前遷移](https://docs.railway.com/deployments/pre-deploy-command)、[健康檢查](https://docs.railway.com/deployments/healthchecks)。

### 公開部署實測（2026-11-26）

- 使用指定 `railway-upload-theme-ready.zip`（SHA-256 前 12 碼 `37fc7dc340e6`），由 CLI 直接上傳；沒有公開 GitHub。新專案僅 `web` 與 `MySQL`，資料庫無公開網域及 TCP Proxy，`/var/lib/mysql` 掛載 500MB 持久磁碟。MySQL 為 8.4.13，低記憶體啟動指令已回讀確認；兩服務開啟休眠。
- `/healthz` 與 `/api/health` 回 200，示範 A／B 可查。公開 API 實測超過容量回 409；五筆同時搶同一時段恰一筆 201、四筆 409；預約修改及取消成功。網站與 MySQL 各重啟後，同一筆已修改登記仍可用管理碼查回，確認後已取消。
- 管理者密碼由使用者直接於 Railway 設定，未讀取、輸出或寫入本機。未帶密碼的管理 API 回 401，確認不再是未設定時的 503；正確密碼的管理登入本輪未測。
- 測試與驗收員以公開網址完成 Chrome、WebKit 各 11/11：320–430px 課表、點格、表單錯誤與成功、新增修改取消及降級；15 個前端檔與本機最終版雜湊一致。離線與 502–504 為瀏覽器攔截模擬。詳見 [驗收紀錄](docs/qa.md)。
- Railway 原始時間序列（部署與驗證期間，非壓力測試）：MySQL RAM 最新約 191MB、峰值約 257MB；網站最新約 48MB、峰值約 54MB。資料磁碟穩定約 160–161MB，上限 500MB；重啟瞬間的近零樣本不代表資料被清空。CLI 摘要曾顯示 0，改以 `metrics --service MySQL --volume --raw --json` 的非零穩定樣本查核。
- 登入時帳號為 Trial，30 天、剩餘 $5 試用額度，無付費用量訂閱；未升級、綁卡或付款。此為查核當時狀態，不是持續免費的保證。後續用量及到期日由帳號介面確認。
- 預部署命令已改回 `npm run db:migrate`，不再帶 `--demo`。本輪假登記皆已取消，取消紀錄與虛構登記者保留。未測：實體手機、行動網路、螢幕閱讀器、組員試用、真實休眠喚醒與管理者成功登入。首輪觀察到課表與查詢卡片日期獨立；同步修正已完成本機測試，公開更新結果另記。
- CLI 建磁碟區曾內部錯誤，已改用 Railway 官方 API 建立並核對掛載；沒有繞過權限或開公開資料庫連線。CLI SSH 因本機無 SSH key 未使用，未新增金鑰；沒有透過遠端 SQL 逐項查核 MySQL 參數，採啟動設定回讀、伺服器啟動紀錄及持久化實測。

## GitHub 參考

| 專案 | 授權與依賴 | 參考與已知問題 |
| --- | --- | --- |
| [MRBS](https://github.com/meeting-room-booking-system/mrbs-code) | GPL-2.0 授權文字；PHP + MySQL／PostgreSQL | 教室時段與預約政策。安裝文件說明教室時區與伺服器時區可能不同。本系統以台灣時間解讀表單，再轉 UTC。[授權](https://github.com/meeting-room-booking-system/mrbs-code/blob/main/LICENSE) [版本](https://github.com/meeting-room-booking-system/mrbs-code/releases) [安裝](https://github.com/meeting-room-booking-system/mrbs-code/blob/main/INSTALL) |
| [Easy!Appointments](https://github.com/alextselegidis/easyappointments) | GPL-3.0；PHP／CodeIgniter + MySQL | 參考先查可用時段再登記的流程。版本紀錄包含較短預約被包含於新時段的重複登記修正，以及 Safari 日期解析修正。本系統在資料庫交易中驗證完整區間並明確解析日期。[版本](https://github.com/alextselegidis/easyappointments/releases) [變更紀錄](https://github.com/alextselegidis/easyappointments/blob/main/CHANGELOG.md) |

本專案只參考上述設計，自行實作 Express 與 mysql2 的資料與畫面流程。
