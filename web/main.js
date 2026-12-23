import './style.css';
import '@xterm/xterm/css/xterm.css';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { createScene } from './scene.js';

const $ = (s) => document.querySelector(s);
const STATUS_TEXT = { starting: '啟動中', idle: '閒置', working: '工作中', waiting: '等你回覆', stopped: '已停止' };

let state = { projects: [], agents: [] };
let dormant = []; // 休眠指揮官：已登錄專案裡沒有在執行的對話
let dormantFrozen = false; // 只有畫面測試呼叫 window.__test.setDormant 後才會是 true（之後不再吃伺服器的 dormant 廣播）
let selected = null;
const terms = new Map(); // agentId → { term, fit, el }
let ws;
const uiAgents = () => state.agents.filter((a) => a.kind !== 'external'); // 有終端機、可操作的

const scene = createScene($('#scene'), {
  onPickAgent: (id) => { showDetail('agent', id); const a = state.agents.find((x) => x.id === id); if (a?.projectId) scene.flyTo(a.projectId); },
  onPickDormant: (id) => showDetail('dormant', id),
  onPickMore: (projectId) => { const p = state.projects.find((x) => x.id === projectId); if (p) { $('#dlg-convs').showModal(); startScan(p.path); } },
  onPickDesk: (projectId, desk) => openAgentDialog(projectId, desk), // 點室內空桌的「＋」 → 建立 Agent（專案已預選、帶桌號）
  onPickProject: (id) => scene.enterRoom(id), // 點房子 → 切換到那間的室內場景（建立 agent 用上方「＋ Agent」）
  onFollowCancel: () => { setFollowState(null); }, // 使用者手動操作鏡頭（拖曳、滾輪、點房子、Esc…）→ 取消跟隨
});
window.addEventListener('keydown', (e) => { // Esc：從室內回到全景（終端機或對話框有焦點時，Esc 留給它們）
  if (e.key !== 'Escape' || document.querySelector('dialog[open]') || document.activeElement?.closest?.('.xterm')) return;
  scene.exitRoom(); // 在主地圖時什麼也不會發生；在室內（或轉場中）則回到主地圖
});

// 測試掛鉤（給 npm run test:ui 注入假的休眠資料；正式使用不會呼叫它，行為不變）
window.__test = {
  setDormant: (items) => { dormantFrozen = true; dormant = items; render(); },
  pushInteractions: (list) => onMessage({ ...state, t: 'state', interactions: list }), // 模擬「同一份 state 內出現這些互動」（測試用；下一份真正的 state 會蓋掉）
  previewAgent: (a) => { previewAgentData = a; showDetail('agent', a.id); }, // 預覽一張假的 agent 狀態卡（例如 UI 啟動、有錯誤的 agent；不真的啟動 claude，也不進場景）；關閉狀態卡就結束預覽
};
let previewAgentData = null;

// ---------- WebSocket ----------
function connect() {
  ws = new WebSocket(`ws://${location.host}`);
  ws.onopen = () => { const c = $('#conn'); c.textContent = '已連線'; c.className = 'conn on'; };
  ws.onclose = () => { scene.setSysinfo(null); const c = $('#conn'); c.textContent = '已斷線，重連中…'; c.className = 'conn off'; setTimeout(connect, 1500); };
  ws.onmessage = (e) => onMessage(JSON.parse(e.data));
}
const send = (m) => ws && ws.readyState === 1 && ws.send(JSON.stringify(m));

function onMessage(m) {
  switch (m.t) {
    case 'state': state = m; interactions = m.interactions || []; syncTerminals(); syncInteractions(); render(); break;
    case 'sysinfo': scene.setSysinfo(m); break; // 本機 CPU／記憶體 → 中心水塔造景
    case 'dormant': if (!dormantFrozen) { dormant = m.items; render(); } break;
    case 'out': ensureTerm(m.id).term.write(m.data); break;
    case 'replay': { const t = ensureTerm(m.id).term; t.reset(); t.write(m.data); break; } // 重連時重播
    case 'created': closeDetail(); select(m.id); break;
    case 'roles': fillRoles(m); break;
    case 'deny': st.deny = m.rules; renderDeny(); if (m.changed) toast('已儲存，之後啟動的 agent 會套用', true); break;
    case 'roleList': st.roles = m.roles; st.scope = m.scope; renderRoleList(); break;
    case 'roleData': fillRoleForm(m.role); break;
    case 'roleSaved': toast(`角色「${m.name}」已儲存`, true); st.editing = m.name; st.creating = false; requestRoleList(); send({ t: 'roleGet', scope: m.scope, projectId: m.projectId, name: m.name }); break;
    case 'roleDeleted': toast(`角色「${m.name}」已刪除（備份在 data/role-backups）`, true); st.editing = ''; $('#role-form').hidden = true; requestRoleList(); break;
    case 'purgePreview': showPurgePreview(m); break;
    case 'dirList': renderDir(m); break;
    case 'scanResult': cv.groups = m.groups; cv.folder = m.folder; cv.selected.clear(); renderConvs(); break;
    case 'registerResult': toast(`已蓋成辦公室：${m.added.length} 個` + (m.added.length ? `（${m.added.join('、')}）` : '') + (m.skipped.length ? `\n略過 ${m.skipped.length} 個：${m.skipped[0]}` : ''), m.added.length > 0); startScan(cv.folder); break;
    case 'convsPurged': toast(`已永久刪除 ${m.count} 段對話：${m.deleted} 個檔案，約 ${fmtBytes(m.bytes)}` + (m.failed.length ? `\n有 ${m.failed.length} 個檔案刪除失敗：${m.failed[0]}` : '') + (m.refused.length ? `\n未刪除 ${m.refused.length} 段：${m.refused[0]}` : ''), !m.failed.length && !m.refused.length); startScan(cv.folder); break;
    case 'purged': toast(`已徹底刪除「${m.name}」：${m.deleted} 個檔案，約 ${fmtBytes(m.bytes)}` + (m.failed.length ? `\n有 ${m.failed.length} 個檔案刪除失敗：${m.failed[0]}` : ''), !m.failed.length); break;
    case 'error': toast(m.message); break;
    case 'titleRenamed': toast(m.viaClaude ? `已請 Claude 把對話改名為「${m.name}」` : `已永久改名為「${m.name}」`, true); break;
  }
}

