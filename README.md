# agent-office

用 3D 園區（Three.js）建立、指揮 Claude Code agent 的本機工具：每個專案一棟建築，每個角色（PM、coder、tester…）一個人物，右側是可直接操作的 Claude Code 終端機，subagent 也會出現在畫面上。

靈感來自 [Let's Claude Office](https://www.letswrite.tw/lets-claude-office/)。

- **第一次使用請先看：[`docs/32-quickstart.md`](docs/32-quickstart.md)**
- 設計與決策：[`docs/design.md`](docs/design.md)

## 使用方式（M1）

- 啟動：雙擊 `start-office.bat`，會開啟 http://127.0.0.1:4317/（只聽本機）
- 停止：雙擊 `stop-office.bat`（會一併結束所有從 UI 啟動的 agent）
- 詳細說明見 [docs/02-m1-server-and-ui.md](docs/02-m1-server-and-ui.md)
- 後端冒煙測試：先啟動伺服器，再執行 `npm run smoke`

## 進度

| 文件 | 內容 |
|---|---|
| [docs/design.md](docs/design.md) | 設計討論（Q1～Q10）與里程碑 |
| [docs/01-verify-node-pty.md](docs/01-verify-node-pty.md) | M1 第一步：驗證 node-pty 在 Windows 可用（結論與注意事項） |
| [docs/02-m1-server-and-ui.md](docs/02-m1-server-and-ui.md) | M1 完成：伺服器、終端機、hooks 狀態、全域禁止清單、簡易 3D、bat 啟動（含驗證結果與已知限制） |
| [docs/03-m2-visibility.md](docs/03-m2-visibility.md) | M2：subagent 小人、外部 session（訪客區）、等你回覆提醒、`--resume` 接回、全域 hooks 安裝／移除腳本 |
| [docs/04-delete-agent-and-transcripts.md](docs/04-delete-agent-and-transcripts.md) | 刪除 agent：只移除，或連 Claude 對話紀錄一起徹底刪除（兩段式確認、安全設計與驗證）|
| [docs/05-conversation-browser.md](docs/05-conversation-browser.md) | 對話紀錄面板：整台電腦／指定資料夾的所有對話、蓋成辦公室、批次刪除；指揮官與士兵的概念 |
| 06 | [休眠指揮官、詳細狀態卡、房子開關](docs/06-dormant-commanders.md) | 房子裡顯示休眠指揮官，點擊看狀態並喚醒 |
| 07 | [暱稱與永久改名](docs/07-rename.md) | 暱稱只在本機；永久改名寫進 Claude 對話（同 /rename） |
| 08 | [M3 設定面板](docs/08-m3-settings.md) | 禁止清單（🔒 硬性限制）與角色編輯，直接讀寫真實檔案 |
| 09 | [安裝全域 hooks、pm／data-query 角色](docs/09-install-hooks-and-roles.md) | 外部 session 顯示；移除方式 `--uninstall` |
| 10 | [M4 美化](docs/10-m4-visuals.md) | 斜屋頂與亮燈窗戶、樹與小徑、手臂與登場動畫、鏡頭飛行 |
| 11 | [可愛風格改造](docs/11-cute-style.md) | 卡通上色＋描邊、粉彩、陰影、Q 版人物、雲 |
| 12 | [畫面測試](docs/12-ui-tests.md) | `window.__scene.snapshot()` 唯讀快照＋ `npm run test:ui`（puppeteer-core + 本機 Edge） |
| 13 | [房子室內與進出](docs/13-interior.md) | 房子放大 12×9、室內格局（6 桌＋休息區）、點房子飛入、Esc／🏠返回、快照 `camera.mode` |
| 14 | [agent 進室內與走位](docs/14-agent-placement.md) | 活著的 agent 住進房子：工作→桌邊、閒置→休息區、等回覆→舉手面向鏡頭、超過 6 個候位、走路過渡、快照 `zone`／`deskIndex`／`target` |
| 15 | [室內空桌「＋」建立 agent](docs/15-empty-seat-create.md) | 空桌顯示可點的「＋」→ 建立視窗預選專案與桌號、新 agent 坐被點的桌（`preferredDesk`）；有主人的桌有名牌與小物件；快照 `emptySeat`／`hasPlate`／`plus` |
| 16 | [依工具的工作動畫](docs/16-tool-animations.md) | 坐在桌前依目前工具播放翻文件／打字／看螢幕／舉手／放大鏡地球儀動畫，快照 `anim` |
| 17 | [休眠指揮官睡在室內](docs/17-sleepers-in-room.md) | 休眠指揮官躺在午睡沙發／睡袋上（被子、睡帽、Zzz），最多 4 位加「＋N」，點擊仍可喚醒；快照 `sleepers[]`、`houses[].sleepers／moreCount` |
| 18 | [士兵進出室內](docs/18-soldiers-in-room.md) | SubagentStart→士兵從門口走到指揮官桌旁、SubagentStop→走出門口消失；人數與類型名牌、站位錯開、快照 `soldiers[]` |
| 19 | [系統監控造景](docs/19-system-monitor.md) | 伺服器每 2 秒取本機 CPU／記憶體（只傳數字、`npm run test:sysinfo`）；園區中心水塔：水位＝記憶體、風車轉速＝CPU、看板顯示數字；快照 `monitor`、`setSysinfo` |
| 20 | [階段一總覽與驗收](docs/20-phase1-summary.md) | 階段一成果、座位／狀態／動畫／睡眠／士兵規則對照、已知限制、回歸測試結果、人工驗收清單、重啟伺服器方式；全景只顯示重要資訊（名牌不穿透屋頂） |
| 21 | [室內獨立場景](docs/21-interior-scenes.md) | 點房子＝切換地圖（淡出→獨立室內場景→淡入）、主地圖房子永遠實心、轉場可跳過、人物場景介面（階段三用）、快照 scene／transition |
| 22 | [開發問題與教訓](docs/22-lessons-learned.md) | 多 agent 平行開發踩過的事故與測試、效能、流程問題；通用版在 ~/.claude/lessons/ |
| 23 | [外牆「等你決定」標示](docs/23-exterior-waiting.md) | 全景時房名牌上方顯示「❗ N 個等你決定」、點標示進房、分頁標題 (N)、快照 houses[].exterior |
| 24 | [StopFailure 錯誤偵測管線](docs/24-stopfailure-pipeline.md) | 後端接收 StopFailure、分四類、下次新動作清除、樣本白名單與遮蔽；安裝程式只在設定檔副本驗證（真正安裝見 #13） |
| 25 | [外牆錯誤標示與處理提示](docs/25-exterior-errors.md) | 外牆依類型顯示額度用完／需要 /login／帳務問題／其他錯誤、與「等你決定」同時排版不重疊、狀態卡「怎麼處理」（UI agent 與外部 session 各自的指引） |
| 26 | [階段二總覽與驗收清單](docs/26-phase2-summary.md) | 外牆警示規則一覽、回歸指令、手動驗收清單、已知限制、#13 安裝 StopFailure 的步驟與還原方式 |
| 27 | [互動模型與「互動中」清單](docs/27-interactions.md) | 伺服器互動紀錄（來源①士兵，預留 message／cross）、畫面上方「互動中」清單、點項目進房、單筆跟隨與自動跟隨總開關（預設關）、不記對話內容 |
| 28 | [SendMessage 互動與同房往返動畫](docs/28-sendmessage.md) | hook 只多回報收件人（不送訊息內容）、收件人對應與「找不到」處理、互動開始／結束時機、同房走過去對話→回原位→回報一趟、跟隨整合 |
| 29 | [跨房往返動畫與連線](docs/29-cross-house.md) | 跨專案互動：走出房子→小徑→進對方房子面對面、小徑連線（實線／虛線）、外牆「互動進行中」、桌上「外出中」、跨房逾時 60 秒、世界段側位錯開 |
| 30 | [方塊像素風場景](docs/30-voxel-style.md) | 全場景改為方塊像素風：程式生成圖集、合併幾何、無光照；效能約 4 倍；已知取捨：高 DPI 畫面偏糊（像素比固定 1）、遠景房子側面偏暗 |
| 31 | [指令路徑比對與時間推測](docs/31-command-interactions.md) | hook 只回報被碰到的專案 ID（不送指令文字）；路徑命中畫實線、時間推測畫虛線加「推測」；單一候選才推測；已知限制見文件 |
| 32 | [快速上手教學](docs/32-quickstart.md) | 給第一次使用的人：先決條件、下載啟動、建立第一個 agent、選用的 hooks 安裝與移除、安全設計、常見問題 |
