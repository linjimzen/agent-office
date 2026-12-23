# 32 快速上手教學（給第一次使用的人）

這份文件教你從零把 agent-office 跑起來、建立第一個 agent，並說明安全設計與常見問題。

## 這是什麼

在網頁上用 3D 方塊像素風園區建立、指揮 Claude Code agent：每個專案一棟房子，每個 agent 是房子裡的一個人，右側是可以直接操作的 Claude Code 終端機。外部（你自己另外開的）Claude Code 視窗，安裝 hooks 後也會出現在畫面上。

## 先決條件

| 項目 | 說明 |
|---|---|
| 作業系統 | **Windows**（`node-pty` 使用 Windows 預編譯檔，啟動腳本是 `.bat`） |
| Node.js | 開發時使用 v24；請裝新版 LTS 以上，`node -v` 確認 |
| Claude Code | 已安裝且已登入：在終端機執行 `claude --version` 能看到版本，並能正常對話 |
| Git | 用來下載專案 |
| 瀏覽器 | Chrome 或 Edge（需支援 WebGL） |

不需要 C++ 編譯工具。

## 步驟一：下載與安裝

```
git clone https://github.com/linjimzen/agent-office.git
cd agent-office
npm install
npm run build
```

- `npm install` 會下載套件（含 `node-pty`），數十秒。
- `npm run build` 會把前端編譯到 `dist/`。
- 第一次啟動時，伺服器會把 `config/global-deny.example.json` 複製成 `config/global-deny.json`（本機真實的禁止清單，被 git 忽略、不會被上傳）。

## 步驟二：啟動

雙擊 `start-office.bat`。它會：

1. 檢查 Node 是否存在；第一次會自動 `npm install` 與建置。
2. 在背景開一個最小化視窗執行伺服器（**關掉那個視窗＝所有從 UI 啟動的 agent 都會結束**）。
3. 開啟 http://127.0.0.1:4317/

停止：雙擊 `stop-office.bat`。

> 伺服器只聽 `127.0.0.1`，同一個網段的別人連不到，這是刻意的設計：能在網頁下指令就等於能在你的電腦上執行指令，所以不能對外開放。

如果 4317 埠被占用，伺服器埠由環境變數 `AGENT_OFFICE_PORT` 決定（見 `server/config.js`）；但 `start-office.bat` 內固定寫了 4317，需要同步修改。

## 步驟三：建立第一個 agent

1. 畫面上用滑鼠拖曳旋轉、滾輪縮放。
2. 點上方的「＋ 專案」，選一個**你自己的測試資料夾**（不要一開始就選重要專案），房子會蓋出來。
3. 點房子進入室內，點桌上的「＋」（或上方的「＋ Agent」）建立 agent，選角色（PM、coder、tester…）。
4. 右側會出現終端機，直接像平常使用 Claude Code 一樣輸入。
5. agent 的狀態會反映在人物上：工作中會坐在桌前打字；需要你決定（例如權限確認）會舉手並在房子外牆顯示「❗等你決定」。

更多功能：

| 想做的事 | 文件 |
|---|---|
| 看整台電腦的 Claude 對話紀錄、蓋成辦公室 | `docs/05-conversation-browser.md` |
| 休眠的指揮官、喚醒 | `docs/06-dormant-commanders.md` |
| 禁止清單與角色編輯 | `docs/08-m3-settings.md` |
| agent 之間互動、跨房往返 | `docs/27-interactions.md`、`docs/28-sendmessage.md`、`docs/29-cross-house.md` |
| 指令碰到別的專案（如 `/make-video`） | `docs/31-command-interactions.md` |

## 步驟四（選用）：讓外部 Claude Code 視窗也出現在園區

不安裝也能用；安裝後，你在別的終端機開的 Claude Code 會以半透明人物出現（只能看狀態，不能從網頁操作）。

**這會修改你全域的 `~/.claude/settings.json`**，請依序：

```
node scripts/install-hooks.js --dry-run     # 只看會改什麼，不寫檔
node scripts/install-hooks.js               # 實際安裝（會自動備份原設定檔）
node scripts/install-hooks.js --uninstall   # 移除（只移除 agent-office 的條目，不動其他 hooks）
```

- 安裝後要「新開」的 Claude Code 視窗才會生效。
- 安裝前先確認備份檔有產生（與 `settings.json` 同資料夾）。
- 詳細說明：`docs/09-install-hooks-and-roles.md`。

## 安全設計（請先讀）

1. **只聽本機。** 不要用反向代理、port forwarding 把它開到網路上。
2. **全域禁止清單。** 從 UI 啟動的 agent 會套用 `config/global-deny.json` 的規則（例如禁止 docker 破壞性指令、修改防火牆）。範本裡有三組標示「請改成」的規則（`your-prod-db-container`、`your-prod-db-volume`、`5432`），**請換成你自己不能碰的資料庫容器、儲存區與 port**，也可以再加別的（可在畫面上方的「⚙ 設定」面板編輯，見 `docs/08-m3-settings.md`）。
3. **hook 只回報狀態，不送內容。** 指令互動偵測只回報「碰到哪個專案的 ID」，不送指令文字（`docs/31-command-interactions.md`）。
4. **先在測試資料夾試。** 開始熟悉前，不要讓 agent 在重要專案上自動執行。
5. **`CLAUDE.md` 是原作者的偏好。** 內含「請用繁體中文溝通、使用者是程式初學者」等，請改成你自己的規則；你自己的機密限制（主機、資料庫名稱）可寫在被 git 忽略的 `CLAUDE.local.md`。

## 常見問題

| 狀況 | 處理 |
|---|---|
| 雙擊 bat 後閃退 | 打開終端機進到專案資料夾，執行 `node server\index.js` 看錯誤訊息 |
| 網頁一片黑或沒有 3D | 確認瀏覽器有開硬體加速／WebGL；換 Chrome 或 Edge；F5 重新整理 |
| 改了程式畫面沒變 | 前端要 `npm run build`，再 F5；改了 `server/` 要重啟伺服器 |
| `File not found: claude` | 確認 `claude` 在 PATH：終端機執行 `where.exe claude` |
| 想完整移除 | 先 `node scripts/install-hooks.js --uninstall`，再刪掉資料夾 |
| 資料存在哪 | `data/`（專案與暱稱）、`runtime/`（執行期檔案），都被 git 忽略，不會上傳 |

## 開發與測試（想改程式才需要）

- 前端用 Vite 編譯（`npm run build`，或 `npm run dev` 監看）。
- 測試套件：`npm run test:ui`（約 12 分鐘，會用本機 Edge 無頭模式截圖測試，需要先安裝 Edge）、`test:phase1`、`test:interactions`、`test:sendmessage`、`test:command`、`test:voxel` 等。
- **注意：`npm run smoke`、`test:m2`、`test:purge` 會連到「正在運行」的 4317 伺服器並建立／刪除資料，只在你確定沒有重要資料時才跑。**
- 測試被中途中斷後，`data/projects.json` 可能殘留 `uitest-*` 專案，下次測試前請清掉（見 `docs/22-lessons-learned.md`）。
- 設計與決策全文：`docs/design.md`。
