// 專案清單：存在 data/projects.json（專案＝一個資料夾路徑）
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DATA_DIR, ROOT } = require('./config');

const FILE = path.join(DATA_DIR, 'projects.json');

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'));
  } catch {
    // 第一次執行：預設登錄 agent-office 自己
    const seed = [{ id: crypto.randomUUID(), name: path.basename(ROOT), path: ROOT }];
    save(seed);
    return seed;
  }
}

function save(list) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(list, null, 2) + '\n');
}

function add(list, rawPath, name) {
  const p = path.resolve(String(rawPath || '').trim().replace(/^"|"$/g, ''));
  if (!fs.existsSync(p) || !fs.statSync(p).isDirectory()) throw new Error(`資料夾不存在：${p}`);
  if (list.some((x) => x.path.toLowerCase() === p.toLowerCase())) throw new Error('這個資料夾已經登錄過了');
  const item = { id: crypto.randomUUID(), name: (name || '').trim() || path.basename(p), path: p };
  list.push(item);
  save(list);
  return item;
}

function remove(list, id) {
  const i = list.findIndex((x) => x.id === id);
  if (i < 0) throw new Error('找不到這個專案');
  list.splice(i, 1);
  save(list);
}

module.exports = { load, add, remove };
