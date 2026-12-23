'use strict';
// 角色用途標籤：commander＝只當指揮官、soldier＝只當士兵（由指揮官派工）、both＝兩者皆可（預設）。
// 存在本機 data/role-kinds.json，不寫進角色 .md（不動 Claude 的檔案格式）。
const fs = require('fs');
const path = require('path');
const KINDS = ['both', 'commander', 'soldier'];

const load = (file) => { try { const o = JSON.parse(fs.readFileSync(file, 'utf8')); return o && typeof o === 'object' ? o : {}; } catch { return {}; } };
const keyOf = (scope, projectId, id) => `${scope === 'global' ? 'global' : projectId}:${id}`;
function set(file, kinds, key, kind) {
  if (!KINDS.includes(kind)) throw new Error('不支援的用途');
  if (kind === 'both') delete kinds[key]; else kinds[key] = kind;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(kinds, null, 2));
}
function drop(file, kinds, key) { if (key in kinds) { delete kinds[key]; fs.writeFileSync(file, JSON.stringify(kinds, null, 2)); } }
module.exports = { load, set, drop, keyOf, KINDS };
