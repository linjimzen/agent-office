# 31 指令路徑比對與時間推測（#18，來源③：如 /make-video）

階段三第四張，建在 #15 互動模型（docs/27）、#16 SendMessage（docs/28）、#17 跨房連線（docs/29）之上。

情境：在 agent-office 專案裡的 agent 執行 `/make-video`，它會 `cd` 到 claude-motion 資料夾、開一個背景 `claude`。這種「agent 用 Bash 或檔案工具去碰另一個已登錄專案」的行為，沒有 SendMessage 那種明確的收件人，所以：

1. **路徑比對（確定、`certain`）**：hook 在**本機**比對 Bash 指令／檔案路徑是否落在另一個已登錄專案的資料夾，只回報被碰到的**專案 id**。
2. **時間推測（推測、`inferred`）**：比對不到路徑時，若發起者剛跑過 Bash、另一間房子剛好出現新 session，就推測兩者有關。

畫面：確定＝**實線**連線；推測＝**虛線**連線＋「推測」字牌，「互動中」清單的那一列也有「推測」標籤。

## 進度
- [x] hook 本機路徑比對（`scripts/hook-paths.js`，由 `scripts/hook.js` 呼叫）
- [x] 伺服器：`Interactions.startCommand`、`onCommandHook`（`server/index.js`）、結束條件、逾時
- [x] 前端：虛線字牌「推測」、清單「推測」標籤（`web/scene.js`、`web/main.js`、`web/style.css`）
- [x] 測試：`npm run test:command`（`scripts/command-test.js`，埠 4741）
- [x] 驗證：見文末

## 1. hook：只送專案 id，絕不送指令文字

`scripts/hook.js` 對 `PreToolUse`（其他事件一律不比對）：

| 工具 | 看哪個欄位 |
|---|---|
| `Bash` | `tool_input.command`（`description` 等其他欄位不看） |
| `Read`、`Edit`、`Write`、`MultiEdit` | `tool_input.file_path` |
| `NotebookEdit` | `tool_input.notebook_path` |
| `Glob` | `path`、`pattern` |
| `Grep` | `path` |

其他工具（WebFetch、Task…）完全不看。

### 專案清單從哪來
`data/projects.json`（與伺服器同一份；環境變數 `AGENT_OFFICE_DATA_DIR` 可改資料夾，與伺服器相同的規則）。每次 hook 被呼叫時讀一次（檔案很小，且只在 Bash／檔案工具時才讀）。

### fail-open（不能因為這個功能讓 Claude Code 變慢或失敗）
- 讀不到清單、清單不是 JSON、不是陣列、項目格式錯誤、是空陣列 → 當作沒有專案，照舊送出事件（body 與改動前**逐字相同**）。
- 比對模組 `hook-paths.js` 載入失敗 → hook 照舊運作（`hook.js` 用 try/catch 載入）。
- 比對過程任何例外 → 回空陣列。
- 只掃指令的前 2 萬字；專案 id 超過 80 字的項目不比對；實測 500 個專案＋2 萬字指令在 1 秒內結束。
- 伺服器沒開（立即結束）、不回應（約 1.5 秒放棄）的行為沿用舊版，結束碼永遠 0。

### 送出什麼
命中時 body 只多一個欄位：`touched_projects: ["<專案 id>", …]`（**最多 5 個**、依在指令中出現的順序、不重複）。沒命中時**不多任何欄位**。樣例（實際 hook 輸出，指令是 `cd D:\proj\foo && echo SECRET-CMD-TEXT && claude -p "SECRET-PROMPT"`）：

```json
{"id":"ui-agent-1","session_id":"s-h","cwd":"D:\\proj\\foo","event":"PreToolUse","tool":"Bash","touched_projects":["id-foo"]}
```

`cwd` 是舊版就會送的欄位（不是新增的）。測試對 hook 實際送出的 body 斷言：不含指令文字、檔案路徑、檔案內容、提示詞（含 JSON 跳脫形式），欄位集合固定。伺服器端也只讀 `touched_projects`，再用專案清單驗證每個 id（不是清單裡的 id 一律丟掉）。

