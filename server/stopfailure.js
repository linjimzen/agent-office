// StopFailure（API 錯誤使 turn 結束）的分類與樣本紀錄。
// 注意：錯誤欄位名稱（error／error_type）與值的寫法「尚未用真實 payload 驗證」，下面的關鍵字表是暫定的。
const fs = require('fs');
const path = require('path');

// 錯誤類型分類表：依序比對，第一個命中的類型生效。小寫、「包含」比對。要調整只改這裡。
const ERROR_RULES = [
  // quota 排在 login 前面：organization_rate_limit 這類字串要歸 quota
  { type: 'quota', label: '額度用完', keywords: ['rate_limit', 'rate limit', 'rate-limit', 'ratelimit', 'quota', 'usage_limit', 'usage limit', 'limit_reached', 'limit reached', 'too many requests', '429'] },
  { type: 'login', label: '需要 /login', keywords: ['authentication', 'unauthorized', 'login', 'org_not_allowed', 'organization_not_allowed', 'organization not allowed', 'org_disabled', 'invalid_api_key', 'oauth', 'token_expired', 'bearer', 'invalid token'] },
  { type: 'billing', label: '帳務問題', keywords: ['billing', 'payment', 'credit', 'invoice', 'subscription'] },
];
const OTHER = 'other';

// 讀不到類型、或沒有任何關鍵字命中 → other
function classify(raw) {
  const s = typeof raw === 'string' ? raw.toLowerCase() : '';
  for (const r of ERROR_RULES) if (r.keywords.some((k) => s.includes(k))) return r.type;
  return OTHER;
}

// 同時支援 error 與 error_type；兩者都有時 error 優先（取第一個非空字串）
function pickError(e) {
  for (const v of [e.error, e.error_type]) if (typeof v === 'string' && v) return v;
  return '';
}

// ---- 樣本紀錄（白名單）----
const MAX_SAMPLES = 5;
const MAX_VALUE = 80;
const MAX_KEYS = 40;
const SAMPLE_FILE = 'stopfailure-samples.json';

const MASK = '[已遮蔽]';
const REDACT_PATTERNS = [
  /[A-Za-z]:[\\/][^\s"'<>|]*/g, // Windows 磁碟路徑 X:\... 或 X:/...
  /\/(?:Users|home)\/[^\s"'<>|]*/g, // /Users/...、/home/...
  /[^\s@"'<>]+@[^\s@"'<>]+\.[^\s@"'<>]+/g, // email
];
const redact = (s) => REDACT_PATTERNS.reduce((t, re) => t.replace(re, MASK), s);

// 只留：事件名稱、error／error_type 的值（限長）、其他欄位的鍵名（只收看起來像鍵名的字串）。
// 不記 cwd、session id、對話內容、提示詞、任何路徑。
function buildSample(e, now = Date.now()) {
  // 先遮蔽疑似敏感內容（磁碟路徑、email），再截長度
  const clip = (v) => (typeof v === 'string' ? redact(v).slice(0, MAX_VALUE) : '');
  const keys = Array.isArray(e.payload_keys) ? e.payload_keys : [];
  const other = keys.filter((k) => typeof k === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(k) && k !== 'error' && k !== 'error_type').slice(0, MAX_KEYS);
  return { at: new Date(now).toISOString(), event: 'StopFailure', error: clip(e.error), error_type: clip(e.error_type), other_keys: other };
}

// 只保留最早的 MAX_SAMPLES 筆；已滿就不再寫
function recordSample(dataDir, e, now) {
  try {
    const file = path.join(dataDir, SAMPLE_FILE);
    let list = [];
    try {
      list = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(list)) list = [];
    } catch {}
    if (list.length >= MAX_SAMPLES) return false;
    list.push(buildSample(e, now));
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(list, null, 2) + '\n');
    return true;
  } catch {
    return false; // 紀錄失敗不能影響 hook 處理
  }
}

module.exports = { redact, ERROR_RULES, OTHER, classify, pickError, buildSample, recordSample, SAMPLE_FILE, MAX_SAMPLES };
