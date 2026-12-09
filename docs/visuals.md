# 動態視覺模組（Motion／Three.js）

查核日期：2026-11-26。狀態：原型完成，**已由系統開發員整合進本機頁面**（`web/app.js`，教室卡片的「教室配置示意」展開後掛載）；未部署。示例頁資料皆為虛構。

## 整合接口

靜態提供 `web/visuals/`（`.js` 需為 JavaScript MIME）。不需打包器、不連 CDN。

```html
<link rel="stylesheet" href="./visuals/visuals.css">
```

```js
import { initVisuals } from './visuals/index.js';
const visuals = initVisuals();                  // 不下載 Motion／Three.js
visuals.enter(elementOrList);                   // 導覽切換、卡片出現
messageEl.textContent = '登記已儲存';            // 文字訊息由表單端負責（role=status／alert）
visuals.feedback(messageEl, 'success');         // 或 'error'
const view = visuals.mountRoomPreview(container, { name, location, capacity, equipment });
view.destroy();                                 // 換教室或離開詳情頁時
visuals.destroy();                              // 全部清除
```

- 表單流程不要 `await` 這些方法。
- `equipment`：字串陣列，或以 `、，,；;` 分隔的字串。
- `mountRoomPreview` 會**取代**容器內容，請給專用空容器。
- `feedback`／`enter` 會短暫改 `transform`（與 `opacity`），結束後還原；不要用在自身持續控制這兩項的元素上。
- 建議整合端用一行防護：模組載入失敗時表單仍可用，例如 `import('./visuals/index.js').then(...).catch(() => {})`。靜態 `import` 若檔案缺失會讓整個表單腳本停止。

## 載入與降級

| 內容 | 載入時機 |
|---|---|
| 入口、靜態卡片 | 整合端匯入時 |
| Motion | 第一次呼叫 `enter`／`feedback`；超過 150 ms 才到就略過該次 |
| Three.js、場景 | 使用者按「顯示 3D 示意」 |

| 情況 | 行為 |
|---|---|
| 減少動態效果（含中途開啟） | 不播動畫、不載 3D；靜態配置圖 |
| 無 WebGL 2，或瀏覽器回報重大效能問題 | 靜態配置圖，不載 Three.js |
| 記憶體 ≤2 GB、CPU ≤2 執行緒、節省流量 | 靜態配置圖（瀏覽器未提供數值時不判定） |
| 載入失敗、逾 10 秒、建立失敗 | 靜態配置圖 |
| 連續兩幀繪製 >100 ms、WebGL context 遺失 | 釋放資源，回靜態配置圖 |

3D 僅為概念示意：座位最多畫 60 個；只依設備文字判斷是否畫投影幕、白板。不代表實際尺寸或位置。沒有持續繪製迴圈，DPR 上限 1.5。

## 依賴

