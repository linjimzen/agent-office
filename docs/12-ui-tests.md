# 12 畫面測試（場景快照＋ npm run test:ui）

## 做了什麼
- `web/scene.js` 新增 `snapshot()`，網頁上用 `window.__scene.snapshot()` 讀取（唯讀，回傳的是複本）：
  - `camera`：`mode`（`overview` 全景或 `interior` 室內；一點房子就立刻切成 `interior`，飛行中 `flying=true`）、`room`（室內時是專案 id，全景時 `null`）、`pos`、`target`、`flying`
  - `houses`：每間房子的 `projectId`、`name`、`x`、`z`、`w`／`d`（房子尺寸 12×9）、`cutaway`（屋頂與前牆淡出程度 0～1）、`onScreen`（以目前鏡頭看，整棟是否在畫面內）、`desks`（6 張桌子，見 docs/13-interior.md）、`wall`（外牆狀態，先預留 `null`）
  - `people`：每個人的 `id`、`status`、`x`／`z`（世界座標）、`insideHouse`（是否站在房子範圍內，穿牆檢查用）、`zone`、`action`（所在區與動作，先預留 `null`）
- `scripts/ui-test.js`：用 puppeteer-core 開本機 Edge（無頭）跑畫面測試。

## 執行
```
npm run test:ui
```
- Edge 路徑：預設 `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`（也找 `Program Files`）；找不到時讀環境變數 `EDGE_PATH`。
- 伺服器：若 `runtime/server.json` 指的伺服器正在跑（通常 4317），就連它；否則自己啟動在 **4391** 埠，測完只關掉自己啟動的那個。連既有伺服器時，頁面要是新版建置（`npm run build`），否則沒有 `snapshot()`。
- 只聽 `127.0.0.1`，不碰任何正式資料庫。

## 涵蓋的行為
快照欄位與唯讀、點專案清單飛行、🏠全景按鈕、拖曳中止飛行動畫、頁面無 JS 錯誤，以及（#3 起）：
- 房子 12×9、5 間（含測試的 4 間）全景不重疊（外接圓不相交）、整棟都在畫面內、全景時屋頂與前牆不淡出（實心）
- 點房子 → `mode=interior`、`room` 正確、飛入結束後該房子 `cutaway>0.95`、其他房子仍實心；沒有開「建立 Agent」視窗
- 每間房子 6 張桌子（2 排 × 3 桌、`ownerId=null`、都在房子內）；人物不在任何房子範圍內
- Esc 返回全景、🏠全景按鈕從室內返回、飛入途中拖曳或滾輪會中止動畫（仍在室內模式）
- 上方「＋ Agent」按鈕仍會開啟建立視窗

## 清理
測試用的四個暫存專案（`uitest-A`～`uitest-D`，在系統暫存資料夾）與假外部 session（用 `POST /hook` 送事件）在結束時一律移除；暫存資料夾也會刪掉。

## 注意
- 房子位置會隨專案數量重新排列，全景位置也跟著變，所以「全景」測試看的是鏡頭目標在原點、高度夠高、離房子很遠，而不是固定座標。
- 新增 devDependency：`puppeteer-core`（用本機 Edge，不下載瀏覽器）。

## #5 起新增的涵蓋（agent 位置與走動，見 docs/14-agent-placement.md）
用 `POST /hook` 送假事件（SessionStart／UserPromptSubmit／PreToolUse／Notification[permission_prompt]／Stop／SessionEnd），**輪詢快照**等小人走到（不用固定 sleep；逾時 25～40 秒）：
- 新 agent 從門外走進來（第一個快照 `zone=walking`、離目標很遠），閒置 → 休息區（`zone=rest`、右側、`deskIndex` 有值）
- 外部 session 半透明（`opacity<1`）且 `desks[].ownerId` 是它
- 閒置 → 工作中：走到自己的桌邊（`zone=desk`、位置在椅子上、面向桌子）；途中取樣有 `walking`，相鄰取樣位移 < 3（不瞬移）
- waiting：站起來、`facingCamera`、`handsUp`、`bang`；Stop 後走回休息區、手放下、❗消失
- 8 個 agent、6 張桌：6 個各佔不同桌、2 個 `zone=waitlist`（`deskIndex=null`、`queueLabel`）、兩兩距離 > 0.8、桌主與 `ownerId` 一致、#1 的桌子不因別人加入而改變
- 一位坐桌者離開：其餘桌號不變，第一位候位者遞補空桌
- 無專案可歸屬的外部 session：`zone=plaza`、不在房子內
- 舊的「人物不在房子內」改為只檢查 `plaza`／`outside` 的人；桌子 `ownerId` 改為「桌主 id 或 null」

`people[]` 新欄位見 docs/14-agent-placement.md。
