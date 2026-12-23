// 互動紀錄（#15）：agent 之間（或指揮官與士兵）「誰跟誰互動、什麼時候、有多確定」。見 docs/27-interactions.md。
// 來源①：士兵（SubagentStart／SubagentStop，#15）；來源②：SendMessage（#16，type='message'，見 docs/28-sendmessage.md）。來源③：Bash 指令／檔案路徑比對與時間推測（#18，type='command'，見 docs/31-command-interactions.md）。
// 隱私：紀錄裡只有 id、類型、來源、信心度、發起者 id、對象種類、時間、所在房子，**絕不放任何對話內容、提示詞、指令文字**。
// 資料只存記憶體（士兵本來就只存在記憶體），伺服器重啟後進行中的紀錄消失。
const crypto = require('crypto');
const { redact } = require('./stopfailure'); // 與 StopFailure 樣本共用的路徑／email 遮蔽規則

const LABEL_MAX = 60;
// 對象文字：正常的 agent_type（Explore、general-purpose、feature-dev:code-reviewer）原樣保留；
// 含路徑樣式（斜線、反斜線、X:\…、/Users/…）或 email 樣式的一律改為 subagent，避免把路徑或個資顯示出來。
function cleanLabel(v) {
  const t = String(v || '').slice(0, LABEL_MAX);
  if (!t || /[\\/]/.test(t) || redact(t) !== t) return 'subagent';
  return t;
}

class Interactions {
  // keepMax：「剛結束」最多保留幾筆；keepMs：「剛結束」最多保留多久（毫秒）；進行中的永遠保留。now：可注入的時鐘（測試用）
  // msgMinMs：訊息互動「最短持續時間」（結束事件來得再早也至少這麼久，動畫才有時間走過去）；msgTimeoutMs（同房，預設 30 秒）／crossMsgTimeoutMs（跨房，預設 60 秒：一趟跨房來回加回報約 53～59 秒）：最後一次 SendMessage 之後多久沒有結束事件就自動結束
  constructor({ keepMax = 10, keepMs = 60_000, now = Date.now, msgMinMs = 4000, msgTimeoutMs = 30_000, crossMsgTimeoutMs = 60_000, cmdMinMs = msgMinMs, cmdTimeoutMs = 60_000 } = {}) {
    Object.assign(this, { keepMax, keepMs, now, msgMinMs, msgTimeoutMs, crossMsgTimeoutMs, cmdMinMs, cmdTimeoutMs });
    this.msgMeta = new Map(); // 訊息互動 id → { lastAt, endReq }（內部簿記，不廣播）
    this.active = new Map(); // key（發起者｜士兵 id，或 msg|發起者|收件人）→ 紀錄（進行中）
    this.ended = []; // 剛結束的紀錄，最新的在最前面
  }

