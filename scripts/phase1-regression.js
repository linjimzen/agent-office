// 階段一回歸驗證（#9）：用 puppeteer-core + 本機 Edge 自動檢查「手動檢查清單」裡能自動化的項目。用法：npm run test:phase1
// 安全邊界：
//  - 只連 127.0.0.1；自己啟動伺服器在專屬埠（環境變數 PHASE1_PORT，預設 4533），絕不連 4317，結束時只關自己啟動的那個。
//  - 不動 ~/.claude/settings.json；不刪、不寫真實對話。需要「會動資料」的操作（改名、喚醒、對話紀錄、設定）一律在瀏覽器端攔截 WebSocket.send，
//    只檢查「會送出什麼訊息」，不真的送到伺服器（設定面板例外：只讀取禁止清單與角色清單，並確認沒有送出任何寫入訊息）。
//  - 刪除 agent（睡眠／徹底刪除）需要真的 claude agent，不在這裡自動化，見 docs/20-phase1-summary.md 的人工驗收清單；
//    刪除的「安全性」部分（不合法 session id 不會誤刪）用假的 ~/.claude 資料夾在 A 區檢查。（注意：只有 A 區與 scanner 用假資料；被啟動的伺服器本身仍會唯讀掃描真實 ~/.claude，不會寫入或刪除。）
const puppeteer = require('puppeteer-core');
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { targets, remove } = require('../server/transcripts');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.PHASE1_PORT) || 4533;
if (PORT === 4317) { console.error('拒絕使用 4317（那是使用者的主伺服器）'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

// ---- A. 刪除的安全性（假的 ~/.claude，不碰真實資料）----
{
  const fake = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-p1-fake-')));
  const SID = '11111111-2222-3333-4444-555555555555', OTHER = '99999999-8888-7777-6666-555555555555';
  fs.mkdirSync(path.join(fake, 'projects', 'P1', SID), { recursive: true });
  for (const f of [`${SID}.jsonl`, `${OTHER}.jsonl`]) fs.writeFileSync(path.join(fake, 'projects', 'P1', f), 'x');
  fs.writeFileSync(path.join(fake, 'secret.txt'), 'do-not-delete');
  check('A 刪除安全：不合法的 session id（../、*、亂碼）一律忽略', targets(['../secret.txt', '..\\..\\x', '*', ''], fake).length === 0);
  const t = targets([SID], fake); remove(t, fake);
  check('A 刪除安全：只刪自己的對話，別的對話與其他檔案完好', !fs.existsSync(path.join(fake, 'projects', 'P1', `${SID}.jsonl`)) && fs.existsSync(path.join(fake, 'projects', 'P1', `${OTHER}.jsonl`)) && fs.existsSync(path.join(fake, 'secret.txt')));
  fs.rmSync(fake, { recursive: true, force: true });
}

function findEdge() {
  const list = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  const hit = list.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('找不到 Edge，請設定環境變數 EDGE_PATH 指向 msedge.exe');
  return hit;
}
const ping = () => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false)); req.setTimeout(1500, () => { req.destroy(); resolve(false); });
});
let child = null;
const stopOwn = () => { if (child?.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); child = null; };

