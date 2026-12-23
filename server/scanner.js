// 掃描本機的 Claude Code 對話紀錄（~/.claude/projects），依「對話實際發生的資料夾」分組。
// 對話檔可能有上百 MB，所以只讀每個檔案開頭的一小段（取 cwd 與第一句提問），其餘靠 stat。
const fs = require('fs');
const path = require('path');
const { CLAUDE_DIR, UUID, size } = require('./transcripts');

const HEAD_BYTES = [64 * 1024, 2 * 1024 * 1024]; // 先讀 64KB，讀不到資料夾才放大到 2MB
const cache = new Map(); // 檔案 → { mtimeMs, bytes, info }

const norm = (p) => path.resolve(String(p || '')).toLowerCase();
const trimSep = (p) => p.replace(/[\\/]+$/, '');

function under(cwd, folder) {
  const c = norm(cwd), f = trimSep(norm(folder));
  return c === f || c.startsWith(f + path.sep);
}

// 讀檔案最後 64KB，找最後一筆 custom-title（Claude Code 的 /rename 會在檔尾追加這種紀錄）
function readCustomTitle(file, size) {
  const n = Math.min(size, 64 * 1024);
  if (!n) return '';
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(n);
    fs.readSync(fd, buf, 0, n, size - n);
    let found = '';
    for (const l of buf.toString('utf8').split('\n')) {
      if (!l.includes('"custom-title"')) continue;
      try { const j = JSON.parse(l); if (j.type === 'custom-title' && typeof j.customTitle === 'string') found = j.customTitle; } catch {}
    }
    return found;
  } finally {
    fs.closeSync(fd);
  }
}

function readHead(file, bytes) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return { text: buf.toString('utf8', 0, n), complete: n < bytes };
  } finally {
    fs.closeSync(fd);
  }
}

// 使用者提問的文字；略過指令、系統提醒等自動產生的訊息
function userText(msg) {
  let c = msg && msg.content;
  if (Array.isArray(c)) c = c.filter((x) => x && x.type === 'text').map((x) => x.text).join(' ');
  if (typeof c !== 'string') return '';
  c = c.trim();
  if (!c || /^<(command-|local-command|system-reminder|user-prompt)/.test(c) || c.startsWith('Caveat:')) return '';
  return c.replace(/\s+/g, ' ').slice(0, 100);
}

function parseHead({ text, complete }) {
  const lines = text.split('\n');
  if (!complete) lines.pop(); // 最後一行可能被截斷
  let cwd = '', title = '', started = 0;
  for (const l of lines) {
    if (!l) continue;
    let j;
    try {
      j = JSON.parse(l);
    } catch {
      continue;
    }
    if (!cwd && typeof j.cwd === 'string') cwd = j.cwd;
    if (!started && j.timestamp) started = Date.parse(j.timestamp) || 0;
    if (!title && j.type === 'user' && !j.isMeta && !j.isSidechain) title = userText(j.message);
    if (cwd && title) break;
  }
  return { cwd, title, started };
}

function headInfo(file, st) {
  const hit = cache.get(file);
  if (hit && hit.mtimeMs === st.mtimeMs && hit.bytes === st.size) return hit.info;
  let info = { cwd: '', title: '', started: 0 };
  for (const n of HEAD_BYTES) {
    try {
      info = parseHead(readHead(file, n));
    } catch {}
    if (info.cwd || st.size <= n) break;
  }
  try { info = { ...info, customTitle: readCustomTitle(file, st.size) }; } catch {}
  cache.set(file, { mtimeMs: st.mtimeMs, bytes: st.size, info });
  return info;
}

// 這段對話派出去的 subagent（士兵）：數量與種類（讀 subagents/*.meta.json）
function soldiers(projDir, sid) {
  const dir = path.join(projDir, sid, 'subagents');
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => f.endsWith('.meta.json'));
  } catch {
    return { count: 0, types: {} };
  }
  const types = {};
  for (const f of files) {
    let t = 'subagent';
    try {
      t = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).agentType || t;
    } catch {}
    types[t] = (types[t] || 0) + 1;
  }
  return { count: files.length, types };
}

// Claude Code 把路徑中所有非英數字元換成 "-" 當作資料夾名稱（無法直接還原，但可以拿來驗證候選路徑）
const encode = (p) => String(p).replace(/[^a-zA-Z0-9]/g, '-');

