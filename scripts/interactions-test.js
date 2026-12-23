// 互動紀錄（#15，來源①：士兵）伺服器測試。用法：npm run test:interactions
// 自己啟動伺服器（專屬埠 4681、暫存資料目錄、暫存 HOME），不碰 4317、不碰真實 ~/.claude、不寫 worktree 的 data。
// 以 POST /hook 的 SubagentStart／SubagentStop 假事件驅動，從 WebSocket 的 state 廣播驗證 interactions[]。
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const PORT = 4681;
const KEEP_MAX = 3, KEEP_MS = 2500; // 伺服器以環境變數覆寫保留規則，測試才能快速驗證（正式預設 10 筆、60 秒）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ia-'));
const dirs = { data: path.join(tmp, 'data'), runtime: path.join(tmp, 'runtime'), home: path.join(tmp, 'home'), projA: path.join(tmp, 'projA'), projB: path.join(tmp, 'projB'), guest: path.join(tmp, 'guest') };
for (const d of [dirs.home, dirs.projA, dirs.projB, dirs.guest]) fs.mkdirSync(d, { recursive: true });
let failed = 0;
const check = (n, ok, x = '') => { console.log(`${ok ? '通過' : '失敗'}  ${n} ${ok ? '' : x}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(40); } }

let child, ws, token, state = { projects: [], agents: [], interactions: [] }, rawAll = '';
function startServer() {
  child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dirs.data, AGENT_OFFICE_RUNTIME_DIR: dirs.runtime, USERPROFILE: dirs.home, HOME: dirs.home, AGENT_OFFICE_INTERACTIONS_KEEP_MAX: String(KEEP_MAX), AGENT_OFFICE_INTERACTIONS_KEEP_MS: String(KEEP_MS) },
  });
  child.stdout.on('data', () => {}); child.stderr.on('data', () => {});
}
async function connect() {
  const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dirs.runtime, 'server.json'), 'utf8')); } catch { return null; } }, 10000);
  if (!info) return false;
  token = info.token;
  ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  ws.on('message', (raw) => { rawAll += String(raw); const m = JSON.parse(raw); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r));
  return until(() => (state.projects.length ? true : null)); // 等第一份 state
}
function post(body) {
  return new Promise((res, rej) => {
    const req = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
    req.on('error', rej); req.end(JSON.stringify(body));
  });
}
const ev = (sid, cwd, event, extra = {}) => post({ session_id: sid, cwd, event, ...extra });
const start = (sid, cwd, aid, type, extra) => ev(sid, cwd, 'SubagentStart', { agent_id: aid, agent_type: type, ...extra });
const stop = (sid, cwd, aid, type) => ev(sid, cwd, 'SubagentStop', { agent_id: aid, agent_type: type });
const ias = () => state.interactions || [];
const active = () => ias().filter((i) => i.endedAt === null);
const waitIa = (fn, ms) => until(() => (fn(ias()) ? ias() : null), ms);

// ---- 純模組：用可控的時鐘驗證排序與保留規則（快、確定）----
function unitTests() {
  const { Interactions } = require('../server/interactions');
  let t = 1000;
  const mk = (o = {}) => new Interactions({ keepMax: 2, keepMs: 100, now: () => t, ...o });
  const A = (subs, extra = {}) => ({ id: 'a1', projectId: 'p1', subagents: subs, ...extra });
  const S = (id, type = 'Explore') => ({ id, type, tool: 'Read' });

  let m = mk();
  check('單元：沒有士兵 → 沒有互動', m.sync([A([])]) === false && m.list().length === 0);
  check('單元：出現士兵 → 建立一筆並回報有變動', m.sync([A([S('s1')])]) === true && m.list().length === 1);
  const r = m.list()[0];
  check('單元：欄位完整且只有白名單欄位', JSON.stringify(Object.keys(r).sort()) === JSON.stringify(['confidence', 'endedAt', 'id', 'initiatorId', 'projectId', 'source', 'sourceRef', 'startedAt', 'target', 'type'].sort()) && r.type === 'soldier' && r.source === 'hook-subagent' && r.confidence === 'certain' && r.initiatorId === 'a1' && r.target.kind === 'soldier' && r.target.label === 'Explore' && r.startedAt === 1000 && r.endedAt === null && r.projectId === 'p1', JSON.stringify(r));
  check('單元：狀態沒變 → 不回報變動、不重複建立（同 id 重複 Start）', m.sync([A([S('s1')])]) === false && m.list().length === 1);
  t = 1500; m.sync([A([])]);
  check('單元：士兵消失 → endedAt 設為當時時間、仍在清單（剛結束）', m.list().length === 1 && m.list()[0].endedAt === 1500, JSON.stringify(m.list()));
  t = 1550; m.sync([A([S('s1')])]);
  check('單元：同 id 再次出現 → 是新的一筆（舊的保留為剛結束）', m.list().length === 2 && m.list().filter((i) => i.endedAt === null).length === 1);
  t = 1560; m.sync([A([S('s1'), S('s2', 'Plan')])]);
  check('單元：進行中的排在最前（依開始時間），其後是剛結束', m.list().map((i) => i.endedAt === null).join() === 'true,true,false', JSON.stringify(m.list().map((i) => [i.target.label, i.startedAt, i.endedAt])));
  t = 1600; m.sync([A([])]);
  t = 1610; m.sync([A([S('x1'), S('x2'), S('x3'), S('x4'), S('x5')])]);
  check('單元：進行中的永遠保留，不受筆數上限影響（5 筆進行中）', m.list().filter((i) => i.endedAt === null).length === 5);
  t = 1620; m.sync([A([])]);
  check('單元：結束後只保留最近 keepMax=2 筆（其餘最舊的被丟掉）', m.list().length === 2 && m.list().every((i) => i.endedAt === 1620 || i.endedAt === 1600), JSON.stringify(m.list().map((i) => i.endedAt)));
  t = 1621; check('單元：prune 在保留期內不動', m.prune() === false && m.list().length === 2);
  t = 1620 + 101; check('單元：超過 keepMs 的剛結束紀錄被清掉（prune 回報有變動）', m.prune() === true && m.list().length === 0);

  m = mk();
  m.sync([A([S('s1')]), { id: 'a2', projectId: null, subagents: [S('t1', 'Plan')] }]);
  t = 1700; m.sync([A([S('s1')]), { id: 'a2', projectId: null, subagents: [] }]);
  m.sync([A([S('s1')])]); // a2 整個不見了（被移除）
  check('單元：發起者被移除 → 它的進行中與剛結束紀錄一併消失；別人不受影響', m.list().length === 1 && m.list()[0].initiatorId === 'a1', JSON.stringify(m.list()));
  m.sync([A([S('s1')], { projectId: 'p9' })]);
  check('單元：發起者所在房子變了 → 進行中的紀錄跟著更新 projectId', m.list()[0].projectId === 'p9');
  m.sync([A([])]);
  check('單元：發起者還在、士兵清空（例如 session 重新開始）→ 正常結束、保留為剛結束', m.list().length === 1 && m.list()[0].endedAt !== null);

  m = mk();
  m.sync([A([{ id: 's1', type: 'x'.repeat(300), tool: 'Bash', prompt: 'SECRET', message: 'SECRET' }])]);
  check('單元：對象文字限長 60 字，且紀錄不帶 tool／prompt 等其他欄位', m.list()[0].target.label.length === 60 && !JSON.stringify(m.list()).includes('SECRET') && !('tool' in m.list()[0].target), JSON.stringify(m.list()[0]));
  const lab = (type) => { const mm = mk(); mm.sync([A([{ id: 's1', type }])]); return mm.list()[0].target.label; };
  check('單元：正常的種類原樣保留（Explore、general-purpose、feature-dev:code-reviewer、plugin:agent）', ['Explore', 'general-purpose', 'feature-dev:code-reviewer', 'a:b-c_d'].every((x) => lab(x) === x), JSON.stringify(['Explore', 'general-purpose', 'feature-dev:code-reviewer'].map(lab)));
  const badLabels = ['C:\\Users\\Bob\\proj', 'D:/work/x', '/Users/bob/x', '/home/amy/y', 'bob@example.com', 'agent-bob@example.com', 'a/b', 'a\\b'];
  check('單元：含路徑樣式或 email 樣式的種類 → 改為 subagent（不含原文）', badLabels.every((x) => lab(x) === 'subagent'), JSON.stringify(badLabels.map(lab)));
  m = mk(); m.sync([A([{ id: 's1', type: '', tool: '' }])]);
  check('單元：沒有種類 → 對象文字退回 subagent', m.list()[0].target.label === 'subagent');
  check('單元：list() 回傳複本，改它不影響內部', (() => { const l = m.list(); l[0].endedAt = 5; l.length = 0; return m.list().length === 1 && m.list()[0].endedAt === null; })());
  // #17：跨房訊息互動的逾時比同房長（一趟跨房來回＋回報約 53～59 秒）
  {
    const mm = new Interactions({ now: () => t, msgMinMs: 0 }); // 預設逾時：同房 30 秒、跨房 60 秒
    const ag = (id, pid) => ({ id, name: id, projectId: pid });
    t = 100000;
    mm.startMessage(ag('x1', 'pA'), ag('x2', 'pA'), 'certain'); // 同房
    mm.startMessage(ag('y1', 'pA'), ag('y2', 'pB'), 'certain'); // 跨房
    const live = () => mm.list().filter((i) => i.endedAt === null).map((i) => i.initiatorId).sort().join(',');
    t = 100000 + 29_900; mm.tick();
    check('單元：逾時前（29.9 秒）同房與跨房都還在進行中', live() === 'x1,y1', live());
    t = 100000 + 30_100; mm.tick();
    check('單元：30 秒後同房結束、跨房仍在進行中', live() === 'y1', live());
    t = 100000 + 59_900; mm.tick();
    check('單元：59.9 秒跨房仍在進行中', live() === 'y1', live());
    t = 100000 + 60_100; mm.tick();
    check('單元：60 秒後跨房結束', live() === '', live());
    const m2 = new Interactions({ now: () => t, msgMinMs: 0, msgTimeoutMs: 1000 }); // 只覆寫同房逾時：跨房仍是 60 秒預設
    t = 200000; m2.startMessage(ag('y1', 'pA'), ag('y2', 'pB'), 'certain'); t = 200000 + 5000; m2.tick();
    check('單元：只覆寫同房逾時（1 秒）時，跨房逾時仍是 60 秒預設', m2.list().filter((i) => i.endedAt === null).length === 1);
    const m3 = new Interactions({ now: () => t, msgMinMs: 0, msgTimeoutMs: 1000, crossMsgTimeoutMs: 2000 });
    t = 300000; m3.startMessage(ag('y1', 'pA'), ag('y2', 'pB'), 'certain'); t = 300000 + 2500; m3.tick();
    check('單元：crossMsgTimeoutMs 可覆寫跨房逾時', m3.list().filter((i) => i.endedAt === null).length === 0);
  }
}

async function main() {
  startServer();
  if (!(await connect())) { check('伺服器啟動', false); return; }
  check('廣播的 state 含 interactions[]（一開始是空的）', Array.isArray(state.interactions) && state.interactions.length === 0, JSON.stringify(state.interactions));
  ws.send(JSON.stringify({ t: 'addProject', path: dirs.projA, name: 'projA' }));
  ws.send(JSON.stringify({ t: 'addProject', path: dirs.projB, name: 'projB' }));
  await until(() => (state.projects.some((p) => p.name === 'projA') && state.projects.some((p) => p.name === 'projB') ? true : null));
  const PA = state.projects.find((p) => p.name === 'projA'), PB = state.projects.find((p) => p.name === 'projB');

  // ---- 建立、結束 ----
  await ev('ia-1', dirs.projA, 'SessionStart');
  await start('ia-1', dirs.projA, 'sa-1', 'Explore');
  let l = await waitIa((x) => x.length === 1);
  const r1 = l && l[0];
  check('SubagentStart → 出現一筆互動，欄位正確', !!r1 && r1.type === 'soldier' && r1.source === 'hook-subagent' && r1.confidence === 'certain' && r1.initiatorId === 'ext:ia-1' && r1.target.kind === 'soldier' && r1.target.label === 'Explore' && r1.projectId === PA.id && r1.endedAt === null && Number.isFinite(r1.startedAt) && typeof r1.id === 'string' && r1.id, JSON.stringify(l));
  check('發起者 id 對得上 state.agents 裡的 agent', !!r1 && state.agents.some((a) => a.id === r1.initiatorId));
  await stop('ia-1', dirs.projA, 'sa-1', 'Explore');
  l = await waitIa((x) => x.length === 1 && x[0].endedAt !== null);
  check('SubagentStop → 同一筆結束（endedAt 有值、id 不變），保留為剛結束', !!l && l[0].id === r1.id && l[0].endedAt >= l[0].startedAt, JSON.stringify(l));
  check('結束的互動不算進行中', active().length === 0);
  await stop('ia-1', dirs.projA, 'never-started', 'Explore');
  await sleep(250);
  check('沒有對應 Start 的 Stop → 不產生任何新紀錄', ias().length === 1, JSON.stringify(ias()));

  // ---- 同一發起者多個士兵、重複 Start ----
  await start('ia-1', dirs.projA, 'm-1', 'Explore');
  await start('ia-1', dirs.projA, 'm-2', 'general-purpose');
  await start('ia-1', dirs.projA, 'm-1', 'Explore'); // 重複 Start：不能多一筆
  l = await waitIa((x) => x.filter((i) => i.endedAt === null).length === 2);
  check('同一發起者 2 個士兵 → 2 筆進行中（重複 Start 不多出一筆），各有自己的 id 與種類', !!l && active().length === 2 && new Set(active().map((i) => i.id)).size === 2 && active().map((i) => i.target.label).sort().join() === 'Explore,general-purpose', JSON.stringify(active()));
  check('同一發起者的互動，發起者相同、所在房子相同', active().every((i) => i.initiatorId === 'ext:ia-1' && i.projectId === PA.id));
  check('進行中的依開始時間排列', active()[0].startedAt <= active()[1].startedAt);
  await stop('ia-1', dirs.projA, 'm-1', 'Explore');
  l = await waitIa((x) => x.filter((i) => i.endedAt === null).length === 1);
  check('只結束其中一個士兵 → 另一個仍進行中', !!l && active()[0].target.label === 'general-purpose', JSON.stringify(active()));

  // ---- 多個發起者（不同房子）、訪客區（沒有房子）----
  await ev('ia-2', dirs.projB, 'SessionStart');
  await start('ia-2', dirs.projB, 'sb-1', 'Plan');
  await ev('ia-3', dirs.guest, 'SessionStart');
  await start('ia-3', dirs.guest, 'sg-1', 'Explore');
  l = await waitIa((x) => x.filter((i) => i.endedAt === null).length === 3);
  const byInit = (id) => active().find((i) => i.initiatorId === id);
  check('多個發起者：各自一筆，所在房子分別是 projA／projB／null（訪客區）', !!l && byInit('ext:ia-1')?.projectId === PA.id && byInit('ext:ia-2')?.projectId === PB.id && byInit('ext:ia-3')?.projectId === null, JSON.stringify(active()));

  // ---- 移除專案：外部 session 變成訪客區，進行中互動的 projectId 立即變 null ----
  {
    const dirC = path.join(tmp, 'projC'); fs.mkdirSync(dirC);
    ws.send(JSON.stringify({ t: 'addProject', path: dirC, name: 'projC' }));
    const PC = await until(() => state.projects.find((p) => p.name === 'projC'));
    await ev('ia-7', dirC, 'SessionStart'); await start('ia-7', dirC, 'sp-1', 'Explore');
    await waitIa((x) => x.some((i) => i.initiatorId === 'ext:ia-7' && i.projectId === PC.id));
    ws.send(JSON.stringify({ t: 'removeProject', id: PC.id }));
    l = await waitIa((x) => x.some((i) => i.initiatorId === 'ext:ia-7' && i.projectId === null), 4000);
    check('移除專案後，下一份 state 的互動 projectId 立即變 null（外部 session 變訪客區）', !!l, JSON.stringify(ias().filter((i) => i.initiatorId === 'ext:ia-7')));
    await ev('ia-7', dirC, 'SessionEnd');
    await waitIa((x) => !x.some((i) => i.initiatorId === 'ext:ia-7'));
  }

  // ---- 不記錄對話內容 ----
  const SECRET = 'TOP-SECRET-PROMPT-TEXT';
  await ev('ia-4', dirs.projA, 'SessionStart');
  await start('ia-4', dirs.projA, 'sx-1', 'Explore', { prompt: SECRET, message: SECRET, command: SECRET, last_assistant_message: SECRET, description: SECRET, transcript_path: SECRET, tool_input: { command: SECRET } });
  await waitIa((x) => x.some((i) => i.initiatorId === 'ext:ia-4'));
  await stop('ia-4', dirs.projA, 'sx-1', 'Explore');
  l = await waitIa((x) => x.some((i) => i.initiatorId === 'ext:ia-4' && i.endedAt !== null));
  const mine4 = ias().find((i) => i.initiatorId === 'ext:ia-4');
  check('帶 prompt／message／command 等欄位的事件 → 互動紀錄只有白名單欄位', !!mine4 && JSON.stringify(Object.keys(mine4).sort()) === JSON.stringify(['confidence', 'endedAt', 'id', 'initiatorId', 'projectId', 'source', 'sourceRef', 'startedAt', 'target', 'type'].sort()) && JSON.stringify(Object.keys(mine4.target).sort()) === '["kind","label"]', JSON.stringify(mine4));
  check('從伺服器收到的所有廣播（state、dormant 等）都不含那串對話內容', !rawAll.includes(SECRET), '廣播中出現了機密字串');

  // ---- 對象文字限長 ----
  await start('ia-4', dirs.projA, 'sx-2', 'L'.repeat(200));
  l = await waitIa((x) => x.some((i) => i.target.label.startsWith('LLL')));
  check('超長的士兵種類 → 對象文字限長 60 字', !!l && ias().find((i) => i.target.label.startsWith('LLL')).target.label.length === 60);
  await stop('ia-4', dirs.projA, 'sx-2', 'L');

  // ---- 發起者被移除（外部 session 結束）----
  await ev('ia-5', dirs.projB, 'SessionStart');
  await start('ia-5', dirs.projB, 'sr-1', 'Explore'); // 進行中，隨後整個 session 結束
  await start('ia-5', dirs.projB, 'sr-2', 'Plan'); await stop('ia-5', dirs.projB, 'sr-2', 'Plan'); // 已結束的剛結束紀錄
  await waitIa((x) => x.filter((i) => i.initiatorId === 'ext:ia-5').length === 2);
  await ev('ia-5', dirs.projB, 'SessionEnd');
  l = await waitIa((x) => !x.some((i) => i.initiatorId === 'ext:ia-5'));
  check('發起者被移除（SessionEnd）→ 它的進行中與剛結束紀錄一起消失', !!l, JSON.stringify(ias().filter((i) => i.initiatorId === 'ext:ia-5')));
  check('發起者被移除不影響其他發起者的進行中互動', byInit('ext:ia-2') && byInit('ext:ia-3'));

  // ---- session 重新開始（SessionStart 清空士兵）→ 正常結束，不是消失 ----
  await ev('ia-2', dirs.projB, 'SessionStart');
  l = await waitIa((x) => x.some((i) => i.initiatorId === 'ext:ia-2' && i.endedAt !== null));
  check('發起者還在、SessionStart 清空士兵 → 該互動正常結束並保留為剛結束', !!l && !ias().some((i) => i.initiatorId === 'ext:ia-2' && i.endedAt === null));

  // ---- 保留筆數與保留秒數（伺服器以環境變數設為 3 筆、2.5 秒）----
  await sleep(KEEP_MS + 1500); // 先讓前面所有「剛結束」自然過期
  await waitIa((x) => x.every((i) => i.endedAt === null), 4000);
  const endedNow = ias().filter((i) => i.endedAt !== null);
  check(`超過保留秒數（${KEEP_MS} ms）的「剛結束」紀錄自動消失`, endedNow.length === 0, JSON.stringify(endedNow));
  await ev('ia-6', dirs.projA, 'SessionStart');
  for (let i = 1; i <= 5; i++) await start('ia-6', dirs.projA, `k-${i}`, `T${i}`);
  l = await waitIa((x) => x.filter((i) => i.initiatorId === 'ext:ia-6' && i.endedAt === null).length === 5);
  check('進行中的不受筆數上限影響（同時 5 筆進行中）', !!l);
  for (let i = 1; i <= 5; i++) { await stop('ia-6', dirs.projA, `k-${i}`, `T${i}`); await sleep(15); }
  l = await waitIa((x) => x.filter((i) => i.initiatorId === 'ext:ia-6' && i.endedAt !== null).length >= 1 && !x.some((i) => i.initiatorId === 'ext:ia-6' && i.endedAt === null));
  const kept = ias().filter((i) => i.initiatorId === 'ext:ia-6' && i.endedAt !== null);
  check(`5 筆都結束後只保留最近 ${KEEP_MAX} 筆（最舊的被丟掉）：剩 T3、T4、T5`, kept.length === KEEP_MAX && kept.map((i) => i.target.label).sort().join() === 'T3,T4,T5', JSON.stringify(kept.map((i) => i.target.label)));
  await sleep(KEEP_MS + 1500);
  check('保留期過後也被清掉', !ias().some((i) => i.initiatorId === 'ext:ia-6'), JSON.stringify(ias()));

  // ---- 新連線拿到目前的 interactions；現有訊息欄位沒被破壞 ----
  const ws2 = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  let first = null; ws2.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state' && !first) first = m; });
  await new Promise((r) => ws2.on('open', r));
  await until(() => first);
  check('新連線的第一份 state：含 interactions（目前進行中的 2 筆：ia-1 的 general-purpose、ia-3 訪客區）且 projects／agents 照舊', !!first && first.interactions.filter((i) => i.endedAt === null).length === 2 && Array.isArray(first.projects) && Array.isArray(first.agents) && first.agents.every((a) => Array.isArray(a.subagents)), JSON.stringify(first && first.interactions));
  ws2.close();

  // ---- 伺服器重啟：進行中的互動消失（士兵本來就只存在記憶體），不會誤留「永遠進行中」----
  check('重啟前：還有進行中的互動', active().length === 2, JSON.stringify(active()));
  try { ws.close(); } catch {}
  child.kill(); await sleep(600);
  try { fs.unlinkSync(path.join(dirs.runtime, 'server.json')); } catch {}
  startServer();
  state = { projects: [], agents: [], interactions: [] };
  const up = await connect();
  check('重啟後：伺服器回來，interactions 是空的（進行中的互動隨記憶體消失，不寫入硬碟）', up && Array.isArray(state.interactions) && state.interactions.length === 0, JSON.stringify(state.interactions));
  check('重啟後：資料目錄裡沒有任何互動紀錄檔（不持久化）', !fs.readdirSync(dirs.data).some((f) => /interaction/i.test(f)), fs.readdirSync(dirs.data).join());
}

(async () => {
  try { unitTests(); await main(); }
  catch (e) { check('測試執行不應丟例外', false, e.stack); }
  finally {
    try { ws && ws.close(); } catch {}
    if (child) { child.kill(); await sleep(300); }
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
    process.exit(failed ? 1 : 0);
  }
})();
