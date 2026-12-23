# 27 互動模型與「互動中」清單（#15，來源①：士兵）

階段三（agent 之間的互動）的地基。本張只接「確定」的來源——**士兵**（`SubagentStart`／`SubagentStop`，指揮官派出的 subagent）；之後 #16（SendMessage＋同房往返）、#17（跨房往返）、#18（指令路徑比對）都建在同一個互動模型上。

## 進度
- [x] 伺服器互動紀錄（`server/interactions.js`）＋ state 廣播 `interactions[]`
- [x] 伺服器測試（`npm run test:interactions`）
- [x] 畫面：上方「互動中」清單、點項目飛到事發地點、單筆跟隨、自動跟隨總開關（`web/main.js`、`web/scene.js`）
- [x] 畫面測試（`scripts/ui-test.js` 的「#15」區段）
- [x] 驗證：見文末「驗證」

## 互動紀錄欄位

| 欄位 | 說明 |
|---|---|
| `id` | 紀錄的唯一 id（每筆互動一個新的 UUID） |
| `type` | 類型。本張只有 `soldier`；預留 `message`（#16：SendMessage）、`cross`（#17／#18：跨房互動） |
| `source` | 來源。本張 `hook-subagent`；預留如 `hook-sendmessage`、`hook-bash-path`… |
| `confidence` | 信心度：`certain`（確定）｜`inferred`（推測）。本張全是 `certain`；#18 的指令路徑比對會是 `inferred` |
| `initiatorId` | 發起者 agent id（指揮官；外部 session 是 `ext:<session_id>`），對得上 `state.agents[].id` |
| `target` | 對象描述 `{ kind, label }`。士兵：`{ kind:'soldier', label:<agent_type> }`（對象是士兵、不是另一個 agent，label 限 60 字；沒有種類時是 `subagent`；**含路徑或 email 樣式時也改成 `subagent`**，見下方「label 清理」）。#16／#17 對象是另一個 agent 時預留 `kind:'agent'`＋ `agentId` |
| `startedAt` | 起始時間（毫秒，伺服器收到 SubagentStart 的時間） |
| `endedAt` | 結束時間；**進行中為 `null`** |
| `projectId` | 所在房子（發起者所在的專案 id）；發起者不屬於任何房子（訪客區的外部 session）為 `null` |
| `sourceRef` | 來源裡的對應 id（士兵＝subagent 的 agent_id），用來配對 Start／Stop |

### 隱私原則：絕不記錄對話內容
紀錄裡**只有上表欄位**：沒有提示詞、沒有指令文字、沒有訊息內容、沒有工具輸入、也沒有 transcript 路徑。`/hook` 入口本來就只收白名單欄位，`Interactions.sync()` 又只讀 subagent 的 `id` 與 `type`，所以即使事件帶了 `prompt`／`message`／`command` 也進不來。`scripts/interactions-test.js` 送入帶機密字串的事件，驗證所有廣播（state、dormant…）都不含它，且紀錄的欄位集合固定。

### label 清理
`target.label` 只放士兵的種類名稱。含 `/`、`\`，或符合 `server/stopfailure.js` 的 `redact`（Windows 磁碟路徑 `X:\…`／`X:/…`、`/Users/…`、`/home/…`、email）的一律改成 `subagent`，不顯示原文。**直接重用** `stopfailure.redact`，沒有複製規則。正常名稱原樣保留，包含合法的 plugin:agent 名稱（冒號後不是斜線，例如 `feature-dev:code-reviewer`、`Explore`、`general-purpose`）。

## 建立、結束與保留規則

互動紀錄**不是**在 `applyState` 裡手動增減，而是每次 agent 狀態變動（`manager` 的 `change` 事件）時，用目前 `manager.list()` 對帳（`Interactions.sync(agents)`）：

| 情況 | 結果 |
|---|---|
| 清單裡出現紀錄沒有的士兵（SubagentStart） | 建立一筆，`startedAt`＝現在 |
| 同一個士兵 id 重複 Start | 不會多一筆 |
| 紀錄進行中、士兵不在了（SubagentStop，或 session 重新開始 `SessionStart`、UI agent 的程序結束而清空士兵） | 結束：`endedAt`＝現在，保留為「剛結束」 |
| 沒有對應 Start 的 Stop | 不產生任何紀錄 |
| 同一個士兵 id 結束後又 Start | 新的一筆（舊的保留為剛結束） |
| 發起者整個不在 agent 清單了（刪除 agent、移除專案、外部 session `SessionEnd` 或逾時被清掉） | **它的紀錄（進行中與剛結束）一起消失**——發起者已經不存在，顯示它的互動沒有意義 |
| 發起者所在房子改變（含移除專案：外部 session 變訪客區） | 進行中的紀錄跟著更新 `projectId`（`removeProject` 後伺服器也立即對帳，下一份 state 就是 `null`） |

**「剛結束」的保留**：結束後的紀錄保留**最近 10 筆**、且**最多 60 秒**（超過任一條就被丟掉）；**進行中的永遠保留**，不受筆數上限影響。伺服器每秒檢查一次，過期就重新廣播。這兩個數字可用環境變數覆寫（測試用）：`AGENT_OFFICE_INTERACTIONS_KEEP_MAX`、`AGENT_OFFICE_INTERACTIONS_KEEP_MS`。

**伺服器重啟**：互動紀錄只存記憶體（士兵本來就只存在記憶體，重啟後也不會知道哪些還在跑），**重啟後進行中的紀錄全部消失**，不會留下「永遠進行中」的假資料。這是可接受、且刻意的行為（資料目錄不會出現任何互動紀錄檔）。

## 廣播格式
`state` 訊息多一個欄位（向下相容：舊欄位 `projects`、`agents` 完全沒變）：

```js
{ t: 'state', projects: [...], agents: [...],
  interactions: [ /* 進行中的（依 startedAt 由舊到新）在前，其後是剛結束的（最新的在前） */
    { id, type:'soldier', source:'hook-subagent', confidence:'certain', initiatorId, target:{ kind:'soldier', label:'Explore' },
      startedAt, endedAt:null, projectId, sourceRef } ] }