const fmtBytes = (n) => (n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB');
function toast(text, ok = false) {
  const t = $('#toast'); t.textContent = text; t.hidden = false; t.className = ok ? 'ok' : '';
  clearTimeout(toast.h); toast.h = setTimeout(() => (t.hidden = true), 5000);
}

// ---------- 終端機 ----------
function ensureTerm(id) {
  let r = terms.get(id);
  if (r) return r;
  const el = document.createElement('div'); el.className = 'term'; $('#terms').appendChild(el);
  const term = new Terminal({ fontFamily: 'Consolas, "Cascadia Mono", monospace', fontSize: 14, cursorBlink: true, scrollback: 5000, theme: { background: '#12151c' } });
  const fit = new FitAddon(); term.loadAddon(fit); // 等第一次顯示時才 open（隱藏的容器量不到字元大小）
  term.onData((data) => send({ t: 'in', id, data }));
  r = { term, fit, el, opened: false }; terms.set(id, r);
  return r;
}

function syncTerminals() {
  const live = new Set(uiAgents().map((a) => a.id));
  for (const [id, r] of terms) if (!live.has(id)) { r.term.dispose(); r.el.remove(); terms.delete(id); }
  for (const a of uiAgents()) ensureTerm(a.id);
  if (selected && !live.has(selected)) selected = null;
  if (!selected && uiAgents().length) selected = uiAgents()[0].id;
}

function fitActive() {
  const r = terms.get(selected);
  if (!r || !r.el.offsetParent) return;
  if (!r.opened) { r.term.open(r.el); r.opened = true; }
  r.fit.fit();
  send({ t: 'resize', id: selected, cols: r.term.cols, rows: r.term.rows });
}

function select(id) {
  const a = state.agents.find((x) => x.id === id);
  if (a?.kind === 'external') return showDetail('agent', id); // 外部 session（VS Code 等）：伺服器沒有它的終端機，只能看狀態
  selected = id;
  $('#app').classList.remove('collapsed');
  render();
  requestAnimationFrame(() => { fitActive(); terms.get(id)?.term.focus(); });
}

// ---------- 畫面 ----------
function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  Object.assign(n, props);
  n.append(...kids);
  return n;
}

function render() {
  scene.update(state.projects, state.agents, dormant);
  scene.syncVisits(interactions); // #16：同房的訊息互動 → 發起者走過去對話的動畫
  renderDetail();

  const waiting = state.agents.filter((a) => a.status === 'waiting').length;
  const ext = state.agents.length - uiAgents().length;
  const subs = state.agents.reduce((n, a) => n + a.subagents.length, 0);
  $('#summary').textContent = `${uiAgents().length} 個 agent` + (ext ? `，${ext} 個外部` : '') + (subs ? `，${subs} 個士兵出勤中` : '') + (waiting ? `，${waiting} 個等你回覆` : '');
  document.title = (waiting ? `(${waiting}) ` : '') + 'agent-office';

  // 分頁
  const tabs = $('#tabs'); tabs.replaceChildren();
  for (const a of uiAgents()) {
    const tab = el('div', { className: 'tab' + (a.id === selected ? ' active' : '') },
      el('span', { className: `dot ${a.status}` }), a.name,
      el('small', {}, STATUS_TEXT[a.status]),
      el('span', { className: 'x', title: '睡眠或刪除這個 agent', onclick: (e) => { e.stopPropagation(); askRemove(a); } }, '×'));
    tab.onclick = () => select(a.id);
    tabs.append(tab);
  }
  for (const [id, r] of terms) r.el.classList.toggle('active', id === selected);
  $('#empty').hidden = uiAgents().length > 0;
  // 已停止的 agent：顯示「接回」列
  const cur = state.agents.find((a) => a.id === selected);
  const bar = $('#resume-bar');
  bar.hidden = !(cur && cur.resumable);
  if (!bar.hidden) {
    $('#resume-msg').textContent = cur.hasSession ? '這個 agent 已停止（伺服器重啟或 session 結束）' : '這個 agent 已停止，而且還沒有可接回的對話';
    $('#btn-resume').textContent = cur.hasSession ? '接回原本的對話' : '重新啟動';
    $('#btn-resume').onclick = () => send({ t: 'resumeAgent', id: cur.id });
  }
  requestAnimationFrame(fitActive);
  renderInteractions();

  // 左下清單：專案與 agent
  const pl = $('#project-list'); pl.replaceChildren();
  for (const p of state.projects) {
    pl.append(el('div', { className: 'proj-title', title: `${p.path}\n點一下：鏡頭飛到這間辦公室` }, el('span', { className: 'flyto', onclick: () => scene.flyTo(p.id) }, `🏢 ${p.name}`),
      el('span', { className: 'rm', title: '移除這個專案', onclick: () => { if (confirm(`從清單移除專案「${p.name}」？（不會刪除資料夾）`)) send({ t: 'removeProject', id: p.id }); } }, '✕')));
  }
  const al = $('#agent-list'); al.replaceChildren();
  const order = { waiting: 0, working: 1, starting: 2, idle: 3, stopped: 4 }; // 等你回覆的置頂
  for (const a of [...state.agents].sort((x, y) => order[x.status] - order[y.status])) {
    const proj = state.projects.find((p) => p.id === a.projectId);
    al.append(el('div', { className: 'row' + (a.status === 'waiting' ? ' waiting' : '') + (a.kind === 'external' ? ' external' : ''), onclick: () => select(a.id) },
      el('span', { className: `dot ${a.status}` }), a.name,
      el('span', { className: 'meta' }, [a.kind === 'external' ? (proj ? proj.name : '訪客區') : proj?.name, STATUS_TEXT[a.status], a.status === 'working' && a.tool, a.subagents.length ? `士兵 ×${a.subagents.length}（${[...new Set(a.subagents.map((s) => s.type))].join('、')}）` : ''].filter(Boolean).join(' · '))));
  }
}

