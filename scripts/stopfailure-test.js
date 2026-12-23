// StopFailure 錯誤偵測管線測試。用法：npm run test:stopfailure
// 自己啟動伺服器（專屬埠 4591、暫存資料目錄、暫存 HOME），不碰 4317、不碰真實 ~/.claude、不寫 worktree 的 data。
// 安裝程式只在暫存的 settings 副本上驗證。
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const PORT = 4591;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-sf-'));
const dirs = { data: path.join(tmp, 'data'), runtime: path.join(tmp, 'runtime'), home: path.join(tmp, 'home') };
fs.mkdirSync(dirs.home, { recursive: true });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '通過' : '失敗'}  ${n} ${ok ? '' : x}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(50); } }

let child, ws, token, agents = [];
function post(body) {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
    req.on('error', rej); req.end(JSON.stringify(body));
  });
}
const sid = (n) => `sf-session-${n}`;
const agentOf = (n) => agents.find((a) => a.sessionId === sid(n));
// 送事件後等 state 廣播反映（以條件輪詢，逾時回傳 null）
const waitAgent = (n, cond) => until(() => { const a = agentOf(n); return a && cond(a) ? a : null; });
const ev = (n, event, extra = {}) => post({ session_id: sid(n), cwd: path.join(tmp, 'proj'), event, ...extra });
const readSamples = () => { try { return JSON.parse(fs.readFileSync(path.join(dirs.data, 'stopfailure-samples.json'), 'utf8')); } catch { return null; } };

async function main() {
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dirs.data, AGENT_OFFICE_RUNTIME_DIR: dirs.runtime, USERPROFILE: dirs.home, HOME: dirs.home },
  });
  let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
  const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dirs.runtime, 'server.json'), 'utf8')); } catch { return null; } }, 10000);
  if (!info) { check('伺服器啟動', false, log); return; }
  token = info.token;
  check('伺服器用暫存 runtime 目錄、專屬埠啟動', info.port === PORT, JSON.stringify(info.port));
  ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') agents = m.agents; });
  await new Promise((r) => ws.on('open', r));

  await sampleTests(); // 樣本 #1、#2；分類案例再補到 5 筆，之後驗證上限

  // ---- 分類 ----
  const cases = [
    [1, { error: 'rate_limit' }, 'quota', 'error 欄位：rate_limit → quota'],
    [2, { error_type: 'usage_limit_reached' }, 'quota', 'error_type 欄位：usage_limit → quota'],
    [3, { error: 'Authentication_Failed' }, 'login', '大小寫不敏感：Authentication → login'],
    [4, { error_type: 'org_not_allowed' }, 'login', 'org_not_allowed → login'],
    [5, { error: 'billing_error' }, 'billing', 'billing → billing'],
    [6, { error_type: 'payment_required' }, 'billing', 'payment → billing'],
    [7, { error: 'something_weird' }, 'other', '未知類型 → other'],
    [8, {}, 'other', '讀不到類型 → other'],
  ];
  for (const [n, extra, want, name] of cases) {
    await ev(n, 'SessionStart');
    await ev(n, 'StopFailure', extra);
    const a = await waitAgent(n, (x) => x.error);
    check(name, a && a.error.type === want && typeof a.error.at === 'number', JSON.stringify(a && a.error));
  }
  {
    await ev(9, 'StopFailure', { error: 'rate_limit', error_type: 'billing' });
    const a = await waitAgent(9, (x) => x.error);
    check('兩個欄位都有時 error 優先', a && a.error.type === 'quota', JSON.stringify(a && a.error));
  }
  check('StopFailure 後狀態是 idle', agentOf(1).status === 'idle', agentOf(1).status);

  // ---- 清除規則 ----
  {
    await ev(1, 'Stop');
    await sleep(200);
    check('Stop 正常結束不清除錯誤', agentOf(1).error && agentOf(1).error.type === 'quota', JSON.stringify(agentOf(1).error));
    await ev(2, 'PreToolUse', { agent_id: 'x', agent_type: 't', tool: 'Read' });
    await sleep(200);
    check('subagent 自己的事件不清除錯誤', agentOf(2).error && agentOf(2).error.type === 'quota', JSON.stringify(agentOf(2).error));
    await ev(1, 'UserPromptSubmit');
    const a = await waitAgent(1, (x) => x.status === 'working');
    check('UserPromptSubmit 清除錯誤', a && a.error === null, JSON.stringify(a && a.error));
    await ev(3, 'PreToolUse', { tool: 'Bash' });
    const b = await waitAgent(3, (x) => x.status === 'working');
    check('再次 PreToolUse 清除錯誤', b && b.error === null, JSON.stringify(b && b.error));
    await ev(3, 'StopFailure', { error: 'billing' });
    const c = await waitAgent(3, (x) => x.error);
    check('清除後可以出現新的錯誤（以最新一次為準）', c && c.error.type === 'billing', JSON.stringify(c && c.error));
    await ev(20, 'SessionStart');
    const d = await waitAgent(20, () => true);
    check('沒有錯誤的 agent，error 為 null', d && d.error === null, JSON.stringify(d && d.error));
  }

  // ---- 樣本上限與限長（此時樣本檔已有 5 筆，之後的事件不應再新增）----
  {
    const before = JSON.stringify(readSamples());
    for (let i = 0; i < 3; i++) await ev(40 + i, 'StopFailure', { error: `e${i}` });
    await waitAgent(42, (x) => x.error);
    const s2 = readSamples();
    check('樣本最多保留前 5 筆（保留最早的，之後不再寫）', s2.length === 5 && JSON.stringify(s2) === before && s2[0].error === 'rate_limit', String(s2 && s2.length));
  }
}

