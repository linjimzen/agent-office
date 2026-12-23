// 角色＝ .claude/agents/*.md。合併全域（~/.claude/agents）與專案自己的，同名時專案優先。
const fs = require('fs');
const os = require('os');
const path = require('path');

function readDir(dir, source) {
  let files;
  try {
    files = fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith('.md'));
  } catch {
    return [];
  }
  return files.map((f) => {
    const text = fs.readFileSync(path.join(dir, f), 'utf8');
    const fm = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] || '';
    const get = (k) => new RegExp(`^${k}:\\s*(.+)$`, 'm').exec(fm)?.[1]?.trim().replace(/^["']|["']$/g, '');
    return {
      id: f.replace(/\.md$/i, ''), // 檔名（編輯時用這個）
      name: get('name') || f.replace(/\.md$/i, ''),
      description: get('description') || '',
      source,
    };
  });
}

function list(projectPath) {
  const merged = new Map();
  for (const r of readDir(path.join(os.homedir(), '.claude', 'agents'), 'global')) merged.set(r.name, r);
  for (const r of readDir(path.join(projectPath, '.claude', 'agents'), 'project')) merged.set(r.name, r);
  return [...merged.values()].sort((a, b) => a.name.localeCompare(b.name));
}

// ---------- 編輯 ----------
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,40}$/;
const MODES = ['', 'default', 'acceptEdits', 'plan']; // 不提供 bypassPermissions（跳過所有權限檢查太危險）
const KNOWN = ['name', 'description', 'tools', 'model', 'permissionMode']; // 只改這些欄位，其他 frontmatter 原樣保留

function dirFor(scope, projectPath) {
  if (scope === 'global') return path.join(os.homedir(), '.claude', 'agents');
  if (scope === 'project' && projectPath) return path.join(projectPath, '.claude', 'agents');
  throw new Error('範圍必須是全域或某個專案');
}
function fileFor(scope, projectPath, name) {
  if (!NAME_RE.test(name || '')) throw new Error('角色名稱只能用英數、底線、連字號（最多 41 字）');
  const dir = dirFor(scope, projectPath);
  const f = path.join(dir, name + '.md');
  if (path.dirname(path.resolve(f)) !== path.resolve(dir)) throw new Error('路徑不合法');
  return { dir, file: f };
}

// 把 frontmatter 拆成「頂層欄位」：一行 `key:` 開頭，後面縮排或 `-` 開頭的行屬於同一個欄位
function splitFm(text) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { entries: [], body: text };
  const entries = [];
  for (const line of m[1].split(/\r?\n/)) {
    const k = /^([A-Za-z][\w-]*):/.exec(line);
    if (k) entries.push({ key: k[1], lines: [line] });
    else if (entries.length) entries[entries.length - 1].lines.push(line);
  }
  return { entries, body: m[2] };
}
const valueOf = (e) => (e ? e.lines[0].replace(/^[^:]*:\s*/, '').trim().replace(/^["']|["']$/g, '') : '');

function read(scope, projectPath, name) {
  const { file } = fileFor(scope, projectPath, name);
  const text = fs.readFileSync(file, 'utf8');
  const { entries, body } = splitFm(text);
  const g = (k) => valueOf(entries.find((e) => e.key === k));
  const other = entries.filter((e) => !KNOWN.includes(e.key)).map((e) => e.key);
  return { name, scope, description: g('description'), tools: g('tools'), model: g('model'), permissionMode: g('permissionMode'), body: body.replace(/^\r?\n/, ''), otherFields: other };
}

function save(scope, projectPath, name, f, { create = false, backupDir } = {}) {
  const { dir, file } = fileFor(scope, projectPath, name);
  if (!create && !fs.existsSync(file)) throw new Error('找不到這個角色');
  if (create && fs.existsSync(file)) throw new Error('已經有同名的角色');
  const one = (v) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim();
  const desc = one(f.description), tools = one(f.tools), model = one(f.model), mode = one(f.permissionMode);
  if (!desc) throw new Error('描述不能留空（Claude 靠描述決定何時使用這個角色）');
  if (!MODES.includes(mode)) throw new Error('不支援的權限模式');
  const set = { name, description: desc, tools, model, permissionMode: mode };
  const old = fs.existsSync(file) ? splitFm(fs.readFileSync(file, 'utf8')) : { entries: [], body: '' };
  const out = [];
  for (const k of KNOWN) { // 已知欄位：依固定順序輸出；空值（tools/model/permissionMode）就不寫，代表繼承預設
    if (set[k]) out.push(`${k}: ${set[k]}`);
  }
  for (const e of old.entries) if (!KNOWN.includes(e.key)) out.push(...e.lines); // 其他欄位原樣保留
  const text = `---\n${out.join('\n')}\n---\n${String(f.body ?? '').replace(/\r\n/g, '\n').replace(/^\n+/, '')}`;
  fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(file) && backupDir) { // 覆蓋前先備份
    fs.mkdirSync(backupDir, { recursive: true });
    fs.copyFileSync(file, path.join(backupDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-${scope}-${name}.md`));
  }
  fs.writeFileSync(file, text.endsWith('\n') ? text : text + '\n');
}

function remove(scope, projectPath, name, { backupDir } = {}) {
  const { file } = fileFor(scope, projectPath, name);
  if (!fs.existsSync(file)) throw new Error('找不到這個角色');
  if (backupDir) { fs.mkdirSync(backupDir, { recursive: true }); fs.copyFileSync(file, path.join(backupDir, `${new Date().toISOString().replace(/[:.]/g, '-')}-deleted-${scope}-${name}.md`)); }
  fs.unlinkSync(file);
}

function listScope(scope, projectPath) {
  return readDir(dirFor(scope, projectPath), scope).sort((a, b) => a.name.localeCompare(b.name));
}

module.exports = { list, listScope, read, save, remove, MODES, NAME_RE };