### 路徑比對規則（`hook-paths.js`）
- **大小寫**：全部轉小寫比對（Windows）。
- **斜線**：反斜線、正斜線、連續斜線（含 JSON 跳脫過的 `\\`）都視為一個 `/`。
- **Git Bash／WSL／Cygwin**：`/d/proj/foo`、`/mnt/d/proj/foo`、`/cygdrive/d/proj/foo` 轉成 `d:/proj/foo`。
- **結尾分隔符**：登錄路徑或指令裡的結尾 `/`、`\` 都沒關係。
- **前綴相似**：登錄路徑後面必須接「分隔符、空白、引號、指令符號（`; & | < > ( ) , : * ? { } [ ] =`）或指令結尾」；前面不能是名稱字元。所以 `foo` 不會誤判 `foo-bar`、`foobar`、`foo.bak`、`foo2`、`fo`、`xd:/proj/foo`。
- **巢狀專案**（外層專案裡還登錄了內層專案）：同一個位置取路徑最長的那個專案。
- **只是「提到」路徑不算**（降級為不命中）：Bash 指令裡 `echo`／`printf` 的引數（到 `;`、`&`、`|`、`>` 或換行為止），以及 `-m`／`--message`／`--body`／`--title`／`--notes` 後面引號內的文字，會先被剔除再比對。例：`echo D:\proj\foo`、`git commit -m "fix D:\proj\foo"` 不命中；`echo hi > D:\proj\foo\x`（重新導向寫進專案）、`cd D:\proj\foo && git commit -m "…"`（cd 的那個）仍命中。其他引號內的文字（例如 `claude -p "…路徑…"` 的提示詞）不剔除。
- **絕對路徑的 `..`、`.` 先正規化**：`D:/proj/foo/../other` 不命中 foo；`D:/proj/other/../foo/a` 命中 foo。路徑中含空白時只處理到第一個空白（已知限制）。
- **登錄在磁碟機根目錄的專案**（`D:\`、`D:`、`/`）：hook 不比對該專案（否則整顆磁碟都算碰到）。
- **相對路徑**：`cd`、`pushd`、`--cwd`、`--add-dir`、`--directory` 後面若是相對路徑（含 `../x`），依事件的 `cwd` 解析後比對；檔案工具的相對 `file_path` 也依 `cwd` 解析。`~`、`$VAR`、`%VAR%` 不解析。
- **含空白、中文的路徑**：可以（指令裡要有引號或空白後接得上才算命中）。

## 2. 伺服器

### 互動紀錄
用 #15／#16 的同一個模型與廣播（`server/interactions.js`）。**類型用 `'command'`**（沒有用保留的 `'cross'`：#17 的跨房前端判斷只看 `crossHouse`／`projectId`／`targetProjectId`，與 type 無關，所以新增 `command` 比重用 `cross` 更清楚）。

| 欄位 | 值 |
|---|---|
| `type` | `command` |
| `source` | `hook-bash-path`（路徑比對）／`hook-bash-time`（時間推測） |
| `confidence` | `certain`／`inferred` |
| `target` | `{ kind:'project', label:<專案名稱> }`——**對象是房子，不是某位 agent** |
| `crossHouse` | 永遠 `true`（自碰不建立） |
| `projectId`／`targetProjectId` | 發起者所在房子（訪客區為 `null`）／被碰到的專案 |
| 其餘 | 與 #15／#16 相同（`id`、`initiatorId`、`startedAt`、`endedAt`、`sourceRef`），欄位集合固定，測試斷言 |

因為對象是房子，**沒有 agent 可以面對面，所以沒有走位動畫**（#17 的 `syncVisits` 只對 `target.kind==='agent'` 演動畫）；但連線、外牆「互動進行中」、清單的「→ 他房：房名」都照 #17 的規則出現。

### 建立
- **確定**：`PreToolUse` 帶 `touched_projects` → 對清單裡存在、且不是發起者自己所在專案的每個 id，`startCommand(initiator, project, 'certain')`。同一發起者對同一專案已有進行中的 → 只延長（重設逾時、取消待結束）。**自己碰自己的專案不算**。
- **推測**：伺服器記住每位發起者「最近一次 `PreToolUse(Bash)` 的時間」（只存時間，不存指令；過了窗就丟）。當出現**新 session** 的 `SessionStart`，且新 session 在某間房子裡，對每位「Bash 在窗內、且不在同一間房子」的其他發起者建立 `inferred` 互動，對象＝新 session 所在房子。
  - 窗：`AGENT_OFFICE_CMD_INFER_MS`，預設 **10 秒**（Bash 開始到新 session 出現）。
  - 「新 session」：UI 啟動的 agent 的 `SessionStart`，或**第一次看到**的外部 session 的 `SessionStart`。已存在的 session 再送 `SessionStart`（resume／clear）、subagent（帶 `agent_id`）都不算。
  - 新 session 在訪客區（沒有房子）→ 不成立（沒有可畫的對象）。
  - **N 對 1 不推測**：窗內有 **≥2 位**候選發起者（Bash 在窗內、且不在新 session 的房子）時，一律不畫推測（證據不足，無法判斷是誰開的）；恰好 1 位才畫。某位的 Bash 已過窗就不算候選。
  - 發起者在新 session 出現前已經 `Stop`／`StopFailure`／`UserPromptSubmit`／`SessionStart`（記錄被清掉）→ 不成立。
- **升級**：推測的同一對（發起者＋專案）後來被路徑比對碰到 → **同一筆**升為 `certain`（`source` 改 `hook-bash-path`）；確定的不會被推測降級。

### 結束條件（沿用 #16／#17 的機制）
- 發起者自己的 `Stop`／`StopFailure`／`UserPromptSubmit`／`SessionStart`（不含 subagent 的）→ 標記要結束，**至少維持最短時間**（`AGENT_OFFICE_CMD_MIN_MS`，預設跟 `AGENT_OFFICE_MSG_MIN_MS`＝4 秒）才真的結束。
- **逾時**：最後一次碰到之後 `AGENT_OFFICE_CMD_TIMEOUT_MS`（預設 60 秒）沒有結束事件就自動結束；再碰一次會重設。
- **目標被刪除**（專案被移除）→ 立即結束；之後再回報已不存在的專案 id 一律忽略。
- 發起者所在房子改變 → `projectId` 跟著更新；發起者搬進目標房子（不再是「別間」）→ 結束。
- 發起者從 agent 清單消失（刪除、`SessionEnd`、逾時）→ 它的紀錄（進行中與剛結束）一併消失。
- 伺服器重啟 → 紀錄消失（只存記憶體）。

### 環境變數（測試用）
`AGENT_OFFICE_CMD_MIN_MS`、`AGENT_OFFICE_CMD_TIMEOUT_MS`、`AGENT_OFFICE_CMD_INFER_MS`。

## 3. 前端
- **確定**：#17 的連線（實線＋流動光點）、兩端外牆「🔗 互動進行中」、清單「→ 他房：房名」。
- **推測**：連線是**虛線**（#17 已依 `confidence` 切換）；**新增**：虛線上掛一塊「推測」字牌（掛在發起者房子的小徑中段，只屬於這條連線；實線沒有）；清單那一列多一個虛線框的「推測」標籤；滑鼠停在列上的說明文字寫「推測：時間上剛好」。
- 一對房子同時有確定與推測 → 畫實線（沿用 #17 規則）；推測被升級 → 虛線變實線、字牌消失。
- 快照：`__scene.snapshot().connections[].label`＝`{ text:'推測', visible, rect }`（實線為 `null`）；`__ia.snapshot().items[].inferText`＝`'推測'`｜`null`。
- 點清單項目：鏡頭飛到發起者的房子（對象是房子、沒有人可跟，跟隨也停在發起者的房子）。

## 4. 隱私設計（重點）
1. **指令文字、路徑文字只在 hook 這個程序裡存在**：比對完只留專案 id，body 不含任何指令或路徑（唯一帶路徑的欄位是舊版就有的 `cwd`）。
2. 伺服器**完全不讀**事件裡的指令、`tool_input`、提示詞欄位；只收 `touched_projects`，且逐一用專案清單驗證。
3. 互動紀錄只有 id、類型、來源、信心度、時間、專案名稱（本來就在 state 裡）。推測用的「最近 Bash 時間」只存時間。
4. 測試：假事件夾帶秘密字串；所有 WebSocket 廣播、伺服器日誌、資料目錄都搜不到。

## 5. 已知限制
- **新 session 的誤判**：`/clear` 後外部 session 的 session id 通常會換新（被當成新外部 session）；UI agent 的 compact／resume 會再送 `SessionStart`（hook 帶 `ev.id`，一律視為新 session）。所以**外部 session 的 `/clear` 與 UI agent 的 compact／resume 可能被誤判為新 session**——推測本來就可能錯。為此**不新增 hook 欄位**（hook 的輸出維持最小）；已存在的外部 session 再送 `SessionStart` 則不算新。
- **指令互動刻意沒有走位動畫**：對象是房子、不是某位 agent，沒有人可以面對面；只有連線、外牆徽章、清單。
- **外牆「互動進行中」徽章可能被左上角 HUD 的「互動中」清單面板蓋住**（#17 既有的版面問題，非本票）。
- **路徑比對未處理的寫法**：`cd a && cd b` 的 cd 鏈（第二個相對路徑依原 cwd 解析）、PowerShell 的 `Set-Location`／`sl` 相對路徑、`file://` URL、萬用字元（`D:\proj\fo*`）、`$VAR`／`~`／`$(pwd)`。
- **只看得到字面上的路徑**：變數（`cd $PROJ`）、`~`、環境變數、指令替換（`$(pwd)/..`）、由腳本內部才決定的資料夾、`make-video` 這類腳本「內部」才 `cd` 的情況（指令本身不含路徑）都比對不到——這種只能靠時間推測。
- **指令裡出現路徑＝算碰到**：`echo D:\proj\other`、`git -C ... log`、把別專案路徑當字串傳給別的程式，都會算（hook 只能字串比對，不知道指令真的會做什麼）。純讀取（`ls`、`cat`、Read）與真的開 claude 在畫面上沒有區別。
- 相對路徑只處理 `cd`／`pushd`／`--cwd`／`--add-dir`／`--directory` 後面的參數；`cd a && cd b` 的第二個相對路徑依「原本的 cwd」解析而不是依 `a` 解析（可能漏判）。
- 推測是「時間上剛好」：發起者的 Bash 之後 10 秒內，另一間房子出現新 session，就會被推測；不相關的巧合會出現虛線（約 10～60 秒後消失）。Bash 開始後 10 秒才出現的 session 抓不到。
- 對象是房子而不是 agent：**沒有走位動畫**；推測也沒有指到「哪一位」新 session。
- 後續若 Bash 跑得很久（超過逾時 60 秒）而沒有再碰到路徑，互動會先結束。
- 「新外部 session」＝伺服器第一次看到這個 session id 的 `SessionStart`。伺服器重啟後，已在跑的 session 若第一個被看到的事件剛好是 `SessionStart`（例如 resume），會被當成新 session（只影響推測，且仍需發起者剛跑過 Bash）。
- 大小寫不敏感的比對在 Linux／macOS 的區分大小寫檔案系統上可能多判（本機目前只在 Windows 使用）。
- hook 的 `touched_projects` 欄位名稱是自己定的，不依賴 Claude Code 的格式；但 `tool_input.command`／`file_path`／`notebook_path`／`path`／`pattern` 這些欄位名稱是依照已知的工具輸入格式寫的，**尚未用真實 payload 驗證**（若實際欄位名稱不同，比對會靜默不命中，不會報錯）。

