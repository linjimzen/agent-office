// SendMessage 互動（#16）伺服器與 hook 測試。用法：npm run test:sendmessage
// 自己啟動伺服器（專屬埠 4731、暫存資料／runtime／HOME），不碰 4317、不碰真實 ~/.claude、不寫 worktree 的 data／runtime。
// 兩部分：
//   1. 真正的 scripts/hook.js：從 stdin 餵 payload，用臨時 http 接收器收它「實際送出的 body」，驗證只多了收件人相關欄位、訊息內容不外送。
//   2. 伺服器：POST /hook 假的 PreToolUse(SendMessage) 事件 → 互動建立、收件人對應、找不到、結束與逾時、隱私。
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const HOOK = path.join(ROOT, 'scripts', 'hook.js');
const PORT = 4731;
const MIN_MS = 700, TIMEOUT_MS = 2500; // 伺服器以環境變數覆寫（正式預設 4 秒、30 秒）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sm-'));
const dirs = { data: path.join(tmp, 'data'), runtime: path.join(tmp, 'runtime'), home: path.join(tmp, 'home'), projA: path.join(tmp, 'projA'), projB: path.join(tmp, 'projB'), guest: path.join(tmp, 'guest') };
const sub = (base, n) => { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); return d; };
for (const d of [dirs.home, dirs.projA, dirs.projB, dirs.guest]) fs.mkdirSync(d, { recursive: true });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '通過' : '失敗'}  ${n} ${ok ? '' : x}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(30); } }