```
新連線的第一份 state 就含目前的 `interactions`。

## 畫面：「互動中」清單
- 位置：左上角，**緊接在工具列下方**（與工具列放在同一個容器 `#overlay-stack`，工具列換行時清單跟著往下，不重疊、不蓋住「🏠 全景」等按鈕）。
- **沒有互動時**：收合成一條小列「🤝 互動中：無　☐ 自動跟隨互動」（總開關要能在沒有互動時先打開，所以不整個隱藏）。
- **有互動時**：標題變「🤝 互動中（N）」，下面每筆一列：`發起者 ➜ 對象・m:ss　☐ 跟隨`，例：`外部：MyProject ➜ Explore・0:12`。依開始時間由舊到新由上而下；時間每秒更新（只改文字，不重建節點）；超過畫面高度 40% 時清單內捲動。
- **只顯示進行中的**，結束就消失；「剛結束」的紀錄留在 `interactions` 裡，供之後的功能（#16 以後）使用，畫面快照 `recentCount` 看得到筆數。
- **小視窗版面**：清單高度會依「左下專案清單（`#overlay-left`）上緣」計算（`fitIaList`，視窗大小或左下清單變動時以 ResizeObserver 重算），超過就在清單內捲動（上限 40% 視窗高、至少留 1 列），所以不會蓋到左下清單。標題「互動中（N）」不換行。測試涵蓋 800×600、1100×700、1500×850 各 0／1／5／12 筆：面板與工具列、🏠 按鈕、左下清單、右側面板兩兩不相交。800×600 時右側終端機面板（預設 560px）佔掉大半寬度，場景區只剩約 235px：工具列會換成很多行、面板變窄，12 筆靠清單內捲動。
- 發起者名稱取自 `state.agents` 的目前名稱（改名會跟著變）。

### 點項目＝鏡頭飛到「事發地點」
本張的事發地點是**發起者所在房子的室內場景**（`scene.focusPlace({ scene: projectId })`，沿用 `enterRoom` 的淡出→切換→淡入）。理由：士兵**只存在於室內**（主地圖的房子是實心外觀，看不到士兵；階段一 docs/18），飛到房子前只會看到一棟看不出動靜的房子，進入室內才看得到士兵走到指揮官桌旁。發起者沒有房子（訪客區的外部 session）→ 留在主地圖，鏡頭飛到訪客區（中央廣場旁，`GUEST_WORLD`）。
點項目只是「單次飛過去」，不開啟跟隨，並且算手動操作：會取消目前的跟隨。

## 跟隨
- **單筆「跟隨」開關**（每列一個）：開啟＝鏡頭持續跟著這筆互動的事發地點。本張的事發地點不會移動，所以＝**進入並停在那間房**（房間內鏡頭固定，不需要追蹤座標）。**鏡頭同時只跟一筆**：開第二筆時，第一筆自動關。
- **全域「自動跟隨互動」總開關**：**預設關閉**，狀態存在 `localStorage`（`agent-office.autoFollow` = `1`／`0`），重新整理後保持。開著時，**之後新出現**的互動（頁面載入時已經在進行的、或開啟開關當下已存在的，都不算新）自動飛過去並跟隨；同時多筆新互動取最新的一筆。
- **單筆跟隨不存 localStorage**：重新整理（F5）後**不恢復**，也不會被傳送進房間（互動 id 是隨機 UUID、伺服器重啟就失效，恢復價值低，還會讓人意外）。只有總開關保持。舊版曾存過的 `agent-office.followId` 殘值在載入時清掉。
- **取消跟隨**（比照現有「拖曳中止飛行」，並由 `scene.js` 統一處理）：在畫布上按住滑鼠拖曳超過 4px、滾輪縮放、點房子／點專案清單／🏠 全景／Esc 離開房間（即 `flyTo`、`enterRoom`、`exitRoom`、`flyHome` 這四個手動入口）、關掉那一列的跟隨開關。
- **跟隨目標函式出錯**：`tickFollow` 以 try/catch 保護 `follow(fn)` 的 fn。fn 丟例外時 `console.error` 一次、解除跟隨（並通知畫面把開關歸零），3D 畫面照常 render，不會每幀噴 pageerror 而凍結。
- **被跟隨的互動結束**：解除跟隨（開關歸零、`followId` 清掉），**鏡頭留在原地**，不會自己離開房間。
- 鏡頭轉場（淡出淡入）進行中不會重複觸發轉場；連續操作仍以最後一次為準。

