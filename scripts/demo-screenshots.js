// 產生 README 用的示範截圖（docs/images/）。用法：node scripts/demo-screenshots.js
// 完全隔離：自己啟動伺服器（專屬埠、暫存資料／runtime／HOME），不碰 4317、不碰真實 ~/.claude，不真的開 claude。
// 專案與人物名稱全部是通用假名（web-app、api-server…），不含任何真實專案或對話名稱。
// 人物是用假的 hook 事件建立的「外部 session」；為了拍出不透明的 UI 角色外觀，只在瀏覽器端改寫收到的 state（不影響伺服器）。
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.DEMO_PORT) || 4901;
const OUT = path.join(ROOT, 'docs', 'images');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-demo-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(50); } }
const dirs = { data: path.join(tmp, 'data'), runtime: path.join(tmp, 'runtime'), home: path.join(tmp, 'home') };
for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
let state = { projects: [], agents: [] }, token = null;

const child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
  cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dirs.data, AGENT_OFFICE_RUNTIME_DIR: dirs.runtime, USERPROFILE: dirs.home, HOME: dirs.home, AGENT_OFFICE_ID: '', AGENT_OFFICE_TOKEN: '' },
});
let log = ''; child.stdout.on('data', (d) => (log += d)); child.stderr.on('data', (d) => (log += d));
const post = (body) => new Promise((res, rej) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': token } }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
  req.on('error', rej); req.end(JSON.stringify(body));
});
const ev = (sid, cwd, event, extra = {}) => post({ session_id: sid, cwd, event, ...extra });

// 假資料：三棟房子、數個人物與狀態
const PROJECTS = ['web-app', 'api-server', 'mobile-app'];
const PEOPLE = [ // [session, 專案, 子資料夾（＝顯示名稱）, 角色, 狀態]
  ['s1', 'web-app', 'Mia', 'pm', 'working'], ['s2', 'web-app', 'Leo', 'coder', 'working'], ['s3', 'web-app', 'Ava', 'tester', 'waiting'],
  ['s4', 'api-server', 'Noah', 'coder', 'working'], ['s5', 'api-server', 'Zoe', 'pm', 'idle'],
  ['s6', 'mobile-app', 'Eli', 'coder', 'working'],
];

(async () => {
  let browser;
  try {
    const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(dirs.runtime, 'server.json'), 'utf8')); } catch { return null; } }, 15000);
    if (!info || info.port !== PORT) throw new Error('伺服器沒起來：' + log);
    token = info.token;
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
    ws.on('message', (raw) => { const m = JSON.parse(raw); if (m.t === 'state') state = m; });
    await new Promise((r) => ws.on('open', r));
    const dir = {};
    for (const n of PROJECTS) { dir[n] = path.join(tmp, 'work', n); fs.mkdirSync(dir[n], { recursive: true }); ws.send(JSON.stringify({ t: 'addProject', path: dir[n], name: n })); }
    await until(() => PROJECTS.every((n) => state.projects.some((p) => p.name === n)), 15000);
    for (const [sid, proj, name, , st] of PEOPLE) {
      const cwd = path.join(dir[proj], name); fs.mkdirSync(cwd, { recursive: true });
      await ev(sid, cwd, 'SessionStart');
      if (st === 'working') await ev(sid, cwd, 'PreToolUse', { tool: 'Edit' });
      if (st === 'waiting') await ev(sid, cwd, 'Notification', { notification_type: 'permission_prompt' });
    }
    await sleep(500);
    if (process.env.DEMO_DUMP) { console.log(JSON.stringify(state.agents[0], null, 1)); }

    const edge = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'].filter(Boolean).find((p) => fs.existsSync(p));
    if (!edge) throw new Error('找不到 Edge／Chrome（可用 EDGE_PATH 指定）');
    const puppeteer = require('puppeteer-core');
    browser = await puppeteer.launch({ executablePath: edge, headless: 'new', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], defaultViewport: { width: 1500, height: 850 } });
    const page = await browser.newPage();
    // 只改瀏覽器端：外部 session → UI 角色外觀（不透明、帶角色名稱）
    const roles = Object.fromEntries(PEOPLE.map(([sid, , name, role]) => [name, role]));
    await page.evaluateOnNewDocument((roles) => {
      const orig = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'data').get;
      Object.defineProperty(MessageEvent.prototype, 'data', { get() {
        const v = orig.call(this);
        if (typeof v !== 'string' || !v.startsWith('{"t":"state"')) return v;
        try { const m = JSON.parse(v); for (const a of m.agents || []) { const nm = String(a.cwd || '').split(/[\\/]/).pop(); if (roles[nm]) { a.kind = 'ui'; a.role = roles[nm]; a.name = nm; a.external = false; } } return JSON.stringify(m); } catch { return v; }
      } });
    }, roles);
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__scene?.snapshot && window.__scene.snapshot().houses.length >= 3, { timeout: 30000 });
    await sleep(2500);
    fs.mkdirSync(OUT, { recursive: true });
    const shot = async (name) => { await page.screenshot({ path: path.join(OUT, name) }); console.log('已輸出', name); };
    const id = (n) => state.projects.find((p) => p.name === n).id;
    await page.click('#btn-collapse'); // 收起右側終端機（demo 沒有真的 claude，終端機是空的）
    await sleep(800);
    await page.click('#btn-home'); await sleep(3000); await shot('01-overview.png');
    await page.evaluate((i) => window.__scene.flyTo(i), id('web-app')); await sleep(3500); await shot('02-house-exterior.png');
    await page.evaluate((i) => window.__scene.enterRoom(i), id('web-app')); await sleep(5000); await shot('03-interior.png');
  } finally {
    try { browser && (await browser.close()); } catch {}
    const pid = child.pid; child.kill(); await sleep(300);
    if (child.exitCode === null) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F']);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
})().catch((e) => { console.error('失敗：', e.message); process.exitCode = 1; });