// ---------- 互動中清單與跟隨（#15；見 docs/27-interactions.md）----------
// 伺服器廣播 state.interactions（進行中＋剛結束）。清單只顯示進行中的；「剛結束」留在 interactions 裡（#16 以後用，快照 recentCount 可見）。
const LS_AUTO = 'agent-office.autoFollow', LS_FOLLOW = 'agent-office.followId'; // followId 舊版曾存過：現在不存，載入時清掉殘值
const lsGet = (k) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k, v) => { try { v === null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} };
let interactions = [];
let autoFollow = lsGet(LS_AUTO) === '1'; // 全域「自動跟隨互動」總開關：預設關閉，重新整理後保持
lsSet(LS_FOLLOW, null);
let followId = null; // 目前跟隨的那一筆互動（鏡頭同時只跟一筆）；只存在記憶體，重新整理後不恢復
let iaSeen = null; // 已經看過的互動 id；null＝還沒收到第一份 state（載入時就存在的不算「新」）
let iaSig = '';
const activeIa = () => interactions.filter((i) => i.endedAt === null);
const iaName = (i) => state.agents.find((a) => a.id === i.initiatorId)?.name || '（未知）';
// 事發地點：互動發生的地方，回傳 scene.focusPlace／follow 認得的「地點」。
// 士兵只存在發起者房子的室內，所以是那間房的室內場景；發起者沒有房子（訪客區的外部 session）→ 'guest'（主地圖的訪客區）。
// #16／#17 的往返動畫可在這裡依互動類型回傳 { scene:'overview', world:{x,y,z} }（小徑上的人）或房間內的位置。
// #16：訊息互動（同房）在室內有走位動畫，place 多帶 local＝發起者目前在室內的位置，室內鏡頭會跟著平移（見 scene.js followRoom）。
// #17：跨房往返時 scene.visitPlace 依發起者目前所在的段回傳：自己房子室內／主地圖小徑上（scene:'overview', world）／對方房子室內。
function placeOf(it) {
  const pl = it.target.kind === 'agent' ? scene.visitPlace(it.id) : null;
  if (pl) return pl;
  if (!(it.projectId && state.projects.some((p) => p.id === it.projectId))) return { scene: 'guest' };
  return { scene: it.projectId };
}
// 跨房標示：「→ 他房：房名」（對象在訪客區則是「→ 他房：訪客區」）；同房或士兵沒有
const crossText = (i) => (i.crossHouse ? `→ 他房：${state.projects.find((p) => p.id === i.targetProjectId)?.name || '訪客區'}` : '');
// 對象名稱：訊息互動的對象是另一位 agent，用它目前的名稱（改名會跟著變）；士兵用 label
const iaTarget = (i) => (i.target.kind === 'agent' ? state.agents.find((a) => a.id === i.target.agentId)?.name || i.target.label : i.target.label);
function followTarget(id) { return () => { const it = activeIa().find((i) => i.id === id); return it ? placeOf(it) : null; }; } // 跟隨目標：互動不見了就回 null，鏡頭停止跟隨
function setFollowState(id) { followId = id; renderInteractions(); }
function setFollow(id) { setFollowState(id); scene.follow(id ? followTarget(id) : null); }
function syncInteractions() {
  const act = activeIa();
  if (followId && !act.some((i) => i.id === followId)) setFollow(null); // 被跟隨的互動結束了：解除跟隨，鏡頭留在原地
  const fresh = iaSeen ? act.filter((i) => !iaSeen.has(i.id)) : [];
  iaSeen = new Set(interactions.map((i) => i.id));
  if (autoFollow && fresh.length) setFollow(fresh[fresh.length - 1].id); // 總開關開著：新互動自動飛過去並跟隨（多筆同時出現取最新的）
}
const fmtElapsed = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60; return (h ? `${h}:${String(m).padStart(2, '0')}` : `${m}`) + `:${String(r).padStart(2, '0')}`; };
function tickIaTimes() { for (const row of document.querySelectorAll('#ia-list .ia-row')) row.querySelector('.ia-time').textContent = fmtElapsed(Date.now() - Number(row.dataset.start)); }
setInterval(tickIaTimes, 1000);
// 版面：面板（工具列下方）與左下清單（#overlay-left，貼著底部）不能互相蓋住。
// 先限制左下清單的最大高度（它內部本來就能捲動），讓它的上緣不高過「面板標題列＋至少 1 列清單」；
// 再把清單（#ia-list）限制在「左下清單上緣」之上，超過就在清單內捲動（上限 40% 視窗高）。
function fitIaList() {
  const box = $('#ia-list'), left = $('#overlay-left'), wrap = $('#scene-wrap').getBoundingClientRect();
  box.style.maxHeight = ''; left.style.maxHeight = '';
  const base = box.hidden ? $('#ia-panel').getBoundingClientRect().bottom : box.getBoundingClientRect().top; // 面板標題列的下緣
  const minList = box.hidden ? 0 : 26;
  const leftMax = Math.min(wrap.height * 0.55, wrap.bottom - 10 - (base + minList + 20));
  left.style.maxHeight = Math.max(60, leftMax) + 'px';
  if (box.hidden) return;
  const lt = left.offsetHeight > 0 ? left.getBoundingClientRect().top : wrap.bottom;
  box.style.maxHeight = Math.max(minList, Math.min(lt - box.getBoundingClientRect().top - 12, innerHeight * 0.4)) + 'px';
}
new ResizeObserver(() => fitIaList()).observe($('#scene-wrap'));
new ResizeObserver(() => fitIaList()).observe($('#overlay-top'));
function renderInteractions() {
  const act = activeIa();
  $('#ia-count').textContent = act.length ? `（${act.length}）` : '：無';
  $('#ia-auto').checked = autoFollow;
  const sig = act.map((i) => `${i.id}|${iaName(i)}|${iaTarget(i)}|${crossText(i)}|${i.confidence}|${i.id === followId}`).join(';');
  if (sig === iaSig) { fitIaList(); return; }
  iaSig = sig;
  const box = $('#ia-list'); box.hidden = !act.length;
  box.replaceChildren(...act.map((i) => {
    const row = el('div', { className: 'ia-row' + (i.id === followId ? ' following' : ''), title: i.type === 'message' ? `SendMessage（${i.confidence === 'certain' ? '確定' : '推測'}・${i.crossHouse ? '跨房' : '同房'}）\n點一下：鏡頭飛到事發地點` : i.type === 'command' ? `指令碰到別間房子的資料夾（${i.confidence === 'certain' ? '確定：路徑比對' : '推測：時間上剛好'}）\n點一下：鏡頭飛到事發地點` : '點一下：鏡頭飛到事發地點' },
      el('span', { className: 'ia-text' }, `${iaName(i)} ➜ ${iaTarget(i)}`), ...(i.confidence === 'inferred' ? [el('span', { className: 'ia-infer', title: '時間上推測的互動，不是確定的' }, '推測')] : []), ...(i.crossHouse ? [el('span', { className: 'ia-cross', title: '對象在別間房子（或訪客區）' }, crossText(i))] : []), el('span', { className: 'ia-sep' }, '・'), el('span', { className: 'ia-time' }, ''),
      el('label', { className: 'ia-follow', title: '開啟＝鏡頭持續跟著這筆互動（你一拖曳或縮放畫面就取消）' }, el('input', { type: 'checkbox', checked: i.id === followId, onchange: (e) => setFollow(e.target.checked ? i.id : null) }), '跟隨'));
    row.dataset.id = i.id; row.dataset.start = String(i.startedAt);
    row.onclick = (e) => { if (!e.target.closest('.ia-follow')) scene.focusPlace(placeOf(i)); };
    return row;
  }));
  tickIaTimes();
  fitIaList();
}
$('#ia-auto').onchange = (e) => { autoFollow = e.target.checked; lsSet(LS_AUTO, autoFollow ? '1' : '0'); };
// 測試掛鉤：互動清單的可讀快照（只讀；項目在畫面上的矩形用 CSS 像素）
window.__ia = {
  snapshot: () => {
    const rect = (n) => { const r = n.getBoundingClientRect(); return { x0: r.left, x1: r.right, y0: r.top, y1: r.bottom }; };
    const panel = $('#ia-panel');
    return {
      items: [...document.querySelectorAll('#ia-list .ia-row')].map((row) => {
        const it = activeIa().find((i) => i.id === row.dataset.id);
        return { id: row.dataset.id, text: row.querySelector('.ia-text').textContent, initiator: it ? iaName(it) : null, label: it ? iaTarget(it) : null, crossText: row.querySelector('.ia-cross')?.textContent ?? null, inferText: row.querySelector('.ia-infer')?.textContent ?? null, projectId: it?.projectId ?? null, type: it?.type ?? null, confidence: it?.confidence ?? null, elapsedText: row.querySelector('.ia-time').textContent, follow: row.querySelector('.ia-follow input').checked, rect: rect(row) };
      }),
      recentCount: interactions.filter((i) => i.endedAt !== null).length,
      autoFollow, followId, panel: { visible: panel.getClientRects().length > 0, rect: rect(panel) }, toolbarRect: rect($('#overlay-top')),
    };
  },
};

