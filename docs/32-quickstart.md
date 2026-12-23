# 32 快速上手教學（給第一次使用的人）

從零開始：安裝並登入 Claude Code → 啟動 agent-office → 建立第一個 agent → 了解權限 → 使用 subagent。

## 這是什麼

在網頁上用 3D 方塊像素風園區建立、指揮 Claude Code agent：每個專案一棟房子，每個 agent 是房子裡的一個人，右側是可以直接操作的 Claude Code 終端機。你在別處（VS Code、終端機）另外開的 Claude Code，安裝 hooks 後也會出現在畫面上（只能看狀態）。

## 先決條件

| 項目 | 說明 |
|---|---|
| 作業系統 | **Windows**（`node-pty` 使用 Windows 預編譯檔，啟動腳本是 `.bat`） |
| Node.js | 到 https://nodejs.org/ 安裝 LTS 最新版；終端機執行 `node -v` 能看到版本 |
| Git | 用來下載專案；`git --version` 確認 |
| 瀏覽器 | Chrome 或 Edge（需支援 WebGL） |
| Claude Code | 見下一步 |

不需要 C++ 編譯工具。

## 步驟零：安裝並登入 Claude Code

agent-office 本身不含 Claude，它是幫你「開 Claude Code 並顯示在 3D 園區」。所以要先確定 Claude Code 在你的電腦上能正常使用。

1. **安裝**（擇一，以官方文件為準：https://docs.claude.com/en/docs/claude-code ）：
   - 已有 Node.js 的話：`npm install -g @anthropic-ai/claude-code`
   - 或使用官方文件提供的 Windows 安裝指令。
2. **確認安裝成功**：開一個新的終端機（PowerShell），執行 `claude --version`，應該顯示版本號。
3. **登入**：在任一資料夾執行 `claude`。第一次執行會引導你登入，通常是開瀏覽器授權；你需要一個有 Claude Code 使用權的帳號（訂閱方案或 API 帳號，依你的單位而定）。
4. **試一次**：登入後隨便問一句（例如「你好」），能收到回覆就成功了。輸入 `/exit` 離開。
5. 首次在某個資料夾使用時，Claude Code 會問「是否信任這個資料夾」，選信任才能繼續。

> agent-office 之後開的每個 agent，就是在背景幫你執行 `claude`，沿用同一個登入，不需要另外登入。**如果這裡登入失敗，agent-office 開出來的終端機也會失敗。**

## 步驟一：下載與安裝

```
git clone https://github.com/linjimzen/agent-office.git
cd agent-office
npm install
npm run build
```

- `npm install` 會下載套件（含 `node-pty`），數十秒。
- `npm run build` 會把前端編譯到 `dist/`。
- 第一次啟動時，伺服器會把 `config/global-deny.example.json` 複製成 `config/global-deny.json`（你本機的禁止清單，被 git 忽略、不會被上傳）。

## 步驟二：啟動

雙擊 `start-office.bat`（或在終端機執行 `start-office.bat`）。它會：

1. 檢查 Node 是否存在；第一次會自動 `npm install` 與建置。
2. 在背景開一個最小化視窗執行伺服器（**關掉那個視窗＝所有從網頁啟動的 agent 都會結束**）。
3. 開啟 http://127.0.0.1:4317/

停止：執行 `stop-office.bat`。

> 伺服器只聽 `127.0.0.1`，別人連不到，這是刻意的設計：能在網頁下指令就等於能在你的電腦上執行指令，所以不能對外開放。請不要用反向代理或 port forwarding 把它開到網路上。

如果 4317 埠被占用，伺服器埠由環境變數 `AGENT_OFFICE_PORT` 決定（見 `server/config.js`）；但 `start-office.bat` 內固定寫了 4317，需要同步修改。

## 步驟三：建立第一個 agent

