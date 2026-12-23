// SendMessage 互動（#16）：收件人清理、收件人對應到 agent、樣本紀錄。見 docs/28-sendmessage.md。
// 隱私：這裡只處理「收件人識別字串」與 tool_input 的「鍵名」；訊息內容、摘要、提示詞、路徑、指令文字從 hook 到這裡都不會出現。
// 注意：SendMessage 的 tool_input 真實欄位名稱尚未用真實 payload 驗證；hook 試多個候選名稱，樣本檔記下第一次遇到的實際鍵名供 #19 核對。
const fs = require('fs');
const path = require('path');
const { redact } = require('./stopfailure');

const MAX_RECIPIENT = 60;
const MAX_KEYS = 20;
const MIN_FUZZY = 3; // 模糊比對（名稱片段）至少要幾個字，避免兩三個字就亂對應
const MIN_ID_PREFIX = 6; // id／session id 的前綴至少幾個字
const SAMPLE_FILE = 'sendmessage-samples.json';
const MAX_SAMPLES = 5;

// 收件人字串清理：只收字串；控制字元換成空白；前後空白去掉；限 60 字。非字串回空字串。
function cleanRecipient(v) {
  return typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, MAX_RECIPIENT).trim() : '';
}
const cleanField = (v) => (typeof v === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(v) ? v : '');
const cleanKeys = (v) => (Array.isArray(v) ? v.filter((k) => typeof k === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(k)).slice(0, MAX_KEYS) : []);

const lc = (s) => String(s || '').trim().toLowerCase();
// 一位 agent 可被叫到的「名字」：顯示名稱、「外部：」前綴去掉後的資料夾名、角色
function aliasesOf(a) {
  const out = new Set();
  const name = lc(a.name);
  if (name) out.add(name);
  if (name.startsWith('外部：') && name.length > 3) out.add(name.slice(3));
  return out;
}

// 把收件人字串對應到一位 agent。agents＝manager.list() 的公開資料；initiator＝發起者（公開資料）。
// 回傳 { ok:true, agent, confidence:'certain'|'inferred', how } 或 { ok:false, reason:'no-recipient'|'self'|'no-match'|'ambiguous' }。
// 規則（由強到弱，第一個有結果的層級生效）：
//  1. id／完整 session id 完全相同（區分大小寫）→ certain
//  2. 名稱（含去掉「外部：」的資料夾名）完全相同（不分大小寫）：只有一位 → certain；多位時，同一間房子裡剛好一位 → inferred（優先同房，但有歧義）；否則 ambiguous
//  3. 寬鬆比對（角色相同、名稱的 ' #' 前的部分相同、名稱包含片段（≥3 字）、id／session id 前綴（≥6 字））：同樣的挑選規則，但一律 inferred
function resolveRecipient(raw, initiator, agents) {
  const r = cleanRecipient(raw);
  if (!r) return { ok: false, reason: 'no-recipient' };
  const key = lc(r);
  const others = agents.filter((a) => a.id !== initiator.id);
  const pick = (cands, exactTier) => {
    if (!cands.length) return null;
    if (cands.length === 1) return { ok: true, agent: cands[0], confidence: exactTier ? 'certain' : 'inferred' };
    const same = cands.filter((a) => (a.projectId ?? null) === (initiator.projectId ?? null) && initiator.projectId != null);
    if (same.length === 1) return { ok: true, agent: same[0], confidence: 'inferred' }; // 優先同一間房子
    return { ok: false, reason: 'ambiguous' };
  };
  const byId = others.filter((a) => a.id === r || (a.sessionId && a.sessionId === r) || a.id === 'ext:' + r);
  if (byId.length === 1) return { ok: true, agent: byId[0], confidence: 'certain', how: 'id' };
  const exact = pick(others.filter((a) => aliasesOf(a).has(key)), true);
  if (exact) return exact.ok ? { ...exact, how: 'name' } : exact;
  const loose = others.filter((a) => {
    const name = lc(a.name);
    if (lc(a.role) === key) return true;
    if (name.split(' #')[0] === key) return true;
    if (key.length >= MIN_FUZZY && name.includes(key)) return true;
    if (key.length >= MIN_ID_PREFIX && (a.id.toLowerCase().startsWith(key) || (a.sessionId && a.sessionId.toLowerCase().startsWith(key)))) return true;
    return false;
  });
  const fz = pick(loose, false);
  if (fz) return fz.ok ? { ...fz, confidence: 'inferred', how: 'loose' } : fz;
  if (aliasesOf(initiator).has(key) || initiator.id === r) return { ok: false, reason: 'self' }; // 只比對到自己
  return { ok: false, reason: 'no-match' };
}

// ---- 樣本紀錄：第一次遇到的 SendMessage tool_input「鍵名」與（清理後的）收件人，最多 5 筆，供 #19 用真實實例核對欄位名稱。不含任何訊息內容。 ----
function buildSample(s, now = Date.now()) {
  return {
    at: new Date(now).toISOString(),
    recipient: redact(cleanRecipient(s.recipient)).slice(0, MAX_RECIPIENT), // 路徑／email 樣式遮蔽
    input_keys: cleanKeys(s.recipient_keys),
    recipient_field: cleanField(s.recipient_field),
    resolved: ['same-house', 'cross-house', 'none'].includes(s.resolved) ? s.resolved : 'none',
  };
}
function recordSample(dataDir, s, now) {
  try {
    const file = path.join(dataDir, SAMPLE_FILE);
    let list = [];
    try { list = JSON.parse(fs.readFileSync(file, 'utf8')); if (!Array.isArray(list)) list = []; } catch {}
    if (list.length >= MAX_SAMPLES) return false; // 只留最早的 5 筆
    list.push(buildSample(s, now));
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
    return true;
  } catch { return false; } // 紀錄失敗不能影響 hook 處理
}

module.exports = { cleanRecipient, cleanField, cleanKeys, resolveRecipient, buildSample, recordSample, SAMPLE_FILE, MAX_SAMPLES, MAX_RECIPIENT };
