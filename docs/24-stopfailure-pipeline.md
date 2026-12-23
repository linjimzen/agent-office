# 24 錯誤偵測管線（StopFailure，issue #11）

只做後端與安裝程式；畫面（顯示錯誤標示）由 #12 做。

## 資料流

```
Claude Code 發生 API 錯誤 → hook 事件 StopFailure
  → scripts/hook.js（轉送 error、error_type 兩個欄位＋payload 的「鍵名」）
  → POST /hook → server/index.js
       ├─ server/stopfailure.js classify() 分類成 quota / login / billing / other
       ├─ recordSample() 把樣本寫到 data/stopfailure-samples.json
       └─ AgentManager.applyHook → agent.error = { type, at }
  → state 廣播：agents[].error（沒有錯誤時為 null）
```

## 重要：欄位名稱與關鍵字「尚未用真實 payload 核對」

官方與社群對 StopFailure 的錯誤欄位說法不一致（`error` 或 `error_type`），目前沒有真實 payload 可驗證。處理方式：

- 兩個欄位都讀，兩者都有時 `error` 優先（取第一個非空字串）；讀不到＝`other`。
- 第一次遇到的原始 payload 會記錄到樣本檔（見下），使用者拿到真實樣本後，回頭核對欄位名稱與下表關鍵字。
- **下表是暫定表**，在 `server/stopfailure.js` 的 `ERROR_RULES`，要調整只改那張表。

## 分類表（暫定，待用真實 payload 核對）

比對方式：轉小寫、「包含」比對；依表的順序，第一個命中的類型生效（quota 排在 login 前，所以 organization_rate_limit 歸 quota；單獨的 organization 太寬，已不再命中，會是 other）；都沒命中＝`other`。

| type | 畫面用語 | 關鍵字（包含即命中） |
|---|---|---|
| `quota` | 額度用完 | rate_limit、rate limit、rate-limit、ratelimit、quota、usage_limit、usage limit、limit_reached、limit reached（含 5-hour／weekly limit reached）、too many requests、429 |
| `login` | 需要 /login | authentication、unauthorized、login、org_not_allowed、organization_not_allowed、organization not allowed、org_disabled、invalid_api_key、oauth、token_expired、bearer、invalid token |
| `billing` | 帳務問題 | billing、payment、credit、invoice、subscription |
| `other` | 其他錯誤 | （其他或讀不到） |

## 錯誤的生命週期（依事件順序）

每個 agent 一個目前錯誤 `{ type, at }`（`at` 為毫秒時間戳）：

- **設定**：收到 `StopFailure`。同時把狀態設為 idle、工具清空（這一輪已經因錯誤結束）。連續兩次以最新一次為準。
- **清除**：該 agent（主 agent，不含 subagent 自己的事件）之後收到 `UserPromptSubmit`（送出新提問）或 `PreToolUse`（再次開始工作）。
- **不動**：`Stop`（正常結束）、`SessionEnd`、`Notification`、`PostToolUse` 都不新增也不清除。
- 錯誤只存在記憶體，不寫入 agents.json（伺服器重啟即消失）。

## 樣本紀錄（白名單）

檔案：`data/stopfailure-samples.json`（`data/` 已在 `.gitignore`）。只保留「最早的 5 筆」，滿了就不再寫。每筆只有：

```json
{ "at": "ISO 時間", "event": "StopFailure", "error": "…(≤80字)", "error_type": "…(≤80字)", "other_keys": ["session_id", "hook_event_name", "..."] }
```

- 記：事件名稱、`error`／`error_type` 的值（限長 80 字）、payload 其他欄位的**鍵名**（只收符合 `[A-Za-z0-9_]{1,40}` 的字串，最多 40 個）。
- 遮蔽：值先把磁碟路徑（X:\...、X:/...、/Users/...、/home/...）與 email 換成 `[已遮蔽]`，再截 80 字。
- 鍵名過濾：`payload_keys` 不是陣列整份丟棄；元素必須是合格字串，巢狀物件、陣列、數字、超過 40 字或含空白／符號的都丟棄；`error`／`error_type` 不重複列。
- 不記：cwd、session id、對話內容、提示詞、transcript 路徑，以及任何其他欄位的值。
- `hook.js` 也只送 `error`、`error_type`（各限 80 字）與鍵名清單，**只在 StopFailure 事件才送**，其他事件即使帶 error 欄位也不外送，其他欄位的值不會離開 hook。
- 注意：`error`／`error_type` 的值若真實格式是一段長文字，只會被截斷後記錄；拿到樣本後請先檢視再決定是否調整白名單。

## 安裝程式

`scripts/install-hooks.js` 與 UI agent 的 settings 共用 `server/settings.js` 的 `HOOK_EVENTS`，已加入 `StopFailure`，沿用原本的結構與備份機制（寫入前備份成 `*.agent-office-backup-時間`）。`--settings <路徑>` 本來就存在，可指向設定檔副本；預設目標（`~/.claude/settings.json`）不變。**本張沒有執行真正的安裝**，由 #13 執行。

## 測試

```
npm run test:stopfailure
```

自己啟動伺服器於專屬埠 4591，資料／runtime 目錄與 HOME 都指向暫存資料夾（新增環境變數 `AGENT_OFFICE_DATA_DIR`、`AGENT_OFFICE_RUNTIME_DIR`，沒設定時行為不變），結束後刪除暫存資料夾。涵蓋：兩種欄位、四種分類、未知／讀不到→other、Stop 與 subagent 事件不清除、UserPromptSubmit／PreToolUse 清除、樣本不含內容與路徑、上限 5 筆、hook.js 實際轉送，以及安裝程式在 settings 副本上安裝／移除且其他 hooks 不受影響。

## 驗收後建議

安裝 hook（#13）後，等第一次真實 StopFailure，打開 `data/stopfailure-samples.json` 核對欄位名稱與錯誤值，再修正 `ERROR_RULES`。