  // 以「目前 agent 清單」對帳（每次 agent 狀態變動時呼叫）：agents＝[{ id, projectId, subagents:[{ id, type }] }]
  // - 清單裡出現、紀錄沒有的士兵 → 建立一筆（開始時間＝現在）
  // - 紀錄還在進行中、但士兵不在了 → 結束（SubagentStop、或 session 重新開始／程序結束而清空士兵）
  // projects（選填）＝目前的專案清單；有給的話，指令互動的目標專案不在清單裡（被移除）就結束
  // - 發起者整個不在清單了（agent 被刪除、外部 session 結束或逾時）→ 它的紀錄（進行中與剛結束）全部消失
  // 回傳：是否有任何變動（要不要重新廣播）。
  sync(agents, projects) {
    const t = this.now();
    let changed = false;
    const ids = new Set(agents.map((a) => a.id));
    const live = new Map(); // key → { agent, sub }
    for (const a of agents) for (const s of a.subagents || []) live.set(keyOf(a.id, s.id), { a, s });

    const byId = new Map(agents.map((a) => [a.id, a]));
    for (const [k, r] of this.active) {
      if (!ids.has(r.initiatorId)) { this.active.delete(k); this.msgMeta.delete(r.id); changed = true; continue; }
      if (r.type === 'command') { // 指令互動（#18）：目標是房子（專案）；目標被刪、或發起者搬進目標房子 → 結束；發起者換房子 → 跟著更新
        const ini = byId.get(r.initiatorId), pid = ini.projectId ?? null;
        if ((projects && !projects.some((p) => p.id === r.targetProjectId)) || pid === r.targetProjectId) { this.finish(k, r, t); changed = true; continue; }
        if (r.projectId !== pid) { r.projectId = pid; changed = true; }
        continue;
      }
      if (r.type === 'message') { // 訊息互動：不靠士兵清單對帳；收件人不在了就結束，房子變了就跟著更新
        if (!ids.has(r.target.agentId)) { this.finish(k, r, t); changed = true; continue; }
        const ini = byId.get(r.initiatorId), tg = byId.get(r.target.agentId);
        const pid = ini.projectId ?? null, tpid = tg.projectId ?? null, cross = pid !== tpid, label = cleanAgentLabel(tg.name);
        if (r.projectId !== pid || r.targetProjectId !== tpid || r.crossHouse !== cross || r.target.label !== label) { Object.assign(r, { projectId: pid, targetProjectId: tpid, crossHouse: cross }); r.target.label = label; changed = true; }
        continue;
      }
      if (!live.has(k)) { this.active.delete(k); r.endedAt = t; this.ended.unshift(r); changed = true; }
    }
    const before = this.ended.length;
    this.ended = this.ended.filter((r) => ids.has(r.initiatorId));
    if (this.ended.length !== before) changed = true;

    for (const [k, { a, s }] of live) {
      const cur = this.active.get(k);
      if (cur) { if (cur.projectId !== (a.projectId ?? null)) { cur.projectId = a.projectId ?? null; changed = true; } continue; }
      this.active.set(k, {
        id: crypto.randomUUID(), type: 'soldier', source: 'hook-subagent', confidence: 'certain',
        initiatorId: a.id, target: { kind: 'soldier', label: cleanLabel(s.type) },
        startedAt: t, endedAt: null, projectId: a.projectId ?? null, sourceRef: String(s.id).slice(0, 80),
      });
      changed = true;
    }
    if (this.trim()) changed = true;
    return changed;
  }

