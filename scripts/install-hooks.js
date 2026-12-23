// 把 agent-office 的狀態回報 hooks 寫入（或移除）Claude Code 的全域 settings.json，
// 讓 VS Code 等地方開的「外部 session」也會出現在園區裡。
//
// 用法：
//   node scripts/install-hooks.js              安裝（先備份）
//   node scripts/install-hooks.js --uninstall  移除（只移除 agent-office 的條目，不動其他 hooks）
//   node scripts/install-hooks.js --dry-run    只顯示會改什麼，不寫檔
//   node scripts/install-hooks.js --settings <路徑>   指定 settings 檔（預設 ~/.claude/settings.json，測試用）
const fs = require('fs');
const os = require('os');
const path = require('path');
const { HOOK_EVENTS } = require('../server/settings');

const args = process.argv.slice(2);
const uninstall = args.includes('--uninstall');
const dryRun = args.includes('--dry-run');
const i = args.indexOf('--settings');
const file = i >= 0 ? path.resolve(args[i + 1]) : path.join(os.homedir(), '.claude', 'settings.json');

const fwd = (p) => p.replace(/\\/g, '/');
const HOOK_PATH = fwd(path.resolve(__dirname, 'hook.js'));
const command = `"${fwd(process.execPath)}" "${HOOK_PATH}"`;
const isOurs = (h) => typeof h?.command === 'string' && fwd(h.command).includes(HOOK_PATH); // 靠 hook.js 的路徑辨認

let text = null;
let settings = {};
if (fs.existsSync(file)) {
  text = fs.readFileSync(file, 'utf8');
  try {
    settings = JSON.parse(text);
  } catch (e) {
    console.error(`無法解析 ${file}（${e.message}）。為了安全，沒有做任何修改。`);
    process.exit(1);
  }
}

const hooks = (settings.hooks && typeof settings.hooks === 'object' ? settings.hooks : {});
let removed = 0, added = 0;

// 先移除舊的 agent-office 條目（讓安裝可重複執行、不會重複加）
for (const ev of Object.keys(hooks)) {
  hooks[ev] = (hooks[ev] || [])
    .map((g) => ({ ...g, hooks: (g.hooks || []).filter((h) => (isOurs(h) ? (removed++, false) : true)) }))
    .filter((g) => g.hooks.length > 0);
  if (hooks[ev].length === 0) delete hooks[ev];
}
if (!uninstall) {
  for (const ev of HOOK_EVENTS) {
    (hooks[ev] = hooks[ev] || []).push({ hooks: [{ type: 'command', command, timeout: 5 }] });
    added++;
  }
}
if (Object.keys(hooks).length) settings.hooks = hooks;
else delete settings.hooks;

const next = JSON.stringify(settings, null, 2) + '\n';
console.log(`${uninstall ? '移除' : '安裝'}：檔案 ${file}`);
console.log(`  移除舊的 agent-office 條目 ${removed} 個；新增 ${added} 個`);
if (dryRun) return console.log('（--dry-run：沒有寫入任何檔案）');
if (!uninstall && text === null) console.log('  （檔案原本不存在，會新建）');

if (text !== null && next === text) return console.log('  內容沒有變化，不需要寫入。');
if (text !== null) {
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const backup = `${file}.agent-office-backup-${stamp}`;
  fs.copyFileSync(file, backup);
  console.log(`  已備份原檔：${backup}`);
}
fs.mkdirSync(path.dirname(file), { recursive: true });
const tmp = `${file}.agent-office-tmp`;
fs.writeFileSync(tmp, next);
fs.renameSync(tmp, file);
console.log(uninstall ? '  完成。已移除 agent-office 的 hooks。' : '  完成。新開的 Claude Code 視窗才會生效（已開著的視窗不會出現在園區）。\n  移除方式：node scripts/install-hooks.js --uninstall');
