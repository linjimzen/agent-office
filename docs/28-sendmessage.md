# 28 SendMessage 互動＋同房往返動畫（#16，來源②：SendMessage）

階段三第二張，建在 #15 的互動模型（docs/27）上：agent 用 `SendMessage` 工具傳訊息給另一位 agent 時，hook 只回報「收件人是誰」，伺服器對應到房子裡（或別間房）的 agent、建立一筆互動；**同一間房子**裡，發起者會離開座位走到對方面前對話，再走回原位，互動結束時再走一趟「回報」。**跨房**（不同專案）本張只建立紀錄與清單項目，動畫留給 #17。

## 進度
- [x] hook 額外回報 SendMessage 收件人（`scripts/hook.js`）
- [x] 伺服器：收件人對應、互動建立／結束／逾時、找不到的處理、樣本檔（`server/sendmessage.js`、`server/interactions.js`、`server/index.js`）
- [x] 伺服器與 hook 測試（`npm run test:sendmessage`）
- [x] 畫面：同房往返動畫（`web/scene.js`）、清單與跟隨（`web/main.js`）
- [x] 畫面測試（`scripts/ui-test.js` 的「#16」區段）
- [x] 驗證：見文末「驗證」

## 1. hook 回報什麼、不回報什麼（隱私保證）

`scripts/hook.js` 是已安裝到全域 `~/.claude/settings.json` 的 hook 直接執行的腳本。本張**沒有**修改 `~/.claude/settings.json`、`scripts/install-hooks.js`，hook 的事件清單也不變（`PreToolUse` 本來就會收到所有工具事件）。

只有「`PreToolUse` 且 `tool_name` 剛好是 `SendMessage`」時，body 才**多**三個欄位（其他所有事件送出的 body 與改動前**逐字相同**，測試逐一比對）：

| 欄位 | 內容 |
|---|---|
| `recipient` | 收件人識別字串：從 `tool_input` 依序試 `to`、`recipient`、`name`、`target`、`agent`、`agent_id`、`agentId`、`to_agent`、`teammate`，取第一個非空**字串**（值是陣列時只取第一個、且第一個必須是字串）。控制字元換成空白、去頭尾空白、**限 60 字**。非字串（數字、物件、null…）一律不送 |
| `recipient_field` | 收件人是從哪個欄位名稱拿到的（例如 `to`），供核對真實欄位名稱 |
| `recipient_keys` | `tool_input` 的「**鍵名**」（只收 `[A-Za-z0-9_]{1,40}`、最多 20 個）。**只有鍵名，沒有任何值** |

**絕對不送**：訊息內容、`summary`、`content`、`message`、提示詞、檔案路徑、指令文字——即使它們就在 `tool_input` 裡。hook 根本不把 `tool_input` 整個送出去，只有上面三個欄位。伺服器 `/hook` 入口也是白名單：`recipient` 再清理一次（限 60 字），其餘欄位（含任何多送來的 `message` 等）完全不讀。

hook 維持原有保證：任何錯誤都 `process.exit(0)`；伺服器沒開就立刻結束；請求逾時最長約 1.5 秒；新邏輯放在 `try/catch` 裡，`tool_input` 是 `null`／字串／陣列／數字都不會丟例外。

> 真實欄位名稱**尚未用真實 payload 驗證**。所以 hook 試多個候選名稱，並把「第一次遇到的鍵名與收件人」記到樣本檔（見第 6 節），之後（#19）用真實實例核對、再收斂候選清單。

## 2. 收件人對應規則（伺服器，`server/sendmessage.js`）

把收件人字串對應到 `manager.list()` 裡的一位 agent（發起者自己排除）。由強到弱，第一個有結果的層級生效：

| 層級 | 條件 | 信心度 |
|---|---|---|
| 1 | 等於 agent 的 `id`（UI agent 的 UUID、外部 session 的 `ext:<session_id>`）、完整 `session_id`，或 `ext:`＋字串（**區分大小寫**） | `certain` |
| 2 | 等於 agent 的名稱（含「外部：」去掉後的資料夾名，**不分大小寫、去頭尾空白**）。只有一位 → `certain`；有多位 → 若**發起者的房子**裡剛好一位，選它但標 `inferred`（優先同房，但有歧義）；否則「無法判斷」 | `certain`／`inferred` |
| 3 | 寬鬆比對：角色名稱相同、名稱 `#` 前的部分相同（`coder` ↔ `coder #1`）、名稱**包含**片段（片段 ≥ 3 字）、`id`／`session_id` 前綴（≥ 6 字）。同樣的「唯一／優先同房」規則 | 一律 `inferred` |

