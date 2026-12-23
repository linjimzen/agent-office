'use strict';
// 全域禁止清單（config/global-deny.json）的讀寫。locked 條目是硬性限制：
// 伺服器端拒絕刪除與修改，網頁只是顯示 🔒。要改只能手動編輯檔案。
const fs = require('fs');
const { DENY_FILE } = require('./config');

const RULE_RE = /^[A-Za-z][A-Za-z0-9_]{0,40}(\(.{1,300}\))?$/; // Tool 或 Tool(模式)，例如 Bash(rm -rf*)

function read(file = DENY_FILE) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function write(doc, file = DENY_FILE) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2) + '\n');
  fs.renameSync(tmp, file); // 先寫暫存檔再換名，避免寫到一半損壞
}

function list(file) {
  return read(file).rules.map((r) => ({ rule: r.rule, why: r.why || '', locked: !!r.locked }));
}

// 新增的一律不是 locked（locked 只能手動改檔）
function add(rule, why, file) {
  rule = String(rule ?? '').trim();
  why = String(why ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, 200);
  if (!RULE_RE.test(rule)) throw new Error('規則格式不對。範例：Bash(rm -rf*)、PowerShell(Remove-Item*)、WebFetch');
  const doc = read(file);
  if (doc.rules.some((r) => r.rule === rule)) throw new Error('這條規則已經存在');
  doc.rules.push({ rule, locked: false, why });
  write(doc, file);
}

function remove(rule, file) {
  const doc = read(file);
  const r = doc.rules.find((x) => x.rule === rule);
  if (!r) throw new Error('找不到這條規則');
  if (r.locked) throw new Error('這是 🔒 硬性限制，不能從網頁刪除。要改只能手動編輯 config/global-deny.json。');
  doc.rules = doc.rules.filter((x) => x !== r);
  write(doc, file);
}

module.exports = { list, add, remove, RULE_RE };