// ======================= 第一部分：真正的 hook.js =======================
function runHook(stdinText, env) { // 回傳 { code, ms, bodies[] }：臨時接收器收到的 body
  return new Promise((resolve) => {
    const bodies = [];
    const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push({ body: b, token: req.headers['x-office-token'], url: req.url }); res.writeHead(204).end(); }); });
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port, t0 = Date.now();
      const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(port), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_ID: 'ui-agent-1', ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
      c.on('exit', (code) => { const ms = Date.now() - t0; srv.close(); resolve({ code, ms, bodies }); });
      c.stdin.end(stdinText);
    });
  });
}
// 改動前 hook.js 的 body 組法（逐字照舊版）：非 SendMessage 的事件，新版送出的 body 必須與它完全相同
function oldBody(e) {
  const isFail = e.hook_event_name === 'StopFailure';
  return JSON.stringify({
    id: 'ui-agent-1', session_id: e.session_id, cwd: e.cwd, event: e.hook_event_name, tool: e.tool_name, notification_type: e.notification_type, agent_id: e.agent_id, agent_type: e.agent_type,
    error: isFail && typeof e.error === 'string' ? e.error.slice(0, 80) : undefined,
    error_type: isFail && typeof e.error_type === 'string' ? e.error_type.slice(0, 80) : undefined,
    payload_keys: isFail ? Object.keys(e).slice(0, 40) : undefined,
  });
}
async function hookTests() {
  const SECRETS = ['SECRET-MSG-BODY', 'SECRET-SUMMARY', 'SECRET-CONTENT', 'SECRET-PROMPT', 'C:\\Users\\bob\\secret.txt', 'SECRET-CMD'];
  const base = { session_id: 's-hook', cwd: 'D:\\proj\\x', hook_event_name: 'PreToolUse', tool_name: 'SendMessage' };
  const send = async (tool_input, extra = {}) => { const r = await runHook(JSON.stringify({ ...base, tool_input, ...extra }), {}); return { ...r, j: r.bodies[0] ? JSON.parse(r.bodies[0].body) : null }; };
  const BASE_KEYS = ['id', 'session_id', 'cwd', 'event', 'tool'];

  let r = await send({ to: 'coder #1', message: SECRETS[0], summary: SECRETS[1], content: SECRETS[2], file_path: SECRETS[4], command: SECRETS[5] }, { prompt: SECRETS[3] });
  check('hook：SendMessage → 結束碼 0、只送出一個請求到 /hook（帶 token）', r.code === 0 && r.bodies.length === 1 && r.bodies[0].url === '/hook' && r.bodies[0].token === 'tok', JSON.stringify(r.bodies.map((b) => b.url)));
  check('hook：SendMessage 的 body 多了 recipient（清理後的收件人），欄位名稱與來源欄位也回報', r.j && r.j.recipient === 'coder #1' && r.j.recipient_field === 'to' && Array.isArray(r.j.recipient_keys), JSON.stringify(r.j));
  const keys = r.j ? Object.keys(r.j).sort() : [];
  check('hook：SendMessage 的 body 只有基本欄位＋ recipient／recipient_field／recipient_keys，沒有別的欄位', JSON.stringify(keys) === JSON.stringify([...BASE_KEYS, 'recipient', 'recipient_field', 'recipient_keys'].sort()), keys.join());
  check('hook：recipient_keys 只有 tool_input 的「鍵名」', r.j && JSON.stringify([...r.j.recipient_keys].sort()) === JSON.stringify(['command', 'content', 'file_path', 'message', 'summary', 'to']), JSON.stringify(r.j && r.j.recipient_keys));
  check('hook：實際送出的 body 完全不含訊息內容、摘要、提示詞、路徑、指令文字', r.bodies.length === 1 && SECRETS.every((s) => !r.bodies[0].body.includes(s) && !r.bodies[0].body.includes(JSON.stringify(s).slice(1, -1))), r.bodies[0] && r.bodies[0].body);

  // 欄位名稱變體（真實欄位名稱尚未驗證）
  const variants = { recipient: 'r1', name: 'n1', target: 't1', agent: 'a1', agent_id: 'ai1', agentId: 'ai2', to_agent: 'ta1', teammate: 'tm1' };
  for (const [k, v] of Object.entries(variants)) { const x = await send({ [k]: v, message: SECRETS[0] }); check(`hook：欄位名稱變體 ${k} → recipient=${v}`, x.j && x.j.recipient === v && x.j.recipient_field === k, JSON.stringify(x.j)); }
  r = await send({ to: ['first-one', 'second'], message: SECRETS[0] });
  check('hook：收件人是字串陣列 → 只取第一個', r.j && r.j.recipient === 'first-one', JSON.stringify(r.j));
  r = await send({ to: [42, 'second'], message: SECRETS[0] });
  check('hook：陣列第一個不是字串 → 不送 recipient', r.j && r.j.recipient === undefined && r.code === 0, JSON.stringify(r.j));
  for (const bad of [42, true, { name: 'x' }, null, [], ['']]) { const x = await send({ to: bad, message: SECRETS[0] }); check(`hook：收件人是非字串（${JSON.stringify(bad)}）→ 不送 recipient、不丟例外、結束碼 0`, x.code === 0 && x.j && x.j.recipient === undefined && x.bodies.length === 1, JSON.stringify(x.j)); }
  for (const bad of [null, 'a string', ['x'], 5, undefined]) { const x = await send(bad); check(`hook：tool_input 是 ${JSON.stringify(bad)} → 不丟例外、結束碼 0、仍回報事件`, x.code === 0 && x.j && x.j.event === 'PreToolUse' && x.j.recipient === undefined, JSON.stringify(x.j)); }
  r = await send({ to: 'x'.repeat(500) });
  check('hook：超長收件人 → 限長 60 字', r.j && r.j.recipient.length === 60, String(r.j && r.j.recipient.length));
  r = await send({ to: '  ali\nce\t\x00bob  ' });
  check('hook：收件人的換行、控制字元、前後空白被清理', r.j && r.j.recipient === 'ali ce bob' && !/[\x00-\x1f]/.test(r.j.recipient), JSON.stringify(r.j && r.j.recipient));
  r = await send({ to: '   ' });
  check('hook：全是空白的收件人 → 不送 recipient', r.j && r.j.recipient === undefined);
  r = await send({ to: 'a', message: 'm' }, { hook_event_name: 'PostToolUse' });
  check('hook：同一工具但不是 PreToolUse（PostToolUse）→ 不送 recipient', r.j && r.j.recipient === undefined && r.j.recipient_keys === undefined, JSON.stringify(r.j));
  r = await send({ to: 'a', message: 'm' }, { tool_name: 'Bash' });
  check('hook：PreToolUse 但不是 SendMessage → 不送 recipient', r.j && r.j.recipient === undefined && r.j.recipient_keys === undefined, JSON.stringify(r.j));

  // 非 SendMessage 的事件：送出的 body 與改動前逐字相同
  const others = [
    { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: SECRETS[5], description: SECRETS[0] }, session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: SECRETS[4] }, session_id: 's1', cwd: 'D:\\x', agent_id: 'ag1', agent_type: 'Explore' },
    { hook_event_name: 'PostToolUse', tool_name: 'Edit', tool_input: { file_path: SECRETS[4] }, tool_response: { x: SECRETS[0] }, session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'UserPromptSubmit', prompt: SECRETS[3], session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'Stop', last_assistant_message: SECRETS[0], session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'Notification', notification_type: 'permission_prompt', message: SECRETS[0], session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'StopFailure', error: 'rate_limit', error_type: 'x', message: SECRETS[0], session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'SubagentStart', agent_id: 'sa1', agent_type: 'Plan', session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'SessionStart', session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'PreToolUse', tool_name: 'SendMessageX', tool_input: { to: 'a' }, session_id: 's1', cwd: 'D:\\x' },
    { hook_event_name: 'PreToolUse', tool_name: 'sendmessage', tool_input: { to: 'a' }, session_id: 's1', cwd: 'D:\\x' },
  ];
  for (const o of others) { const x = await runHook(JSON.stringify(o), {}); check(`hook：非 SendMessage 的事件（${o.hook_event_name}／${o.tool_name || '-'}）送出的 body 與改動前逐字相同`, x.code === 0 && x.bodies.length === 1 && x.bodies[0].body === oldBody(o), x.bodies[0] && `${x.bodies[0].body}\n  舊版：${oldBody(o)}`); }
  r = await runHook('this is not json', {});
  check('hook：stdin 不是 JSON → 結束碼 0（照舊送出空事件、不丟例外）', r.code === 0);
  r = await runHook('', {});
  check('hook：stdin 空 → 結束碼 0', r.code === 0);
  // 伺服器沒開：連不上的埠；要在 2 秒內結束、結束碼 0
  const dead = await new Promise((res) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const t0 = Date.now();
  const code = await new Promise((res) => { const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(dead), AGENT_OFFICE_TOKEN: 'tok' }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', res); c.stdin.end(JSON.stringify({ ...base, tool_input: { to: 'bob', message: SECRETS[0] } })); });
  check('hook：伺服器沒開（連不上）→ 2 秒內結束、結束碼 0', code === 0 && Date.now() - t0 < 2000, `${code} ${Date.now() - t0}ms`);
  // 伺服器接受連線但永遠不回應：最長約 1.5 秒就放棄
  const hang = http.createServer(() => {}); await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const t1 = Date.now();
  const code2 = await new Promise((res) => { const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(hang.address().port), AGENT_OFFICE_TOKEN: 'tok' }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', res); c.stdin.end(JSON.stringify({ ...base, tool_input: { to: 'bob' } })); });
  hang.closeAllConnections?.(); hang.close();
  check('hook：伺服器不回應 → 約 1.5 秒內放棄、結束碼 0（不讓 claude 變慢）', code2 === 0 && Date.now() - t1 < 2600, `${code2} ${Date.now() - t1}ms`);
}

// ======================= 第二部分：伺服器 =======================
let child, ws, token, state = { projects: [], agents: [], interactions: [] }, rawAll = '', logAll = '';
function startServer() {
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dirs.data, AGENT_OFFICE_RUNTIME_DIR: dirs.runtime, USERPROFILE: dirs.home, HOME: dirs.home, AGENT_OFFICE_MSG_MIN_MS: String(MIN_MS), AGENT_OFFICE_MSG_TIMEOUT_MS: String(TIMEOUT_MS) },
  });
  child.stdout.on('data', (d) => (logAll += d)); child.stderr.on('data', (d) => (logAll += d));
}
async function connect() {
  const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dirs.runtime, 'server.json'), 'utf8')); } catch { return null; } }, 10000);
  if (!info) return false;
  token = info.token;
  ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  ws.on('message', (raw) => { rawAll += String(raw); const m = JSON.parse(raw); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r));
  return until(() => (state.projects.length >= 0 && state.interactions ? true : null));
}
function post(body) {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
    req.on('error', rej); req.end(JSON.stringify(body));
  });
}
const ev = (sid, cwd, event, extra = {}) => post({ session_id: sid, cwd, event, ...extra });
const sendMsg = (sid, cwd, recipient, extra = {}) => ev(sid, cwd, 'PreToolUse', { tool: 'SendMessage', recipient, ...extra });
const ias = () => (state.interactions || []).filter((i) => i.type === 'message');
const active = () => ias().filter((i) => i.endedAt === null);
const find = (init, tgt) => ias().filter((i) => i.initiatorId === 'ext:' + init && i.target.agentId === 'ext:' + tgt);
const waitIa = (fn, ms) => until(() => (fn(ias()) ? ias() : null), ms);
const stat = () => (state.interactionStats ? { ...state.interactionStats } : null);