// 沿著磁碟機實際走訪資料夾，找出「編碼後等於 dirName」的真實路徑（例如 D--project-code-gitlab-cicd-poc → D:\project_code\gitlab-cicd-poc）。
// 編碼是有損的（\ : _ - 空白 都變成 -），所以要一層一層比對真實存在的子資料夾；找不到（例如資料夾已被刪除）回傳空字串。
const walkCache = new Map();
function decodeByWalking(dirName) {
  if (walkCache.has(dirName)) return walkCache.get(dirName);
  const m = /^([A-Za-z])--(.*)$/.exec(dirName);
  const walk = (cur, rem) => {
    let names = [];
    try {
      names = fs.readdirSync(cur, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      return '';
    }
    for (const n of names) {
      const e = encode(n);
      if (rem === e) return path.join(cur, n);
      if (rem.startsWith(e + '-')) {
        const r = walk(path.join(cur, n), rem.slice(e.length + 1));
        if (r) return r;
      }
    }
    return '';
  };
  const found = m ? walk(m[1].toUpperCase() + ':\\', m[2]) : '';
  const res = found && encode(found) === dirName ? found : '';
  if (res) walkCache.set(dirName, res); // 只快取成功的（資料夾之後可能被建立）
  return res;
}

// 一個專案資料夾（~/.claude/projects/<編碼名稱>）對應的真實路徑。依序嘗試：
//  1. 對話開頭的 cwd 裡，編碼後剛好等於資料夾名稱的那個
//  2. 沿著磁碟機走訪反推
//  3. 都找不到：取出現最多次的 cwd 當「推測」（approx），並且不併入其他專案、不能蓋成辦公室
// （單一對話開頭的 cwd 可能是剛開始時所在的資料夾，之後換過，所以不能直接拿來分組）
function projectPathOf(dirName, cwds) {
  const uniq = [...new Set(cwds.filter(Boolean))];
  const exact = uniq.find((c) => encode(c) === dirName);
  if (exact) return { path: exact, approx: false };
  const walked = decodeByWalking(dirName);
  if (walked) return { path: walked, approx: false };
  const count = new Map();
  for (const c of cwds.filter(Boolean)) count.set(c, (count.get(c) || 0) + 1);
  return { path: [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || '', approx: true };
}

// 回傳依專案資料夾分好組的對話。folder 為空＝整台電腦；否則只留下路徑在 folder 底下（含自己）的專案。
function scan(folder, claudeDir = CLAUDE_DIR) {
  const root = path.join(claudeDir, 'projects');
  let dirs = [];
  try {
    dirs = fs.readdirSync(root);
  } catch {}
  const groups = new Map();
  for (const d of dirs) {
    const projDir = path.join(root, d);
    let files = [];
    try {
      files = fs.readdirSync(projDir).filter((f) => f.endsWith('.jsonl') && UUID.test(f.slice(0, -6)));
    } catch {
      continue;
    }
    const convs = [];
    for (const f of files) {
      const file = path.join(projDir, f);
      let st;
      try {
        st = fs.statSync(file);
      } catch {
        continue;
      }
      const sid = f.slice(0, -6);
      const info = headInfo(file, st);
      const sd = soldiers(projDir, sid);
      convs.push({
        cwd: info.cwd,
        c: {
          sessionId: sid,
          title: info.customTitle || info.title, // Claude 的名稱（/rename）優先，沒有才用第一句提問
          renamed: !!info.customTitle,
          prompt: info.title,
          started: info.started,
          mtime: st.mtimeMs,
          bytes: st.size + size(path.join(projDir, sid)), // 對話本體＋它的 subagent／工具輸出資料夾
          soldiers: sd.count,
          soldierTypes: sd.types,
        },
      });
    }
    if (!convs.length) continue;
    const { path: cwd, approx } = projectPathOf(d, convs.map((x) => x.cwd));
    if (folder && !(cwd && under(cwd, folder))) continue;
    const key = approx ? `~${d}` : norm(cwd); // 推測的路徑不併入其他專案；確定的路徑相同才合併
    if (!groups.has(key)) groups.set(key, { key, cwd, approx, unknownDir: cwd ? '' : d, conversations: [] });
    groups.get(key).conversations.push(...convs.map((x) => x.c));
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.conversations.sort((a, b) => b.mtime - a.mtime);
    g.bytes = g.conversations.reduce((n, c) => n + c.bytes, 0);
    g.last = g.conversations[0].mtime;
    g.exists = g.cwd ? fs.existsSync(g.cwd) : false; // 資料夾可能已經被刪掉，只剩對話
  }
  return out.sort((a, b) => b.last - a.last);
}

// 資料夾瀏覽：不給路徑＝列出磁碟機。只回傳子資料夾名稱，不讀任何檔案內容。
function listDir(p) {
  if (!p) {
    const drives = [];
    for (let c = 65; c <= 90; c++) {
      const d = `${String.fromCharCode(c)}:\\`;
      try {
        if (fs.existsSync(d)) drives.push(d);
      } catch {}
    }
    return { path: '', parent: null, dirs: drives, drives: true };
  }
  const resolved = path.resolve(p);
  const st = fs.statSync(resolved); // 不存在會丟出錯誤，由呼叫端轉成訊息
  if (!st.isDirectory()) throw new Error('這不是資料夾');
  const dirs = fs
    .readdirSync(resolved, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.name.startsWith('$') && e.name !== 'System Volume Information')
    .map((e) => e.name)
    .sort((a, b) => a.localeCompare(b));
  const parent = path.dirname(resolved);
  return { path: resolved, parent: parent === resolved ? '' : parent, dirs };
}

module.exports = { scan, listDir, norm, under };
