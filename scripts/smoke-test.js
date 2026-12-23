// M1 後端冒煙測試：需先啟動伺服器（node server/index.js）。用法：node scripts/smoke-test.js
const WebSocket = require('ws');
const http = require('http');
const PORT = process.env.AGENT_OFFICE_PORT || 4317;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

function rawStatus(opts) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, ...opts }, (res) => { res.resume(); resolve(res.statusCode); });
    req.on('error', () => resolve('error')); req.end();
  });
}

(async () => {
  // 1. 安全：錯誤的 Origin / Host / token 都要被擋
  const bad = await new Promise((resolve) => {
    const ws = new WebSocket(URL, { headers: { Origin: 'http://evil.example.com' } });
    ws.on('open', () => resolve('opened')); ws.on('error', () => resolve('rejected')); ws.on('unexpected-response', () => resolve('rejected'));
  });
  check('陌生 Origin 的 WebSocket 被拒絕', bad === 'rejected');
  check('錯誤 Host 的 HTTP 被拒絕(403)', (await rawStatus({ path: '/', headers: { Host: 'evil.example.com' } })) === 403);
  check('沒有 token 的 /hook 被拒絕(403)', (await rawStatus({ path: '/hook', method: 'POST' })) === 403);

  check('不合法網址(/%)回 400，不會讓伺服器當掉', (await rawStatus({ path: '/%' })) === 400);
  check('用 ../ 跳出 dist 目錄被擋', [403, 404].includes(await rawStatus({ path: '/..%2fpackage.json' })) || [403, 404].includes(await rawStatus({ path: '/../package.json' })));
  check('伺服器之後仍能正常回應', (await rawStatus({ path: '/' })) === 200);

  // 2. 連線、建立 agent
  const ws = new WebSocket(URL, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  let state = null, out = '', created = null, rolesMsg = null, err = null;
  ws.on('message', (raw) => {
    const m = JSON.parse(raw);
    if (m.t === 'state') state = m; if (m.t === 'out') out += m.data;
    if (m.t === 'created') created = m.id; if (m.t === 'roles') rolesMsg = m; if (m.t === 'error') err = m.message;
  });
  await new Promise((r) => ws.on('open', r)); await sleep(300);
  check('收到專案清單', state && state.projects.length >= 1, `(${state?.projects.map((p) => p.name)})`);

  const proj = state.projects[0];
  ws.send(JSON.stringify({ t: 'roles', projectId: proj.id })); await sleep(300);
  check('角色清單含 coder、tester', rolesMsg && ['coder', 'tester'].every((n) => rolesMsg.roles.some((r) => r.name === n)), `(${rolesMsg?.roles.map((r) => r.name)})`);

  ws.send(JSON.stringify({ t: 'createAgent', projectId: proj.id, role: '' }));
  await sleep(8000);
  check('agent 建立成功', !!created, err || '');
  check('終端機有收到 Claude Code 畫面', /Claude Code/.test(out), `(${out.length} 字元)`);
  const a = state.agents.find((x) => x.id === created);
  check('hooks 回報：SessionStart → 狀態變 idle', a && a.status === 'idle', `(目前：${a?.status})`);

  // 3. 送出 slash 指令，確認互動輸入有效（/help 不呼叫模型，不花費）
  out = ''; ws.send(JSON.stringify({ t: 'in', id: created, data: '/help' })); await sleep(500);
  ws.send(JSON.stringify({ t: 'in', id: created, data: '\r' })); await sleep(2500);
  check('互動輸入：/help 有回應', /shortcuts|commands|help/i.test(out), `(${out.length} 字元)`);

  // 4. 另一個連線重連，要能重播畫面
  const ws2 = new WebSocket(URL, { headers: { Origin: `http://localhost:${PORT}` } });
  let replay = ''; ws2.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'replay') replay += m.data; });
  await new Promise((r) => ws2.on('open', r)); await sleep(500);
  check('重新連線能重播終端機畫面', replay.length > 1000, `(${replay.length} 字元)`);
  ws2.close();

  // 5. 刪除 agent
  ws.send(JSON.stringify({ t: 'removeAgent', id: created })); await sleep(1500);
  check('刪除後 agent 從清單消失', !state.agents.some((x) => x.id === created));
  ws.close();
  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過'); process.exit(failed ? 1 : 0);
})();