// ---------- 設定：權限（禁止清單）與角色 ----------
const st = { deny: [], roles: [], scope: 'global', editing: '', creating: false };
$('#btn-home').onclick = () => scene.flyHome();
window.__scene = scene; // 方便除錯（只在本機頁面）
$('#btn-settings').onclick = () => { $('#dlg-settings').showModal(); send({ t: 'getDeny' }); fillScopes(); requestRoleList(); };
$('#st-close').onclick = () => $('#dlg-settings').close();
function stTab(which) { $('#st-deny').hidden = which !== 'deny'; $('#st-roles').hidden = which !== 'roles'; $('#tab-deny').classList.toggle('on', which === 'deny'); $('#tab-roles').classList.toggle('on', which === 'roles'); }
$('#tab-deny').onclick = () => stTab('deny'); $('#tab-roles').onclick = () => stTab('roles');

function renderDeny() {
  const box = $('#deny-list'); box.replaceChildren();
  for (const r of st.deny) {
    box.append(el('div', { className: 'row' },
      el('span', { title: r.locked ? '硬性限制：不能從網頁刪除' : '' }, r.locked ? '🔒' : ''),
      el('code', {}, r.rule), el('span', { className: 'why' }, r.why),
      r.locked ? el('span') : el('span', { className: 'x', title: '刪除這條規則', onclick: () => { if (confirm(`刪除禁止規則？\n${r.rule}\n（之後啟動的 agent 就不再被擋）`)) send({ t: 'removeDeny', rule: r.rule }); } }, '✕')));
  }
}
$('#deny-form').onsubmit = (e) => {
  e.preventDefault();
  const f = e.target; const rule = f.rule.value.trim(); if (!rule) return;
  send({ t: 'addDeny', rule, why: f.why.value.trim() }); f.reset();
};

function fillScopes() {
  const sel = $('#role-scope'), cur = sel.value; sel.replaceChildren(el('option', { value: 'global' }, '全域（~/.claude/agents）'));
  for (const p of state.projects) sel.append(el('option', { value: 'project:' + p.id }, `專案：${p.name}`));
  if ([...sel.options].some((o) => o.value === cur)) sel.value = cur;
}
const scopeArgs = () => { const v = $('#role-scope').value; return v.startsWith('project:') ? { scope: 'project', projectId: v.slice(8) } : { scope: 'global', projectId: '' }; };
$('#role-scope').onchange = () => { st.editing = ''; st.creating = false; $('#role-form').hidden = true; requestRoleList(); };
function requestRoleList() {
  const a = scopeArgs(); send({ t: 'roleList', ...a });
  $('#role-path').textContent = a.scope === 'global' ? '' : (state.projects.find((p) => p.id === a.projectId)?.path || '') + '\\.claude\\agents';
}
function renderRoleList() {
  const box = $('#role-list'); box.replaceChildren(el('button', { onclick: () => newRole() }, '＋ 新增角色'));
  for (const r of st.roles) box.append(el('div', { className: 'item' + (!st.creating && r.id === st.editing ? ' on' : ''), onclick: () => { st.creating = false; st.editing = r.id; renderRoleList(); send({ t: 'roleGet', ...scopeArgs(), name: r.id }); } }, r.id + ({ commander: '　🎖指揮官', soldier: '　🪖士兵' }[r.kind] || ''), el('small', {}, r.description.slice(0, 40))));
  if (!st.roles.length) box.append(el('p', { className: 'hint' }, '這個範圍還沒有角色'));
}
function newRole() { st.creating = true; st.editing = ''; renderRoleList(); fillRoleForm({ kind: 'both', name: '', description: '', tools: '', model: '', permissionMode: '', body: '', otherFields: [] }); }
function fillRoleForm(r) {
  const f = $('#role-form'); f.hidden = false;
  f.kind.value = r.kind || 'both'; f.name.value = r.name; f.name.disabled = !st.creating; f.description.value = r.description; f.tools.value = r.tools; f.model.value = r.model;
  const known = ['default', 'acceptEdits', 'plan'].includes(r.permissionMode);
  f.permissionMode.value = known ? r.permissionMode : '';
  f.body.value = r.body;
  $('#role-other').textContent = r.otherFields?.length ? `其他欄位（原樣保留，不在這裡編輯）：${r.otherFields.join('、')}` : (r.permissionMode && !known ? `注意：目前的權限模式「${r.permissionMode}」不在選單內，儲存會改成預設。` : '');
  $('#role-del').hidden = st.creating;
}
$('#role-form').onsubmit = (e) => {
  e.preventDefault(); const f = e.target;
  send({ t: 'roleSave', ...scopeArgs(), kind: f.kind.value, create: st.creating, name: f.name.value.trim(), description: f.description.value, tools: f.tools.value, model: f.model.value, permissionMode: f.permissionMode.value, body: f.body.value });
};
$('#role-del').onclick = () => {
  if (!st.editing || !confirm(`刪除角色「${st.editing}」？\n會刪除真正的 .md 檔（刪除前自動備份到 data/role-backups）。`)) return;
  send({ t: 'roleDelete', ...scopeArgs(), name: st.editing, confirm: true });
};

