// Claude Code hook：把狀態事件回報給 agent-office 伺服器。
// 只送事件名稱、工具名稱、通知類型、session id 與資料夾，不送 prompt 或對話內容。
// 例外（#16）：PreToolUse 且工具是 SendMessage 時，額外送「收件人識別字串」（清理後限 60 字）、收件人來自哪個欄位名稱、
// 以及 tool_input 的「鍵名」（只有鍵名，用來核對真實格式）。訊息內容、摘要、檔案路徑、指令文字一律不送。見 docs/28-sendmessage.md。
// 例外（#18）：PreToolUse 的 Bash 與帶檔案路徑的工具，在「本機」比對指令／路徑是否落在已登錄專案的資料夾（scripts/hook-paths.js，
// 清單讀 data/projects.json，讀不到就不比對），只額外送被碰到的「專案 id」（最多 5 個）。指令文字與路徑文字一律不送。見 docs/31-command-interactions.md。
// 永遠靜默、永遠 exit 0，伺服器沒開時立刻結束，不影響 Claude Code。
const fs = require('fs');
const path = require('path');
const http = require('http');
let touchedProjects = () => [];
try { ({ touchedProjects } = require('./hook-paths')); } catch {} // 比對模組載入失敗也不能讓 hook 失敗（fail-open）

let port = process.env.AGENT_OFFICE_PORT;
let token = process.env.AGENT_OFFICE_TOKEN;
if (!port || !token) {
  // 外部 session（例如 VS Code 裡開的）沒有環境變數：改讀伺服器啟動時寫的 runtime/server.json
  try {
    ({ port, token } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'runtime', 'server.json'), 'utf8')));
  } catch {
    process.exit(0); // 伺服器沒在執行
  }
}

// ---- SendMessage 收件人（防禦式讀取：真實欄位名稱尚未驗證，所以試多個候選名稱）----
const RECIPIENT_FIELDS = ['to', 'recipient', 'name', 'target', 'agent', 'agent_id', 'agentId', 'to_agent', 'teammate'];
const MAX_RECIPIENT = 60;
const cleanStr = (v) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_RECIPIENT).trim() : '');
function pickRecipient(ti) { // → { recipient, field, keys }；任何異常都回空結果，絕不丟例外
  const out = { recipient: undefined, field: undefined, keys: undefined };
  try {
    if (!ti || typeof ti !== 'object' || Array.isArray(ti)) return out;
    out.keys = Object.keys(ti).filter((k) => /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, 20); // 只收看起來像鍵名的字串
    for (const f of RECIPIENT_FIELDS) {
      let v = ti[f];
      if (Array.isArray(v)) v = v[0]; // 字串陣列只取第一個
      const c = cleanStr(v);
      if (c) { out.recipient = c; out.field = f; break; }
    }
  } catch {}
  return out;
}

let input = '';
process.stdin.on('data', (c) => (input += c));
process.stdin.on('end', () => {
  let e = {};
  try {
    e = JSON.parse(input);
  } catch {}
  const isFail = e.hook_event_name === 'StopFailure';
  const sm = e.hook_event_name === 'PreToolUse' && e.tool_name === 'SendMessage' ? pickRecipient(e.tool_input) : {};
  let touched = [];
  try { touched = touchedProjects(e, process.env.AGENT_OFFICE_DATA_DIR ? path.resolve(process.env.AGENT_OFFICE_DATA_DIR) : path.join(__dirname, '..', 'data')); } catch {}
  if (!Array.isArray(touched)) touched = []; // 不是陣列就不放進 body
  const body = JSON.stringify({
    id: process.env.AGENT_OFFICE_ID, // 有值＝由 UI 啟動的 agent
    session_id: e.session_id,
    cwd: e.cwd,
    event: e.hook_event_name,
    tool: e.tool_name,
    notification_type: e.notification_type,
    agent_id: e.agent_id, // 有值＝這是 subagent 自己的事件
    agent_type: e.agent_type,
    // StopFailure：錯誤類型（兩種欄位名都送，伺服器判讀）與 payload 的「鍵名」（供核對真實格式；不送其他欄位的值）
    // 只在 StopFailure 才送（其他事件即使帶 error 欄位也不外送）
    error: isFail && typeof e.error === 'string' ? e.error.slice(0, 80) : undefined,
    error_type: isFail && typeof e.error_type === 'string' ? e.error_type.slice(0, 80) : undefined,
    payload_keys: isFail ? Object.keys(e).slice(0, 40) : undefined,
    // SendMessage（#16）：只有收件人字串、它來自的欄位名稱、tool_input 的鍵名；其他事件這三個都是 undefined（JSON 不輸出）
    recipient: sm.recipient,
    recipient_field: sm.field,
    recipient_keys: sm.keys,
    // 指令路徑比對（#18）：只有專案 id；沒有碰到任何專案時是 undefined（JSON 不輸出，與舊版 body 相同）
    touched_projects: touched.length ? touched : undefined,
  });
  const req = http.request(
    { host: '127.0.0.1', port, path: '/hook', method: 'POST', timeout: 1500, headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } },
    (res) => {
      res.resume();
      res.on('end', () => process.exit(0));
    },
  );
  req.on('error', () => process.exit(0));
  req.on('timeout', () => process.exit(0));
  req.end(body);
});