async function serverTests() {
  startServer();
  if (!(await connect())) { check('伺服器啟動', false); return; }
  ws.send(JSON.stringify({ t: 'addProject', path: dirs.projA, name: 'projA' }));
  ws.send(JSON.stringify({ t: 'addProject', path: dirs.projB, name: 'projB' }));
  await until(() => (state.projects.some((p) => p.name === 'projA') && state.projects.some((p) => p.name === 'projB') ? true : null));
  const PA = state.projects.find((p) => p.name === 'projA'), PB = state.projects.find((p) => p.name === 'projB');
  // 外部 session 的名稱＝「外部：<資料夾名>」，所以用子資料夾給每位 agent 不同名字
  const ag = { alice: sub(dirs.projA, 'alice'), bob: sub(dirs.projA, 'bob'), carol: sub(dirs.projA, 'carol'), dave: sub(dirs.projB, 'dave'), twinA: sub(dirs.projA, 'twin'), twinB: sub(dirs.projB, 'twin'), erin: sub(dirs.projB, 'erin'), guestg: sub(dirs.guest, 'gus'), coderish: sub(dirs.projA, 'coder-main') };
  const sidOf = { alice: 'sm-alice', bob: 'sm-bob', carol: 'sm-carol', dave: 'sm-dave', twinA: 'sm-twinA', twinB: 'sm-twinB', erin: 'sm-erin', guestg: 'sm-guest', coderish: 'sm-coder' };
  for (const [k, d] of Object.entries(ag)) await ev(sidOf[k], d, 'SessionStart');
  await until(() => (state.agents.length >= 9 ? true : null));
  check('state 帶 interactionStats（找不到收件人的計數，一開始 0）', !!stat() && stat().unresolved === 0, JSON.stringify(state.interactionStats));
  const A = (k) => 'ext:' + sidOf[k];

  // ---- 同房：alice → bob ----
  await sendMsg(sidOf.alice, ag.alice, 'bob');
  let l = await waitIa((x) => x.length === 1);
  const m1 = l && l[0];
  check('同房：SendMessage → 建立一筆互動：type=message、source=hook-sendmessage、confidence=certain', !!m1 && m1.type === 'message' && m1.source === 'hook-sendmessage' && m1.confidence === 'certain', JSON.stringify(l));
  check('同房：發起者＝alice、對象 kind=agent 且 agentId＝bob、label＝bob 的名稱、所在房子＝projA、crossHouse=false、進行中', !!m1 && m1.initiatorId === A('alice') && m1.target.kind === 'agent' && m1.target.agentId === A('bob') && m1.target.label === '外部：bob' && m1.projectId === PA.id && m1.targetProjectId === PA.id && m1.crossHouse === false && m1.endedAt === null && Number.isFinite(m1.startedAt), JSON.stringify(m1));
  check('對象 agentId 對得上 state.agents', state.agents.some((a) => a.id === m1.target.agentId) && state.agents.some((a) => a.id === m1.initiatorId));
  check('互動紀錄欄位固定（沒有收件人原字串、訊息、工具輸入等多餘欄位）', JSON.stringify(Object.keys(m1).sort()) === JSON.stringify(['confidence', 'crossHouse', 'endedAt', 'id', 'initiatorId', 'projectId', 'source', 'sourceRef', 'startedAt', 'target', 'targetProjectId', 'type'].sort()) && JSON.stringify(Object.keys(m1.target).sort()) === '["agentId","kind","label"]', JSON.stringify(Object.keys(m1)));
  const t0 = m1.startedAt;
  // 同一對再送一次：不重複建立，延長
  await sleep(100); await sendMsg(sidOf.alice, ag.alice, 'bob');
  await sleep(100);
  check('同一發起者對同一收件人再次 SendMessage → 不多一筆（延長同一筆）', find('sm-alice', 'sm-bob').filter((i) => i.endedAt === null).length === 1 && active().length === 1, JSON.stringify(active()));

  // ---- 結束：發起者 Stop，但至少維持最短時間 ----
  await ev(sidOf.alice, ag.alice, 'Stop');
  l = await waitIa((x) => find('sm-alice', 'sm-bob').every((i) => i.endedAt !== null), 6000);
  const e1 = find('sm-alice', 'sm-bob')[0];
  check('發起者 Stop → 該互動結束（endedAt 有值、id 不變、保留為剛結束），且至少維持最短時間', !!l && e1.id === m1.id && e1.endedAt - e1.startedAt >= MIN_MS - 50, JSON.stringify(e1 && [e1.endedAt - e1.startedAt]));
  check('結束後不再算進行中', active().length === 0);

  // ---- 大小寫、各種寫法 ----
  for (const [rcp, want] of [['BOB', 'certain'], ['Bob', 'certain'], ['  bob  ', 'certain'], ['外部：bob', 'certain'], ['ext:' + sidOf.bob, 'certain'], [sidOf.bob, 'certain']]) {
    await ev(sidOf.alice, ag.alice, 'Stop'); await waitIa((x) => !x.some((i) => i.endedAt === null), 5000);
    const before = ias().length;
    await sendMsg(sidOf.alice, ag.alice, rcp);
    const got = await waitIa((x) => x.length === before + 1 && x.some((i) => i.endedAt === null), 3000);
    const cur = active()[0];
    check(`收件人寫法「${rcp}」→ 對應到 bob（${want}）`, !!got && cur && cur.target.agentId === A('bob') && cur.confidence === want, JSON.stringify(cur));
  }
  await ev(sidOf.alice, ag.alice, 'Stop'); await waitIa((x) => !x.some((i) => i.endedAt === null), 5000);

  // ---- 模糊比對 → inferred ----
  await sendMsg(sidOf.alice, ag.alice, 'bo');
  await sleep(250);
  check('太短的片段（2 字）不做模糊比對 → 找不到', active().length === 0 && stat().unresolved === 1, JSON.stringify([active(), stat()]));
  await sendMsg(sidOf.alice, ag.alice, 'carol');
  await sendMsg(sidOf.bob, ag.bob, 'caro');
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('bob')));
  const fz = l && l.find((i) => i.initiatorId === A('bob'));
  check('名稱的一部分（caro ⊂ 外部：carol，唯一）→ 對應到 carol，信心度 inferred', !!fz && fz.target.agentId === A('carol') && fz.confidence === 'inferred', JSON.stringify(fz));
  await sendMsg(sidOf.erin, ag.erin, 'coder-ma');
  await sleep(250);
  // erin 在 projB，目標在 projA：唯一的跨房模糊比對
  const fx = active().find((i) => i.initiatorId === A('erin'));
  check('模糊比對到別房的唯一 agent → inferred，crossHouse=true', !!fx && fx.target.agentId === A('coderish') && fx.confidence === 'inferred' && fx.crossHouse === true && fx.projectId === PB.id && fx.targetProjectId === PA.id, JSON.stringify(fx));

  // ---- 別房 ----
  await sendMsg(sidOf.alice, ag.alice, 'dave');
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('alice') && i.target.agentId === A('dave')));
  const cx = l && l.find((i) => i.initiatorId === A('alice') && i.target.agentId === A('dave'));
  check('別的專案（房子）：建立互動，crossHouse=true、projectId＝projA、targetProjectId＝projB、certain', !!cx && cx.crossHouse === true && cx.projectId === PA.id && cx.targetProjectId === PB.id && cx.confidence === 'certain' && cx.type === 'message', JSON.stringify(cx));
  // 訪客區（沒有房子）的收件人
  await sendMsg(sidOf.alice, ag.alice, 'gus');
  l = await waitIa((x) => x.some((i) => i.target.agentId === A('guestg')));
  const gx = l && l.find((i) => i.target.agentId === A('guestg'));
  check('收件人在訪客區（沒有房子）：建立互動，crossHouse=true、targetProjectId＝null', !!gx && gx.crossHouse === true && gx.targetProjectId === null, JSON.stringify(gx));
  // 訪客區發起者 → 房子內的人
  await sendMsg(sidOf.guestg, ag.guestg, 'bob');
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('guestg')));
  const gi = l && l.find((i) => i.initiatorId === A('guestg'));
  check('發起者在訪客區：projectId＝null、crossHouse=true', !!gi && gi.projectId === null && gi.crossHouse === true && gi.targetProjectId === PA.id, JSON.stringify(gi));

  // ---- 多個候選 ----
  await sendMsg(sidOf.carol, ag.carol, 'twin'); // carol 在 projA；twin 在 projA 與 projB 各一 → 同房那位，但有歧義 → inferred
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('carol') && i.target.agentId === A('twinA')));
  const tw = l && l.find((i) => i.initiatorId === A('carol') && i.target.agentId === A('twinA'));
  check('多個同名：優先同一間房子的那位，但因為有歧義信心度是 inferred', !!tw && tw.confidence === 'inferred' && tw.crossHouse === false, JSON.stringify(tw));
  const un0 = stat().unresolved;
  await sendMsg(sidOf.guestg, ag.guestg, 'twin'); // 訪客區發起者：兩位 twin 都不在自己的房子 → 歧義 → 找不到
  await sleep(300);
  check('多個同名且都不在發起者的房子 → 無法判斷：不建立互動，unresolved +1', !active().some((i) => i.initiatorId === A('guestg') && /twin/.test(String(i.target.agentId))) && stat().unresolved === un0 + 1, JSON.stringify([stat(), un0]));

  // ---- 找不到 ----
  const n0 = ias().length, u0 = stat().unresolved;
  await sendMsg(sidOf.alice, ag.alice, 'nobody-here');
  await sendMsg(sidOf.alice, ag.alice, 'alice'); // 自己
  await sendMsg(sidOf.alice, ag.alice, '');
  await sendMsg(sidOf.alice, ag.alice, undefined);
  await sendMsg(sidOf.alice, ag.alice, 12345);
  await sendMsg(sidOf.alice, ag.alice, { name: 'bob' });
  await sendMsg(sidOf.alice, ag.alice, ['bob']);
  await sendMsg(sidOf.alice, ag.alice, 'Z'.repeat(5000));
  await sleep(400);
  check('找不到收件人（不存在、自己、空、非字串、物件、陣列、超長）→ 不建立任何互動', ias().length === n0, `${n0} → ${ias().length}`);
  check('找不到的處理：unresolved 計數 +8（每次一筆，供除錯）', stat().unresolved === u0 + 8, `${u0} → ${stat().unresolved}`);
  check('找不到的處理：伺服器仍正常、state 照常廣播', state.agents.length >= 9 && child.exitCode === null);

  // ---- 隱私：帶機密欄位的事件 ----
  const SECRET = 'TOP-SECRET-MESSAGE-TEXT-9d3', SPATH = 'C:\\Users\\bob\\very-secret-file.txt';
  rawAll = ''; logAll = '';
  await ev(sidOf.bob, ag.bob, 'Stop'); await sleep(100);
  await sendMsg(sidOf.bob, ag.bob, 'alice', { message: SECRET, summary: SECRET, content: SECRET, prompt: SECRET, command: SECRET, file_path: SPATH, description: SECRET, last_assistant_message: SECRET, transcript_path: SPATH, tool_input: { to: 'alice', message: SECRET, summary: SECRET, content: SECRET, file_path: SPATH }, recipient_keys: ['message', 'to'], recipient_field: 'to' });
  await sendMsg(sidOf.bob, ag.bob, SECRET + ' ' + SPATH); // 收件人欄位本身就是機密字串 → 找不到，但仍不能被廣播或記進日誌
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('bob') && i.target.agentId === A('alice')));
  await sleep(600);
  check('隱私：帶 message／summary／content／prompt／路徑 欄位的事件仍建立互動（只用收件人）', !!l);
  check('隱私：伺服器廣播（state 等）完全不含那些內容', !rawAll.includes(SECRET) && !rawAll.includes('very-secret-file') && !rawAll.includes('C:\\\\Users\\\\bob'), '廣播中出現機密字串');
  check('隱私：伺服器日誌（stdout／stderr）完全不含那些內容', !logAll.includes(SECRET) && !logAll.includes('very-secret-file'), logAll.slice(0, 300));
  const allFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const leaked = [...allFiles(dirs.data), ...allFiles(dirs.runtime)].filter((f) => { const t = fs.readFileSync(f, 'utf8'); return t.includes(SECRET) || t.includes('very-secret-file'); });
  check('隱私：資料／執行目錄（含樣本檔）完全不含那些內容', leaked.length === 0, leaked.join());

  // ---- 樣本檔 ----
  const sf = path.join(dirs.data, 'sendmessage-samples.json');
  const samples = fs.existsSync(sf) ? JSON.parse(fs.readFileSync(sf, 'utf8')) : null;
  check('樣本檔：data/sendmessage-samples.json 存在，最多 5 筆（只留最早的）', Array.isArray(samples) && samples.length === 5, JSON.stringify(samples && samples.length));
  check('樣本檔：每筆只有時間、收件人（清理後限長）、鍵名、來源欄位名稱、對應結果', Array.isArray(samples) && samples.every((s) => JSON.stringify(Object.keys(s).sort()) === JSON.stringify(['at', 'input_keys', 'recipient', 'recipient_field', 'resolved'].sort()) && typeof s.recipient === 'string' && s.recipient.length <= 60 && Array.isArray(s.input_keys)), JSON.stringify(samples && samples[0]));
  check('樣本檔：第一筆是第一次送的收件人 bob（hook 沒帶鍵名時 input_keys 為空陣列）', samples && samples[0].recipient === 'bob' && samples[0].resolved === 'same-house', JSON.stringify(samples && samples[0]));

  // ---- 無效的鍵名與樣本清理（樣本只存「看起來像鍵名」的字串）、收件人含路徑時遮蔽 ----
  {
    const { recordSample, cleanRecipient } = require('../server/sendmessage');
    const d2 = path.join(tmp, 'samp');
    recordSample(d2, { recipient: 'C:\\Users\\bob\\secret.txt', recipient_keys: ['to', 'message', 'bad key!', 'k'.repeat(80), 5, '../etc', 'x'], recipient_field: 'to', resolved: 'none' });
    const s0 = JSON.parse(fs.readFileSync(path.join(d2, 'sendmessage-samples.json'), 'utf8'))[0];
    check('樣本：收件人含磁碟路徑 → 遮蔽；鍵名只收看起來像鍵名的字串（to、message、x）', s0.recipient === '[已遮蔽]' && JSON.stringify(s0.input_keys) === JSON.stringify(['to', 'message', 'x']), JSON.stringify(s0));
    check('cleanRecipient：非字串回空字串、控制字元換空白、限 60 字', cleanRecipient(5) === '' && cleanRecipient({}) === '' && cleanRecipient('a\nb') === 'a b' && cleanRecipient('x'.repeat(99)).length === 60);
  }

  // ---- 結束條件：回覆、UserPromptSubmit、逾時、對象被刪、發起者被刪 ----
  await until(() => (active().length === 0 ? true : null), TIMEOUT_MS + 3000); // 先讓前面的都逾時結束
  check('逾時：沒有任何後續事件 → 超過逾時時間後自動結束（前面各筆都已結束）', active().length === 0, JSON.stringify(active().map((i) => [i.initiatorId, i.target.agentId])));
  // 逾時時間約等於 TIMEOUT_MS
  await sendMsg(sidOf.carol, ag.carol, 'bob');
  l = await waitIa((x) => x.some((i) => i.initiatorId === A('carol') && i.target.agentId === A('bob') && i.endedAt === null));
  const ct = ias().find((i) => i.initiatorId === A('carol') && i.target.agentId === A('bob') && i.endedAt === null);
  await waitIa((x) => !x.some((i) => i.id === ct.id && i.endedAt === null), TIMEOUT_MS + 3000);
  const ce = ias().find((i) => i.id === ct.id);
  check(`逾時：從最後一次 SendMessage 起約 ${TIMEOUT_MS} ms 後結束（容許 ±900ms）`, !!ce && ce.endedAt !== null && Math.abs(ce.endedAt - ct.startedAt - TIMEOUT_MS) < 900, ce && String(ce.endedAt - ct.startedAt));
  // 重複發送延長逾時
  await sendMsg(sidOf.carol, ag.carol, 'bob'); const ts = Date.now();
  await sleep(TIMEOUT_MS - 700); await sendMsg(sidOf.carol, ag.carol, 'bob');
  await sleep(TIMEOUT_MS - 600);
  check('逾時：期間內再送一次會延長（總時間超過一個逾時長度後仍進行中，且仍只有一筆）', active().filter((i) => i.initiatorId === A('carol')).length === 1 && Date.now() - ts > TIMEOUT_MS, JSON.stringify(active().filter((i) => i.initiatorId === A('carol'))));
  await ev(sidOf.carol, ag.carol, 'UserPromptSubmit');
  l = await waitIa((x) => !x.some((i) => i.initiatorId === A('carol') && i.endedAt === null), 3000);
  check('發起者 UserPromptSubmit → 結束', !!l);
  // 回覆：bob → carol 結束 carol → bob
  await sendMsg(sidOf.carol, ag.carol, 'bob'); await waitIa((x) => x.some((i) => i.initiatorId === A('carol') && i.endedAt === null));
  await sleep(MIN_MS + 100);
  const tReply = Date.now();
  await sendMsg(sidOf.bob, ag.bob, 'carol'); // 收件人回覆
  l = await waitIa((x) => !x.some((i) => i.initiatorId === A('carol') && i.target.agentId === A('bob') && i.endedAt === null), 3000);
  const replied = ias().find((i) => i.initiatorId === A('carol') && i.target.agentId === A('bob') && i.endedAt !== null);
  check('收件人回覆（bob 也送 SendMessage 給 carol）→ carol→bob 在回覆後馬上結束（不是等逾時），bob→carol 開始', !!l && !!replied && replied.endedAt - tReply < 900 && active().some((i) => i.initiatorId === A('bob') && i.target.agentId === A('carol')), JSON.stringify([replied && replied.endedAt - tReply, active()]));
  // 其他人的 Stop 不影響
  await ev(sidOf.alice, ag.alice, 'Stop'); await sleep(MIN_MS + 400);
  check('別人（非發起者）的 Stop 不會結束這筆互動', active().some((i) => i.initiatorId === A('bob')), JSON.stringify(active()));
  // subagent 自己的 Stop 不算
  await post({ session_id: sidOf.bob, cwd: ag.bob, event: 'Stop', agent_id: 'sub-x', agent_type: 'Explore' }); await sleep(MIN_MS + 400);
  check('subagent 自己的 Stop（帶 agent_id）不會結束發起者的互動', active().some((i) => i.initiatorId === A('bob')), JSON.stringify(active()));
  // 對象被刪
  await ev(sidOf.carol, ag.carol, 'SessionEnd');
  l = await waitIa((x) => !x.some((i) => i.target.agentId === A('carol') && i.endedAt === null), 3000);
  check('收件人 agent 被刪（SessionEnd）→ 指向它的進行中互動立即結束', !!l, JSON.stringify(active()));
  // 發起者被刪：紀錄消失
  await sendMsg(sidOf.dave, ag.dave, 'erin'); await waitIa((x) => x.some((i) => i.initiatorId === A('dave')));
  await ev(sidOf.dave, ag.dave, 'SessionEnd');
  l = await waitIa((x) => !x.some((i) => i.initiatorId === A('dave')), 3000);
  check('發起者 agent 被刪 → 它的互動紀錄（進行中與剛結束）一起消失', !!l);
  // 多筆同時
  await ev(sidOf.carol, ag.carol, 'SessionStart'); await sleep(200);
  await until(() => (active().length === 0 ? true : null), TIMEOUT_MS + 3000);
  for (const [a, b] of [['alice', 'bob'], ['alice', 'carol'], ['bob', 'carol'], ['carol', 'alice'], ['erin', 'dave']]) await sendMsg(sidOf[a], ag[a], b === 'dave' ? 'dave' : b);
  await sleep(300);
  check('多筆同時：同一發起者對多位收件人、互相對話、跨房 → 各自獨立的進行中紀錄', active().length >= 4 && new Set(active().map((i) => i.id)).size === active().length && active().some((i) => i.initiatorId === A('alice') && i.target.agentId === A('bob')) && active().some((i) => i.initiatorId === A('alice') && i.target.agentId === A('carol')) && active().some((i) => i.initiatorId === A('carol') && i.target.agentId === A('alice')), JSON.stringify(active().map((i) => [i.initiatorId, i.target.agentId])));
  // 士兵互動共存
  await ev(sidOf.alice, ag.alice, 'SubagentStart', { agent_id: 'sol-1', agent_type: 'Explore' });
  l = await until(() => ((state.interactions || []).some((i) => i.type === 'soldier' && i.endedAt === null) ? state.interactions : null));
  check('士兵互動與訊息互動共存，互不影響', !!l && active().length >= 4);
  await ev(sidOf.alice, ag.alice, 'SubagentStop', { agent_id: 'sol-1', agent_type: 'Explore' });
  await sleep(300);
  check('士兵結束不會結束訊息互動', active().some((i) => i.initiatorId === A('alice')), JSON.stringify(active()));

  // ---- 不是 SendMessage 的 PreToolUse、沒有收件人欄位 → 不產生互動 ----
  const before = ias().length;
  await ev(sidOf.bob, ag.bob, 'PreToolUse', { tool: 'Bash', recipient: 'alice' });
  await ev(sidOf.bob, ag.bob, 'PostToolUse', { tool: 'SendMessage', recipient: 'alice' });
  await ev(sidOf.bob, ag.bob, 'PreToolUse', { tool: 'sendmessage', recipient: 'alice' });
  await sleep(300);
  check('非 SendMessage 的 PreToolUse（Bash）、PostToolUse、大小寫不符的工具名 → 不產生互動', ias().length === before, `${before} → ${ias().length}`);
  // 未知的外部 UI agent id（hook 帶不存在的 id）不丟例外
  const st = await post({ id: 'no-such-agent', session_id: 'zzz', cwd: dirs.projA, event: 'PreToolUse', tool: 'SendMessage', recipient: 'bob' });
  await sleep(200);
  check('發起者不存在（未知的 UI agent id）→ 回 204、不建立互動、伺服器仍在執行', st === 204 && child.exitCode === null);

  // ---- 重啟：互動只存記憶體 ----
  check('互動紀錄不持久化：資料目錄只有樣本檔，沒有互動紀錄檔', !fs.readdirSync(dirs.data).some((f) => /interaction/i.test(f)), fs.readdirSync(dirs.data).join());
}

(async () => {
  try { await hookTests(); await serverTests(); }
  catch (e) { check('測試執行不應丟例外', false, e.stack); }
  finally {
    try { ws && ws.close(); } catch {}
    if (child) { child.kill(); await sleep(300); }
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
    process.exit(failed ? 1 : 0);
  }
})();
