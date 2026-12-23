# agent-office

在網頁上用 3D 方塊像素風園區建立、指揮 [Claude Code](https://docs.claude.com/en/docs/claude-code) agent 的本機工具。

- 每個專案是一棟房子，每個 agent 是房子裡的一個人：工作時坐在桌前打字，需要你決定時舉手並在房子外牆顯示「❗等你決定」。
- 右側是真正的 Claude Code 終端機，可以直接打字，所有功能（slash 指令、plan mode…）都能用。
- subagent 會以小人（士兵）出現在主 agent 旁邊；agent 之間互動、跨專案呼叫，畫面上會走動並連線。
- 全部只在你的電腦上跑，伺服器只聽 `127.0.0.1`，不會對外開放。

![園區全景：三個專案、中央廣場、有人等你決定的房子外牆會顯示提示](docs/images/01-overview.png)

<table>
<tr>
<td><img src="docs/images/02-house-exterior.png" alt="房子外觀：有 agent 等你決定時，外牆顯示「1 個等你決定」" /></td>
<td><img src="docs/images/03-interior.png" alt="房子室內：每個 agent 一張桌子，工作中坐在桌前" /></td>
</tr>
</table>

> 截圖是用假資料產生的示範（專案與人物名稱都是虛構）。想自己重拍可執行 `node scripts/demo-screenshots.js`。

靈感來自 [Let's Claude Office](https://www.letswrite.tw/lets-claude-office/)。

## 需要什麼

- **Windows**
- [Node.js](https://nodejs.org/)（建議 LTS 最新版）
- **Claude Code，且已登入**（安裝與登入步驟見[教學](docs/32-quickstart.md#步驟零安裝並登入-claude-code)）
- Chrome 或 Edge

## 三步開始

```
git clone https://github.com/linjimzen/agent-office.git
cd agent-office
start-office.bat
```

第一次啟動會自動安裝套件並建置畫面，之後瀏覽器會開啟 http://127.0.0.1:4317/ 。停止請執行 `stop-office.bat`。

接下來怎麼建立第一個 agent，請看 **[快速上手教學](docs/32-quickstart.md)**。

## 想請 AI agent 幫你安裝？

把下面整段貼給你的 Claude Code：

```text
請幫我安裝並啟動 agent-office（https://github.com/linjimzen/agent-office）。
規則：
1. 先確認 node -v 與 claude --version 都能執行；缺哪個就告訴我怎麼裝，不要自己亂裝。
2. 把專案 clone 到我指定的資料夾（先問我），然後在專案資料夾執行 npm install 與 npm run build。
3. 用背景方式執行 node server/index.js，確認 http://127.0.0.1:4317/ 能回應，再告訴我網址。
4. 不要執行 install-hooks（它會修改我全域的 ~/.claude/settings.json），除非我明確要求。
5. 不要把伺服器綁到 127.0.0.1 以外的位址，也不要開防火牆或 port forwarding。
6. 完成後讀 docs/32-quickstart.md，用三句話告訴我下一步怎麼建立第一個 agent。
```

## 文件

- [快速上手教學](docs/32-quickstart.md)：安裝登入、權限、subagent、常見問題
- [文件索引](docs/README.md)：設計決策與開發紀錄（較技術）
- [`examples/agents/`](examples/agents)：可直接複製使用的角色範例（pm、coder、tester）

## 授權

[MIT](LICENSE)