(async () => {
  if (await ping()) throw new Error(`埠 ${PORT} 已有伺服器在跑；請用 PHASE1_PORT 換一個埠（本腳本只關自己啟動的伺服器）`);
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist 不存在，請先 npm run build');
  fs.rmSync(path.join(ROOT, 'runtime', 'server.json'), { force: true });
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, AGENT_OFFICE_PORT: String(PORT) }, stdio: 'ignore' });
  let info = null;
  for (let i = 0; i < 50 && !info; i++) { await sleep(200); try { const j = JSON.parse(fs.readFileSync(path.join(ROOT, 'runtime', 'server.json'), 'utf8')); if (j.port === PORT && await ping()) info = j; } catch {} }
  if (!info) { stopOwn(); throw new Error('自己啟動伺服器失敗'); }
  const base = `http://127.0.0.1:${PORT}`;
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: base } });
  let state = null; ws.on('message', (r) => { const m = JSON.parse(r); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r)); await sleep(400);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-p1-'));
  const dirs = ['p1-A', 'p1-B'].map((n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return { name: n, dir: d }; });
  for (const d of dirs) ws.send(JSON.stringify({ t: 'addProject', path: d.dir, name: d.name }));
  for (let i = 0; i < 60 && !dirs.every((d) => state?.projects.some((p) => p.name === d.name)); i++) await sleep(250);
  const mine = dirs.map((d) => state?.projects.find((p) => p.name === d.name));
  let browser;
  try {
    if (mine.some((p) => !p)) throw new Error('測試專案登錄失敗');
    browser = await puppeteer.launch({ executablePath: findEdge(), headless: 'new', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], defaultViewport: { width: 1500, height: 850 } });
    const page = await browser.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__scene?.snapshot && window.__scene.snapshot().houses.length >= 2, { timeout: 15000 });
    const snap = () => page.evaluate(() => window.__scene.snapshot());
    // 記錄頁面送出的訊息；mode='drop' 時不真的送出（只記錄）
    await page.evaluate(() => { window.__sent = []; window.__drop = false; const o = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { window.__sent.push(JSON.parse(String(d))); if (!window.__drop) return o.call(this, d); }; });
    const sent = () => page.evaluate(() => window.__sent.slice());
    const clearSent = () => page.evaluate(() => { window.__sent.length = 0; });
    const waitFor = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const r = await fn(); if (r) return r; if (Date.now() - t0 > ms) return null; await sleep(120); } };

    // ---- 設定面板：禁止清單（🔒）與角色，只讀取 ----
    await clearSent();
    await page.click('#btn-settings'); await sleep(300);
    check('設定面板：開啟', await page.evaluate(() => document.querySelector('#dlg-settings').open));
    const rows = await waitFor(() => page.evaluate(() => { const n = document.querySelectorAll('#deny-list .row').length; return n > 0 ? n : 0; }));
    check('設定面板：禁止清單有內容、且有 🔒 硬性規則', !!rows && await page.evaluate(() => document.querySelectorAll('#deny-list .row').length > 0 && [...document.querySelectorAll('#deny-list .row')].some((r) => r.textContent.includes('🔒'))), String(rows));
    await page.click('#tab-roles'); await sleep(300);
    check('設定面板：切到「角色」分頁', await page.evaluate(() => !document.querySelector('#st-roles').hidden && document.querySelector('#st-deny').hidden));
    await page.click('#st-close'); await sleep(200);
    check('設定面板：可關閉', await page.evaluate(() => !document.querySelector('#dlg-settings').open));
    const writes = ['addDeny', 'removeDeny', 'roleSave', 'roleDelete'];
    check('設定面板：只開關瀏覽沒有送出任何寫入訊息', !(await sent()).some((m) => writes.includes(m.t)), JSON.stringify((await sent()).map((m) => m.t)));

    // ---- 對話紀錄面板（攔截，不真的掃描真實對話）----
    await page.evaluate(() => { window.__drop = true; }); await clearSent();
    await page.click('#btn-convs'); await sleep(300);
    check('對話紀錄面板：開啟並送出 scan 請求', await page.evaluate(() => document.querySelector('#dlg-convs').open) && (await sent()).some((m) => m.t === 'scan'), JSON.stringify((await sent()).map((m) => m.t)));
    check('對話紀錄面板：「刪除選取的對話」一開始是停用的（沒選任何對話不能刪）', await page.evaluate(() => document.querySelector('#cv-delete').disabled));
    await page.click('#cv-close'); await sleep(200);
    check('對話紀錄面板：可關閉，且沒有送出任何刪除訊息', await page.evaluate(() => !document.querySelector('#dlg-convs').open) && !(await sent()).some((m) => /purge|delete/i.test(m.t)));

    // ---- 休眠者：點睡覺者 → 狀態卡 → 改名（暱稱／永久）、喚醒（攔截）----
    const P = mine[0];
    const dorm = (i, extra = {}) => ({ sessionId: `p1-dorm-${i}-${process.pid}`, projectId: P.id, title: `回歸休眠 ${i}`, mtime: Date.now() - 3 * 3600e3, bytes: 50000, soldiers: 0, soldierTypes: [], custom: false, origTitle: '', recent: false, ...extra });
    const items = [dorm(1), dorm(2, { recent: true })];
    await page.evaluate((it) => window.__test.setDormant(it), items);
    await page.evaluate((id) => window.__scene.enterRoom(id), P.id); await sleep(2000);
    const mySl = (s) => s.sleepers.filter((x) => x.projectId === P.id);
    const clickSleeper = async (sid) => { const x = mySl(await snap()).find((q) => q.id === sid); await page.mouse.click(x.screen.x, x.screen.y); await sleep(300); };
    const closeDetail = () => page.evaluate(() => { document.querySelector('#detail .x[title=關閉]')?.click(); });
    check('睡眠：休眠者躺在室內（快照 sleepers）', mySl(await snap()).length === 2);
    await clickSleeper(items[0].sessionId);
    check('睡眠：點睡覺者開啟狀態卡', await page.evaluate(() => !document.querySelector('#detail').hidden && document.querySelector('#detail').innerText.includes('回歸休眠 1')));
    await clearSent();
    await page.click('#detail .x[title=重新命名]'); await sleep(300);
    check('改名：開啟命名視窗', await page.evaluate(() => document.querySelector('#dlg-rename').open));
    await page.evaluate(() => { const f = document.querySelector('#form-rename'); f.name.value = '我的暱稱'; });
    await page.click('#btn-nick'); await sleep(300);
    const nick = (await sent()).find((m) => m.t === 'renameConversation');
    check('改名（暱稱）：送出 renameConversation（sessionId、name 正確）', !!nick && nick.sessionId === items[0].sessionId && nick.name === '我的暱稱', JSON.stringify(nick));
    await clearSent();
    await page.click('#detail .x[title=重新命名]'); await sleep(300);
    await page.evaluate(() => { document.querySelector('#form-rename').name.value = '永久新名'; });
    await page.click('#btn-perm'); await sleep(300);
    const perm = (await sent()).find((m) => m.t === 'renameTitle');
    check('改名（永久）：送出 renameTitle（sessionId、name 正確）', !!perm && perm.sessionId === items[0].sessionId && perm.name === '永久新名', JSON.stringify(perm));
    await page.evaluate(() => { document.querySelector('#dlg-rename').open && document.querySelector('#dlg-rename').close(); }); await closeDetail();
    // 喚醒：一般 → 直接送出；最近 15 分鐘有更新 → 喚醒鈕停用、強制喚醒要跳確認視窗
    await clickSleeper(items[0].sessionId); await clearSent();
    await page.evaluate(() => [...document.querySelectorAll('#detail button')].find((b) => b.textContent.includes('喚醒（接回'))?.click()); await sleep(250);
    const w = (await sent()).find((m) => m.t === 'wakeConversation');
    check('喚醒：送出 wakeConversation（不帶 force）', !!w && w.sessionId === items[0].sessionId && w.force === undefined, JSON.stringify(w));
    await closeDetail(); await clickSleeper(items[1].sessionId); await clearSent();
    check('喚醒：15 分鐘內有更新的對話，喚醒鈕停用', await page.evaluate(() => [...document.querySelectorAll('#detail button')].find((b) => b.textContent.includes('喚醒（接回'))?.disabled === true));
    await page.evaluate(() => [...document.querySelectorAll('#detail button')].find((b) => b.textContent.includes('我確認已關閉'))?.click()); await sleep(300);
    check('強制喚醒：跳出確認視窗、焦點在「取消」、按取消不送出', await page.evaluate(() => document.querySelector('#dlg-force').open && document.activeElement?.value === 'cancel'));
    await page.evaluate(() => { const d = document.querySelector('#dlg-force'); d.returnValue = ''; d.querySelector('button[value=cancel]').click(); }); await sleep(250);
    check('強制喚醒：取消後沒有送出 wakeConversation', !(await sent()).some((m) => m.t === 'wakeConversation'));
    await closeDetail();

    // ---- 點專案清單飛行、🏠、Esc ----
    await page.evaluate(() => window.__scene.flyHome()); await sleep(1900);
    const pos0 = (await snap()).camera.pos;
    await page.evaluate((i) => document.querySelectorAll('#project-list .flyto')[i].click(), state.projects.findIndex((p) => p.id === mine[1].id)); await sleep(300);
    check('點專案清單：鏡頭開始飛行', (await snap()).camera.flying === true);
    await sleep(1600);
    const s1 = await snap();
    check('點專案清單：飛到該房子前並停下', s1.camera.flying === false && Math.hypot(...s1.camera.pos.map((v, i) => v - pos0[i])) > 5);
    await page.click('#btn-home'); await sleep(1900);
    check('🏠 全景：回到全景', (await snap()).camera.mode === 'overview');
    await page.evaluate((id) => window.__scene.enterRoom(id), P.id); await sleep(1900);
    check('進入房子後切換到該房子的室內場景（mode=interior、scene＝專案 id、轉場結束）', (await snap()).camera.mode === 'interior' && (await snap()).scene === P.id && (await snap()).transition === 'idle');
    await page.keyboard.press('Escape'); await sleep(1900);
    check('Esc：返回主地圖（scene=overview）', (await snap()).camera.mode === 'overview' && (await snap()).camera.room === null && (await snap()).scene === 'overview');

    // ---- 主地圖只顯示重要資訊（#9、#21）：室內名牌在室內場景，主地圖看不到 ----
    const so = await snap();
    check('全景：所有室內標籤（名牌、徽章、休眠名牌、＋N）皆不顯示', so.people.filter((p) => p.projectId).every((p) => p.labelVisible === false) && so.sleepers.every((x) => x.labelVisible === false) && so.houses.every((h) => h.moreLabelVisible !== true));
    check('頁面沒有 JS 錯誤', errs.length === 0, errs.join(';'));
  } catch (e) {
    check('測試流程未出例外', false, e.stack || e.message);
  } finally {
    for (const p of mine) if (p) ws.send(JSON.stringify({ t: 'removeProject', id: p.id }));
    for (let i = 0; i < 40 && state?.projects.some((p) => dirs.some((d) => d.name === p.name)); i++) await sleep(250);
    check('清理：測試專案已移除', !state?.projects.some((p) => dirs.some((d) => d.name === p.name)));
    ws.close(); try { await browser?.close(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    stopOwn();
  }
  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); stopOwn(); process.exit(1); });