- 收件人在發起者**同一間房子**：`crossHouse:false`；在別的專案或訪客區：`crossHouse:true`（發起者在訪客區也是跨房）。`targetProjectId` 記收件人所在房子（訪客區為 `null`），給 #17 用。
- 比對不到、歧義、只比對到自己、沒有收件人（空、非字串）→ 見第 4 節。

## 3. 互動記錄與開始／結束時機

`type:'message'`、`source:'hook-sendmessage'`、`confidence`（`certain`｜`inferred`）、`target:{ kind:'agent', label:<收件人目前名稱>, agentId }`、`initiatorId`、`projectId`（發起者的房子）、**新增** `crossHouse`（布林）、`targetProjectId`、`sourceRef:''`。欄位固定，沒有收件人原字串、訊息或工具輸入。沿用 #15 的清單、跟隨、「剛結束」保留規則（10 筆、60 秒）。

**開始**：`PreToolUse` 的 `SendMessage`，且收件人對應成功時。同一發起者對**同一收件人**已有進行中的 → **不多一筆**，只延長（重設逾時、取消待結束）；對不同收件人各自一筆。

**結束**（先到先結束）：
1. **發起者自己的下一次 `UserPromptSubmit`、`Stop`（含 `StopFailure`）或 `SessionStart`**（帶 `agent_id` 的 subagent 事件不算）→ 標記「要結束」；
2. **收件人回覆**：收件人也對發起者 `SendMessage`（對方 → 我）→ 我 → 對方那一筆標記「要結束」（對方 → 我 自己開始一筆）；
3. **逾時**：最後一次 SendMessage 之後 **30 秒**沒有任何結束事件 → 結束；
4. **收件人 agent 被刪**（`SessionEnd`、刪除、睡眠、專案移除）→ 立即結束；
5. **發起者 agent 被刪** → 紀錄（進行中與剛結束）一起消失（與 #15 相同）。

「標記要結束」不是馬上結束：至少維持 **最短時間 4 秒**（動畫才有時間走過去），之後由伺服器每 250 毫秒的檢查結束它。環境變數可覆寫（測試用）：`AGENT_OFFICE_MSG_MIN_MS`、`AGENT_OFFICE_MSG_TIMEOUT_MS`。

多筆互動各自獨立計時；士兵互動與訊息互動共存、互不影響。互動只存記憶體，重啟後消失。

## 4. 收件人找不到時的處理（明確定義）

比對不到（`no-match`）、有歧義無法判斷（`ambiguous`）、只比對到自己（`self`）、沒有收件人（`no-recipient`：舊版 hook、欄位名稱對不上、非字串）時：

- **不建立互動**：清單不顯示、畫面沒有動畫、發起者不離開座位；
- 伺服器 `state` 多一個欄位 `interactionStats:{ unresolved:N }`（累計次數），並在日誌印一行 `[sendmessage] 找不到收件人（原因；累計 N 次）`——**只有原因與次數，沒有收件人字串**；
- 樣本檔（第 6 節）仍會記下（`resolved:'none'`），方便核對是欄位名稱對不上還是名稱對不上。

## 5. 同房往返動畫（`web/scene.js`）

只在「發起者與收件人都在**同一間房子的室內**」時演出。發起者必須是活著的（非 `stopped`、沒被 `placePerson` 指定位置）；跨房、訪客區不演（留給 #17）。

### 狀態機（每筆互動一個 visit，獨立於人物，場景重建時保留）

```
queued ─(輪到)→ out ─(走到)→ talk ─(停留 2.5 秒)→ back ─(到原位)→ wait ─(互動結束)→ out2 ─(走到)→ report ─(停留 1.6 秒)→ back2 ─(到原位)→ 結束
 走過去：頭上 💬                    面對面、💬                走回原位           原位等待（恢復原狀態）     走第二趟：頭上 ✅      面對面、✅
```