// ---- 純函式：分類表、遮蔽、鍵名過濾、hook.js 只在 StopFailure 轉送（用本機臨時接收器，不連伺服器）----
async function unitTests() {
  const sf = require('../server/stopfailure');
  const want = {
    quota: ['rate_limit', 'rate-limit', 'Rate Limit', 'usage_limit_reached', 'limit reached', '5-hour limit reached', 'weekly limit reached', 'too many requests', 'HTTP 429', 'organization_rate_limit', 'quota_exceeded'],
    login: ['authentication_failed', 'unauthorized', 'please login', 'org_not_allowed', 'organization_not_allowed', 'organization not allowed', 'org_disabled', 'bearer token missing', 'invalid token', 'invalid_api_key'],
    billing: ['billing_error', 'payment_required', 'credit_balance_too_low'],
    other: ['organization', 'organization_settings', 'server_error', '', 'overloaded'],
  };
  for (const [type, list] of Object.entries(want)) for (const v of list) check(`分類 ${JSON.stringify(v)} → ${type}`, sf.classify(v) === type, sf.classify(v));
  check('非字串 → other', sf.classify(undefined) === 'other' && sf.classify(42) === 'other' && sf.classify({}) === 'other');

  const s = sf.buildSample({ error: 'failed at C:\\Users\\Bob\\proj\\a.txt for bob@example.com', error_type: 'see /Users/bob/x and /home/amy/y' });
  const j = JSON.stringify(s);
  check('樣本值遮蔽 Windows 路徑與 email', s.error.includes('[已遮蔽]') && !j.includes('Bob') && !j.includes('bob@') && !j.includes('example.com') && !/C:\\\\/.test(j), j);
  check('樣本值遮蔽 /Users、/home 路徑', !j.includes('/Users/bob') && !j.includes('amy') && s.error_type.includes('[已遮蔽]'), j);
  check('遮蔽後仍限長 80 字', sf.buildSample({ error: 'a'.repeat(300) + ' x@y.com' }).error.length <= 80 && sf.buildSample({ error: 'D:/' + 'z'.repeat(300) }).error.length <= 80);
  check('一般錯誤值不被遮蔽', sf.buildSample({ error: 'rate_limit' }).error === 'rate_limit');

  const keysOf = (pk) => sf.buildSample({ error: 'e', payload_keys: pk }).other_keys;
  check('payload_keys 非陣列（字串／物件／null／數字）→ 空', [keysOf('prompt'), keysOf({ prompt: 1 }), keysOf(null), keysOf(7)].every((k) => Array.isArray(k) && k.length === 0));
  check('payload_keys 巢狀物件與陣列、數字元素被丟棄', JSON.stringify(keysOf([{ a: 1 }, ['x'], 5, null, 'prompt'])) === '["prompt"]', JSON.stringify(keysOf([{ a: 1 }, ['x'], 5, null, 'prompt'])));
  check('超長鍵名（41 字）與含空白／路徑的鍵名被丟棄', JSON.stringify(keysOf(['k'.repeat(41), 'k'.repeat(40), 'a b', 'C:\\x', 'ok_key'])) === JSON.stringify(['k'.repeat(40), 'ok_key']), JSON.stringify(keysOf(['k'.repeat(41), 'ok_key'])));
  check('error／error_type 本身不重複列在鍵名', keysOf(['error', 'error_type', 'prompt']).join() === 'prompt');

  // hook.js：非 StopFailure 事件帶 error 欄位，不可轉送
  const bodies = [];
  const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push(JSON.parse(b)); res.writeHead(204).end(); }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const p = srv.address().port;
  // 必須非同步執行 hook.js（本行程同時是接收器，spawnSync 會卡住事件迴圈）
  const runHook = (obj) => new Promise((res) => {
    const c = spawn(process.execPath, [path.join(ROOT, 'scripts', 'hook.js')], { env: { ...process.env, AGENT_OFFICE_PORT: String(p), AGENT_OFFICE_TOKEN: 't', AGENT_OFFICE_ID: '' } });
    c.on('exit', res); c.stdin.end(JSON.stringify(obj));
  });
  await runHook({ hook_event_name: 'PostToolUse', session_id: 'h1', error: 'SECRET-ERR', error_type: 'SECRET-ERR2', tool_name: 'Bash' });
  await runHook({ hook_event_name: 'StopFailure', session_id: 'h2', error: 'rate_limit' });
  await until(() => bodies.length >= 2);
  srv.close();
  const b1 = bodies.find((b) => b.session_id === 'h1'), b2 = bodies.find((b) => b.session_id === 'h2');
  check('hook.js：非 StopFailure 事件不轉送 error／error_type／payload_keys', b1 && !JSON.stringify(b1).includes('SECRET-ERR') && b1.error === undefined && b1.error_type === undefined && b1.payload_keys === undefined, JSON.stringify(b1));
  check('hook.js：StopFailure 事件仍轉送 error', b2 && b2.error === 'rate_limit', JSON.stringify(b2));
}

