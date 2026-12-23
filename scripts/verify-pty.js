// 驗證 node-pty 在 Windows 能不能開終端機（M1 第一步）
// 用法：node scripts/verify-pty.js
const pty = require('node-pty');
const { execFileSync } = require('child_process');

// node-pty 在 Windows 不會幫你在 PATH 找程式，要給完整路徑
function resolveExe(name) {
  return execFileSync('where.exe', [name], { encoding: 'utf8' }).split(/\r?\n/)[0].trim();
}

function run(title, file, args, input, killAfter = 6000) {
  return new Promise((resolve) => {
    const term = pty.spawn(file, args, {
      name: 'xterm-256color',
      cols: 100,
      rows: 30,
      cwd: process.cwd(),
      env: process.env,
    });
    let out = '';
    let exited = false;
    term.onData((d) => (out += d));
    term.onExit(({ exitCode }) => {
      exited = true;
      clearTimeout(killTimer);
      console.log(`\n=== ${title}（結束碼 ${exitCode}）===`);
      console.log(out.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').trim());
      resolve({ out, exitCode });
    });
    if (input) setTimeout(() => term.write(input), 1500);
    // 程序還沒自己結束就強制結束（已結束的不能再 kill，否則會出 AttachConsole 錯誤）
    const killTimer = setTimeout(() => { if (!exited) term.kill(); }, killAfter);
  });
}

(async () => {
  // 測試 1：一次性指令
  await run('測試 1：claude --version', resolveExe('claude'), ['--version']);
  // 測試 2：互動式 shell，送出文字收回應、再 exit
  await run('測試 2：互動 PowerShell', resolveExe('powershell.exe'), ['-NoLogo'], 'echo hello-from-pty\r\nexit\r\n');
  // 測試 3：互動版 claude 的 TUI（只看開機畫面，不送任何提問；4 秒後結束）
  await run('測試 3：互動版 claude（開機畫面）', resolveExe('claude'), [], null, 4000);
  // Windows 上 pty 的 conhost 外殼不會自己釋放，要明確結束，否則腳本會卡住
  process.exit(0);
})();