- **走過去（out）**：發起者離開座位（或目前位置），沿現有走位路徑走到收件人身旁的「站位」。頭上出現 💬 泡泡（不含任何文字內容；緊貼在自己名牌上方，名牌高度有交錯所以泡泡跟著）。
- **對話（talk）**：站定、面向對方；**收件人也轉過來面向發起者**；兩人面對面，手臂輕輕比手勢（不套用工作／等待動作）；停留約 2.5 秒。
- **走回（back）→ 等待（wait）**：走回「原位」＝發起者**目前**的目標位置（工作中＝桌邊、閒置＝休息區…；途中狀態變了就回到新的位置）。到了就恢復原本的狀態表現（桌邊工作動畫、面向桌子），泡泡消失；互動還在進行（清單仍顯示）。
- **回報（out2 → report → back2）**：互動結束後再走一趟：走到收件人面前，泡泡換成 **✅**，停留約 1.6 秒，再走回原位。視覺上就是「做完了，來回報一聲」。
- **捷徑**：還沒走到就結束了 → 到了直接回報（不談話）；談到一半結束 → 直接換成 ✅ 回報。

### 站位與避障
- 候選點：環繞收件人的 3 圈（半徑 1.15／0.85／0.7）× 16 個方向；排除牆外、桌子、沙發、午睡沙發、飲水機、盆栽、睡袋區；離別人（及其他來訪者保留的站位）至少 0.85；路徑不穿過家具與別人（起點終點附近除外）；在合格者中選路徑最短的，都不行就退而求其次選最短的。
- 路徑沿用 `buildRoute`（沿走道、經過桌間空隙），走位速度與走路動畫與一般人物相同；**不瞬移**（逐幀位移 ≤ 速度上限）。
- 收件人在桌邊（面前或側邊）、桌前舉手、休息區（坐沙發時站在沙發前走道）、休息區站著、候位，都能走到面前。收件人走動時，每 0.4 秒檢查一次，目標移動超過 0.9 就重新規劃；談話時收件人走遠（>2.6）就追過去。

### 多筆與中止
- **同一發起者同時只出差一筆**（away）；其他筆排隊（queued）或在原位等待（wait），輪流出發；排隊中就已結束的直接丟掉（不演）。
- **不同發起者**各自行動；同一收件人的多位來訪者站位互相避開。
- **收件人不見／停止／離開這間房** → 中止：發起者走回原位（`back2`）、**沒有回報那一趟**。
- **發起者不見（刪除、睡眠）／停止／被指定位置** → 全部中止：人物消失或走回該去的位置，泡泡與面對面都清掉；不會有殘留。
- **發起者狀態改變**（例如途中 `Stop` 變閒置）→ 演完後回到「新的」位置（休息區），不是舊的桌邊。
- 互動紀錄整筆消失（發起者被刪、保留期過了）→ 視為中止。
- 「走過去」最長等 15 秒，逾時當作到了，避免卡死。

### 跟隨整合（#15 的擴充點）
- `placeOf(互動)`（`web/main.js`）對「同房的訊息互動」多回傳 `local:{x,z}`＝發起者目前在室內的位置（`scene.visitLocal(id)`）。
- `scene.js` 的 `tickFollow` 室內分支（`followRoom`）：室內鏡頭與注視點**一起平移**（視角不變），目標＝預設位置加上「發起者位置的一半」（夾在 x ±3.5、z −2.5～3.5），每幀逐步靠近。互動結束解除跟隨時鏡頭停在原地；重新進入房間會回到預設位置。快照 `follow.roomOffset`、`follow.place.local` 可看。

### 已知的既有行為（不是本張引入）
場景重建（有 agent 加入／離開、改名…）時，每個人物物件都會重新建立，並照既有規則「重新走一趟到自己的座位」（走道繞一圈再回來）。出差中的發起者不受影響（visit 與路徑獨立保存，重建後接回原本的路徑、泡泡重建），但其他人（含收件人）重建後會走動，所以來訪者到達時收件人可能還在走；來訪者會依「收件人移動超過 0.9 就重新規劃、談話時對方走遠 >2.6 就追過去」處理。

### 快照（供測試）
`window.__scene.snapshot()`：`people[].visit`（`{id, phase, targetId, ended, away, facingTarget}`，沒有則 `null`）、`people[].bubble`（`'chat'`｜`'done'`｜`null`）、`bubbleVisible`、`bubbleRect`、`facingFace`（被指定面向某人時是否真的面向）；頂層 `visits[]`（所有進行中的 visit：`phase`、`ended`、`noReport`、`spot`）；`follow.roomOffset`。

## 6. 樣本檔 `data/sendmessage-samples.json`
仿 #11 的 StopFailure 樣本：記下**最早的 5 筆** SendMessage 事件（已滿就不再寫），欄位固定：