// 樣本紀錄（要在任何其他 StopFailure 之前，因為只留前 5 筆）
async function sampleTests() {
  const SECRET = 'SECRET-PROMPT-TEXT';
  await ev(30, 'StopFailure', { error: 'rate_limit', payload_keys: ['session_id', 'hook_event_name', 'error', 'last_assistant_message', 'prompt', 'bad key!'], prompt: SECRET, last_assistant_message: SECRET, message: SECRET, transcript_path: `C:/Users/Someone/${SECRET}.jsonl` });
  await waitAgent(30, (x) => x.error);
  const raw = fs.readFileSync(path.join(dirs.data, 'stopfailure-samples.json'), 'utf8');
  const s = JSON.parse(raw);
  check('樣本檔存在，記錄事件名稱與錯誤欄位', Array.isArray(s) && s.length === 1 && s[0].event === 'StopFailure' && s[0].error === 'rate_limit', raw.slice(0, 300));
  check('樣本檔不含對話內容、提示詞、路徑、cwd', !raw.includes(SECRET) && !raw.includes('Someone') && !raw.includes('transcript') && !raw.includes('ao-sf-'), raw);
  check('樣本檔記錄其他欄位的「鍵名」（不合格的鍵名被丟棄）', s[0].other_keys.includes('last_assistant_message') && s[0].other_keys.includes('prompt') && !s[0].other_keys.includes('bad key!'), raw);

  // 真正的 hook.js 轉送（stdin → /hook）
  const input = JSON.stringify({ hook_event_name: 'StopFailure', session_id: sid(60), cwd: path.join(tmp, 'proj'), error_type: 'authentication_failed', prompt: 'SECRET-HOOK-TEXT', last_assistant_message: 'SECRET-HOOK-TEXT' });
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'hook.js')], { input, env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_TOKEN: token, AGENT_OFFICE_ID: '' }, timeout: 5000 });
  const a = await waitAgent(60, (x) => x.error);
  check('hook.js 轉送 error_type → login', r.status === 0 && a && a.error.type === 'login', JSON.stringify(a && a.error) + String(r.stderr));
  const s2 = readSamples();
  check('hook.js 送出的樣本：鍵名有、提示詞內容沒有', s2.length === 2 && !JSON.stringify(s2).includes('SECRET-HOOK-TEXT') && s2[1].error_type === 'authentication_failed' && s2[1].other_keys.includes('prompt') && s2[1].other_keys.includes('hook_event_name'), JSON.stringify(s2[1]));
  await ev(50, 'StopFailure', { error: 'y'.repeat(5000) });
  await waitAgent(50, (x) => x.error);
  check('錯誤欄位值被限長', readSamples().every((x) => x.error.length <= 80 && x.error_type.length <= 80));
}

