'use strict';
// 對話的自訂名稱：存在本機 data/names.json（對話 ID → 名稱）。不會修改 Claude 的對話檔。
const fs = require('fs');
const path = require('path');
const { UUID } = require('./transcripts');
const MAX = 60;

function load(file) {
  try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; }
}
// 名稱為空＝清除自訂名稱，回到原本的標題
function set(file, names, sessionId, name) {
  if (!UUID.test(sessionId)) throw new Error('不是有效的對話 ID');
  const clean = String(name ?? '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX);
  if (clean) names[sessionId] = clean; else delete names[sessionId];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(names, null, 2));
  return clean;
}
module.exports = { load, set, MAX };