  // ---- 訊息互動（#16：SendMessage）----
  finish(k, r, t = this.now()) { this.active.delete(k); this.msgMeta.delete(r.id); r.endedAt = t; this.ended.unshift(r); }
  // 發起者 initiator（公開資料）送出訊息給 target（公開資料）。同一發起者對同一收件人已有進行中的 → 不多一筆，只延長（重設逾時、取消待結束）。
  // 回傳是否有變動（要不要廣播）。
  startMessage(initiator, target, confidence) {
    const t = this.now(), k = `msg|${initiator.id}|${target.id}`, cur = this.active.get(k);
    if (cur) {
      const m = this.msgMeta.get(cur.id); m.lastAt = t; m.endReq = false;
      if (confidence === 'certain' && cur.confidence !== 'certain') { cur.confidence = 'certain'; return true; }
      return false;
    }
    const pid = initiator.projectId ?? null, tpid = target.projectId ?? null;
    const r = {
      id: crypto.randomUUID(), type: 'message', source: 'hook-sendmessage', confidence: confidence === 'certain' ? 'certain' : 'inferred',
      initiatorId: initiator.id, target: { kind: 'agent', label: cleanAgentLabel(target.name), agentId: target.id },
      startedAt: t, endedAt: null, projectId: pid, sourceRef: '', crossHouse: pid !== tpid, targetProjectId: tpid,
    };
    this.active.set(k, r); this.msgMeta.set(r.id, { lastAt: t, endReq: false });
    return true;
  }
  // ---- 指令互動（#18）：發起者的 Bash／檔案路徑碰到另一個專案（certain），或時間上推測（inferred）----
  // project＝目標專案（公開資料 { id, name }）。同一發起者對同一專案已有進行中的 → 只延長（重設逾時、取消待結束），推測可被升級成確定。
  startCommand(initiator, project, confidence) {
    const t = this.now(), k = `cmd|${initiator.id}|${project.id}`, cur = this.active.get(k), certain = confidence === 'certain';
    const pid = initiator.projectId ?? null;
    if (pid === project.id) return false; // 自己碰自己的專案不算
    if (cur) {
      const m = this.msgMeta.get(cur.id); m.lastAt = t; m.endReq = false;
      if (certain && cur.confidence !== 'certain') { cur.confidence = 'certain'; cur.source = 'hook-bash-path'; return true; }
      return false;
    }
    const r = {
      id: crypto.randomUUID(), type: 'command', source: certain ? 'hook-bash-path' : 'hook-bash-time', confidence: certain ? 'certain' : 'inferred',
      initiatorId: initiator.id, target: { kind: 'project', label: cleanAgentLabel(project.name) },
      startedAt: t, endedAt: null, projectId: pid, sourceRef: '', crossHouse: true, targetProjectId: project.id,
    };
    this.active.set(k, r); this.msgMeta.set(r.id, { lastAt: t, endReq: false });
    return true;
  }
  // 結束事件（發起者的 Stop／UserPromptSubmit／SessionStart）：標記「要結束」，到最短持續時間才真的結束（tick 處理）
  requestEnd(initiatorId) {
    let any = false;
    for (const r of this.active.values()) if ((r.type === 'message' || r.type === 'command') && r.initiatorId === initiatorId) { this.msgMeta.get(r.id).endReq = true; any = true; }
    return any;
  }
  // 收件人回覆（對方也送了 SendMessage 回來）：結束「回覆者所收到的」那些互動（來源是現在的收件人、對象是現在的發起者）
  requestEndBetween(fromId, toId) {
    for (const r of this.active.values()) if (r.type === 'message' && r.initiatorId === fromId && r.target.agentId === toId) this.msgMeta.get(r.id).endReq = true;
  }
  // 定時呼叫：處理「待結束且已過最短時間」與「逾時」的訊息互動。回傳是否有變動。
  tick() {
    const t = this.now(); let changed = false;
    for (const [k, r] of [...this.active]) {
      if (r.type !== 'message' && r.type !== 'command') continue;
      const m = this.msgMeta.get(r.id);
      if (r.type === 'command') { if ((m.endReq && t - r.startedAt >= this.cmdMinMs) || t - m.lastAt >= this.cmdTimeoutMs) { this.finish(k, r, t); changed = true; } continue; }
      if ((m.endReq && t - r.startedAt >= this.msgMinMs) || t - m.lastAt >= (r.crossHouse ? this.crossMsgTimeoutMs : this.msgTimeoutMs)) { this.finish(k, r, t); changed = true; }
    }
    return changed;
  }

  // 丟掉超過保留期或超過筆數上限的「剛結束」紀錄；回傳是否有變動
  trim() {
    const t = this.now(), n = this.ended.length;
    this.ended = this.ended.filter((r) => t - r.endedAt <= this.keepMs).slice(0, this.keepMax);
    return this.ended.length !== n;
  }
  prune() { return this.trim(); }

  // 給前端：進行中的（依開始時間）在前，其後是剛結束的（最新的在前）。回傳複本。
  list() {
    const act = [...this.active.values()].sort((a, b) => a.startedAt - b.startedAt);
    return [...act, ...this.ended].map((r) => ({ ...r, target: { ...r.target } }));
  }
}

// 訊息互動的對象文字＝收件人 agent 目前的名稱（限 60 字、控制字元換空白）。名稱本來就在 state.agents 裡，不是新資訊。
function cleanAgentLabel(name) { return String(name || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, LABEL_MAX) || 'agent'; }
const keyOf = (agentId, subId) => `${agentId}|${subId}`;

module.exports = { Interactions };