## 為 #16～#18 預留的擴充點
- **互動模型**：`type`（`message`／`cross`）、`source`、`confidence`（`inferred`）、`target.kind`（`agent`）、`initiatorId`、`startedAt`／`endedAt`、`projectId` 都已存在；新增來源只要在 `Interactions` 增加建立與結束的路徑（例如 `start({ type, source, confidence, initiatorId, target })`／`end(id)`），清單與跟隨完全不用改。#16／#18 若需要新的 hook 欄位，是它們自己的範圍（本張**沒有**改 `scripts/hook.js`、`scripts/install-hooks.js`、`~/.claude/settings.json`）。
- **地點介面**（`web/main.js` `placeOf(interaction)`）：回傳 `{ scene, world? }`——`scene` 是房子 id（那間房的室內）、`'guest'`（訪客區）或 `'overview'`＋`world:{x,y,z}`（主地圖上的世界座標，例如人物沿小徑走）。#17 的跨房往返可依互動類型回傳小人目前在小徑上的座標。
- **跟隨目標**（`scene.follow(fn)`）：`fn()` **每幀**被呼叫，回傳目前的地點（走位動畫中每幀不同）或 `null`（目標消失→停止）。`scene.js` 的 `tickFollow()` 處理：地點是別的場景就切換場景；主地圖＋`world` 就先飛過去、再以逐幀平滑（lerp）追蹤移動的目標。室內鏡頭目前固定，房間內的座標先忽略；之後要追蹤室內走位，在 `tickFollow` 的室內分支加上即可。
- 快照 `window.__scene.snapshot().follow = { active, place, phase }` 顯示目前的跟隨狀態。

## 快照（供測試）
`window.__ia.snapshot()`（`web/main.js`）：

| 欄位 | 說明 |
|---|---|
| `items[]` | 清單上的每一列：`id`、`text`（「發起者 ➜ 對象」）、`initiator`、`label`、`projectId`、`type`、`confidence`、`elapsedText`（m:ss）、`follow`、`rect`（螢幕矩形，CSS 像素） |
| `recentCount` | 「剛結束」紀錄筆數（不顯示在清單） |
| `autoFollow`、`followId` | 總開關狀態、目前跟隨的那筆互動 id（沒有則 `null`） |
| `panel`、`toolbarRect` | 面板與上方工具列的螢幕矩形（驗證不重疊） |

另外 `window.__scene.snapshot().follow`（見上）。

## 測試
- `npm run test:interactions`（`scripts/interactions-test.js`）：自己啟動伺服器於專屬埠 4681、暫存資料／runtime／HOME。純模組單元（可控時鐘：排序、保留筆數與秒數、發起者移除、限長、複本）＋ `POST /hook` 假事件的整合（建立／結束、同一發起者多個士兵、多個發起者與訪客區、不含對話內容、發起者移除、SessionStart 清空、保留筆數與秒數、新連線、伺服器重啟）。
- `npm run test:ui` 的「#15」區段：空狀態與總開關預設關；派士兵出現一筆（發起者／對象文字）、時間遞增、結束消失；點項目飛到事發地點（房間與訪客區）；單筆跟隨（開、拖曳取消、滾輪取消、Esc 取消、互動結束解除、互斥）；總開關（關著不自動、開著新互動自動跟隨、同一份 state 兩筆新互動只跟最新的、開啟後無關的狀態變動不會去跟舊互動、重新整理後總開關保持但單筆跟隨不恢復）；`follow(fn)` 丟例外不凍結；小視窗版面；多筆並存的排序與不重疊；DOM 節點不累積。

## 驗證
- `npm run test:interactions`：45 項全過（含 label 清理、移除專案後 projectId 變 null）。
- `UI_TEST_PORT=4691 npm run test:ui` 連跑，各 302 項全過（輸出「（本測試自己啟動）」）。
- `PHASE1_PORT=4693 npm run test:phase1` 27 項、`test:stopfailure` 71 項、`test:sysinfo` 17 項、`test:m3` 34 項、`test:scanner` 16 項全過。
- 變異確認：把「自動跟隨取最新一筆」改成取第一筆 → 只有「同一份 state 兩筆新互動只跟最新」失敗；把「已看過互動」改成只在總開關開著時才記錄 → 只有「開啟後無關的狀態變動不會跟舊互動」失敗。
- 截圖（本機暫存）：全景＋一筆互動、開啟跟隨（室內，該列綠底且勾選）、全景＋五筆互動（清單在工具列下方、不重疊、不蓋住按鈕）。
- 重啟 4317 才會載入伺服器端的互動紀錄；僅看前端按 F5 即可（但沒有重啟時 state 沒有 `interactions`，清單會一直顯示「無」）。
