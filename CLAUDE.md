# agent-office

在網頁上用 3D 園區建立、指揮 Claude Code agent 的本機工具。設計與所有決策在 `docs/design.md`，開發照里程碑 M1→M4（GitHub issues）。

- 請一律用繁體中文溝通。使用者是程式初學者（有 Python 經驗），偏好一步一步解釋。
- 伺服器只能聽 `127.0.0.1`，不得對外開放。
- **硬性限制**：開發與測試時絕不能動到本機上正在運行的正式服務／資料庫與相關防火牆規則（具體名稱寫在被 git 忽略的 `CLAUDE.local.md`，沒有該檔就先問使用者）；從 UI 啟動的 agent 必須套用全域 deny 規則（`config/global-deny.json`，範本見 `config/global-deny.example.json`，說明見 `docs/design.md`）。
- 修改 `~/.claude/settings.json`（hooks）前先備份，並提供對應的移除方式。
- 每完成一個里程碑或重要步驟，把操作寫進 `docs/NN-*.md`，並在 README 的表格加一列。
