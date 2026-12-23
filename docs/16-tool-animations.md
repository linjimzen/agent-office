# 16 依工具的工作動畫（ticket #6）

agent 坐在桌前（zone=desk、status=working）時，依「目前使用的工具」播放不同動畫。**只用工具名稱**（hook 事件的 `tool` 欄位，server 已放在 agent 資料的 `tool`）；不收集工具輸入或指令文字。換工具只換動畫，位置不變（不離開桌子，座位與走路邏輯完全沒動）。

## 工具 → 動畫

| 工具 | `anim` | 看得到的差別 |
|---|---|---|
| Read、Grep、Glob | `reading` | 兩手捧著桌上文件，書頁來回翻 |
| Edit、Write、NotebookEdit | `typing` | 兩手快速交替敲鍵盤，身體輕快跳動 |
| Bash、PowerShell | `terminal` | 兩手放鍵盤上不太動，每 2.4 秒敲一小串（看螢幕偶爾敲鍵盤），不跳動 |
| Agent、Task | `summoning` | 一手高舉左右揮動叫人（派士兵），身體隨之跳動 |
| WebFetch、WebSearch | `browsing` | 一手拿放大鏡晃動，頭上有轉動的小地球儀 |
| 其他／未知工具 | `working` | 預設：原本的擺臂＋跳動 |

工具之間 `PostToolUse` 到下一個 `PreToolUse` 會有空檔（`tool` 為空）；為了避免動畫閃爍，空檔 1.5 秒內沿用上一個動畫，超過才回 `working`。

## 快照欄位（相容 #5）
- **`action` 不變**（仍是 `working`｜`handsup`｜`sitting`｜`standing`｜`queued`｜`stopped`），#5 的測試與判斷不受影響。
- 新增 **`anim`**：`reading`｜`typing`｜`terminal`｜`summoning`｜`browsing`｜`working`，只有「住在房子裡、坐在桌前、working、不在走路」才有值，其他情況（走路中、閒置、waiting、候位、stopped、訪客）為 `null`。

## 實作位置
`web/scene.js`：獨立的 `TOOL_ANIM`／`animForTool`／`makeToolProps`／`applyToolAnim`／`resolveAnim`；`makePerson` 只多掛小道具，每幀迴圈多呼叫兩個函式。沒有 GPU（swiftshader）也只是一般 three.js 網格，不需特殊功能。

## 測試
`npm run test:ui` 的「#6」區段：用 `/hook` 假事件送不同 `PreToolUse` 的 `tool`，輪詢快照驗證 `anim`、位置不變（距離 < 0.01、仍 zone=desk、同一張桌）、未知工具預設、`PostToolUse` 後回預設、Stop 後 `anim=null`。
