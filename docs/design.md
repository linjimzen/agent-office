# agent-office 設計文件

以 [Let's Claude Office](https://www.letswrite.tw/lets-claude-office/)（[GitHub](https://github.com/letswritetw/letswrite-claude-office)）為靈感，做一個 **能操作** 的 3D 辦公室：在網頁上建立、指揮 Claude Code agent，並即時看到每個 agent（含 subagent）的狀態。

Let's Claude Office 只用 hooks「看」狀態；本專案要「控制」agent，所以架構是重新設計，只沿用它的畫面概念與 hooks 狀態判定方式。

討論日期：2026-12-09（在 gitlab-cicd-poc 的 Claude Code 對話中以 grilling 方式逐題決定）。

## 目標

1. 前端 UI 可以建立 agent
2. 前端 UI 可以直接對 agent 下指令，能用 Claude Code 的**所有**功能
3. subagent 也會出現在畫面上
4. 以專案分類，每個專案有多個功能不同的 agent

## 決策紀錄

| # | 問題 | 決定 | 理由 |
|---|---|---|---|
| Q1 | 誰用、在哪開 | **只有自己，伺服器只聽 `127.0.0.1`** | 網頁能下指令＝能在主機上執行任何指令；主機上可能有正在運行的正式服務，不開多餘入口。手機看進度用 Claude Code 的 Remote Control |
| Q2 | 網頁怎麼指揮 Claude Code | **網頁內嵌真正的終端機（node-pty + xterm.js）＋ hooks 回報狀態** | 唯一能 100% 使用所有功能（slash 指令、plan mode、`/plugin` 等）的方法；計費沿用登入帳號。代價：對話是純文字，3D 人物只知道狀態與工具名稱 |
| — | 3D 場景 | **Three.js，用 npm 安裝並打包** | 不從 CDN 載入，內網或離線都能開 |
| Q3 | 「專案」與「角色」 | **專案＝資料夾路徑；角色＝`.claude/agents/*.md`；agent＝在專案資料夾用 `claude --agent <角色>` 啟動的 session** | 不發明新格式。共用角色放 `~/.claude/agents/`（pm、coder、tester、data-query…），專案可在自己的 `.claude/agents/` 放同名檔覆寫 |
| Q4 | agent 之間的關係 | **A＋B：每個角色可獨立建立、由使用者直接指揮；PM 也可在自己 session 內用 subagent 派工** | 滿足目標 3。「PM 指揮其他常駐 agent（SendMessage）」留到第二版，屆時一併處理 git worktree 避免多 agent 改同一份檔案 |
| Q5 | UI 外開的 session | **顯示，標示「外部」（半透明／灰），只能看不能操作** | 平常主要在 VS Code 用 Claude Code，看不到就失去一半價值 |
| — | 生命週期（預設） | 關瀏覽器分頁 → agent 繼續跑，重開頁面接回；伺服器重啟 → session 中斷，畫面顯示「已停止」，按一下用 `claude --resume <id>` 接回；刪除 agent → 結束 session、保留對話紀錄 | |
| Q6 | 權限 | **依角色設定（角色檔的 `tools`、`permissionMode`）＋全域禁止清單；保留設定介面可調整** | 設定介面直接寫回真正的檔案（角色 `.md`、settings 檔），不另存一份。硬性限制條目顯示 🔒，UI 上不能刪除，只能手動改檔 |
| Q7 | 程式放哪、怎麼啟動 | **獨立 repo `D:\project_code\agent-office` ＋ `/office` skill ＋ `start-office.bat`／`stop-office.bat`** | hooks 由安裝腳本寫入 `~/.claude/settings.json`，並提供移除方式。穩定後可再包成 plugin |
| Q8 | 多專案的 3D 呈現 | **園區：每個專案一棟建築，圍著中央廣場** | 點建築鏡頭飛進去看角色座位；有人等待時建築頂亮黃燈；外部 session 依資料夾歸到對應建築，對不上的放廣場「訪客區」 |
| Q9 | 終端機與場景的排列 | **左右分割：左 3D、右終端機面板（分頁切換 agent、可拖寬、可收合）** | 打字時仍看得到其他 agent 狀態 |
| Q10 | 開發順序 | **M1 → M4 垂直切片，每階段都能用** | 見下方里程碑 |

## 硬性限制（從 M1 起生效）

原作者的主機上跑著正式資料庫，所以設計時訂了硬性限制。所有從 UI 啟動的 agent 都套用全域 deny 規則（本機真實規則在 `config/global-deny.json`，通用範本是 `config/global-deny.example.json`），至少包含：

- 不得對正式資料庫的容器、儲存區做任何 docker 操作（範本以 `your-prod-db-container`、`your-prod-db-volume` 代替，請改成你自己的）
- 不得連線或操作正式資料庫的 port
- 不得修改 Windows 防火牆規則

這些條目在設定介面上顯示 🔒。

## 架構草圖

```
瀏覽器 (127.0.0.1)
 ├─ Three.js 園區場景  ←──┐
 └─ xterm.js 終端機面板 ←─┤ WebSocket
                         │
Node 伺服器 (127.0.0.1) ──┤
 ├─ node-pty：啟動/持有 `claude --agent <角色>` 的終端機
 ├─ 專案清單 projects.json
 └─ 接收 hooks 事件 → 狀態表 → 推給瀏覽器
                         ▲
Claude Code hooks（所有 session，含 VS Code 裡的外部 session）
 SessionStart / UserPromptSubmit / PreToolUse / PostToolUse /
 Notification / Stop / SessionEnd / SubagentStart / SubagentStop
```

狀態判定沿用 Let's Claude Office 的做法：Notification 只有在真的需要使用者處理（核准工具、回答問題）時才算「等你回覆」；PostToolUse 後回到「工作中」。不記錄 prompt 內容。

## 技術選擇（預設）

- 伺服器：Node.js（主機上為 v24）、`node-pty`、WebSocket
- 前端：Vite、Three.js、xterm.js
- 專案清單：repo 內 JSON 檔
- 已知風險：`node-pty` 在 Windows 的安裝與 ConPTY 行為，M1 第一步先單獨驗證

## 里程碑

| 階段 | 內容 | 完成後能做什麼 |
|---|---|---|
| **M1 能動** | 伺服器、bat 啟動、登錄專案、選角色建立 agent、右側終端機、hooks 狀態、全域禁止清單、簡易 3D（方塊建築＋簡單人物） | 取代在 VS Code 開好幾個視窗 |
| **M2 看得清楚** | subagent 小人、外部 session（訪客區）、等待時頭頂驚嘆號＋清單置頂、`--resume` 接回 | 一眼看出誰卡住 |
| **M3 設定** | 權限設定面板、🔒 硬性限制、角色編輯 | 不用手動改設定檔 |
| **M4 美化** | 建築造型、動畫、鏡頭飛行 | 好看 |

## 第二版以後（暫不做）

- PM 透過 SendMessage 指揮常駐的 coder／tester，搭配 git worktree
- 從其他電腦或手機開（需登入、HTTPS、防火牆）
- 包成 Claude Code plugin 分享給同事
