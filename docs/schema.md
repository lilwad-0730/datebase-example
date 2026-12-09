# 活動教室資料庫

需求來源為 [提案](../proposal.docx) 第一至三節。資料庫使用 MySQL 8.0.16 以上與 InnoDB，採用 `utf8mb4`。Express 使用同一 Railway 專案的 MySQL 私人連線，透過 mysql2 執行參數化 SQL。

## 遷移與展示資料

1. 選定空的專案資料庫，執行 [初始遷移](../database/migrations/001_initial.sql)。按版本執行一次，僅在三張表都建立後才將遷移標記完成。接著執行一次 [管理碼遷移](../database/migrations/002_management_code.sql)。若 `SHOW COLUMNS FROM bookings LIKE 'management_code_hash';` 已有結果（例如先前用過 `server/management-code.sql`），略過 002。MySQL 的 DDL 逐句提交，若中途失敗，先確認已建立的表，再從失敗處接續。
2. 空白展示庫可另外執行 [虛構資料](../database/seeds/001_demo.sql)。這個檔案使用固定 ID 並在一筆交易中匯入。用會在第一個錯誤停止的 SQL 客戶端執行，例如預設批次模式的 `mysql`，發生錯誤時關閉該連線或明確回滾。
3. 展示日期為台灣時間 2030-01-15。A 教室容量 24 人，09:00–10:00、10:00–11:00 已占用，11:00–12:00 有一筆已取消登記。B 教室容量 12 人，09:00–10:00 已占用。C 教室已停用。

```text
mysql --default-character-set=utf8mb4 -h HOST -u USER -p DATABASE
mysql> SOURCE database/migrations/001_initial.sql
mysql> SOURCE database/migrations/002_management_code.sql
```

上面的 `SOURCE` 是互動安裝入口。自動化應將檔案餵給 `mysql` 的標準輸入並檢查退出碼。展示資料使用相同批次方式匯入。

## 資料表與狀態

| 表 | 主要欄位 | 規則 |
| --- | --- | --- |
| `rooms` | `id, name, location, capacity, equipment, is_active` | `capacity` 大於零。設備以文字儲存，可留空字串。預設啟用，`is_active=0` 表示停用。 |
| `registrants` | `id, name, contact` | `name` 可填虛構姓名或代號。聯絡資料為字串，同名或相同聯絡資料可存在，不以此自動合併人員。 |
| `bookings` | `id, room_id, registrant_id, activity_name, start_at, end_at, expected_attendees, status` | 教室與登記者各自對多筆登記。兩個外鍵都限制刪除與修改被參照的 ID。結束須晚於開始，人數須大於零。 |

`bookings.management_code_hash CHAR(64) ASCII NULL` 只存管理碼的 SHA-256 雜湊（需求 R8）。`NULL`（如展示資料）只能由管理者代為取消。

三表都使用自增整數主鍵與 `created_at, updated_at`。登記預設 `confirmed`，會占用時段。取消後為 `cancelled`，保留紀錄並釋放時段。取消操作可重送，已取消的登記如要重新預約，另建一筆。公開時段查詢只需回傳時段欄位。

- `idx_bookings_room_status_time (room_id, status, start_at, end_at)` 支援依單間教室與有效狀態查詢，從開始時間做範圍掃描並比較結束時間。
- `idx_bookings_registrant_time (registrant_id, start_at)` 支援登記者歷史查詢，同時供登記者外鍵使用。

## 時間與查詢

業務時間使用 `DATETIME`，以 UTC 儲存到秒。後端接收有明確時區的時間，或按畫面約定將台灣本地時間解讀為 `Asia/Taipei`，再轉成 UTC。每條 mysql2 連線在使用前設定 `SET SESSION time_zone = '+00:00'`，使自動產生的時間戳也一致。建議用 `dateStrings: true`，由 API 明確轉為帶 `Z` 的 UTC 或帶偏移值的字串。應用層先驗證日期、起迄順序和秒精度。依台灣日期查詢時，把當天和次日的本地零點轉成兩個 UTC 參數，跨午夜的登記也會被查到。

時段為前含後不含。既有開始早於新結束，且既有結束晚於新開始時才衝突。既有 09:00–10:00 與新登記 10:00–11:00 可相接。

```sql
-- [roomId, rangeEndUtc, rangeStartUtc]。在所查範圍中，以回傳區間推導占用和空檔。
SELECT start_at, end_at
FROM bookings
WHERE room_id = ?
  AND status = 'confirmed'
  AND start_at < ?
  AND end_at > ?
ORDER BY start_at;
```

```sql
-- [roomId, newEndUtc, newStartUtc, editedBookingId]。建立時最後一個參數傳 NULL。
SELECT id
FROM bookings
WHERE room_id = ?
  AND status = 'confirmed'
  AND start_at < ?
  AND end_at > ?
  AND NOT (id <=> ?)
LIMIT 1;
```

`<=>` 是 MySQL 的空值安全比較。建立時每筆既有 ID 都通過最後的條件。修改時只排除這筆登記自己的 ID。清單查詢只反映查詢當下狀態，可預約性須在寫入交易重查。