1. 畫面上用滑鼠拖曳旋轉、滾輪縮放。
2. 點上方的「＋ 專案」，選一個**你自己的測試資料夾**（不要一開始就選重要專案），房子會蓋出來。
3. 點房子進入室內，點桌上的「＋」（或上方的「＋ Agent」）建立 agent。「角色」先選「一般（不指定角色）」。
4. 右側會出現終端機，直接像平常使用 Claude Code 一樣輸入。
5. agent 的狀態會反映在人物上：工作中坐在桌前打字；**需要你決定（例如權限確認）時會舉手、頭上出現 ❗，房子外牆顯示「等你決定」**，這時到右側終端機回應。

## 權限：agent 能做什麼、怎麼控制

Claude Code 預設會在「修改檔案」「執行指令」前先問你。在 agent-office 裡，這些詢問就是「舉手」的來源：

- 看到人物舉手或外牆出現「❗等你決定」→ 到右側終端機選允許或拒絕。
- 選「這次都允許」之類的選項，之後同類操作就不再詢問；不放心就一次一次確認。

agent-office 另外加了兩層保護，可在上方「⚙ 設定」調整：

| 層 | 位置 | 說明 |
|---|---|---|
| **全域禁止清單**（🛡 權限） | `⚙ 設定 → 權限`，檔案是 `config/global-deny.json` | 從網頁啟動的 agent 一律套用，擋掉危險指令（docker 破壞性操作、改防火牆、你指定的資料庫…）。🔒 條目是硬性限制，網頁上刪不掉，只能手動改檔。**新增或修改只對「之後啟動」的 agent 生效。** |
| **角色的權限模式**（🎭 角色） | `⚙ 設定 → 角色` | 每個角色可設 `default`（每次問）、`acceptEdits`（自動接受編輯）、`plan`（只規劃不動手）。刻意**不提供**會跳過所有檢查的 `bypassPermissions`。 |

**第一次請把禁止清單改成適合你：** 範本裡有三組標示「請改成」的規則（`your-prod-db-container`、`your-prod-db-volume`、`5432`），請換成你自己絕對不能被碰到的資料庫容器、儲存區與 port；也可以再加別的規則。規則格式是 `Tool(模式)`，例如 `Bash(rm -rf*)`。

## 使用 subagent（讓 AI 分工）

Claude Code 的 subagent 是「主 agent 派出去做事的小幫手」。agent-office 用兩種方式呈現：

**方式一：直接叫它用 subagent。** 在右側終端機對 agent 說，例如「請用 Explore subagent 幫我找出所有用到 X 的檔案」。主人物旁邊會出現一個**小人（士兵）**，做完就消失。

**方式二：用「角色」做指揮官＋士兵（pm 派 coder、tester）。** 角色就是 `.claude/agents/*.md` 檔：

