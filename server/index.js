// agent-office 伺服器：只聽 127.0.0.1。HTTP 提供前端與 hook 接收，WebSocket 傳終端機與狀態。
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const cfg = require('./config');
const projects = require('./projects');
const roles = require('./roles');
const settings = require('./settings');
const { AgentManager, norm } = require('./agents');
const scanner = require('./scanner');
const transcripts = require('./transcripts');
const namesStore = require('./names');
const denylist = require('./denylist');
const rolekinds = require('./rolekinds');
const stopfailure = require('./stopfailure');
const sysinfo = require('./sysinfo');
const { Interactions } = require('./interactions');
const sendmessage = require('./sendmessage');
const KINDS_FILE = path.join(cfg.DATA_DIR, 'role-kinds.json');
const kinds = rolekinds.load(KINDS_FILE);
if (!fs.existsSync(KINDS_FILE)) { // 第一次：coder、tester 是照士兵設計的（描述寫「由主對話派工」），預設標成士兵；之後可在設定面板改
  for (const id of ['coder', 'tester']) if (fs.existsSync(path.join(require('os').homedir(), '.claude', 'agents', id + '.md'))) kinds['global:' + id] = 'soldier';
  fs.mkdirSync(cfg.DATA_DIR, { recursive: true }); fs.writeFileSync(KINDS_FILE, JSON.stringify(kinds, null, 2));
}
const withKind = (list, projectId) => list.map((r) => ({ ...r, kind: kinds[rolekinds.keyOf(r.source, projectId, r.id)] || 'both' }));
const ROLE_BACKUPS = path.join(cfg.DATA_DIR, 'role-backups');
const NAMES_FILE = path.join(cfg.DATA_DIR, 'names.json');
const names = namesStore.load(NAMES_FILE);

const RECENT_MS = 15 * 60_000; // 最近 15 分鐘有更新的對話，可能正在使用中，不允許從面板刪除

const token = crypto.randomBytes(24).toString('hex'); // 本次執行專用，hook 回報時要帶
const projectList = projects.load();
const manager = new AgentManager({
  settingsFile: settings.build(),
  port: cfg.PORT,
  token,
  persistFile: path.join(cfg.DATA_DIR, 'agents.json'),
  getProject: (id) => projectList.find((p) => p.id === id),
  // 外部 session 依資料夾歸到最深（最長路徑）的已登錄專案；對不上的放訪客區
  matchProject: (cwd) => {
    const c = norm(cwd);
    return projectList
      .filter((p) => c === norm(p.path) || c.startsWith(norm(p.path) + path.sep))
      .sort((a, b) => b.path.length - a.path.length)[0];
  },
});