| 套件 | 版本 | 授權 | 用途 |
|---|---|---|---|
| [motion](https://github.com/motiondivision/motion) | 14.14.0 | MIT | 只打包 `motion/mini` 的 `animate` |
| framer-motion／motion-dom／motion-utils | 14.14.0／14.14.0／14.7.0 | 隨 motion 安裝 | motion 的相依套件 |
| tslib | 2.9.1 | 0BSD | 相依套件 |
| [three](https://github.com/mrdoob/three.js) | 0.187.0 (r187) | MIT | 3D |
| esbuild | 0.28.2 | MIT | 只在打包時使用，不部署 |

授權文字在 `web/visuals/vendor/*.LICENSE.txt`（motion 系列子套件僅附 motion 的授權檔）。程式為本專案自行撰寫，未複製範例或第三方專案程式碼。

重建：在 web/ 以外的暫存資料夾執行 `npm i motion@14.14.0 three@0.187.0 esbuild@0.28.2`，再執行 `node web/visuals/tooling/build.mjs <暫存資料夾>`。間接相依版本未用 lockfile 固定，重建後請比對 `vendor/versions.json`。

## 研究：GitHub 維護狀況與同類設計

| 專案 | 授權 | 最近推送 | 判斷 |
|---|---|---|---|
| [motiondivision/motion](https://github.com/motiondivision/motion) | MIT | 2026-11-25 | 採用 |
| [mrdoob/three.js](https://github.com/mrdoob/three.js) | MIT | 2026-11-26（r187：10-30） | 採用 |
| [juliangarnier/anime](https://github.com/juliangarnier/anime) | MIT | 2026-11-02 | 同類動畫庫；提案已指定 Motion |
| [google/model-viewer](https://github.com/google/model-viewer) | Apache-2.0 | 2026-11-18 | 適合展示現成 3D 模型檔；本案沒有模型檔 |
| [pmndrs/react-three-fiber](https://github.com/pmndrs/react-three-fiber) | MIT | 2026-10-21 | 需要 React；本案為原生 JavaScript |

## 已知問題

- [motion #4134](https://github.com/motiondivision/motion/issues/4134)（未解）：`frame` 排程中的回呼丟錯會讓動畫迴圈永久停止。本模組只用 mini 版，打包檔未含 `requestAnimationFrame`，推斷不受影響（未重現驗證）。
- [motion #4053](https://github.com/motiondivision/motion/issues/4053)（未解）：Safari 上 Reorder 元件問題；本模組未使用。
- three.js r163 起不支援 WebGL 1。公開安全公告 GHSA-7vvq-7r29-5vg3（<0.137.0）、GHSA-fq6p-x6j3-cmmq（<0.125.0）不影響 0.187.0；`npm audit` 為 0。以少數關鍵字搜尋 three.js 未解議題，未找到直接相關項目，不代表沒有。
- 瀏覽器會記住失敗的動態匯入，3D 載入失敗後需重新整理才能重試。
- 效能偵測只量主執行緒繪製時間，抓不到純 GPU 延遲。

## 量測（2026-11-26）

環境：Windows 11、OpenBot 內建 Chromium 156、Intel UHD 內顯、本機 127.0.0.1 gzip 伺服器、375×844 手機視窗模擬。**不代表手機實機或實際網路。**

| 項目 | gzip 大小 |
|---|---|
| 初始模組 5 個 JS（入口、卡片、Motion 包裝、判斷、配置） | 約 6.2 KB（另 CSS 約 0.9 KB） |
| Motion mini（首次動畫） | 3.4 KB（原始 8.6 KB） |
| Three.js＋場景（按下按鈕） | 約 136 KB（原始約 546 KB） |

- 首次按下按鈕到可用狀態：約 0.7 秒（單次，桌面視窗；自動化分頁每秒只繪製約 1 幀，首幀實際出現時間未準確量到）。
- 60 座場景：建立 11.6 ms；6 次旋轉主執行緒繪製 0.3–1 ms；6 次 draw call、1500 三角形；閒置 2.3 秒無額外繪製。

## 已測

- `node --test web/visuals/tests/visuals.test.js`：6 項通過（降級判斷、座位配置、減少動態不下載、樣式還原、載入失敗、動畫卡住保險）。
- 瀏覽器：按需載入、成功／錯誤示例回饋、3D 開關與旋轉按鈕、context 遺失、反覆開關 15 次後無殘留 canvas、模擬無 WebGL 2、模擬減少動態（含中途切換）、匯入失敗／逾時／建立失敗／過慢回報（以替身觸發）、載入中取消或移除、HTML 字串不被解析、手機寬度無水平溢出、按鈕高 44 px、`script-src 'self'` CSP 下可執行。

## 未測

- iOS Safari、Android 實機、Firefox；真實觸控拖曳與垂直捲動手勢。
- 真實低階裝置、真實無 WebGL 2 環境、行動網路、耗電與長時間記憶體。
- 動畫視覺流暢度與掉幀。
- 螢幕閱讀器、鍵盤完整操作。
- 整合後：系統開發員回報本機 Chromium 窄版下按需載入、減少動態回退、登記／修改／取消正常（本模組端只檢查過接法與重跑單元測試，未自行重驗畫面）。
- Railway 部署，以及實體手機上的 M6 驗收。

示例頁：靜態提供 `web/` 後開 `/visuals/demo.html`。正式部署可排除 `demo.*`、`tests/`、`tooling/`。

## 教室 A／B 課表（2026-11-26 新增）

狀態：模組完成並以示例資料測過；**系統開發員已整合並以本機 MySQL 示範資料實測**，未部署。示例頁：`/visuals/schedule-demo.html`。

```js
const schedule = visuals.mountSchedule(container, {
  load: (date) => api('/availability?date=' + date + '&from=08:00&to=22:00'),
  onSelect: (room, { start_at, end_at }) => { /* 帶入登記表單 */ },
  onDateChange: (date) => { /* 選用：同步查詢與登記日期 */ },
});                     // 回傳 null 代表掛載失敗
schedule.refresh();      // 登記、修改、取消、教室異動成功後
schedule.setDate(date);  // YYYY-MM-DD
schedule.destroy();
```

- `onDateChange(date)`（選用）：合法且實際換日時同步呼叫一次（日期欄、前後一天／週、外部 `setDate`、週表點選另一天的可登記格）；掛載、同日、無效日期、`destroy` 後不呼叫。同日 `setDate` 仍會重新載入。週表跨日點格先呼叫 `onDateChange` 再呼叫 `onSelect`，不重新下載。回呼丟錯不影響課表。回呼內不需再呼叫 `setDate`。
- 單日：A、B 並排；一週：週一到週日，切換 A 或 B。08:00–22:00，每格 30 分鐘。
- 教室以名稱結尾「教室 A」「教室 B」辨識；改名成其他格式會找不到。
- 可登記／已占用／已過時間皆有文字；載入失敗的日期標「無資料」，不當成空檔。
- 畫面不自動更新；是否可登記仍以後端送出時的檢查為準。
- 一週檢視呼叫 7 次 `load`：先單獨請求第一天（只喚醒服務一次），再並行其餘 6 天。手機上表格在框內左右、上下捲動。

已測：13 項單元測試（換日通知以簡化 DOM 替身驗證，尚未接上 `app.js` 實測）；375 px 手機視窗模擬的單日／週切換、選時段、固定表頭、無整頁橫向捲動、格高 44 px、全部失敗／部分失敗／缺教室／過期回應／HTML 字串。未測：實機、螢幕閱讀器、鍵盤完整操作、桌面寬度外觀、公開部署。
- 今天較晚時，單日課表會自動捲到第一個可登記時段（2026-11-26 本機真實資料確認，並確認 B 教室 09:00 帶入表單）。

## 網站外觀主題（2026-11-26）

`web/visuals/theme.css`：只改外觀，不改頁面結構與功能。**系統開發員已掛入本機頁面**（`index.html` 於 `/visuals/visuals.css` 之後載入），未部署；移除該行即還原。

系統開發員回報的最終版結果（2026-11-26，本模組端未重跑）：完整本機測試 85/85；最後兩項 CSS 修正後 Chrome 28/28、WebKit 28/28、MySQL smoke 1/1。兩引擎在 320／375 px 共 40 項狀態檢查通過：錯誤與成功訊息、收據、修改與儲存、管理區、3D 就緒、減少動態／深色系統偏好、橫向、200% 文字與一週課表；無整頁橫向溢出、可見操作目標 ≥44 px、勾選列 48 px、成功後欄位灰框；200% 日期與週表截圖經人工查看。未測：實體 iPhone／Android、螢幕閱讀器、Railway（未部署）。

期間修正：移除 `:user-invalid` 紅框（成功登記後清空的欄位誤顯紅框）；讓課表工具列群組與日期欄可收縮（200% 字體時整頁多出 16 px）。

依使用者指定參考 [nextlevelbuilder/ui-ux-pro-max-skill](https://github.com/nextlevelbuilder/ui-ux-pro-max-skill)（MIT，commit b73ee96，只在本機執行其搜尋腳本，未安裝為技能、未放入專案、未複製其程式碼）。

| 工具建議 | 處理 |
|---|---|
| Minimalism & Swiss Style、低變化 | 採用 |
| 行事曆藍＋可用綠配色 | 採用方向；主色改 #1d4ed8 配白字（原建議 #0284C7 配黑字） |
| 觸控目標、文字不只靠顏色、焦點可見、送出回饋、表格框內捲動 | 保留或加強 |
| Nunito／DM Sans、Google Fonts | 不採用：偏兒童風、非中文字型、需外部連線；沿用系統中文字型 |
| GSAP 動畫 | 不採用：本案用 Motion |
| Funnel 行銷頁版型 | 不採用：本案是登記系統 |

已測（本機頁面臨時掛入）：375 px 無整頁橫向捲動、導覽單列、按鈕與欄位高度 ≥44 px、課表起點由約 665 px 移到約 524 px；加入窄版調整前抽查 147 個文字元素對比最低 6.15:1；320 px 無橫向捲動；1280 px 版面目視檢查。
上述為掛入前的本模組端抽查；最終狀態以前段系統開發員回報為準。窄版調整後的對比未重測，鍵盤完整操作未測。

## 外觀第二版（2026-11-26，依使用者指定參考 taste-skill）

取代上節的配色與版面樣式；上節的測試結果屬於前一版。只改 `web/visuals/theme.css`，頁面結構、功能與文字未改，未部署。前一版（SHA256 6f466274…）備份於動態視覺設計員工作區 `backup/`。

參考 [Leonxlnx/taste-skill](https://github.com/Leonxlnx/taste-skill)（MIT，commit d1a2bb4，只閱讀 SKILL.md 與部分參考文件；未安裝、未執行其腳本與掛鉤、未複製其程式碼或素材）。該技能以公司行銷網站為對象，因此只採用適合登記系統的原則。

| 原則 | 處理 |
|---|---|
| 介面以中性色為主、單一強調色 | 採用：白色頁首、淺灰底；藍色用於主要按鈕、焦點與 3D 座位；綠／橘紅只表示時段狀態 |
| 一套按鈕、卡片、圓角；無陰影、細分隔線 | 採用：實心僅主要動作，其餘白底灰框；刪除危險動作用紅框；圓角 8／12 px |
| 不框中框、同一事實不重複 | 採用：教室卡片內可用時段改為分隔線列；示意圖不再重複名稱、位置、容量、設備 |
| 觸控 ≥44 px、欄位 48 px、焦點可見、左右對齊 | 保留 |
| 全屏分段、照片、首屏大圖、捲動場景、特效、固定頁首、其檢查腳本 | 不採用：屬行銷網站規格，會拖慢查詢與登記 |
| 欄位下方錯誤訊息、表單最多 6 欄 | 未做：需改系統開發員負責的功能檔案 |

本模組端實測（本機 Chromium）：320 px 視窗（可視寬 305）與 390 px 視窗；示意顯示收據、修改表單、管理區、錯誤訊息（只改測試分頁畫面，未寫入資料）、3D 就緒、一週課表、根字級 32px：無整頁橫向溢出、受檢操作目標高度 ≥44 px、抽查文字對比最低 5.99:1。1280 px 目視檢查首屏。未測：完整回歸、WebKit、hover 目視、實機、螢幕閱讀器。

## 外觀第三版：深色動態風格（2026-11-26，使用者要求更大膽、參考 motion.dev）

取代前兩版外觀。參考 motion.dev 的視覺語言（深色、大字、直角、黃色強調、粒子球、捲動與彈性動畫）；程式與樣式自行撰寫，未複製該站程式碼或素材。只改 `web/visuals/` 與本文件；表單、文字與功能未改（示意圖內重複的教室資訊以 CSS 隱藏）。未部署。前一版備份在動態視覺設計員工作區 `backup/v2/`。

| 效果 | 位置 | 減少動態效果時 |
|---|---|---|
| 首屏粒子球（2D canvas，隨游標轉動，可暫停；離開畫面或分頁隱藏即停止） | `hero.js` | 靜態一張（低效能提示時亦同） |
| 標題逐字彈入、捲動進場、按鈕彈性、主要按鈕吸附、展開滑入、課表逐格浮現、登記成功彈出與彩點 | `fx.js` | 不下載 Motion、全部不播 |
| 浮動導覽（捲過首屏、往上捲時出現）、目前區塊標示、頂端進度條 | `fx.js`、`theme.css` | 保留，無過場 |
| 卡片游標光暈與浮起 | `fx.js`、`theme.css` | 光暈保留，不浮起 |
| 教室卡片進場加大 | `motion.js` | 不播 |
| 3D 運鏡與座位落下（約 1.3 秒後停止繪製） | `scene.js` | 不載入 3D |

- `initVisuals()` 在有 `.masthead` 的頁面動態載入 `fx.js`；整合端接口不變，`destroy()` 一併清除。因此「初始化不下載 Motion」不再成立：一般動態設定下進頁即下載 `vendor/motion-fx.js`（motion 14.14.0 的 `animate/stagger/inView/scroll`，gzip 約 29.6 KB）。
- motion #4134（frameloop）適用於此完整版 `animate`；本模組以逾時清除暫時樣式降低影響，未重現驗證。
- 首屏變高，查詢區比前版需多捲動。
- 2026-11-26 依系統開發員回歸結果修正：窄版導覽連結寬度至少 44 px；含操作控件的元素進場只用透明度與位移（不縮放，按鈕按下改為透明度回饋）；觀察器成功註冊後才隱藏，動態效果任一步初始化失敗即撤銷該層全部改動並記一則警告。

本模組端實測（本機 Chromium）：13 項單元測試；305 px 寬與根字級 32px 無整頁橫向溢出、受檢目標 ≥44 px、抽查對比最低 5.8:1（粒子球上方文字未量）；捲動後無殘留隱藏區塊；3D 就緒；彩點移除且未捕捉到錯誤；減少動態時未下載 Motion／Three.js；暫停／播放背景動畫有效。收據與管理區以改測試分頁畫面方式檢查，未送出資料。未測：完整回歸、WebKit、實機、低階裝置效能與耗電、螢幕閱讀器、鍵盤完整操作、動畫流暢度（自動化分頁每秒約 1 幀）。

### 第三版修正後狀態（2026-11-26，系統開發員回報，本模組端未重跑）

完整本機測試 118/118、WebKit 51/51；Chrome／WebKit 320／375 px 共 40 項狀態檢查通過：無整頁溢出、可見操作目標 ≥44 px、勾選列 48 px、所測靜態文字最低對比 5.80；真實 MySQL 登記／修改／取消與日期同步回歸通過；8 項動態檢查通過（含中途減少動態、下載失敗、`inView` 丟錯後內容全可見）。已打包交測試與驗收員獨立驗收，**尚未部署**。未測：實體手機效能、螢幕閱讀器。

### Q-06：200% 文字時日期欄與下拉值截斷（2026-11-26 修正，未部署）

只改 `theme.css`：42rem 以下欄位依 rem 欄寬自動改單欄；窄畫面留白與欄位內距設像素上限；課表日期欄不再被前後鈕擠窄（放不下即換行）。SHA256 `40bd32e21f0bf7072029084e59f85a3d966c103d1a3ca7cc6d64b0bbf868f878`。

本模組端實測（本機頁面，Playwright Chrome 與 WebKit，減少動態、展開管理與修改表單，單日與一週）：寬 320／375／430／500／600／672／1280 px × 根字級 16／32px，無整頁橫向捲動、受檢操作目標 ≥43.99 px、日期與下拉欄寬不小於量得的內容寬（日期以字型量文字估算）；375／320 的 200% 截圖目視日期完整。一般字級查詢欄仍為兩欄（桌面四欄）。未測：實機。

另見（未在本次修改）：200% 窄畫面下，捲動後的浮動導覽文字換行、佔畫面較高；往下捲時會隱藏。