## 寫入交易與容量

所有寫入使用同一條 mysql2 pool 連線。先設定下一筆交易的隔離層級 `SET TRANSACTION ISOLATION LEVEL READ COMMITTED`，再 `beginTransaction()`。先鎖教室主鍵，這列即使沒有任何登記也可以鎖定。拿到鎖後才查詢衝突，此時可讀到前一筆交易已提交的登記。［[MySQL 鎖定讀取](https://dev.mysql.com/doc/refman/8.4/en/innodb-locking-reads.html)］

```sql
-- [roomId]。建立登記與修改教室資料都先取得同一個鎖。
SELECT id, capacity, is_active
FROM rooms
WHERE id = ?
FOR UPDATE;
```

- **建立**。教室存在且啟用，驗證預計人數為正整數且 `expected_attendees <= capacity`，等於容量可接受。執行重疊查詢。無衝突才新增 `confirmed`。如需同時新增登記者，將該筆寫入放進同一交易，讓失敗回滾兩筆資料。
- **修改**。先查登記目前的教室 ID，取得原教室和目標教室鎖。跨教室時依 ID 由小到大，每個 ID 各用一次主鍵鎖定查詢。再用 `SELECT id, room_id, status FROM bookings WHERE id = ? FOR UPDATE` 重讀登記。若教室 ID 與最初讀取不同，回滾後重新開始。確認仍為 `confirmed`，並用鎖定查詢回傳的 `is_active` 確認原教室仍啟用。原教室停用時回滾。再用修改完成後的完整資料驗證目標教室啟用、容量及時段，排除自身後更新。
- **取消**。同樣先鎖登記目前的教室，再鎖並重讀登記。若教室變了就回滾重試。把狀態改為 `cancelled` 後提交，停用教室也可取消。既已取消時直接回傳成功。
- **停用教室**。使用相同教室鎖。保留既有登記並允許取消。停用期間拒絕新增、改期、更改活動內容、移入及移出。
- **調降容量**。鎖住教室後，檢查是否有 `room_id = ? AND status = 'confirmed' AND end_at > UTC_TIMESTAMP() AND expected_attendees > ?` 的登記。找到任何一筆就拒絕調降，保留已結束的歷史資料。
- **收尾**。所有驗證和寫入成功才提交，錯誤則回滾並釋放連線。可對 MySQL 死結 1213 或鎖定逾時 1205 做有上限的整筆重試，每次都從回滾後重新取得鎖。如果提交期間斷線而結果未知，先查核結果再決定是否重送。

資料表限制欄位範圍與外鍵。跨列的時段和跨表的容量靠上述交易驗證，因此所有登記寫入入口都必須遵守同一鎖定順序。後端應區分教室不存在、停用、人數超限、時段重疊與登記已取消等原因，以供畫面顯示。

停用回歸案例可使用展示庫的教室 A 與其有效登記。先透過同一鎖定流程將 A 停用，再分別嘗試改期、改內容及移到啟用的 B，三者皆應被拒絕。取消同一筆登記應成功，且占用查詢應排除該筆。

## Railway Free 部署準備（尚未開通或部署）

[Free 方案限制](https://docs.railway.com/pricing/free-plan)：每月 $1 用量且不累積、每服務 0.5 GB RAM 與 1 vCPU、1 個 0.5 GB 磁碟區。服務 5–10 分鐘沒有對外封包會休眠。

### MySQL 啟動指令

[官方範本](https://railway.com/deploy/mysql.md) 使用 `mysql:8` 映像，預設 `--innodb-buffer-pool-size=1G`，超過本方案記憶體上限。將資料庫服務的啟動指令改為下列單行（依官方文件，改過範本後資料庫由使用者自行維護）：

```text
docker-entrypoint.sh mysqld --innodb-use-native-aio=0 --disable-log-bin --performance_schema=0 --innodb-buffer-pool-size=64M --innodb-log-buffer-size=8M --innodb-redo-log-capacity=32M --innodb-temp-data-file-path=ibtmp1:12M:autoextend:max:64M --max-connections=16 --table-open-cache=256 --tmp-table-size=8M --temptable-max-ram=32M --mysqlx=OFF
```

本機版設定在 [mysql-low-memory.cnf](../database/mysql-low-memory.cnf)。關閉 binlog 可省磁碟，代價是沒有時間點還原。暫存表空間上限 64 MiB，超過時該查詢會失敗。部署後以 `SELECT VERSION();` 確認版本不低於 8.0.16，並以 `SHOW VARIABLES` 查核參數。

### 本機實測值

Windows 11、MySQL 8.4.13、單一 `mysqld` 程序。單位 MiB。工作集是實際佔用的實體記憶體，私有位元組是程序向系統承諾保留的記憶體。

| 階段 | 工作集平均／峰值 | 私有位元組平均／峰值 | 資料目錄峰值 |
| --- | --- | --- | --- |
| 閒置 90 秒（展示資料） | 169／169 | 307／307 | 135 |
| 負載 90 秒 | 173／181 | 324／335 | 148 |
| 負載後閒置 60 秒 | 174／174 | 325／325 | 148 |
| 累計約 12.3 萬筆登記 | 200／200 | 328／328 | 166 |
| 重啟後閒置 60 秒 | 157／157 | 291／292 | 166 |
| 對照：MySQL 預設值閒置 30 秒 | 453／453 | 665／665 | 231 |

- 負載為 10 個工作者共用 4 條連線，90 秒完成 22,639 次登記交易與同數量的時段查詢。之後另以 SQL 加入 10 萬筆並整批更新一次。
- 磁碟：展示資料 135 MiB，約 12.3 萬筆時 166 MiB。同庫再還原一份副本時 198 MiB，刪除副本後回到 166 MiB。23.8 MiB 的匯出檔放在資料庫磁碟區之外。
- 本機啟動到可連線約 1.2–1.8 秒。上述啟動參數也在本機以命令列啟動成功，redo 由 98 MiB 縮回 32 MiB。
- 以上不是 Linux 容器或 Railway 的數值。`innodb_use_native_aio=0` 在 Linux 的效果、Railway 的休眠與喚醒時間、資料庫閒置時是否送出對外封包，均待部署後查核。
- 費用估算：[RAM 約每 GB 每月 $10](https://railway.com/pricing)。若雲端資料庫約用 0.2 GB（假設值），全月清醒約 $2，單項就超過 $1；$1 約可讓它清醒 365 小時，網站服務、CPU 與流量還要共用額度。需讓兩個服務都能休眠，部署後看實際用量。

### 休眠與連線

網站端閒置時須關閉資料庫連線，且不做定時保活或定時健康查詢。喚醒時只重試取得連線；已開始的寫入與結果不明的提交不自動重送。

### 匯出備份與還原

用 8.4 版 `mysqldump` 與 `mysql`。密碼由 `-p` 提示輸入。匯出檔含聯絡資料與管理碼雜湊，勿放進版控或公開位置。

```powershell
mysqldump -h HOST -P PORT -u USER -p --single-transaction --no-tablespaces --set-gtid-purged=OFF --routines --triggers --hex-blob --default-character-set=utf8mb4 --result-file=backup.sql DATABASE
mysql -h HOST -P PORT -u USER -p -e "CREATE DATABASE activity_restore CHARACTER SET utf8mb4"
cmd /c "mysql -h HOST -P PORT -u USER -p --default-character-set=utf8mb4 activity_restore < backup.sql"
```

- 匯出成功須退出碼為 0。匯出期間不要執行結構遷移。
- 先還原到新的空資料庫，不覆蓋正式庫。匯出檔會刪除並重建同名資料表。
- 在沒有新寫入時比對兩庫：`SELECT COUNT(*)` 各表筆數與 `CHECKSUM TABLE rooms, registrants, bookings;`，確認後再讓網站的 `MYSQLDATABASE` 指向還原庫。
- 本機實測：122,643 筆登記匯出再還原，三表筆數與校驗值一致，外鍵 2 個、CHECK 限制 5 個、中文內容一致。
- 從自己電腦連 Railway 需在資料庫服務暫時開啟 Public Access（TCP Proxy），使用 `MYSQL_PUBLIC_URL` 的主機與埠，加 `--ssl-mode=REQUIRED`，完成後關閉。流量會計費。連線會喚醒資料庫。此流程尚未在 Railway 實測。

## GitHub 參考

| 專案 | 授權與依賴 | 借鑑與已知問題 |
| --- | --- | --- |
| [MRBS](https://github.com/meeting-room-booking-system/mrbs-code) | GPL-2.0，PHP 搭 MySQL 或 PostgreSQL，仍有[版本更新](https://meeting-room-booking-system.github.io/news/)。 | 參考教室資源與登記分開的設計，以及建立和修改都查衝突。曾修正並行規則導致重複登記系列無法編輯的問題。[Issue #3965](https://github.com/meeting-room-booking-system/mrbs-code/issues/3965) |
| [LibreBooking](https://github.com/LibreBooking/librebooking) | GPL-3.0，PHP、Apache 與 MySQL 或 MariaDB，持續發布版本。[部署需求](https://github.com/LibreBooking/librebooking/blob/main/README.md) | 參考資源容量驗證及結構遷移與範例資料分開的方式。其變更紀錄列出邀請者仍能加入已滿預約的修正，說明寫入路徑也需要容量驗證。[變更紀錄](https://github.com/LibreBooking/librebooking/blob/main/CHANGELOG.md) |

本專案 SQL 依提案獨立撰寫，沿用 Node.js、Express、mysql2 和 MySQL 技術組合。

## 資料庫驗證

在本機隔離的 MySQL 8.4.13 使用 mysql2 執行遷移、匯入及查詢。確認三張表、中文資料、外鍵、索引與欄位限制。實測相鄰時段、取消後的空檔、修改排除自身、停用教室、容量上限及回滾。用兩條連線在同一教室競爭原本空白的時段，第二條連線確實等待教室鎖，第一條提交後第二條查到衝突，最後只有一筆寫入。驗證範圍為資料庫和本頁的 SQL。