// ---------- 命名：暱稱（只在 agent-office）／永久改名（寫進 Claude 的對話）----------
// target: { kind:'agent', id, sessionId, name } 或 { kind:'conv', sessionId, name, orig, nick }
function openRename(target) {
  const dlg = $('#dlg-rename'), f = $('#form-rename');
  f.name.value = target.name || ''; dlg.returnValue = '';
  $('#rename-hint').textContent = target.orig ? `原本的名稱：${target.orig}` : '';
  const noSid = !target.sessionId; // 還沒取得對話 ID（剛建立、還沒說過話）的 agent 無法永久改名
  $('#btn-perm').disabled = noSid; $('#btn-perm').title = noSid ? '這個 agent 還沒有對話紀錄，請先說一句話' : '';
  $('#btn-nick').hidden = false;
  dlg.onclose = () => {
    const name = f.name.value.trim();
    if (dlg.returnValue === 'nick') {
      if (target.kind === 'agent') { if (name) send({ t: 'renameAgent', id: target.id, name }); }
      else { send({ t: 'renameConversation', sessionId: target.sessionId, name }); refreshScan(); }
    } else if (dlg.returnValue === 'perm') {
      if (!name) return toast('永久改名不能留空');
      send({ t: 'renameTitle', sessionId: target.sessionId, name }); refreshScan();
    }
  };
  dlg.showModal(); f.name.focus(); f.name.select();
}
function refreshScan() { if (cv.groups.length) setTimeout(() => startScan(cv.folder), 700); }

function askForceWake(d) {
  const dlg = $('#dlg-force'); dlg.returnValue = '';
  $('#force-info').textContent = `「${d.title || '(無標題)'}」· 上次更新 ${fmtDate(d.mtime)} · ${fmtBytes(d.bytes)}`;
  dlg.onclose = () => { if (dlg.returnValue === 'ok') send({ t: 'wakeConversation', sessionId: d.sessionId, force: true }); };
  dlg.showModal();
}

