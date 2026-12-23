# 02 M1「能動」：伺服器、終端機、hooks、禁止清單、簡易 3D

日期：2026-12-09

M1 的目標（見 `design.md`）：取代在 VS Code 開好幾個視窗。這份文件記錄做了什麼、怎麼用、怎麼驗證、怎麼復原。

## 怎麼用

| 動作 | 做法 |
|---|---|
| 啟動 | 雙擊 `start-office.bat`（第一次會自動 `npm install` 與建置前端），瀏覽器會開 http://127.0.0.1:4317/ |
| 停止 | 雙擊 `stop-office.bat`（會結束伺服器和它啟動的**所有 agent**） |
| 登錄專案 | 左上「＋ 專案」→ 輸入資料夾完整路徑 |
| 建立 agent | 左上「＋ Agent」→ 選專案、選角色（`~/.claude/agents/` 與專案 `.claude/agents/` 合併，同名專案優先；也可選「一般」＝不指定角色）|
| 操作 agent | 右側分頁就是真正的 Claude Code 終端機，slash 指令、plan mode 都能用；也可以點場景裡的小人切換 |
| 刪除 agent | 分頁上的 × （結束 session，Claude Code 的對話紀錄保留）|
| 收合／調寬面板 | 面板左緣拖曳；右上 ⇥ 收合 |

> 新資料夾第一次用 Claude Code，右側終端機會問「是否信任這個資料夾」，要自己在終端機裡回答一次（這是 Claude Code 本身的安全機制）。回答前狀態會一直顯示「啟動中」。

關閉瀏覽器分頁不會影響 agent；重新開啟頁面會接回原本的畫面（伺服器保留每個 agent 最近約 30 萬字元的輸出重播）。

## 做了什麼

```
server/   Node 伺服器（只聽 127.0.0.1:4317）
  index.js     HTTP（提供前端、接收 hook）＋ WebSocket（終端機與狀態）
  agents.js    用 node-pty 開 `claude [--agent 角色] --settings …`，管理狀態
  projects.js  專案清單（data/projects.json，第一次自動登錄 agent-office 自己）
  roles.js     掃描 .claude/agents/*.md
  settings.js  產生 runtime/agent-settings.json（禁止清單＋hooks）
scripts/hook.js          Claude Code hook：回報狀態給伺服器
config/global-deny.json  全域禁止清單（locked 條目＝硬性限制）
web/       前端（Vite 打包；Three.js 3D 場景＋xterm.js 終端機）
start-office.bat / stop-office.bat / scripts/stop-server.ps1
```

## 重要設計決定

1. **禁止清單與 hooks 都用 `claude --settings <檔案>` 傳入，只對 UI 啟動的 agent 生效，完全不碰 `~/.claude/settings.json`。**
   所以 M1 不需要備份／還原你的全域設定。全域 hooks（讓 VS Code 等「外部」session 也顯示）是 M2 的事，到時才會寫入 `~/.claude/settings.json`，並依專案規定先備份、附移除方式。
2. **禁止清單從第一天生效**（`config/global-deny.json`）：正式資料庫的容器、儲存區與 port、防火牆（netsh／NetFirewallRule），以及 docker 的 `rm / stop / kill / restart / volume / system / container / compose down`。Bash 與 PowerShell 兩種工具各一份規則。
   - docker 破壞性指令是「整類禁止」，不只針對那個容器名稱，避免 `docker rm -f $(docker ps -aq)` 這類不點名的指令誤傷正式資料庫。代價是 agent 也不能自己 `docker compose down` 開發用容器，要的話請手動或到 M3 設定面板調整（locked 條目仍需手動改檔）。
3. **狀態判定沿用 Let's Claude Office**：只有 `permission_prompt`、`elicitation_dialog` 兩種通知才算「等你回覆」；`PostToolUse` 回到工作中；`Stop` 回到閒置。hook 只送事件名、工具名、通知類型，**不送 prompt 內容**。
4. **安全**：伺服器只聽 127.0.0.1；WebSocket 與 HTTP 都檢查 `Host`／`Origin`（擋掉其他網站、DNS rebinding 去連本機伺服器）；`/hook` 需要每次啟動隨機產生的 token；agent 的環境變數會移除外層 `CLAUDECODE*`。
5. **3D**：每個專案一棟建築圍著中央廣場，agent 是建築前的小人（衣服顏色依角色）；狀態環顏色＝狀態，工作中會跳動，等你回覆時頭上有 ❗、屋頂黃燈閃爍、清單置頂。造型與動畫留到 M4。

## 驗證結果

| 項目 | 方法 | 結果 |
|---|---|---|
| 伺服器、WebSocket、建立／刪除 agent、重連重播、互動輸入 `/help` | `npm run smoke`（`scripts/smoke-test.js`，需先啟動伺服器）| 14 項全通過 |
| 安全：陌生 Origin、錯誤 Host、無 token、不合法網址 `/%`、`../` 跳出目錄 | 同上 | 全通過（修正過兩個問題，見下）|
| hooks 狀態 | 送一句短提問觀察狀態 | 工作中 → 閒置 ✅ |
| **禁止清單真的會擋** | 用 `--settings runtime/agent-settings.json` 讓 Claude 執行無害的 `echo <被禁止的字串>` 與對照組 `echo hello` | 對照組執行、含被禁止字串的 `echo` 被拒絕 ✅（刻意只用 `echo`，未碰資料庫）|
| 前端、對話框、網頁終端機打字 | Edge＋puppeteer-core 自動操作 | 登錄錯誤路徑顯示錯誤、登錄專案、角色下拉、建立 agent、在網頁終端機輸入 `/help` 皆正常 ✅ |
| `start-office.bat`／`stop-office.bat` | 實際執行 | 啟動、重複啟動不會開第二個、停止後 agent 一併結束、無殘留視窗 ✅ |

**驗證中修掉的問題：**
- 網址含不合法的 `%` 會讓 `decodeURIComponent` 丟例外，**伺服器當掉、所有 agent 被結束** → 改成回 400，並加上 `uncaughtException` 保險。
- 擋 `../` 的 `startsWith(dist)` 會誤放行名稱同開頭的相鄰資料夾 → 改成比對 `dist + 路徑分隔符`。
- xterm 在隱藏容器初始化會量不到字元大小 → 第一次顯示時才 `open()`。
- bat 檔裡的中文會被 cmd 解析壞（UTF-8、Big5 皆然）→ bat 一律純英文，中文說明放在文件。

## 還沒驗證／已知限制

- **「等你回覆」（waiting）狀態**：邏輯已寫（沿用參考實作），但沒有實際觸發權限詢問來測，M2 做「等待時置頂提醒」時一併實測。
- 伺服器重啟後 agent 會中斷，畫面不會自動列出已停止的舊 agent；`--resume` 接回是 M2。
- 只有 `coder`、`tester` 兩個全域角色；`pm`、`data-query` 還沒建立（要建在 `~/.claude/agents/`，屬於全域設定，需要你決定內容後再做）。
- 目前沒有自動化的單元測試，驗證靠上面的冒煙測試與手動操作。

## 怎麼復原

M1 沒有修改任何全域設定。要移除只需刪除本專案資料夾裡新增的檔案；`runtime/`、`data/`、`dist/`、`node_modules/` 都是可重建的（已列入 `.gitignore`）。
