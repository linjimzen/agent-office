// M2 後端測試：外部 session、subagent、等你回覆、接回。需先啟動伺服器。用法：node scripts/m2-test.js
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const path = require('path');
const { port, token } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'runtime', 'server.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

function hook(p) {
  return new Promise((resolve) => {
    const body = JSON.stringify(p);
    const req = http.request({ host: '127.0.0.1', port, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.end(body);
  });
}

(async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: `http://127.0.0.1:${port}` } });
  let state = null;
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r)); await sleep(400);
  const proj = state.projects[0];
  const ext = () => state.agents.find((a) => a.id === 'ext:t1');
  const ev = async (e, wait = 250) => { await hook({ session_id: 't1', cwd: proj.path + '\\scripts', ...e }); await sleep(wait); };

  // ---- 外部 session：歸屬、狀態 ----
  await ev({ event: 'SessionStart' });
  check('外部 session 出現，標示為 external', ext()?.kind === 'external');
  check('外部 session 依資料夾歸到專案建築（子資料夾也算）', ext()?.projectId === proj.id);
  await hook({ session_id: 't2', cwd: 'C:\\某個沒登錄的資料夾', event: 'SessionStart' }); await sleep(250);
  check('對不上的外部 session 放訪客區（projectId 為 null）', state.agents.find((a) => a.id === 'ext:t2')?.projectId === null);
  await ev({ event: 'UserPromptSubmit' }); check('UserPromptSubmit → 工作中', ext().status === 'working');
  await ev({ event: 'PreToolUse', tool: 'Bash' }); check('PreToolUse → 顯示工具名稱', ext().tool === 'Bash');
  await ev({ event: 'Notification', notification_type: 'permission_prompt' }); check('permission_prompt → 等你回覆', ext().status === 'waiting');
  await ev({ event: 'Notification', notification_type: 'idle_prompt' }); check('idle_prompt 不影響「等你回覆」', ext().status === 'waiting');
  await ev({ event: 'PostToolUse', tool: 'Bash' }); check('核准後 PostToolUse → 回到工作中', ext().status === 'working');
  await ev({ event: 'Notification', notification_type: 'elicitation_dialog' }); check('elicitation_dialog → 等你回覆', ext().status === 'waiting');
  await ev({ event: 'Stop' }); check('Stop → 閒置', ext().status === 'idle');

  // ---- subagent ----
  await ev({ event: 'SubagentStart', agent_id: 'sa1', agent_type: 'Explore' });
  await ev({ event: 'SubagentStart', agent_id: 'sa1', agent_type: 'Explore' }); // 重複事件（例如全域與個別 hooks 都送）
  check('SubagentStart：出現 subagent，重複事件不會重複計數', ext().subagents.length === 1 && ext().subagents[0].type === 'Explore');
  await ev({ event: 'SubagentStart', agent_id: 'sa2', agent_type: 'general-purpose' });
  check('同時兩個 subagent', ext().subagents.length === 2);
  await ev({ event: 'PreToolUse', tool: 'Grep', agent_id: 'sa1', agent_type: 'Explore' });
  check('subagent 自己用工具：主 agent 狀態不受影響（仍閒置）', ext().status === 'idle' && ext().tool === '');
  check('subagent 自己用工具：記在 subagent 身上', ext().subagents.find((s) => s.id === 'sa1').tool === 'Grep');
  await ev({ event: 'SubagentStop', agent_id: 'sa1', agent_type: 'Explore' });
  await ev({ event: 'SubagentStop', agent_id: 'sa2', agent_type: 'general-purpose' });
  check('SubagentStop：subagent 消失', ext().subagents.length === 0);

  await ev({ event: 'SessionEnd' }); check('SessionEnd：外部 session 從畫面移除', !ext());
  await hook({ session_id: 't2', cwd: 'x', event: 'SessionEnd' }); await sleep(250);

  // ---- 接回（用真實的 claude；只送一句極短的提問）----
  let created = null; ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'created') created = m.id; if (m.t === 'out' && m.id === created) out += m.data; });
  let out = '';
  const me = () => state.agents.find((a) => a.id === created);
  const waitFor = async (fn, ms = 40000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(300); } return false; };
  ws.send(JSON.stringify({ t: 'createAgent', projectId: proj.id, role: '' }));
  check('UI agent 建立後回報 session id', await waitFor(() => me()?.status === 'idle' && me()?.hasSession));
  ws.send(JSON.stringify({ t: 'in', id: created, data: '只回覆「ok」兩個字，不要使用任何工具' })); await sleep(400);
  ws.send(JSON.stringify({ t: 'in', id: created, data: '\r' }));
  check('送出提問後 工作中 → 閒置', (await waitFor(() => me()?.status === 'working', 20000)) && (await waitFor(() => me()?.status === 'idle')));
  ws.send(JSON.stringify({ t: 'in', id: created, data: '/exit' })); await sleep(400); ws.send(JSON.stringify({ t: 'in', id: created, data: '\r' }));
  check('/exit 後變「已停止」且可接回', (await waitFor(() => me()?.status === 'stopped')) && me().resumable && me().hasSession);
  out = ''; ws.send(JSON.stringify({ t: 'resumeAgent', id: created }));
  check('接回後回到閒置', await waitFor(() => me()?.status === 'idle' && !me().resumable));
  check('接回的是原本的對話（畫面出現先前的提問內容）', /ok|只回覆/.test(out), `(${out.length} 字元)`);
  ws.send(JSON.stringify({ t: 'removeAgent', id: created })); await sleep(1500);
  check('刪除後清單與紀錄都消失', !me());
  ws.close();
  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過'); process.exit(failed ? 1 : 0);
})();