// ---- 安裝程式：只用設定檔副本 ----
function installerTests() {
  const f = path.join(tmp, 'settings-copy.json');
  const other = { type: 'command', command: 'echo keep-me' };
  const original = { theme: 'dark', hooks: { Stop: [{ hooks: [other] }], StopFailure: [{ hooks: [other] }] } };
  fs.writeFileSync(f, JSON.stringify(original, null, 2) + '\n');
  const run = (...a) => spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'install-hooks.js'), '--settings', f, ...a], { encoding: 'utf8' });
  const read = () => JSON.parse(fs.readFileSync(f, 'utf8'));
  const ours = (h) => (h || []).flatMap((g) => g.hooks).filter((x) => /hook\.js/.test(x.command));
  let r = run();
  check('安裝程式（副本）執行成功', r.status === 0, r.stdout + r.stderr);
  let s = read();
  check('安裝後 StopFailure 有 agent-office 的 hook', ours(s.hooks.StopFailure).length === 1, JSON.stringify(s.hooks.StopFailure));
  check('安裝後使用者原本的 StopFailure／Stop hook 與其他設定都還在', s.hooks.StopFailure[0].hooks[0].command === 'echo keep-me' && s.hooks.Stop[0].hooks[0].command === 'echo keep-me' && s.theme === 'dark');
  run();
  check('重複安裝不會重複加', ours(read().hooks.StopFailure).length === 1);
  r = run('--uninstall');
  s = read();
  check('移除後 agent-office 的 hook 都消失', r.status === 0 && ours(s.hooks.StopFailure).length === 0 && ours(s.hooks.Stop).length === 0);
  check('移除後內容與原始副本完全相同（其他 hooks 不受影響）', JSON.stringify(s) === JSON.stringify(original), JSON.stringify(s));
  check('安裝時有備份檔', fs.readdirSync(tmp).some((x) => x.startsWith('settings-copy.json.agent-office-backup-')));
}

(async () => {
  try { await unitTests(); await main(); installerTests(); }
  catch (e) { check('測試執行不應丟例外', false, e.stack); }
  finally {
    try { ws && ws.close(); } catch {}
    if (child) { child.kill(); await sleep(300); }
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
    process.exit(failed ? 1 : 0);
  }
})();