// 防止別的網站（或 DNS rebinding）連到本機伺服器：Host 必須是本機位址
const ALLOWED_HOSTS = new Set([`127.0.0.1:${cfg.PORT}`, `localhost:${cfg.PORT}`]);
const hostOk = (req) => ALLOWED_HOSTS.has(req.headers.host || '');
const originOk = (req) => ALLOWED_HOSTS.has((req.headers.origin || '').replace(/^https?:\/\//, ''));

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.map': 'application/json' };

const server = http.createServer((req, res) => {
  if (!hostOk(req)) return void res.writeHead(403).end('forbidden');

  if (req.method === 'POST' && req.url === '/hook') {
    if (req.headers['x-office-token'] !== token) return void res.writeHead(403).end();
    let body = '';
    req.on('data', (c) => {
      body += c;
      if (body.length > 100_000) req.destroy();
    });
    req.on('end', () => {
      try {
        const e = JSON.parse(body);
        const str = (v) => (typeof v === 'string' ? v.slice(0, 500) : '');
        const ev = { id: str(e.id), session_id: str(e.session_id), cwd: str(e.cwd), event: str(e.event), tool: str(e.tool), notification_type: str(e.notification_type), agent_id: str(e.agent_id), agent_type: str(e.agent_type), preferred_desk: e.preferred_desk };
        if (ev.event === 'StopFailure') {
          // 錯誤類型：同時支援 error 與 error_type（尚未用真實 payload 驗證）；原始樣本只記白名單欄位
          ev.error = stopfailure.classify(stopfailure.pickError({ error: str(e.error), error_type: str(e.error_type) }));
          stopfailure.recordSample(cfg.DATA_DIR, { error: e.error, error_type: e.error_type, payload_keys: e.payload_keys });
        }
        const newExternal = !ev.id && !!ev.session_id && !manager.externals.has(ev.session_id); // 新出現的外部 session（#18 時間推測用；要在 applyHook 之前判斷）
        manager.applyHook(ev);
        // SendMessage 互動（#16）：只用收件人識別字串與鍵名；e 裡的其他欄位（訊息內容、摘要、tool_input…）完全不讀
        onSendMessageHook(ev, { recipient: e.recipient, recipient_keys: e.recipient_keys, recipient_field: e.recipient_field });
        // 指令互動（#18）：只用 hook 在本機比對出的專案 id（touched_projects）；指令文字與路徑文字 hook 根本不送，這裡也完全不讀
        onCommandHook(ev, e.touched_projects, newExternal);
      } catch {}
      res.writeHead(204).end();
    });
    return;
  }

  if (req.method !== 'GET') return void res.writeHead(405).end();
  let urlPath;
  try {
    urlPath = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  } catch {
    return void res.writeHead(400).end('bad request'); // 例如網址含不合法的 %，不能讓伺服器當掉
  }
  const file = path.join(cfg.DIST_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (file !== cfg.DIST_DIR && !file.startsWith(cfg.DIST_DIR + path.sep)) return void res.writeHead(403).end(); // 擋 ../ 跳出目錄
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    if (urlPath !== '/') return void res.writeHead(404).end('not found');
    return void res.writeHead(503).end('前端尚未建置，請先執行 npm run build');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});

const wss = new WebSocketServer({ noServer: true, maxPayload: 1_000_000 });
server.on('upgrade', (req, socket, head) => {
  if (!hostOk(req) || !originOk(req)) {
    socket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
    return socket.destroy();
  }
  wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
});

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (msg) => wss.clients.forEach((ws) => send(ws, msg));
// 互動紀錄（#15，docs/27）：「剛結束」預設保留 10 筆、60 秒；環境變數可覆寫（測試用）。進行中的永遠保留，只存記憶體。
const envNum = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 ? v : d; };
const interactions = new Interactions({ keepMax: envNum('AGENT_OFFICE_INTERACTIONS_KEEP_MAX', 10), keepMs: envNum('AGENT_OFFICE_INTERACTIONS_KEEP_MS', 60_000), msgMinMs: envNum('AGENT_OFFICE_MSG_MIN_MS', 4000), msgTimeoutMs: envNum('AGENT_OFFICE_MSG_TIMEOUT_MS', 30_000), crossMsgTimeoutMs: envNum('AGENT_OFFICE_MSG_TIMEOUT_CROSS_MS', envNum('AGENT_OFFICE_MSG_TIMEOUT_MS', 60_000)), cmdMinMs: envNum('AGENT_OFFICE_CMD_MIN_MS', envNum('AGENT_OFFICE_MSG_MIN_MS', 4000)), cmdTimeoutMs: envNum('AGENT_OFFICE_CMD_TIMEOUT_MS', 60_000) }); // 跨房預設 60 秒；只設了 MSG_TIMEOUT_MS（測試用）時跨房跟著它，不會比同房更寬鬆
const imeta = { unresolved: 0 }; // SendMessage 找不到收件人的累計次數（除錯用；只有數字，不含收件人字串；見 docs/28-sendmessage.md）
const END_EVENTS = new Set(['Stop', 'UserPromptSubmit', 'SessionStart', 'StopFailure']); // 發起者自己的這些事件＝這一輪結束，訊息互動隨之結束（過了最短時間才真的結束）
// 在 manager.applyHook 之後呼叫：ev 是已白名單化的事件；sm 是 hook 額外回報的收件人欄位（尚未清理）
function onSendMessageHook(ev, sm) {
  const initiatorId = ev.id || (ev.session_id ? `ext:${ev.session_id}` : '');
  if (!initiatorId) return;
  let changed = false;
  if (ev.event === 'PreToolUse' && ev.tool === 'SendMessage') {
    const list = manager.list(), initiator = list.find((a) => a.id === initiatorId);
    if (!initiator) return;
    const r = sendmessage.resolveRecipient(sm.recipient, initiator, list);
    sendmessage.recordSample(cfg.DATA_DIR, { recipient: sm.recipient, recipient_keys: sm.recipient_keys, recipient_field: sm.recipient_field, resolved: r.ok ? ((r.agent.projectId ?? null) === (initiator.projectId ?? null) && initiator.projectId != null ? 'same-house' : 'cross-house') : 'none' });
    if (!r.ok) { imeta.unresolved++; console.log(`[sendmessage] 找不到收件人（${r.reason}；累計 ${imeta.unresolved} 次）`); changed = true; }
    else {
      changed = interactions.startMessage(initiator, r.agent, r.confidence);
      interactions.requestEndBetween(r.agent.id, initiator.id); // 收件人回覆：對方先前發給我的那筆結束
    }
  } else if (!ev.agent_id && END_EVENTS.has(ev.event)) changed = interactions.requestEnd(initiatorId);
  if (changed || interactions.tick()) broadcast(stateMsg());
}
// ---- 指令互動（#18，docs/31-command-interactions.md）----
// ① 路徑比對（certain）：hook 在本機比對出「這個 Bash／檔案工具碰到哪些已登錄專案」，只送專案 id（touched_projects）。這裡只收存在於專案清單的 id、最多 5 個；發起者自己的專案不算。
// ② 時間推測（inferred）：發起者在 CMD_INFER_MS（預設 10 秒）內跑過 Bash，另一間房子剛好出現新的 session（SessionStart）；窗內有 ≥2 位候選發起者時不推測。
const CMD_INFER_MS = envNum('AGENT_OFFICE_CMD_INFER_MS', 10_000);
const lastBash = new Map(); // 發起者 id → 最近一次 PreToolUse(Bash) 的時間（只存時間，不存指令）
function onCommandHook(ev, touchedRaw, newExternal) {
  const initiatorId = ev.id || (ev.session_id ? `ext:${ev.session_id}` : '');
  if (!initiatorId) return;
  const t = Date.now();
  for (const [k, at] of lastBash) if (t - at > CMD_INFER_MS) lastBash.delete(k); // 過期的不留
  let changed = false;
  if (!ev.agent_id && END_EVENTS.has(ev.event)) lastBash.delete(initiatorId); // 這一輪結束：不再算「正在跑 Bash」
  if (ev.event === 'PreToolUse' && ev.tool === 'Bash') lastBash.set(initiatorId, t);
  if (ev.event === 'PreToolUse' && Array.isArray(touchedRaw) && touchedRaw.length) {
    const list = manager.list(), initiator = list.find((a) => a.id === initiatorId);
    if (initiator) {
      const seen = new Set();
      for (const id of touchedRaw.slice(0, 5)) {
        if (typeof id !== 'string' || seen.has(id)) continue; seen.add(id);
        const p = projectList.find((x) => x.id === id);
        if (p && interactions.startCommand(initiator, p, 'certain')) changed = true;
      }
    }
  }
  if (ev.event === 'SessionStart' && !ev.agent_id && (ev.id || newExternal)) { // 新 session（UI 啟動的 agent，或第一次看到的外部 session）
    const list = manager.list(), fresh = list.find((a) => a.id === initiatorId), tp = fresh && projectList.find((x) => x.id === fresh.projectId);
    if (tp) { // 候選發起者：窗內跑過 Bash、存在、且不在新 session 的房子。恰好一位才推測；≥2 位證據不足，不畫（N 對 1 無法判斷是誰）
      const cands = [];
      for (const [iid, at] of lastBash) {
        if (iid === initiatorId || t - at > CMD_INFER_MS) continue;
        const initiator = list.find((a) => a.id === iid);
        if (initiator && (initiator.projectId ?? null) !== tp.id) cands.push(initiator);
      }
      if (cands.length === 1 && interactions.startCommand(cands[0], tp, 'inferred')) changed = true;
    }
  }
  if (changed) broadcast(stateMsg());
}
const stateMsg = () => ({ t: 'state', projects: projectList, agents: manager.list(), interactions: interactions.list(), interactionStats: { ...imeta } });

// 本機 CPU／記憶體（只有數字）：每 2 秒取樣廣播；新連線先送最近一筆
const sampler = sysinfo.createSampler();
const tickSysinfo = () => broadcast(sampler.sample());
setTimeout(tickSysinfo, 500).unref(); // 啟動後很快有第一筆
setInterval(tickSysinfo, 2000).unref();

manager.on('change', () => { interactions.sync(manager.list(), projectList); broadcast(stateMsg()); });
setInterval(() => { if (interactions.prune()) broadcast(stateMsg()); }, 1000).unref(); // 「剛結束」過期後從清單消失
setInterval(() => { if (interactions.tick()) broadcast(stateMsg()); }, 250).unref(); // 訊息互動：待結束且過了最短時間、或逾時 → 結束
manager.on('output', (id, data) => broadcast({ t: 'out', id, data }));

wss.on('connection', (ws) => {
  send(ws, stateMsg());
  if (sampler.last()) send(ws, sampler.last());
  send(ws, { t: 'dormant', items: JSON.parse(lastDormant) });
  for (const a of manager.agents.values()) send(ws, { t: 'replay', id: a.id, data: a.buffer });

  ws.on('message', (raw) => {
    let m;
    try {
      m = JSON.parse(raw);
    } catch {
      return;
    }
    try {
      handle(ws, m);
    } catch (e) {
      send(ws, { t: 'error', message: e.message });
    }
  });
});

// 在掃描結果上標註：是否是某個 agent／外部 session 正在用的、是否最近才更新、已登錄成辦公室沒有
function annotate(groups) {
  const now = Date.now();
  const bySid = new Map();
  for (const a of manager.agents.values()) for (const sid of a.sessionIds) bySid.set(sid, `agent：${a.name}`);
  for (const a of manager.externals.values()) bySid.set(a.sessionId, '外部 session（VS Code 等）正在使用');
  for (const g of groups) {
    g.projectId = g.cwd ? projectList.find((p) => norm(p.path) === norm(g.cwd))?.id || null : null;
    for (const c of g.conversations) {
      c.owner = bySid.get(c.sessionId) || '';
      c.custom = !!names[c.sessionId]; // 自訂名稱蓋過原本標題
      if (c.custom) { c.origTitle = c.title; c.title = names[c.sessionId]; }
      const recent = now - c.mtime < RECENT_MS;
      c.deletable = !c.owner && !recent;
      c.blockedReason = c.owner ? (c.owner.startsWith('agent') ? `屬於 ${c.owner}，請從該 agent 的 ✕ 刪除` : c.owner) : recent ? '最近 15 分鐘內有更新，可能正在使用中' : '';
    }
  }
  return groups;
}

// 休眠指揮官：已登錄專案裡「沒有被任何 agent／外部 session 使用」的對話。
// 排除空的小對話（沒有提問、不到 20 KB）。最近 15 分鐘內有更新的標示 recent（可能在別處使用中，不能喚醒）。
function computeDormant() {
  const groups = annotate(scanner.scan(''));
  const now = Date.now(), items = [];
  for (const p of projectList) {
    const g = groups.find((x) => !x.approx && x.cwd && norm(x.cwd) === norm(p.path));
    if (!g) continue;
    for (const c of g.conversations.slice(0, 50)) {
      if (c.owner || (!c.title && c.bytes < 20 * 1024)) continue;
      items.push({ sessionId: c.sessionId, projectId: p.id, title: c.title, mtime: c.mtime, bytes: c.bytes, soldiers: c.soldiers, soldierTypes: c.soldierTypes, custom: c.custom, origTitle: c.origTitle || '', recent: now - c.mtime < RECENT_MS && !(released.has(c.sessionId) && c.mtime <= released.get(c.sessionId) + 15_000) });
    }
  }
  return items;
}
// 剛被「睡眠」的 agent 對話：結束程序時最後一次寫檔會讓修改時間變成「現在」，這是我們自己造成的，
// 不該被當成「別處正在使用」。記下釋放時間，修改時間在釋放後 15 秒內都不算「最近有更新」。
const released = new Map(); // sessionId → 釋放時間
let lastDormant = '[]';
function refreshDormant(force) {
  const json = JSON.stringify(computeDormant());
  if (json !== lastDormant || force) {
    lastDormant = json;
    broadcast({ t: 'dormant', items: JSON.parse(json) });
  }
}
setInterval(() => refreshDormant(false), 15_000).unref(); // 其他地方新增／刪除的對話也會跟上

function handle(ws, m) {
  switch (m.t) {
    case 'in':
      return manager.write(m.id, String(m.data));
    case 'resize':
      return manager.resize(m.id, m.cols, m.rows);
    case 'roles': {
      const p = projectList.find((x) => x.id === m.projectId);
      if (!p) throw new Error('找不到這個專案');
      return send(ws, { t: 'roles', projectId: p.id, roles: withKind(roles.list(p.path), p.id) });
    }
    // ---- M3 設定：全域禁止清單 ----
    case 'getDeny':
      return send(ws, { t: 'deny', rules: denylist.list() });
    case 'addDeny':
      denylist.add(m.rule, m.why);
      settings.build(); // 重新產生 agent 用的設定檔：之後啟動的 agent 會套用（已在執行的不受影響）
      return send(ws, { t: 'deny', rules: denylist.list(), changed: true });
    case 'removeDeny':
      denylist.remove(String(m.rule || ''));
      settings.build();
      return send(ws, { t: 'deny', rules: denylist.list(), changed: true });
    // ---- M3 設定：角色編輯（直接讀寫真正的 .md）----
    case 'roleList': {
      const p = m.scope === 'project' ? projectList.find((x) => x.id === m.projectId) : null;
      if (m.scope === 'project' && !p) throw new Error('找不到這個專案');
      return send(ws, { t: 'roleList', scope: m.scope, projectId: p?.id || '', roles: withKind(roles.listScope(m.scope, p?.path), p?.id) });
    }
    case 'roleGet': {
      const p = m.scope === 'project' ? projectList.find((x) => x.id === m.projectId) : null;
      const role = roles.read(m.scope, p?.path, String(m.name || ''));
      return send(ws, { t: 'roleData', role: { ...role, kind: kinds[rolekinds.keyOf(m.scope, p?.id, role.name)] || 'both' } });
    }
    case 'roleSave': {
      const p = m.scope === 'project' ? projectList.find((x) => x.id === m.projectId) : null;
      if (m.scope === 'project' && !p) throw new Error('找不到這個專案');
      roles.save(m.scope, p?.path, String(m.name || ''), m, { create: m.create === true, backupDir: ROLE_BACKUPS });
      rolekinds.set(KINDS_FILE, kinds, rolekinds.keyOf(m.scope, p?.id, String(m.name)), m.kind || 'both');
      return send(ws, { t: 'roleSaved', scope: m.scope, projectId: p?.id || '', name: m.name });
    }
    case 'roleDelete': {
      const p = m.scope === 'project' ? projectList.find((x) => x.id === m.projectId) : null;
      if (m.scope === 'project' && !p) throw new Error('找不到這個專案');
      if (m.confirm !== true) throw new Error('缺少確認');
      roles.remove(m.scope, p?.path, String(m.name || ''), { backupDir: ROLE_BACKUPS });
      rolekinds.drop(KINDS_FILE, kinds, rolekinds.keyOf(m.scope, p?.id, String(m.name)));
      return send(ws, { t: 'roleDeleted', scope: m.scope, projectId: p?.id || '', name: m.name });
    }
    case 'addProject':
      projects.add(projectList, m.path, m.name);
      broadcast(stateMsg());
      return refreshDormant(true);
    case 'removeProject': {
      if (manager.hasLive(m.id)) throw new Error('這個專案還有執行中的 agent，請先刪除它們');
      manager.removeByProject(m.id);
      projects.remove(projectList, m.id);
      interactions.sync(manager.list(), projectList); // 外部 session 會因此變成訪客區：互動的 projectId 立即更新
      broadcast(stateMsg());
      return refreshDormant(true);
    }
    case 'createAgent': {
      const p = projectList.find((x) => x.id === m.projectId);
      if (!p) throw new Error('找不到這個專案');
      const role = m.role ? String(m.role) : '';
      if (role && !roles.list(p.path).some((r) => r.name === role)) throw new Error(`找不到角色：${role}`);
      const a = manager.create({ project: p, role, name: m.name && String(m.name).trim(), preferredDesk: m.preferredDesk });
      send(ws, { t: 'created', id: a.id });
      return;
    }
    case 'removeAgent': { // 睡眠：結束程序、從清單移除，對話紀錄保留 → 會以「休眠指揮官」出現在房子裡
      const a = manager.agents.get(m.id);
      const sids = a ? [...a.sessionIds] : [];
      manager.remove(m.id);
      for (const sid of sids) released.set(sid, Date.now());
      refreshDormant(true);
      setTimeout(() => refreshDormant(true), 2000); // 程序結束後再算一次
      return;
    }
    case 'resumeAgent':
      return manager.resume(m.id);
    case 'listDir': {
      try {
        return send(ws, { t: 'dirList', ...scanner.listDir(m.path ? String(m.path) : '') });
      } catch (e) {
        throw new Error(`無法開啟資料夾：${e.code || e.message}`);
      }
    }
    case 'scan':
      return send(ws, { t: 'scanResult', folder: m.folder ? String(m.folder) : '', groups: annotate(scanner.scan(m.folder ? String(m.folder) : '')) });
    case 'registerFolders': {
      const added = [], skipped = [];
      for (const p of Array.isArray(m.paths) ? m.paths.slice(0, 200) : []) {
        try {
          added.push(projects.add(projectList, String(p)).name);
        } catch (e) {
          skipped.push(`${p}：${e.message}`);
        }
      }
      broadcast(stateMsg());
      refreshDormant(true);
      return send(ws, { t: 'registerResult', added, skipped });
    }
    case 'purgeConversations': {
      if (m.confirm !== true) throw new Error('刪除對話需要明確確認');
      const want = new Set(Array.isArray(m.sessionIds) ? m.sessionIds.filter((x) => typeof x === 'string') : []);
      const byId = new Map();
      for (const g of annotate(scanner.scan(''))) for (const c of g.conversations) byId.set(c.sessionId, c);
      const ok = [], refused = [];
      for (const sid of want) {
        const c = byId.get(sid);
        if (!c) refused.push(`${sid}：找不到`);
        else if (!c.deletable) refused.push(`${c.title || sid}：${c.blockedReason}`);
        else ok.push(sid);
      }
      const r = transcripts.remove(transcripts.targets(ok));
      refreshDormant(true);
      return send(ws, { t: 'convsPurged', requested: want.size, count: ok.length, ...r, refused });
    }
    case 'renameConversation': { // 改對話（休眠或面板列表中）的名稱；空白＝還原
      const sid = String(m.sessionId || '');
      const a = [...manager.agents.values()].find((x) => x.sessionId === sid);
      const clean = namesStore.set(NAMES_FILE, names, sid, m.name);
      if (a && clean) manager.rename(a.id, clean);
      broadcast(stateMsg());
      return refreshDormant(true);
    }
    case 'renameTitle': { // 永久改名：寫進 Claude 的對話（等同 /rename），`claude --resume` 清單與 VS Code 都會看到
      const sid = String(m.sessionId || '');
      const clean = String(m.name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100);
      if (!clean) throw new Error('永久改名不能留空');
      if (!transcripts.UUID.test(sid)) throw new Error('不是有效的對話 ID');
      const ext = [...manager.externals.values()].find((x) => x.sessionId === sid);
      if (ext) throw new Error('這段對話正被外部 session（例如 VS Code）使用，請在那邊用 /rename 改名。');
      const a = [...manager.agents.values()].find((x) => x.sessionId === sid);
      if (a && !a.exited && a.term) { // 執行中的 agent：交給 Claude 自己寫，最安全
        if (a.status !== 'idle') throw new Error('這個 agent 目前不是閒置狀態，請等它閒置（或先回覆它）再改名。');
        manager.write(a.id, `/rename ${clean}\r`);
      } else {
        const conv = scanner.scan('').flatMap((g) => g.conversations).find((c) => c.sessionId === sid);
        if (conv && Date.now() - conv.mtime < RECENT_MS) throw new Error('這段對話最近 15 分鐘內有更新，可能正在別處使用，暫時不能改。可以先設成暱稱。');
        transcripts.appendTitle(sid, clean);
      }
      if (a) manager.rename(a.id, clean);
      namesStore.set(NAMES_FILE, names, sid, ''); // 暱稱會蓋過永久名稱，所以一併清掉
      broadcast(stateMsg());
      refreshDormant(true);
      return send(ws, { t: 'titleRenamed', sessionId: sid, name: clean, viaClaude: !!(a && !a.exited && a.term) });
    }
    case 'renameAgent': { // 改 agent 的名稱；若它有對話 ID，同步成對話的自訂名稱，休眠後仍沿用
      const a = manager.rename(m.id, m.name);
      if (a.sessionId) namesStore.set(NAMES_FILE, names, a.sessionId, a.name);
      broadcast(stateMsg());
      return refreshDormant(true);
    }
    case 'wakeConversation': {
      const c = computeDormant().find((x) => x.sessionId === m.sessionId);
      if (!c) throw new Error('找不到這段休眠的對話（可能已被刪除，或已經被使用中）');
      if (c.recent && m.force !== true) throw new Error('這段對話最近 15 分鐘內有更新，可能正在別處（例如 VS Code）使用。同時開啟會互相衝突，所以不能喚醒。');
      const p = projectList.find((x) => x.id === c.projectId);
      const a = manager.createFromSession({ project: p, sessionId: c.sessionId, name: (c.title || '').slice(0, 16) || undefined });
      send(ws, { t: 'created', id: a.id });
      return refreshDormant(true);
    }
    case 'purgePreview':
      return send(ws, { t: 'purgePreview', ...manager.purgePreview(m.id) });
    case 'purgeAgent': {
      if (m.confirm !== true) throw new Error('徹底刪除需要明確確認');
      manager.purge(m.id).then((r) => { refreshDormant(true); broadcast({ t: 'purged', ...r }); }).catch((e) => send(ws, { t: 'error', message: e.message }));
      return;
    }
  }
}

server.listen(cfg.PORT, cfg.HOST, () => {
  lastDormant = JSON.stringify(computeDormant());
  fs.mkdirSync(cfg.RUNTIME_DIR, { recursive: true });
  fs.writeFileSync(path.join(cfg.RUNTIME_DIR, 'server.pid'), String(process.pid));
  // 讓全域 hooks（外部 session，沒有環境變數可用）知道要回報到哪裡
  fs.writeFileSync(path.join(cfg.RUNTIME_DIR, 'server.json'), JSON.stringify({ port: cfg.PORT, token }));
  console.log(`agent-office 已啟動：http://127.0.0.1:${cfg.PORT}  （只聽本機）`);
});
server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `port ${cfg.PORT} 已被使用，agent-office 可能已經在執行` : e.message);
  process.exit(1);
});

function shutdown() {
  manager.killAll();
  for (const f of ['server.pid', 'server.json']) {
    try {
      fs.unlinkSync(path.join(cfg.RUNTIME_DIR, f));
    } catch {}
  }
  process.exit(0);
}
process.on('uncaughtException', (e) => console.error('未預期的錯誤（已忽略，伺服器繼續執行）：', e));
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
