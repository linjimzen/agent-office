# 23 外牆「等你決定」標示（#10）

室內是獨立場景（docs/21），主地圖看不到室內人物（包括舉手加 ❗ 的等待者），所以全景時要在**房子外牆**給訊號：這間房子裡有幾個 agent 正在等你決定。

## 進度
- [x] 先寫測試（`scripts/ui-test.js` 的「#10 外牆等你決定」區段，紅燈已確認）
- [x] 實作（`web/scene.js` 的 `exteriorUpdate`、快照 `houses[].exterior`）
- [x] 驗證：新增 15 項全過（多次連跑）；test:phase1 全部通過；test:ui 唯一失敗是既有 #5 的「面向桌子」時序測試（基準版本同樣會偶發失敗）

## 「等你決定」的判定（沒有新發明來源）
- 來源就是現有欄位：伺服器 `agents[].status === 'waiting'`（`server/agents.js`：收到 `Notification` 且 `notification_type` 為 `permission_prompt`（要核准權限）或 `elicitation_dialog`（要回答問題）時設為 `waiting`；之後的 `UserPromptSubmit`／`PreToolUse`／`PostToolUse`／`Stop`／`SessionEnd` 等事件會改狀態或移除，等待就結束）。
- 這與室內「站起來舉手＋❗」（`scene.js`：`a.status === 'waiting'`）、房子屋頂燈閃爍、右側「N 個等你回覆」摘要用的是**同一個條件**。
- 計入：該房子的所有 `waiting` agent，包含外部 session（VS Code 等）。已停止的 agent 不會是 `waiting`。
- 不計入：「閒置（等你下指令）」的 agent——那是等你下新指令，不是等你決定；`idle` 不算。

## 外觀與互動
- 房名牌**上方**一塊醒目的琥珀色牌子「❗ N 個等你決定」（Sprite：永遠面向鏡頭、不被屋頂擋住，`renderOrder` 高於其他標示）；N=0 時整個移除，不顯示。
- 數量即時更新：每次 `update()`（伺服器狀態訊息）依各房 `waiting` 人數重算；數字變了才重畫貼圖（舊貼圖釋放、從 `pickables` 移除）。
- 點牌子＝點房子（牌子帶 `userData.projectId`，走原本「點房子 → 轉場進入室內」流程）。
- 室內場景不渲染外牆，所以只有全景看得到。

## 分頁標題
`web/main.js` 本來就有：`document.title = (waiting ? '(N) ' : '') + 'agent-office'`，N 是所有 `waiting` 的 agent 總數；為 0 回到 `agent-office`（原標題是小寫的 `agent-office`，沒有改）。本張新增測試涵蓋它。

## 快照
`window.__scene.snapshot().houses[].exterior`：
| 欄位 | 說明 |
|---|---|
| `waiting` | 該房等使用者決定的 agent 數 |
| `visible` | 目前（主地圖）畫面上是否看得到標示（N=0 或在室內時為 false） |
| `text` | 牌子文字（例 `❗ 2 個等你決定`），N=0 為空字串 |
| `rect` | 牌子在畫面上的矩形（CSS 像素，相對畫布）；不可見時 `null`，供測試點擊 |
| `nameRect` | 房名牌矩形（驗證不重疊） |

## 測試
`npm run test:ui` 新增區段：N=0（含閒置不算）、1、2、兩間房各自計數、5 個、遞減（Stop／UserPromptSubmit／SessionEnd）到 0、點牌子進房、分頁標題 `(1)`／`(3)`／回原標題。假事件用既有的 `POST /hook`。

## 附帶修正：#5「工作中走位到桌邊時面向桌子」偶發失敗
原因：測試在「抵達桌邊的第一個取樣點」立刻檢查 `facingDesk`，但抵達後人物還要轉身（約 0.4 秒，機器忙時更久），取樣太早就會失敗（基準版本也會偶發）。修正：改成輪詢等朝向到位（最多 5 秒，仍要求 `facingDesk===true`，即 yaw 與朝後牆誤差 < 0.35 rad），逾時才失敗並印出人物快照。只改測試，未改 `scene.js` 行為。同類檢查掃描：#5 其他「抵達後」檢查（休息區位置、桌邊位置、waiting 面向鏡頭）要嘛是位置（抵達即定）、要嘛本來就用 `waitFor` 輪詢，沒有其他需要改的。
