# 15 室內空桌「＋」建立 agent（M5 / ticket #4）

## 做了什麼
- 進入房子室內後，**真正無主的桌子**上方浮出粉紅色「＋」。點它會開啟既有的「建立 Agent」視窗，**專案已預選**，視窗下方多一行「座位：第 N 號桌」。
- 建立成功後，新 agent 會**坐到被點的那張桌**（「點哪張就坐哪張」）。
- **有主人的桌子**（桌主不論在休息區、走路或其他位置，只要還領著這張桌）桌上有**名牌**（桌主名稱）與小物件（杯子、小盆栽），所以人暫時不在也看得出是誰的桌；這種桌子不顯示「＋」。
- 「＋」只在**目前進入的那間室內**顯示；全景或其他房子時 `visible=false`，射線點不到。
- 沒有改動既有建立流程：上方「＋ Agent」照舊（不帶桌號）；信任資料夾提示照舊（仍在終端機裡回答）。

## 「點哪張就坐哪張」怎麼做
1. 前端 `openAgentDialog(projectId, desk)` 記下桌號（`#form-agent` 的 `data-desk`／`data-desk-project`）。
2. 送出時 `createAgent` 多帶 `preferredDesk`（0～5）。若使用者在視窗裡改選別的專案，就不帶桌號。視窗關閉或取消會清掉。
3. 伺服器 `manager.create({ preferredDesk })` 驗證成整數 0～5（否則 `null`），存在 agent 上，並在 `state.agents[].preferredDesk` 公開。
4. 前端分配座位時（`retarget` 裡的 `claimPreferredDesks`）：**新來**（還沒領桌）且 `preferredDesk` 那張桌**還空著**的 agent，**先**領那張；桌子已被占用或沒指定時，照 docs/14 的規則（依 (createdAt, id) 領最小空桌）。已領到桌子的人不受影響，也不會把別人擠走。
- 重新整理頁面後座位表重算，`preferredDesk` 仍在 `state` 裡，所以通常仍坐原桌。

## 快照 `window.__scene.snapshot().houses[].desks[]` 新增欄位
- `emptySeat`：`true`＝沒有桌主（`ownerId === null`）
- `hasPlate`：名牌與小物件是否顯示（有桌主才 `true`）
- `plus`：`{ visible, sx, sy }`；`visible` 是「＋」是否顯示（室內且空桌）；`sx/sy` 是它在**頁面（viewport）**上的像素座標，測試直接 `page.mouse.click(sx, sy)` 就是真的射線點擊。

## 測試用 hook 欄位
為了測試不真的啟動 claude，`POST /hook` 的外部 session 事件可帶 `preferred_desk`（0～5），**只在該 session 第一次出現時**採用，效果等同於 UI 建立時帶 `preferredDesk`（hook 要帶 token，只聽 127.0.0.1；無效值忽略）。

## 測試
`npm run test:ui`，見 scripts/ui-test.js 的「#4」區段：空房間 6 桌都有「＋」、點「＋」開建立視窗並預選專案與桌號、取消後「＋ Agent」不帶桌號、帶 preferredDesk 的 agent 坐指定桌、指定桌被占用時退回最小空桌、桌主不在座位時仍有名牌且無「＋」、全景時無「＋」、桌主離開後桌子釋出。測試不會真的送出 createAgent（不啟動 claude）。
- 新增環境變數 `UI_TEST_PORT`：測試自己啟動伺服器的埠（預設 4391），多個測試同時跑時避免撞埠。
