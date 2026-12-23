// 找出並刪除某幾個 session 的 Claude Code 對話紀錄。這是「不可復原」的操作，所以：
//  - 只認標準 UUID 格式的 session id（擋掉 ../ 之類的路徑跳脫）
//  - 只刪「完整檔名＝session id」的檔案／資料夾，不用萬用字元、不碰其他對話
//  - 解析後的路徑必須在 ~/.claude 底下
const fs = require('fs');
const os = require('os');
const path = require('path');

const CLAUDE_DIR = path.join(os.homedir(), '.claude');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function size(p) {
  let st;
  try {
    st = fs.lstatSync(p);
  } catch {
    return 0;
  }
  if (!st.isDirectory()) return st.size;
  let n = 0;
  for (const f of fs.readdirSync(p)) n += size(path.join(p, f));
  return n;
}

// 回傳 [{ path, bytes }]：這些 session 在本機留下的所有對話相關檔案
function targets(sessionIds, claudeDir = CLAUDE_DIR) {
  const out = [];
  const add = (p) => {
    if (fs.existsSync(p) && path.resolve(p).startsWith(claudeDir + path.sep)) out.push({ path: path.resolve(p), bytes: size(p) });
  };
  let projectDirs = [];
  try {
    projectDirs = fs.readdirSync(path.join(claudeDir, 'projects'));
  } catch {}
  for (const sid of new Set(sessionIds || [])) {
    if (typeof sid !== 'string' || !UUID.test(sid)) continue;
    for (const d of projectDirs) {
      add(path.join(claudeDir, 'projects', d, `${sid}.jsonl`)); // 對話本體
      add(path.join(claudeDir, 'projects', d, sid)); // 該對話的 subagent／工具輸出資料夾
    }
    add(path.join(claudeDir, 'session-env', sid));
    add(path.join(claudeDir, 'file-history', sid)); // 檔案修改的還原點
    add(path.join(claudeDir, 'debug', `${sid}.txt`));
  }
  return out;
}

function remove(list, claudeDir = CLAUDE_DIR) {
  let deleted = 0, bytes = 0;
  const failed = [];
  for (const t of list) {
    if (!path.resolve(t.path).startsWith(claudeDir + path.sep)) continue; // 再確認一次：只刪 claudeDir 底下的東西
    try {
      fs.rmSync(t.path, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      deleted++;
      bytes += t.bytes;
    } catch (e) {
      failed.push(`${t.path}（${e.code || e.message}）`);
    }
  }
  return { deleted, bytes, failed };
}

// 在對話檔結尾追加一行 custom-title（與 Claude Code 的 /rename 相同格式）。只追加，不改既有內容。
function appendTitle(sessionId, title, claudeDir = CLAUDE_DIR) {
  if (typeof sessionId !== 'string' || !UUID.test(sessionId)) throw new Error('不是有效的對話 ID');
  const clean = String(title ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 100);
  if (!clean) throw new Error('名稱不能是空的');
  const root = path.join(claudeDir, 'projects');
  let file = '';
  for (const d of fs.readdirSync(root)) {
    const p = path.join(root, d, `${sessionId}.jsonl`);
    if (fs.existsSync(p) && path.resolve(p).startsWith(path.resolve(root) + path.sep)) { file = p; break; }
  }
  if (!file) throw new Error('找不到這段對話的檔案');
  const st = fs.statSync(file);
  let lead = '';
  if (st.size) { // 結尾若沒有換行，先補一個，避免和最後一行黏在一起
    const fd = fs.openSync(file, 'r'); const b = Buffer.alloc(1);
    try { fs.readSync(fd, b, 0, 1, st.size - 1); } finally { fs.closeSync(fd); }
    if (b[0] !== 10) lead = '\n';
  }
  fs.appendFileSync(file, lead + JSON.stringify({ type: 'custom-title', customTitle: clean, sessionId }) + '\n');
  fs.utimesSync(file, st.atime, st.mtime); // 還原修改時間：改名不算「對話有更新」，否則「上次對話日期」會變、也會被誤判成使用中
  return { file, title: clean };
}

module.exports = { appendTitle, targets, remove, size, CLAUDE_DIR, UUID };
