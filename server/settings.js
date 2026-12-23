// 產生「只給 UI 啟動的 agent」用的 settings 檔，透過 claude --settings 傳入。
// 內容：全域禁止清單（permissions.deny）＋回報狀態用的 hooks。完全不碰 ~/.claude/settings.json。
const fs = require('fs');
const path = require('path');
const { RUNTIME_DIR, DENY_FILE, HOOK_SCRIPT } = require('./config');

const HOOK_EVENTS = [
  'SessionStart',
  'UserPromptSubmit',
  'PreToolUse',
  'PostToolUse',
  'Notification',
  'Stop',
  'StopFailure',
  'SessionEnd',
  'SubagentStart',
  'SubagentStop',
];

const fwd = (p) => p.replace(/\\/g, '/'); // hooks 由 Git Bash 執行，路徑用正斜線

function build() {
  const deny = JSON.parse(fs.readFileSync(DENY_FILE, 'utf8')).rules.map((r) => r.rule);
  const command = `"${fwd(process.execPath)}" "${fwd(HOOK_SCRIPT)}"`;
  const hooks = {};
  for (const ev of HOOK_EVENTS) hooks[ev] = [{ hooks: [{ type: 'command', command, timeout: 5 }] }];

  fs.mkdirSync(RUNTIME_DIR, { recursive: true });
  const file = path.join(RUNTIME_DIR, 'agent-settings.json');
  fs.writeFileSync(file, JSON.stringify({ permissions: { deny }, hooks }, null, 2) + '\n');
  return file;
}

module.exports = { build, HOOK_EVENTS };