// ---------- 點小人：詳細狀態卡（可喚醒）----------
let detail = null; // { kind: 'agent' | 'dormant', id }
function showDetail(kind, id) { detail = { kind, id }; renderDetail(); }
function closeDetail() { detail = null; previewAgentData = null; $('#detail').hidden = true; }
const kv = (k, v) => [el('dt', {}, k), el('dd', {}, v)];
const shortId = (id) => (id ? id.slice(0, 8) + '…' : '(尚未取得)');
const STATUS_LONG = {
  starting: '啟動中（如果是新資料夾，可能正在等你在終端機回答「是否信任這個資料夾」）',
  idle: '閒置（等你下指令）', working: '工作中', waiting: '等你回覆（需要你核准權限或回答問題）', stopped: '已停止（程序已結束，對話紀錄仍保留，可以喚醒接回）',
};
// 錯誤的處理說明（#12）。ui＝agent-office 自己啟動、有終端機的 agent；ext＝外部 session（VS Code 等，agent-office 沒有它的終端機）
const ERROR_HELP = {
  quota: { label: '額度用完', ui: '等額度重置（或到 Claude 帳號頁面確認方案／用量）後，到該 agent 的終端機再下一次指令。', ext: '等額度重置（或到 Claude 帳號頁面確認方案／用量）後，請到開啟它的 VS Code／終端機視窗處理（再下一次指令）。' },
  login: { label: '需要 /login', ui: '到該 agent 的終端機輸入 /login 重新登入。', ext: '請到開啟它的 VS Code／終端機視窗處理：輸入 /login 重新登入。' },
  billing: { label: '帳務問題', ui: '到 Claude 帳號的帳務設定檢查付款方式／方案；處理好後到該 agent 的終端機再下一次指令。', ext: '到 Claude 帳號的帳務設定檢查付款方式／方案；處理好後請到開啟它的 VS Code／終端機視窗處理（再下一次指令）。' },
  other: { label: '其他錯誤', ui: '先到該 agent 的終端機看完整錯誤訊息。', ext: '請到開啟它的 VS Code／終端機視窗處理：先看完整錯誤訊息。' },
};
const EXT_WAITING_HELP = '這是外部 session，請回到你開啟它的 VS Code／終端機視窗按核准或回答問題。';
const fmtDateTime = (t) => new Date(t).toLocaleString('zh-TW', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
function soldiersText(list) { return list.length ? list.map((s) => `${s.type}${s.tool ? '（正在用 ' + s.tool + '）' : ''}`).join('、') : '目前沒有出勤'; }

function renderDetail() {
  const box = $('#detail');
  if (!detail) { box.hidden = true; return; }
  const head = (title, badge, cls, rename) => [el('div', { className: 'dh' }, el('b', {}, title), el('span', { className: 'x', title: '重新命名', hidden: !rename, onclick: rename }, '✎'), el('span', { className: 'x', title: '關閉', onclick: closeDetail }, '✕')), el('span', { className: 'badge ' + (cls || '') }, badge)];
  const proj = (id) => state.projects.find((p) => p.id === id);
  let nodes = [];

  if (detail.kind === 'agent') {
    const a = previewAgentData?.id === detail.id ? previewAgentData : state.agents.find((x) => x.id === detail.id);
    if (!a) return closeDetail();
    const pr = proj(a.projectId);
    const ext = a.kind === 'external';
    const dl = el('dl', {}, ...kv('身分', ext ? '外部 session（VS Code 等）' : `指揮官${a.role ? '（角色：' + a.role + '）' : ''}`),
      ...kv('狀態', STATUS_LONG[a.status] + (a.status === 'working' && a.tool ? `：正在使用 ${a.tool}` : '')),
      ...kv('士兵', a.subagents.length ? `出勤 ${a.subagents.length} 個：${soldiersText(a.subagents)}` : '目前沒有出勤'),
      ...kv('辦公室', pr ? `${pr.name}\n${pr.path}` : ext ? '訪客區' : '?'),
      ...(ext ? kv('資料夾', a.cwd || '?') : []),
      ...kv('對話 ID', shortId(a.sessionId)));
    const acts = el('div', { className: 'acts' });
    let note = '';
    if (ext) note = '這是在別處（例如 VS Code）開的 Claude Code，agent-office 沒有它的終端機，只能看狀態、不能操作。';
    else if (a.resumable) acts.append(el('button', { className: 'primary', onclick: () => send({ t: 'resumeAgent', id: a.id }) }, a.hasSession ? '喚醒（接回原本的對話）' : '重新啟動'),
      el('button', { onclick: () => { select(a.id); closeDetail(); } }, '查看終端機'));
    else acts.append(el('button', { className: 'primary', onclick: () => { select(a.id); closeDetail(); } }, '開啟終端機'));
    if (!ext) acts.append(el('button', { onclick: () => askRemove(a) }, '睡眠／刪除…'));
    const fixes = []; // 「怎麼處理」區塊（#12）
    if (a.error && a.status !== 'stopped') {
      const type = ERROR_HELP[a.error.type] ? a.error.type : 'other', h = ERROR_HELP[type];
      const box = el('div', { className: 'fix err' }, el('b', {}, `⚠️ ${h.label}`), el('small', {}, `　發生於 ${fmtDateTime(a.error.at)}`), el('p', {}, '怎麼處理：' + (ext ? h.ext : h.ui)));
      box.dataset.type = type; fixes.push(box);
    }
    if (ext && a.status === 'waiting') { const box = el('div', { className: 'fix wait' }, el('b', {}, '等你回覆'), el('p', {}, '怎麼處理：' + EXT_WAITING_HELP)); box.dataset.type = 'waiting'; fixes.push(box); }
    nodes = [...head(a.name, ext ? '外部' : STATUS_TEXT[a.status], a.status, ext ? null : () => openRename({ kind: 'agent', id: a.id, sessionId: a.sessionId, name: a.name })), dl, ...fixes, ...(note ? [el('p', { className: 'note' }, note)] : []), acts];
  } else {
    const d = dormant.find((x) => x.sessionId === detail.id);
    if (!d) return closeDetail();
    const pr = proj(d.projectId);
    const dl = el('dl', {}, ...kv('身分', '指揮官（休眠）'), ...kv('狀態', '休眠：這段對話目前沒有任何程序在執行'),
      ...kv('上次對話', fmtDate(d.mtime)), ...kv('大小', fmtBytes(d.bytes)),
      ...kv('士兵', d.soldiers ? `曾派出 ${d.soldiers} 個：${typesText(d.soldierTypes)}` : '沒有派出過'),
      ...kv('辦公室', pr ? `${pr.name}\n${pr.path}` : '?'), ...kv('對話 ID', shortId(d.sessionId)));
    const acts = el('div', { className: 'acts' });
    const wake = el('button', { className: 'primary', onclick: () => send({ t: 'wakeConversation', sessionId: d.sessionId }) }, '喚醒（接回這段對話）');
    wake.disabled = d.recent;
    acts.append(wake);
    if (d.recent) acts.append(el('button', { onclick: () => askForceWake(d) }, '我確認已關閉，仍要喚醒…'));
    acts.append(el('button', { onclick: () => { if (pr) { $('#dlg-convs').showModal(); startScan(pr.path); } } }, '在對話紀錄中查看'));
    nodes = [...head(d.title || '(沒有可顯示的提問)', '💤 休眠', 'dormant', () => openRename({ kind: 'conv', sessionId: d.sessionId, name: d.title, orig: d.custom ? d.origTitle : '' })), dl,
      el('p', { className: 'note' + (d.recent ? ' warn' : '') }, d.recent ? '這段對話最近 15 分鐘內有更新，可能正在別處（例如 VS Code）使用。同時開啟會互相衝突，所以預設不能喚醒。如果你確定那邊已經關閉，可以按下方「我確認已關閉」。' : '喚醒會用 claude --resume 把這段對話接回成這間辦公室裡的一個 agent，接著可以在右側終端機繼續對話。'), acts];
  }
  box.replaceChildren(...nodes); box.hidden = false;
}

// ---------- 刪除 agent：只移除，或連對話紀錄一起徹底刪除 ----------
let removing = null;
function askRemove(a) {
  removing = a;
  $('#rm-title').textContent = `Agent「${a.name}」：睡眠或刪除`;
  $('#rm-info').textContent = '讀取對話紀錄資訊中…';
  $('#rm-purge-info').textContent = '';
  $('#rm-purge').disabled = true;
  send({ t: 'purgePreview', id: a.id });
  $('#dlg-remove').returnValue = ''; // 清掉上一次的選擇，否則按 Esc 可能誤判成再次「徹底刪除」
  $('#dlg-remove').showModal();
}
function showPurgePreview(m) {
  if (!removing || removing.id !== m.id) return;
  $('#rm-info').textContent = m.running ? '這個 agent 還在執行中，睡眠或刪除都會先結束它。' : '這個 agent 目前已停止。';
  $('#rm-sleep-info').innerHTML = m.files // 以對話檔是否真的存在為準（Claude 要等第一次回覆完成才會寫出檔案）
    ? '結束這個 session，它會變成房子裡的<strong>休眠指揮官</strong>。<strong>Claude 的對話紀錄會保留</strong>，隨時可以點它「喚醒」接回。'
    : '這個 agent 還沒有對話紀錄（還沒說過話，或第一次回覆還沒完成），沒有東西可以保留，<strong>睡眠＝直接從清單移除</strong>，不會留下休眠指揮官。';
  $('#rm-purge-info').textContent = m.files
    ? `永久刪除這個 agent 的 ${m.sessions} 段 Claude 對話（共 ${m.files} 個檔案，約 ${fmtBytes(m.bytes)}），之後無法接回、也無法用 claude --resume 找回。`
    : '這個 agent 沒有留下對話紀錄（可能還沒開始對話），徹底刪除只會把它從清單移除。';
  $('#rm-purge').disabled = false;
}
$('#dlg-remove').addEventListener('close', () => {
  const choice = $('#dlg-remove').returnValue, a = removing;
  removing = null;
  if (!a) return;
  if (choice === 'keep') send({ t: 'removeAgent', id: a.id });
  if (choice === 'purge') send({ t: 'purgeAgent', id: a.id, confirm: true });
});

// ---------- 對話紀錄面板：整台電腦或指定資料夾的所有 Claude 對話 ----------
const cv = { folder: '', groups: [], selected: new Set(), loading: false };
const fmtDate = (t) => (t ? new Date(t).toLocaleString('zh-TW', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : '?');
const typesText = (t) => Object.entries(t || {}).map(([k, v]) => `${k}×${v}`).join('、');

function startScan(folder) {
  cv.loading = true; cv.folder = folder || '';
  $('#cv-scope').textContent = folder ? `範圍：${folder}` : '範圍：整台電腦';
  $('#cv-body').replaceChildren(el('p', { className: 'hint' }, '掃描中…'));
  send({ t: 'scan', folder: folder || '' });
}
$('#btn-convs').onclick = () => { $('#dlg-convs').showModal(); if (!cv.groups.length) startScan(''); };
$('#cv-close').onclick = () => $('#dlg-convs').close();
$('#cv-all').onclick = () => startScan('');

function renderConvs() {
  cv.loading = false;
  const body = $('#cv-body'); body.replaceChildren();
  const total = cv.groups.reduce((n, g) => n + g.conversations.length, 0);
  const bytes = cv.groups.reduce((n, g) => n + g.bytes, 0);
  const soldiers = cv.groups.reduce((n, g) => n + g.conversations.reduce((m, c) => m + c.soldiers, 0), 0);
  $('#cv-summary').textContent = `${cv.groups.length} 個專案資料夾、${total} 段對話、共 ${fmtBytes(bytes)}、派出過 ${soldiers} 個士兵`;
  if (!total) body.append(el('p', { className: 'hint' }, '這個範圍裡沒有找到 Claude 對話紀錄。'));

  for (const g of cv.groups) {
    const head = el('div', { className: 'cv-ghead' }, el('span', { className: 'path', title: g.cwd }, `[${g.cwd || '路徑未知：' + g.unknownDir}]${g.approx && g.cwd ? ' ?' : ''}`));
    if (g.projectId) head.append(el('span', { className: 'tag ok' }, '已是辦公室'));
    else if (g.approx) head.append(el('span', { className: 'tag warn', title: `找不到名稱為「${g.unknownDir || ''}」對應的真實資料夾（可能已被刪除或搬移），顯示的是對話裡最常出現的資料夾，不一定正確` }, '路徑為推測'));
    else if (!g.cwd || !g.exists) head.append(el('span', { className: 'tag warn' }, g.cwd ? '資料夾已不存在' : '路徑未知'));
    head.append(el('span', { className: 'meta' }, `${g.conversations.length} 段 · ${fmtBytes(g.bytes)}`));
    // 房子開關：勾選＝這個資料夾顯示成園區裡的一間辦公室；取消勾選＝移除那間房子（不會刪資料夾或對話）
    const canBuild = g.cwd && g.exists && !g.approx;
    const house = el('input', { type: 'checkbox', checked: !!g.projectId, disabled: !g.projectId && !canBuild, title: g.projectId ? '取消勾選＝移除這間房子（不會刪資料夾或對話）' : canBuild ? '勾選＝把這個資料夾蓋成園區裡的一間辦公室' : '資料夾不存在或路徑不確定，無法蓋成辦公室' });
    house.onchange = () => {
      if (house.checked) send({ t: 'registerFolders', paths: [g.cwd] });
      else if (confirm(`移除辦公室「${g.cwd}」？\n（不會刪除資料夾或任何對話；這間房子裡已停止的 agent 紀錄也會一併移除）`)) { send({ t: 'removeProject', id: g.projectId }); setTimeout(() => startScan(cv.folder), 500); }
      else house.checked = true;
    };
    head.append(el('label', { className: 'house-toggle' }, house, '顯示為房子'));
    const sel = el('input', { type: 'checkbox', title: '選取這個資料夾所有可刪除的對話' });
    const deletable = g.conversations.filter((c) => c.deletable);
    sel.disabled = !deletable.length;
    sel.checked = deletable.length > 0 && deletable.every((c) => cv.selected.has(c.sessionId));
    sel.onchange = () => { for (const c of deletable) (sel.checked ? cv.selected.add(c.sessionId) : cv.selected.delete(c.sessionId)); renderConvs(); };
    head.prepend(sel);
    const box = el('div', { className: 'cv-group' }, head,
      el('div', { className: 'cv-row cv-cols' }, el('span'), el('span', {}, '對話名稱'), el('span'), el('span', {}, '上次對話日期'), el('span', { className: 'sz' }, '大小')));
    for (const c of g.conversations) {
      const cb = el('input', { type: 'checkbox', disabled: !c.deletable, checked: cv.selected.has(c.sessionId), title: c.deletable ? '選取' : c.blockedReason });
      cb.onchange = () => { cb.checked ? cv.selected.add(c.sessionId) : cv.selected.delete(c.sessionId); updateCvButtons(); };
      box.append(el('div', { className: 'cv-row' + (c.deletable ? '' : ' blocked') + (c.bytes > 50 * 1048576 ? ' big' : ''), title: c.deletable ? c.sessionId : `${c.blockedReason}\n${c.sessionId}` },
        cb,
        el('span', { className: 'title' + (c.title ? '' : ' none'), title: c.custom ? `暱稱（只在 agent-office 顯示）\nClaude 裡的名稱：${c.origTitle || '(無)'}` : c.renamed ? '已用 /rename 命名' : '' }, (c.custom ? '🏷 ' : '') + (c.title || '(沒有可顯示的提問)'), el('span', { className: 'ren', title: '命名（暱稱或永久改名）', onclick: (ev) => { ev.stopPropagation(); openRename({ kind: 'conv', sessionId: c.sessionId, name: c.title, orig: c.custom ? c.origTitle : (c.renamed ? c.prompt : '') }); } }, ' ✎')),
        el('span', { className: 'sold', title: typesText(c.soldierTypes) }, c.soldiers ? `士兵 ×${c.soldiers}` : ''),
        el('span', { className: 'dt' }, fmtDate(c.mtime)),
        el('span', { className: 'sz' }, c.deletable ? fmtBytes(c.bytes) : `🔒 ${fmtBytes(c.bytes)}`)));
    }
    body.append(box);
  }
  updateCvButtons();
}

function updateCvButtons() {
  const sel = cv.groups.flatMap((g) => g.conversations).filter((c) => cv.selected.has(c.sessionId));
  const del = $('#cv-delete');
  del.disabled = !sel.length;
  del.textContent = sel.length ? `刪除選取的 ${sel.length} 段（約 ${fmtBytes(sel.reduce((n, c) => n + c.bytes, 0))}）` : '刪除選取的對話';
  const reg = $('#cv-register');
  const newOnes = cv.groups.filter((g) => g.cwd && g.exists && !g.approx && !g.projectId);
  reg.hidden = !newOnes.length;
  reg.textContent = `把 ${newOnes.length} 個資料夾蓋成辦公室`;
  reg.onclick = () => send({ t: 'registerFolders', paths: newOnes.map((g) => g.cwd) });
}

// 刪除：先列出清單二次確認
$('#cv-delete').onclick = () => {
  const items = cv.groups.flatMap((g) => g.conversations.map((c) => ({ ...c, folder: g.cwd }))).filter((c) => cv.selected.has(c.sessionId));
  if (!items.length) return;
  $('#cc-title').textContent = `永久刪除 ${items.length} 段對話（約 ${fmtBytes(items.reduce((n, c) => n + c.bytes, 0))}）？`;
  $('#cc-list').replaceChildren(...items.map((c) => el('div', {}, `${c.title || '(沒有可顯示的提問)'}`, el('small', {}, `${c.folder || '?'} · ${fmtDate(c.mtime)} · ${fmtBytes(c.bytes)}${c.soldiers ? ` · 含 ${c.soldiers} 個士兵紀錄` : ''}`))));
  const dlg = $('#dlg-convs-confirm'); dlg.returnValue = ''; dlg.showModal(); $('#cc-cancel').focus(); // 預設焦點在「取消」
  dlg.onclose = () => { if (dlg.returnValue === 'purge') send({ t: 'purgeConversations', sessionIds: items.map((c) => c.sessionId), confirm: true }); };
};

// 資料夾瀏覽（瀏覽器拿不到完整路徑，所以由伺服器列出資料夾）
let fbPath = '';
$('#cv-pick').onclick = () => {
  const parents = [...new Set(state.projects.map((p) => p.path.replace(/[\\/][^\\/]+$/, '')))];
  $('#fb-chips').replaceChildren(el('button', { type: 'button', onclick: () => send({ t: 'listDir', path: '' }) }, '💽 磁碟機'), ...parents.map((p) => el('button', { type: 'button', onclick: () => send({ t: 'listDir', path: p }) }, p)));
  $('#dlg-folder').returnValue = ''; // 清掉上次的選擇
  $('#dlg-folder').showModal();
  send({ t: 'listDir', path: fbPath || parents[0] || '' });
};
$('#fb-go').onclick = () => send({ t: 'listDir', path: $('#fb-input').value.trim() });
$('#fb-input').onkeydown = (e) => { if (e.key === 'Enter') { e.preventDefault(); $('#fb-go').click(); } };
function renderDir(m) {
  fbPath = m.path;
  $('#fb-input').value = m.path;
  $('#fb-pick').disabled = !m.path;
  const list = $('#fb-list'); list.replaceChildren();
  if (m.parent !== null) list.append(el('div', { className: 'it', onclick: () => send({ t: 'listDir', path: m.parent }) }, '⬆ 上一層'));
  for (const d of m.dirs) list.append(el('div', { className: 'it', onclick: () => send({ t: 'listDir', path: m.drives ? d : m.path.replace(/[\\/]+$/, '') + '\\' + d }) }, `📁 ${d}`));
  if (!m.dirs.length) list.append(el('p', { className: 'hint', style: 'padding:10px' }, '（沒有子資料夾）'));
}
$('#dlg-folder').addEventListener('close', () => { if ($('#dlg-folder').returnValue === 'pick' && fbPath) startScan(fbPath); });

// ---------- 對話框 ----------
$('#btn-add-project').onclick = () => $('#dlg-project').showModal();
$('#form-project').onsubmit = (e) => {
  if (e.submitter?.value !== 'ok') return;
  const f = new FormData(e.target);
  send({ t: 'addProject', path: f.get('path'), name: f.get('name') });
  e.target.reset();
};

$('#btn-add-agent').onclick = () => openAgentDialog();
function openAgentDialog(projectId, desk = null) {
  if (!state.projects.length) return toast('請先登錄專案');
  if ($('#dlg-agent').open) return;
  const sel = $('#form-agent select[name=project]'); sel.replaceChildren();
  for (const p of state.projects) sel.append(el('option', { value: p.id }, p.name));
  if (projectId) sel.value = projectId; // 從房子點進來：直接選好那間辦公室
  const form = $('#form-agent'); if (desk === null) { delete form.dataset.desk; delete form.dataset.deskProject; } else { form.dataset.desk = String(desk); form.dataset.deskProject = projectId; } // 從空桌點進來：記下桌號，建立時帶給伺服器
  $('#desk-hint').hidden = desk === null; $('#desk-hint').textContent = desk === null ? '' : `座位：第 ${desk + 1} 號桌（建立後會坐這裡；已被占用時由系統分配）`;
  requestRoles(); $('#dlg-agent').showModal();
}
$('#form-agent select[name=project]').onchange = requestRoles;
function requestRoles() { send({ t: 'roles', projectId: $('#form-agent select[name=project]').value }); }
function fillRoles(m) {
  if (m.projectId !== $('#form-agent select[name=project]').value) return;
  const sel = $('#form-agent select[name=role]'); sel.replaceChildren(el('option', { value: '' }, '一般（不指定角色）'));
  const hidden = m.roles.filter((r) => r.kind === 'soldier');
  for (const r of m.roles.filter((r) => r.kind !== 'soldier')) sel.append(el('option', { value: r.name, title: r.description }, `${r.name}（${r.source === 'project' ? '專案' : '全域'}${r.kind === 'commander' ? '・指揮官' : ''}）`));
  $('#role-hint').textContent = hidden.length ? `未列出士兵角色：${hidden.map((r) => r.name).join('、')}（由指揮官派工，可在「⚙ 設定 → 角色」改用途）` : '';
}
$('#form-agent select[name=role]').onchange = (e) => {
  const o = e.target.selectedOptions[0]; $('#role-hint').textContent = o?.title || '';
};
$('#form-agent').onsubmit = (e) => {
  if (e.submitter?.value !== 'ok') return;
  const f = new FormData(e.target);
  const desk = e.target.dataset.deskProject === f.get('project') ? e.target.dataset.desk : undefined; // 空桌「＋」帶來的桌號（使用者改選別的專案就不帶）
  send({ t: 'createAgent', projectId: f.get('project'), role: f.get('role'), name: f.get('name'), ...(desk !== undefined ? { preferredDesk: Number(desk) } : {}) });
  e.target.reset();
};

$('#dlg-agent').addEventListener('close', () => { const f = $('#form-agent'); delete f.dataset.desk; delete f.dataset.deskProject; $('#desk-hint').hidden = true; });

// ---------- 面板：收合與拖曳寬度 ----------
$('#btn-collapse').onclick = () => { $('#app').classList.toggle('collapsed'); setTimeout(fitActive, 50); };
$('#splitter').onpointerdown = (e) => {
  e.preventDefault();
  const move = (ev) => { $('#panel').style.width = Math.min(Math.max(window.innerWidth - ev.clientX, 280), window.innerWidth - 220) + 'px'; fitActive(); };
  const up = () => { removeEventListener('pointermove', move); removeEventListener('pointerup', up); };
  addEventListener('pointermove', move); addEventListener('pointerup', up);
};
new ResizeObserver(() => fitActive()).observe($('#terms'));

connect();
