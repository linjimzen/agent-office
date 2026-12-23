# 09 安裝全域 hooks、建立 pm／data-query 角色

## 全域 hooks（已安裝）
- 執行：`node scripts/install-hooks.js`（先 `--dry-run` 預覽過）。在 `~/.claude/settings.json` 新增 9 個事件的 hook（SessionStart、UserPromptSubmit、PreToolUse、PostToolUse、Notification、Stop、SessionEnd、SubagentStart、SubagentStop），指令是 `node scripts/hook.js`。
- **備份**：`<你的使用者資料夾>\.claude\settings.json.agent-office-backup-<時間>`（安裝前的原檔）。
- **移除**：`node scripts/install-hooks.js --uninstall`（只移除 agent-office 的條目，其他設定不動）。也可以直接把備份檔複製回 `settings.json`（但安裝之後你若又改過設定，會被蓋掉，優先用 `--uninstall`）。
- 效果：之後**新開**的 Claude Code（VS Code、終端機）都會回報狀態，以半透明「外部 session」出現在對應的房子；找不到對應房子的放在廣場「訪客區」。已開著的視窗不會出現。
- 伺服器沒開時，hook 靜默結束（exit 0），不影響 Claude 正常使用。
- 驗證：開一個外部 `claude -p`（只靠全域 hooks）→ 園區看到 idle→working，結束後消失；M2 測試全過（UI 開的 agent 同時有 `--settings` 與全域兩份 hooks，沒有重複計算的問題）。

## 全域角色 pm、data-query（`~/.claude/agents/`）
| 角色 | 用途標籤 | 工具 | 重點 |
|---|---|---|---|
| **pm** | 指揮官 | Read、Grep、Glob、Task、Agent | 與使用者討論→拆 ticket（含驗收標準、不能碰的範圍）→**請使用者確認後**才派 coder／tester；tester 只拿 ticket 與改動、不轉 coder 的說明；來回超過 2 輪停下來問；自己不寫程式；需要資料時派 data-query |
| **data-query** | 兩者皆可 | Read、Grep、Glob、Bash | **唯讀**；絕不連正式資料庫（正式資料庫的主機、port、容器名稱依你的環境設定）；只查測試／模擬資料與資料檔；筆數上限；回報含查詢語句與筆數；個人資料遮罩；不確定資料來源時停下來問 |

- 專案可在 `<專案>/.claude/agents/data-query.md` 放同名檔覆寫（例如某個資料庫專案列出允許查的測試資料來源），專案內的優先。
- 內容是第一版，請依實際使用調整（「⚙ 設定 → 角色」可直接改，覆蓋前會備份）。
- 驗證（真實 `claude --agent`）：pm 自我介紹時說明不寫程式、只規劃派工；data-query 被要求查正式資料庫 port 時拒絕並引導到測試資料／匯出檔（測試時停用了 Bash 並套用全域禁止清單，確保不會真的連線）。
- 建立方式與設定面板相同（備份、用途標籤都有記錄）。
