// hook 用：判斷 PreToolUse 的指令／檔案路徑「碰到哪些已登錄專案」（#18，見 docs/31-command-interactions.md）。
// 隱私：這個模組只在本機比對，輸出只有「專案 id」（來自 data/projects.json，數量與長度都有上限）。
// 指令文字、路徑文字永遠不離開這個程序。任何錯誤都回空陣列（fail-open），不丟例外。
const fs = require('fs');
const path = require('path');

const MAX_TOUCHED = 5; // 一次事件最多回報幾個專案
const MAX_ID_LEN = 80;
const MAX_TEXT = 20000; // 只掃指令前面這麼多字，避免超長指令拖慢 hook
const FILE_TOOLS = { Read: ['file_path'], Edit: ['file_path'], Write: ['file_path'], MultiEdit: ['file_path'], NotebookEdit: ['notebook_path'], Glob: ['path', 'pattern'], Grep: ['path'] };

// 路徑／文字正規化：小寫、反斜線與連續斜線變成單一 /、Git Bash 的 /d/…（與 /mnt/d/…、/cygdrive/d/…）變成 d:/…
function norm(s) {
  let t = String(s).slice(0, MAX_TEXT).replace(/[\\/]+/g, '/').toLowerCase();
  t = t.replace(/(^|[^a-z0-9_.\-/:])\/(?:mnt|cygdrive)\/([a-z])\/(?=[^/\s])/g, '$1$2:/');
  t = t.replace(/(^|[^a-z0-9_.\-/:])\/([a-z])\/(?=[^/\s])/g, '$1$2:/');
  return t;
}
const stripTail = (s) => s.replace(/\/+$/, '');
// 絕對路徑裡的 /../、/./ 先正規化（D:/proj/foo/../other → d:/proj/other）；路徑含空白時只處理到第一個空白（已知限制）
const collapseDots = (t) => t.replace(/[a-z]:\/[^\s"'`;&|<>()]*/g, (m) => (/\/\.\.?(\/|$)/.test(m) ? path.posix.normalize(m) : m));
// 「只是提到路徑」不算碰到：echo／printf 的引數（到分號、管線、& 或重新導向 > 為止）、以及 -m／--message／--body／--title／--notes 後面引號內的文字
const MENTION = [/(?:^|[\s;&|(])(?:echo|printf)(?![\w-])[^;&|\n>]*/g, /(?:^|\s)(?:-m|--message|--body|--title|--notes)(?:=|\s+|(?=["']))\s*(?:"[^"]*"|'[^']*')/g];
const stripMentions = (t) => MENTION.reduce((x, re) => x.replace(re, ' '), t);
const isAbs = (p) => /^[a-z]:(\/|$)/.test(p) || p.startsWith('/');

// 在（已正規化的）text 中找出落在哪些專案資料夾內。
// 邊界：前一個字元不能是路徑／名稱字元（避免 xd:/proj 之類）；後一個字元必須是分隔符、空白、引號或指令符號（foo 不會誤判 foo-bar／foo.bak）。
// 巢狀專案（A 底下還有登錄 B）：同一個位置取路徑最長的那個。
const BEFORE_BAD = /[\p{L}\p{N}_.\-/]/u;
const AFTER_OK = /[\/\s"'`;&|<>(),:*?{}\[\]=]/;
function match(text, projects) {
  const found = new Map(); // 位置 → { len, id }
  for (const p of projects) {
    const np = stripTail(norm(p.path));
    if (!np || /^([a-z]:)?$/.test(np)) continue; // 登錄在磁碟機根目錄的專案不比對（會碰到整顆磁碟）
    for (let from = 0, i; (i = text.indexOf(np, from)) !== -1; from = i + 1) {
      const before = i > 0 ? text[i - 1] : '', after = text[i + np.length];
      if (before && BEFORE_BAD.test(before)) continue;
      if (after !== undefined && !AFTER_OK.test(after)) continue;
      const cur = found.get(i);
      if (!cur || cur.len < np.length) found.set(i, { len: np.length, id: p.id });
    }
  }
  const ids = [];
  for (const [, v] of [...found].sort((a, b) => a[0] - b[0])) if (!ids.includes(v.id)) ids.push(v.id);
  return ids;
}

// 相對路徑：cd／pushd／--cwd／--add-dir／--directory 後面的參數若是相對的，依事件的 cwd 解析後一併比對
const REL_ARG = /(?:^|[\s;&|(])(?:cd|pushd|--cwd|--add-dir|--directory)(?:\s+|=)("[^"]*"|'[^']*'|[^\s;&|)"']+)/g;
function relativeTargets(text, cwdN) {
  const out = [];
  if (!cwdN || !isAbs(cwdN)) return out;
  for (const m of text.matchAll(REL_ARG)) {
    const arg = m[1].replace(/^["']|["']$/g, '').replace(/\/+$/, '');
    if (!arg || arg === '-' || isAbs(arg) || /^[~$%]/.test(arg)) continue;
    out.push(path.posix.normalize(cwdN + '/' + arg));
  }
  return out;
}

function loadProjects(dataDir) {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(dataDir, 'projects.json'), 'utf8'));
    return Array.isArray(list) ? list.filter((p) => p && typeof p.id === 'string' && p.id.length <= MAX_ID_LEN && typeof p.path === 'string' && p.path) : [];
  } catch { return []; }
}

// e：hook 的 stdin payload。回傳專案 id 陣列（可能為空）。只處理 PreToolUse 的 Bash 與帶檔案路徑的工具。
function touchedProjects(e, dataDir) {
  try {
    if (!e || e.hook_event_name !== 'PreToolUse' || !e.tool_input || typeof e.tool_input !== 'object') return [];
    const ti = e.tool_input, tool = e.tool_name;
    const fields = tool === 'Bash' ? ['command'] : FILE_TOOLS[tool];
    if (!fields) return [];
    const vals = fields.map((f) => ti[f]).filter((v) => typeof v === 'string' && v);
    if (!vals.length) return [];
    const projects = loadProjects(dataDir);
    if (!projects.length) return [];
    const cwdN = typeof e.cwd === 'string' && e.cwd ? stripTail(norm(e.cwd)) : '';
    const texts = [];
    for (const v of vals) {
      let t = collapseDots(norm(v));
      if (tool === 'Bash') t = stripMentions(t);
      texts.push(t);
      if (tool === 'Bash') texts.push(...relativeTargets(t, cwdN));
      else if (!isAbs(t) && cwdN && !/^[~$%]/.test(t)) texts.push(path.posix.normalize(cwdN + '/' + t));
    }
    const ids = [];
    for (const id of match(texts.join('\n'), projects)) if (!ids.includes(id)) ids.push(id);
    return ids.slice(0, MAX_TOUCHED);
  } catch { return []; }
}

module.exports = { touchedProjects, MAX_TOUCHED };
