# 03 M2「看得清楚」：subagent 小人、外部 session、等你回覆、接回

日期：2026-12-10

## 做了什麼

| 項目 | 說明 |
|---|---|
| subagent 小人 | `SubagentStart/Stop` 事件追蹤；主人物旁邊出現小人（顏色與標籤依 `agent_type`），做完消失 |
| 外部 session（訪客區） | VS Code 等地方開的 Claude Code 也會出現：依 `cwd` 歸到最深的已登錄專案建築（第二排，半透明）；對不上的站在中央廣場「訪客區」。**只能看狀態，不能操作**（點它只會顯示資料夾與狀態）|
| 等你回覆 | 頭上 ❗＋黃色光環跳動、建築屋頂黃燈閃爍、左下清單置頂＋黃底、網頁標題顯示 `(n)`、頂部列計數 |
| 接回 | agent 清單存到 `data/agents.json`；伺服器重啟或 session 結束後顯示「已停止」，按「接回原本的對話」會用 `claude --resume <session id>`（連角色 `--agent` 一起帶回）|

## 從真實資料學到的（影響設計）

用真實的 subagent 對話抓 hook 資料（不憑猜測）：

1. `SubagentStart/Stop` 帶 `agent_id`、`agent_type`，所以 subagent 用 id 追蹤（重複事件不會重複計數）。
2. **subagent 自己用工具時，也會觸發 `PreToolUse/PostToolUse`，而且帶 `agent_id`。** 這類事件只更新 subagent 自己，不能當成主 agent 的狀態，否則主 agent 會被誤判為工作中。
3. 背景 subagent 還在跑時，主 agent 可能先送出 `Stop`（主 agent 閒置、subagent 仍在忙，這是正常的）。
4. 每個事件都有 `session_id`、`cwd`，外部 session 就靠這兩個欄位辨識與歸屬。
5. 外部 session 沒有 `AGENT_OFFICE_ID` 環境變數，hook 改讀伺服器啟動時寫的 `runtime/server.json`（port＋本次 token）；伺服器沒開時 hook 立刻結束，不影響 Claude Code。

## 全域 hooks（讓外部 session 出現）

外部 session 要靠寫入 `~/.claude/settings.json` 的全域 hooks 才看得到。**M2 做好了腳本，但安裝需要你決定，預設不會自動安裝。**

```
node scripts/install-hooks.js --dry-run     # 只看會改什麼
node scripts/install-hooks.js               # 安裝（先備份成 settings.json.agent-office-backup-時間）
node scripts/install-hooks.js --uninstall   # 移除（只移除 agent-office 的條目，其他 hooks 不動）
```

- 只新增 9 個事件的 hook，辨認依據是 `scripts/hook.js` 的路徑；可重複執行、不會重複加。
- 安裝後**新開**的 Claude Code 視窗才會生效，已開著的不會出現。
- 若同時有全域 hooks 與 UI agent 專用 hooks，UI agent 會送兩份相同事件；伺服器的狀態更新是冪等的（已測試重複事件不會重複計數）。
- 備份檔不會自動清除；移除後要刪也可以手動刪。
- 每個 session 每個事件會多執行一次 `node scripts/hook.js`（伺服器沒開時約數十毫秒就結束）。

## 驗證結果

| 項目 | 方法 | 結果 |
|---|---|---|
| 外部 session 歸屬（含子資料夾、訪客區）、狀態變化、等你回覆（`permission_prompt`、`elicitation_dialog`、`idle_prompt` 不算）、核准後回到工作中 | `npm run test:m2`（用真實 token 模擬 hook）| 通過 |
| subagent 追蹤：重複事件、subagent 自己用工具不影響主狀態、結束後消失 | 同上 | 通過 |
| 真實 UI agent：回報 session id、提問後工作中→閒置、`/exit` 後已停止、接回、刪除 | 同上（用真實 `claude`）| 通過 |
| 伺服器重啟後 agent 仍在、已停止、接回成功且角色帶回 | 手動：建立→提問→停止伺服器→啟動→接回 | 通過 |
| 外部 session 完整路徑（無環境變數、靠 `server.json`） | 真實 `claude -p` | 閒置→工作中→閒置→消失 ✅ |
| 畫面：訪客區半透明小人、❗、subagent 小人、清單置頂 | Edge＋puppeteer 截圖 | 符合設計 ✅ |
| `install-hooks.js`：dry-run、安裝、重複安裝、解除安裝 | 在 `settings.json` **複本**上測 | 除 hooks 外其他設定不變；解除後與原檔完全相同 ✅ |

**驗證中修掉的 bug：** 新出現的外部 session 若第一個事件是 `SessionStart`（狀態本來就是閒置），伺服器不會通知前端，畫面永遠看不到它。

## 還沒驗證／已知限制

- **真正的權限詢問**還沒實際觸發過（用模擬的 `Notification` 事件驗證邏輯與畫面）。事件格式與 Let's Claude Office 的判定一致，但真實內容未抓過。
- 外部 session 若直接關掉視窗而沒送 `SessionEnd`：閒置超過 30 分鐘、或任何狀態超過 4 小時沒有事件，會自動從畫面移除（計時邏輯沒有實際等待測試）。
- 外部 session 在伺服器重啟後會消失，直到它下一次有事件才又出現。
- 全域 hooks 尚未安裝（等你決定）。
- 3D 版面：訪客多或 subagent 多時小人會擠在一起，留到 M4 美化。

## 怎麼復原

- 全域 hooks：`node scripts/install-hooks.js --uninstall`，或把備份檔 `~/.claude/settings.json.agent-office-backup-*` 複製回 `settings.json`。
- `data/agents.json` 刪掉即可（只是 agent 清單，不含對話；對話紀錄由 Claude Code 保存）。
