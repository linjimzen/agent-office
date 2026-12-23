// agent 管理。
//  - UI agent：在專案資料夾用 `claude [--agent 角色]` 開的 pty session，伺服器完全掌控（可輸入、可接回）
//  - 外部 session：VS Code 等地方開的 Claude Code，只靠全域 hooks 得知狀態（只看不能操作）
const { EventEmitter } = require('events');
const { execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pty = require('node-pty');
const transcripts = require('./transcripts');

const BUFFER_LIMIT = 300_000; // 每個 UI agent 保留的終端機輸出字元數（重連時重播）
const EXTERNAL_IDLE_MS = 30 * 60_000; // 外部 session 沒有任何事件且不在忙：30 分鐘後從畫面移除（可能是直接關掉視窗沒送 SessionEnd）
const EXTERNAL_MAX_MS = 4 * 3600_000; // 任何外部 session 4 小時沒事件一律移除

// node-pty 在 Windows 不會搜尋 PATH，要給完整路徑
function resolveExe(name) {
  return execFileSync('where.exe', [name], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
}

// 狀態判定沿用 Let's Claude Office：Notification 只有真的需要使用者處理時才算「等你回覆」
const WAITING_NOTIFICATIONS = new Set(['permission_prompt', 'elicitation_dialog']);

const norm = (p) => path.resolve(String(p || '')).toLowerCase();

class AgentManager extends EventEmitter {
  // matchProject(cwd) → 專案或 undefined；getProject(id) → 專案或 undefined
  constructor({ settingsFile, port, token, persistFile, matchProject, getProject }) {
    super();
    Object.assign(this, { settingsFile, port, token, persistFile, matchProject, getProject });
    this.claudeExe = resolveExe('claude');
    this.agents = new Map(); // UI agents
    this.externals = new Map(); // session_id → 外部 session
    this.counter = 0;
    this.loadPersisted();
    this.pruneTimer = setInterval(() => this.pruneExternals(), 60_000);
    this.pruneTimer.unref();
  }

  // ---------- 持久化（伺服器重啟後 agent 顯示為「已停止」，可用 claude --resume 接回）----------
  loadPersisted() {
    let list = [];
    try {
      list = JSON.parse(fs.readFileSync(this.persistFile, 'utf8'));
    } catch {}
    for (const r of list) {
      if (!this.getProject(r.projectId)) continue; // 專案已被移除
      this.agents.set(r.id, { ...this.blank(r), status: 'stopped', exited: true });
      this.counter = Math.max(this.counter, r.counter || 0);
    }
  }

  blank(r) {
    return {
      id: r.id,
      kind: 'ui',
      projectId: r.projectId,
      role: r.role || '',
      name: r.name,
      sessionId: r.sessionId || '',
      sessionIds: [...new Set([...(r.sessionIds || []), ...(r.sessionId ? [r.sessionId] : [])])], // 用過的所有 session（徹底刪除時要全部清掉）
      createdAt: r.createdAt || Date.now(),
      counter: r.counter || 0,
      status: 'starting', // starting | idle | working | waiting | stopped
      tool: '',
      subagents: new Map(), // agent_id → { id, type, tool }
      term: null,
      exited: false,
      buffer: '',
    };
  }

  persist() {
    const rows = [...this.agents.values()].map((a) => ({ id: a.id, projectId: a.projectId, role: a.role, name: a.name, sessionId: a.sessionId, sessionIds: a.sessionIds, createdAt: a.createdAt, counter: a.counter }));
    fs.mkdirSync(path.dirname(this.persistFile), { recursive: true });
    fs.writeFileSync(this.persistFile, JSON.stringify(rows, null, 2) + '\n');
  }

  // ---------- UI agent 生命週期 ----------
  create({ project, role, name, preferredDesk = null }) {
    const counter = ++this.counter;
    const a = this.blank({ id: crypto.randomUUID(), projectId: project.id, role, name: name || `${role || '一般'} #${counter}`, counter });
    a.preferredDesk = validDesk(preferredDesk); // 從室內空桌「＋」建立：希望坐哪張桌（前端分配座位時優先考慮）
    this.agents.set(a.id, a);
    this.spawn(a, project.path);
    this.persist();
    return a;
  }

  rename(id, name) {
    const a = this.agents.get(id);
    if (!a) throw new Error('找不到這個 agent');
    a.name = String(name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 60) || a.name;
    this.persist();
    return a;
  }

  // 喚醒休眠的對話：用 claude --resume <session id> 把它接回成這個專案裡的一個 agent
  createFromSession({ project, sessionId, name }) {
    const counter = ++this.counter;
    const a = this.blank({ id: crypto.randomUUID(), projectId: project.id, role: '', name: name || `接回的對話 #${counter}`, counter, sessionId });
    this.agents.set(a.id, a);
    this.spawn(a, project.path, sessionId);
    this.persist();
    return a;
  }

  // 接回：用 claude --resume <session id> 回到原本的對話；沒有 session id（還沒回報過）就只能重新開始
  resume(id) {
    const a = this.agents.get(id);
    if (!a) throw new Error('找不到這個 agent');
    if (!a.exited) throw new Error('這個 agent 還在執行中');
    const project = this.getProject(a.projectId);
    if (!project) throw new Error('這個 agent 的專案已不存在');
    a.buffer += `\r\n\x1b[90m--- ${a.sessionId ? '接回原本的對話' : '重新啟動（沒有可接回的對話）'} ---\x1b[0m\r\n`;
    this.spawn(a, project.path, a.sessionId);
  }

  spawn(a, cwd, resumeSessionId) {
    const args = ['--settings', this.settingsFile];
    if (a.role) args.unshift('--agent', a.role);
    if (resumeSessionId) args.unshift('--resume', resumeSessionId);

    // 不要把外層 Claude Code 的環境變數帶進去
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^CLAUDECODE$|^CLAUDE_CODE_/i.test(k)));
    Object.assign(env, { AGENT_OFFICE_ID: a.id, AGENT_OFFICE_PORT: String(this.port), AGENT_OFFICE_TOKEN: this.token });

    const term = pty.spawn(this.claudeExe, args, { name: 'xterm-256color', cols: 100, rows: 30, cwd, env });
    a.term = term;
    a.exited = false;
    a.status = 'starting';
    a.tool = '';
    a.subagents.clear();
    term.onData((data) => {
      if (a.term !== term) return;
      a.buffer += data;
      if (a.buffer.length > BUFFER_LIMIT) a.buffer = a.buffer.slice(-BUFFER_LIMIT);
      this.emit('output', a.id, data);
    });
    term.onExit(() => {
      if (a.term !== term) return; // 已被刪除或重新啟動
      a.exited = true;
      a.status = 'stopped';
      a.tool = '';
      a.subagents.clear();
      this.emit('change');
    });
    this.emit('change');
  }

  write(id, data) {
    const a = this.agents.get(id);
    if (a && !a.exited) a.term.write(data);
  }

  resize(id, cols, rows) {
    const a = this.agents.get(id);
    if (a && !a.exited && cols > 0 && rows > 0) a.term.resize(Math.floor(cols), Math.floor(rows));
  }

  // 刪除 agent＝結束 session（Claude Code 自己保留對話紀錄）
  remove(id) {
    const a = this.agents.get(id);
    if (!a) return;
    this.kill(a);
    this.agents.delete(id);
    this.persist();
    this.emit('change');
  }

  // 徹底刪除前的預覽：會刪掉哪些檔案、多大（不做任何刪除）
  purgePreview(id) {
    const a = this.agents.get(id);
    if (!a) throw new Error('找不到這個 agent');
    const list = transcripts.targets(a.sessionIds);
    return { id, name: a.name, running: !a.exited, files: list.length, bytes: list.reduce((n, t) => n + t.bytes, 0), sessions: a.sessionIds.length };
  }

  // 徹底刪除：結束 session → 刪掉它的對話紀錄 → 從清單移除。不可復原。
  async purge(id) {
    const a = this.agents.get(id);
    if (!a) throw new Error('找不到這個 agent');
    const list = transcripts.targets(a.sessionIds); // 先列清單（結束程序後檔案才解除鎖定）
    this.kill(a);
    this.agents.delete(id);
    this.persist();
    this.emit('change');
    await new Promise((r) => setTimeout(r, 800)); // 等程序真的結束，Windows 才能刪被它開著的檔
    return { name: a.name, ...transcripts.remove(list) };
  }

  kill(a) {
    if (a.exited || !a.term) return;
    a.exited = true;
    const t = a.term;
    a.term = null; // 讓 onExit 知道這是主動結束
    try {
      t.kill();
    } catch {}
  }

  removeByProject(projectId) {
    for (const a of [...this.agents.values()]) if (a.projectId === projectId) this.remove(a.id);
  }

  hasLive(projectId) {
    return [...this.agents.values()].some((a) => a.projectId === projectId && !a.exited);
  }

  killAll() {
    for (const a of this.agents.values()) this.kill(a); // 不刪紀錄：下次啟動可接回
  }

  // ---------- hooks 事件 ----------
  // e：{ id?（UI agent）, session_id, cwd, event, tool, notification_type, agent_id, agent_type }
  applyHook(e) {
    let a;
    let isNew = false;
    if (e.id) {
      a = this.agents.get(e.id);
      if (!a || a.exited) return;
      if (e.session_id && e.session_id !== a.sessionId) {
        a.sessionId = e.session_id;
        if (!a.sessionIds.includes(e.session_id)) a.sessionIds.push(e.session_id);
        this.persist();
      }
    } else {
      if (!e.session_id) return;
      a = this.externals.get(e.session_id);
      if (!a) {
        if (e.event === 'SessionEnd') return;
        a = { id: `ext:${e.session_id}`, kind: 'external', sessionId: e.session_id, cwd: e.cwd || '', status: 'idle', tool: '', subagents: new Map(), role: '', lastEvent: 0, firstSeen: Date.now(), preferredDesk: validDesk(e.preferred_desk) };
        this.externals.set(e.session_id, a);
        isNew = true; // 新出現的 session 即使狀態沒變，也要通知前端
      }
      if (e.cwd) a.cwd = e.cwd;
      a.lastEvent = Date.now();
      if (e.event === 'SessionEnd') {
        this.externals.delete(e.session_id);
        return void this.emit('change');
      }
    }

    const before = this.sig(a);
    this.applyState(a, e);
    if (isNew || this.sig(a) !== before) this.emit('change');
  }

  sig(a) {
    return `${a.status}|${a.tool}|${a.error ? a.error.at : ''}|${[...a.subagents.values()].map((s) => `${s.id}:${s.type}:${s.tool}`).join(',')}`;
  }

  applyState(a, e) {
    // subagent 自己的事件：只更新 subagent，不能當成主 agent 的狀態
    if (e.agent_id) {
      switch (e.event) {
        case 'SubagentStart':
          a.subagents.set(e.agent_id, { id: e.agent_id, type: e.agent_type || 'subagent', tool: '' });
          break;
        case 'SubagentStop':
          a.subagents.delete(e.agent_id);
          break;
        case 'PreToolUse':
          if (a.subagents.has(e.agent_id)) a.subagents.get(e.agent_id).tool = e.tool || '';
          break;
        case 'PostToolUse':
          if (a.subagents.has(e.agent_id)) a.subagents.get(e.agent_id).tool = '';
          break;
      }
      return;
    }
    // 錯誤的生命週期（依事件順序）：StopFailure 設定；之後主 agent 的 UserPromptSubmit 或 PreToolUse（新動作）清除；
    // Stop／SessionEnd／Notification／PostToolUse 等不新增也不清除。subagent 的事件在上面就 return，不影響。
    if (e.event === 'UserPromptSubmit' || e.event === 'PreToolUse') a.error = null;
    switch (e.event) {
      case 'StopFailure':
        a.status = 'idle'; // 這一輪已經因錯誤結束
        a.tool = '';
        a.error = { type: e.error || 'other', at: Date.now() };
        break;
      case 'SessionStart':
        a.status = 'idle';
        a.tool = '';
        a.subagents.clear();
        break;
      case 'Stop':
      case 'SessionEnd':
        a.status = 'idle';
        a.tool = '';
        break;
      case 'UserPromptSubmit':
        a.status = 'working';
        break;
      case 'PostToolUse':
        a.status = 'working';
        a.tool = '';
        break;
      case 'PreToolUse':
        a.status = 'working';
        a.tool = e.tool || '';
        break;
      case 'Notification':
        if (WAITING_NOTIFICATIONS.has(e.notification_type)) a.status = 'waiting';
        break;
    }
  }

  pruneExternals() {
    const now = Date.now();
    let changed = false;
    for (const [sid, a] of this.externals) {
      const age = now - a.lastEvent;
      if (age > EXTERNAL_MAX_MS || (age > EXTERNAL_IDLE_MS && a.status === 'idle')) {
        this.externals.delete(sid);
        changed = true;
      }
    }
    if (changed) this.emit('change');
  }

  // ---------- 給前端的資料 ----------
  list() {
    const pub = (a) => ({
      id: a.id,
      kind: a.kind || 'ui',
      projectId: a.kind === 'external' ? this.matchProject(a.cwd)?.id || null : a.projectId,
      role: a.role,
      name: a.kind === 'external' ? `外部：${path.basename(a.cwd) || a.cwd || '?'}` : a.name,
      status: a.status,
      tool: a.tool,
      error: a.error || null, // { type: 'quota'|'login'|'billing'|'other', at } 或 null（StopFailure 設定，下一次新動作清除）
      subagents: [...a.subagents.values()],
      cwd: a.cwd,
      sessionId: a.sessionId || '',
      createdAt: a.createdAt || a.firstSeen || a.lastEvent || 0, // 外部 session 用第一次出現的時間（lastEvent 每次事件都變，不能拿來排座位）
      resumable: a.kind !== 'external' && a.exited,
      hasSession: !!a.sessionId,
      preferredDesk: a.preferredDesk ?? null,
    });
    return [...this.agents.values(), ...this.externals.values()].map(pub);
  }
}

const validDesk = (v) => (Number.isInteger(v) && v >= 0 && v < 6 ? v : null); // 桌號 0～5

module.exports = { AgentManager, norm };