## 6. 測試缺口
- 沒有真的開 claude／沒有對 `/make-video` 做真實的端到端（只用假的 payload 與真的 `hook.js`）；真實 Claude Code 送來的 `tool_input` 欄位名稱尚未核對。
- 沒有測 hook 安裝後由 Claude Code 實際呼叫的情境（不修改 `~/.claude/settings.json`）；`install-hooks.js` 沒改，已安裝的 hook 路徑不變，所以**重啟 agent-office 伺服器後新功能才生效**（hook 每次都是新程序，會直接用到新的 `hook.js`；但伺服器要重啟才會處理 `touched_projects`）。
- 時間推測的窗內／窗外以測試用的 1.5 秒窗驗證；預設 10 秒窗沒有另外跑。
- 沒有測極大量事件的效能。
- 畫面：虛線字牌位置只在預設鏡頭、1500×850 下截圖確認；縮得很遠時字牌是否與別的牌子重疊沒有測。

## 測試
`npm run test:command`（`COMMAND_TEST_PORT` 可換埠，預設 4741；`COMMAND_TEST_ONLY=hook|server|ui` 只跑某一部分；`COMMAND_TEST_SHOT_DIR` 指定截圖資料夾）。三部分：

1. 真正的 `hook.js`（臨時 http 接收器收 body）：路徑比對命中／不命中／前綴相似／大小寫／斜線／Git Bash／巢狀／相對路徑／各種檔案工具、事件種類、5 個上限、隱私、與舊版逐字相同、fail-open。
2. 伺服器（自己的埠與暫存資料／runtime／HOME）：確定、推測（窗內／窗外／同房／已 Stop／非 Bash／已存在 session／訪客區／subagent／N 對 1）、升級、結束條件、逾時與延長、目標被刪、自碰不算、無效輸入、端到端（真的 hook.js → 伺服器）、隱私。
3. 畫面（Edge＋puppeteer）：實線／虛線、「推測」字牌、清單標籤、外牆徽章、升級、結束。

## 驗證
- `npm run test:command`：159 項全部通過（hook 100、伺服器 45、畫面 14）。
- 回歸（各用自己的埠、暫存資料）：`test:ui` 396 項（`UI_TEST_PORT=4851`）、`test:phase1` 27 項、`test:sendmessage` 95 項、`test:interactions` 51 項、`test:stopfailure` 71 項、`test:sysinfo` 17 項、`test:scanner` 16 項、`test:m3` 34 項、`test:voxel` 20 項，全部通過。
