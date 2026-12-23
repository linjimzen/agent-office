# 01 驗證 node-pty 在 Windows 能用（M1 第一步）

日期：2026-12-09

## 為什麼先做這個

設計的核心（Q2）是由伺服器用 `node-pty` 在背後開真正的 `claude` 終端機，網頁再用 xterm.js 顯示。`node-pty` 如果在這台 Windows 主機上不能用，整個架構都要改，所以最先單獨驗證。

## 做了什麼

```
npm init -y
npm install node-pty        # 版本 1.1.0
node scripts/verify-pty.js  # 或 npm run verify:pty
```

`scripts/verify-pty.js` 依序測三件事：

| 測試 | 內容 | 結果 |
|---|---|---|
| 1 | 用 pty 執行 `claude --version` | 通過：收到 `2.1.340 (Claude Code)`，結束碼 0 |
| 2 | 開互動 PowerShell，送出 `echo hello-from-pty` 再 `exit` | 通過：輸出正確，正常結束 |
| 3 | 用 pty 開互動版 `claude`，只看開機畫面（不送任何提問），4 秒後結束 | 通過：介面、模型名稱、輸入框都正常顯示 |

**結論：`node-pty` 在這台主機可用，M1 的架構不用改。**

## 發現的重點（之後寫伺服器要遵守）

1. **不需要 C++ 編譯工具。** `node-pty` 1.1.0 內附 `win32-x64` 預編譯檔，`npm install` 幾秒就完成。
2. **`pty.spawn()` 在 Windows 要給完整路徑。** 只寫 `'claude'` 會出現 `File not found:`，因為它不會自己搜尋 PATH。要先用 `where.exe claude` 找出 `C:\Users\...\.local\bin\claude.exe` 再傳入（腳本裡的 `resolveExe()`）。
3. **已結束的 pty 不能再呼叫 `kill()`。** 會出現 `AttachConsole failed`。要記錄 `exited` 狀態，結束後取消計時器。
4. **每個 pty 會多一個 `conhost.exe` 子程序。** 腳本結尾若不明確結束，Node 會卡住。伺服器在刪除 agent 時要確實關閉 pty，避免殘留程序。

## 怎麼復原

這一步只新增檔案，沒有改任何全域設定：刪除 `node_modules/`、`package.json`、`package-lock.json`、`scripts/verify-pty.js` 即可。