```json
{ "at": "ISO 時間", "recipient": "清理後的收件人（限 60 字、路徑／email 樣式遮蔽）", "input_keys": ["to", "message", "summary"], "recipient_field": "to", "resolved": "same-house|cross-house|none" }
```
只有**鍵名**與收件人字串，**沒有任何訊息內容**（測試送入帶機密字串的事件，驗證廣播、日誌、資料與執行目錄都不含）。`data/` 已在 `.gitignore`。之後（#19）用真實 SendMessage 實例核對 `input_keys`／`recipient_field`，再調整候選欄位名稱。

## 7. 為 #17（跨房往返）預留什麼
- 互動記錄已有 `crossHouse`、`targetProjectId`；#17 只要對 `crossHouse:true` 的訊息互動演動畫。`syncVisits` 目前遇到 `crossHouse` 就略過，#17 在那裡接上跨房 visit。
- 發起者在訪客區（`projectId:null`）也是 `crossHouse:true`。
- 狀態機的「out／talk／back／report」可沿用；跨房只要把 `out` 換成「走到門口→主地圖小徑→對方房子門口」，`personOk`／`placePerson` 已支援人物出現在指定場景。
- `placeOf` 的 `local` 與 `{scene:'overview', world}` 兩種地點並存，#17 的小徑段回傳 `world`。

## 測試
- `npm run test:sendmessage`（`scripts/sendmessage-test.js`）：自己啟動伺服器於專屬埠 4731（暫存資料／runtime／HOME）。**真正的 hook.js**（stdin 餵 payload、臨時 http 接收器收實際送出的 body：只多了三個欄位、訊息等不在其中、非 SendMessage 事件逐字相同、欄位名稱變體、非字串、超長、控制字元、伺服器沒開／不回應時 exit 0 且不拖慢）＋ **伺服器**（互動建立與欄位、收件人各種寫法與大小寫、模糊比對、別房／訪客區、多個候選、找不到、隱私、樣本檔、結束與逾時、延長、回覆、對象被刪、發起者被刪、多筆同時、士兵共存）。
- `npm run test:ui` 的「#16」區段：見驗證。

## 驗證
- `npm run test:sendmessage`：95 項全過（hook 真實腳本＋伺服器）。變異確認（各自只讓對應項目失敗）：hook 多送 `message` → 「body 只有基本欄位」與「不含訊息內容」失敗；移除最短時間 → 「至少維持最短時間」失敗；移除「回覆結束對方」→ 「回覆後馬上結束」失敗；移除同房優先 → 「多個同名優先同房」失敗。
- `npm run test:interactions` 45 項、`test:stopfailure` 71 項、`test:sysinfo` 17 項、`test:scanner` 16 項、`test:m3` 34 項、`PHASE1_PORT=4743 npm run test:phase1` 27 項全過。
- `UI_TEST_PORT=4741 npm run test:ui` 連跑 2 次，各 **340 項**全過（#15 之前是 302 項，本張新增「#16」區段 38 項；輸出「（本測試自己啟動）」）。變異確認：關掉「收件人轉身面向發起者」→「兩人面對面」失敗；泡泡移除時不釋放貼圖 →「30 次後 GPU 貼圖不成長」失敗（貼圖 56 → 86）。
- 截圖（本機暫存，自己看過）：走到一半（alice 沿走道往右走，頭上 💬）、面對面對話（alice 站在坐沙發的 bob 前，💬）、回報（✅）、收件人在候位、多筆同時（兩位同時站在 carol 旁、另一組在 dave 旁，各自 💬）。
- 伺服器需要重啟才會載入新的伺服器端（互動建立、`interactionStats`）；`scripts/hook.js` 在這個專案被安裝的路徑下，合併後立即對所有真實 session 生效（只多送收件人字串、欄位名稱、鍵名）。

## 已知的測試缺口與後續（tester 驗收提出，不影響正確性）
- 「收件人被刪就立刻結束互動」目前被測試用的短逾時（2.5 秒）遮住：逾時自己會結束，所以這條邏輯沒有被獨立保護。之後可在長逾時（60 秒）環境補一個測試。
- 「同一對重複 SendMessage 只延長、id 與 startedAt 不變」尚無直接測試。
- 隱私：`recipient` 是自由文字（最多 60 字）。若真實 SendMessage 的候選欄位剛好放整段訊息，前 60 字會送到本機伺服器（不進互動紀錄與日誌，但前 5 筆會進 gitignore 的樣本檔）。#19 用真實 payload 核對後，應收斂候選欄位，或加「像名稱才送」的過濾（例如超過 40 字就丟棄）。
- 視覺：💬／✅ 泡泡常蓋住被訪者名牌一部分（名牌重疊是既有問題，泡泡讓它更明顯）。