1. 把範例角色複製到你的使用者資料夾（沒有該資料夾就先建立）：
   ```
   mkdir %USERPROFILE%\.claude\agents
   copy examples\agents\*.md %USERPROFILE%\.claude\agents\
   ```
   也可以放進某個專案自己的 `<專案>\.claude\agents\`，只對該專案有效。
2. 重新整理網頁，打開「⚙ 設定 → 角色」，把 `coder`、`tester` 的「用途」改成「士兵」並儲存（士兵＝由指揮官派工，不會出現在「＋ Agent」選單；`pm` 保持「指揮官」或「兩者皆可」）。之後打開「＋ Agent」，「角色」選單就會有 `pm`。
3. 建立 `pm` agent，用白話描述你要做的事，例如「幫我在這個專案加一個…功能」。pm 會：先問你需求 → 拆成小任務請你確認 → 派 coder 去做 → 派 tester 獨立驗證 → 回報結果。畫面上你會看到 coder、tester 小人先後出現。
4. 想調整角色：`⚙ 設定 → 角色`，可改描述、可用工具、模型、權限模式與指示內容；改動前會自動備份。

範例角色在 `examples/agents/`，是通用的入門版，建議看過內容再依自己的習慣改。

## 步驟四（選用）：讓外部 Claude Code 視窗也出現在園區

不安裝也能用；安裝後，你在別的終端機或 VS Code 開的 Claude Code 會以半透明人物出現（只能看狀態，不能從網頁操作）。

**這會修改你全域的 `~/.claude/settings.json`**，請依序：

```
node scripts/install-hooks.js --dry-run     # 只看會改什麼，不寫檔
node scripts/install-hooks.js               # 實際安裝（會自動備份原設定檔）
node scripts/install-hooks.js --uninstall   # 移除（只移除 agent-office 的條目，不動其他 hooks）
```

- 安裝後要「新開」的 Claude Code 視窗才會生效。
- 安裝前先確認備份檔有產生（與 `settings.json` 同資料夾）。
- 詳細說明：`docs/09-install-hooks-and-roles.md`。

## 更多功能

| 想做的事 | 文件 |
|---|---|
| 看整台電腦的 Claude 對話紀錄、蓋成辦公室 | `docs/05-conversation-browser.md` |
| 休眠的指揮官、喚醒 | `docs/06-dormant-commanders.md` |
| 禁止清單與角色編輯 | `docs/08-m3-settings.md` |
| agent 之間互動、跨房往返 | `docs/27-interactions.md`、`docs/28-sendmessage.md`、`docs/29-cross-house.md` |
| 指令碰到別的專案（如 `/make-video`） | `docs/31-command-interactions.md` |
| 全部文件索引 | `docs/README.md` |

## 安全提醒（請先讀）

1. **只聽本機。** 不要把它開到網路上。
2. **先在測試資料夾試。** 熟悉之前，不要讓 agent 在重要專案上自動執行；權限詢問先一個一個確認。
3. **hook 只回報狀態，不送內容。** 指令互動偵測只回報「碰到哪個專案的 ID」，不送指令文字（`docs/31-command-interactions.md`）。
4. **`CLAUDE.md` 是原作者的偏好。** 內含「請用繁體中文溝通、使用者是程式初學者」等，請改成你自己的規則；你自己的機密限制（主機、資料庫名稱）可寫在被 git 忽略的 `CLAUDE.local.md`。

## 常見問題

| 狀況 | 處理 |
|---|---|
| 雙擊 bat 後閃退 | 打開終端機進到專案資料夾，執行 `node server\index.js` 看錯誤訊息 |
| 建立 agent 後終端機一片空白或馬上結束 | 先在一般終端機確認 `claude` 能執行並已登入（步驟零） |
| `File not found: claude` | 確認 `claude` 在 PATH：終端機執行 `where.exe claude` |
| 網頁一片黑或沒有 3D | 確認瀏覽器有開硬體加速／WebGL；換 Chrome 或 Edge；F5 重新整理 |
| 角色選單沒有 pm／coder／tester | 還沒複製範例角色，見「使用 subagent」方式二 |
| 改了程式畫面沒變 | 前端要 `npm run build`，再 F5；改了 `server/` 要重啟伺服器 |
| 改了禁止清單沒效果 | 只對「之後啟動」的 agent 生效，請新建 agent |
| 想完整移除 | 先 `node scripts/install-hooks.js --uninstall`，再刪掉資料夾 |
| 資料存在哪 | `data/`（專案與暱稱）、`runtime/`（執行期檔案），都被 git 忽略，不會上傳 |

## 開發與測試（想改程式才需要）

- 前端用 Vite 編譯（`npm run build`，或 `npm run dev` 監看）。
- 測試套件：`npm run test:ui`（約 12 分鐘，會用本機 Edge 無頭模式截圖測試，需要先安裝 Edge）、`test:phase1`、`test:interactions`、`test:sendmessage`、`test:command`、`test:voxel` 等。
- **注意：`npm run smoke`、`test:m2`、`test:purge` 會連到「正在運行」的 4317 伺服器並建立／刪除資料，只在你確定沒有重要資料時才跑。**
- 測試被中途中斷後，`data/projects.json` 可能殘留 `uitest-*` 專案，下次測試前請清掉（見 `docs/22-lessons-learned.md`）。
- 設計與決策全文：`docs/design.md`。
