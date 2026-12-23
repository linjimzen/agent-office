// 畫面測試（接縫：瀏覽器內的 window.__scene.snapshot() ＋ 頁面上看得到的行為）。用法：npm run test:ui
// 瀏覽器：本機 Edge（找不到預設路徑時讀環境變數 EDGE_PATH）。
// 伺服器：優先連已在跑的（runtime/server.json 的埠）；沒開就自己啟動在 4391 埠，結束時只關掉自己啟動的那個。
const puppeteer = require('puppeteer-core');
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const OWN_PORT = Number(process.env.UI_TEST_PORT || process.env.AGENT_OFFICE_UI_PORT) || 4391; // 平行開發時可用環境變數 UI_TEST_PORT（或 AGENT_OFFICE_UI_PORT）換埠，避免撞到別人的伺服器
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

function findEdge() {
  const list = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  const hit = list.find((p) => fs.existsSync(p));
  if (!hit) throw new Error('找不到 Edge，請設定環境變數 EDGE_PATH 指向 msedge.exe');
  return hit;
}
const ping = (port) => new Promise((resolve) => {
  const req = http.get({ host: '127.0.0.1', port, path: '/' }, (res) => { res.resume(); resolve(res.statusCode === 200); });
  req.on('error', () => resolve(false)); req.setTimeout(1500, () => { req.destroy(); resolve(false); });
});
const readInfo = () => JSON.parse(fs.readFileSync(path.join(ROOT, 'runtime', 'server.json'), 'utf8'));

let child = null;
async function getServer() {
  try { const info = readInfo(); if (await ping(info.port)) return { ...info, own: false }; } catch {}
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist 不存在，請先 npm run build');
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, AGENT_OFFICE_PORT: String(OWN_PORT), AGENT_OFFICE_MSG_MIN_MS: '1500', AGENT_OFFICE_MSG_TIMEOUT_MS: '20000', AGENT_OFFICE_MSG_TIMEOUT_CROSS_MS: '60000' }, stdio: 'ignore' }); // 訊息互動（#16）：最短 1.5 秒、逾時 20 秒（正式預設 4 秒、30 秒），測試才不用等太久；同房逾時維持 20 秒；跨房逾時用正式預設 60 秒（#17：一趟來回加回報約 53～59 秒）
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    if (await ping(OWN_PORT)) { const info = readInfo(); if (info.port === OWN_PORT) return { ...info, own: true }; }
  }
  throw new Error('自己啟動伺服器失敗');
}
function stopOwn() { if (child?.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); child = null; }

(async () => {
  const srv = await getServer();
  const base = `http://127.0.0.1:${srv.port}`;
  console.log(`伺服器：${base}（${srv.own ? '本測試自己啟動' : '使用既有的'}）`);
  const hook = (p) => new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port: srv.port, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': srv.token } }, (res) => { res.resume(); resolve(res.statusCode); });
    req.end(JSON.stringify(p));
  });
  const ws = new WebSocket(`ws://127.0.0.1:${srv.port}`, { headers: { Origin: base } });
  let state = null; ws.on('message', (r) => { const m = JSON.parse(r); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r)); await sleep(400);

  // 測試資料：兩個暫存資料夾登錄成專案（結束時移除）
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-ui-'));
  const dirs = ['uitest-A', 'uitest-B', 'uitest-C', 'uitest-D'].map((n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return { name: n, dir: d }; });
  for (const d of dirs) ws.send(JSON.stringify({ t: 'addProject', path: d.dir, name: d.name }));
  for (let i = 0; i < 60 && !dirs.every((d) => state?.projects.some((p) => p.name === d.name)); i++) await sleep(250); // 等到四個專案都登錄（冷啟動掃描可能較慢）
  const mine = dirs.map((d) => state.projects.find((p) => p.name === d.name));
  const SID = 'uitest-' + process.pid;
  let browser;
  try {
    if (mine.some((p) => !p)) throw new Error('測試專案登錄失敗');
    await hook({ session_id: SID, cwd: dirs[0].dir, event: 'SessionStart' }); await sleep(300);

    browser = await puppeteer.launch({ executablePath: findEdge(), headless: 'new', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], defaultViewport: { width: 1500, height: 850 } });
    const page = await browser.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message)); page.on('dialog', (d) => d.accept());
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__scene?.snapshot && window.__scene.snapshot().houses.length > 0, { timeout: 15000 }).catch(() => {});
    const snap = () => page.evaluate(() => window.__scene.snapshot());
    const dist = (a, b) => Math.hypot(...a.map((v, i) => v - b[i]));

    // ---- 快照接縫 ----
    const s0 = await snap();
    check('快照：初始鏡頭是全景、沒有指定房間；scene=overview、transition=idle', s0.camera.mode === 'overview' && s0.camera.room === null && s0.camera.flying === false && s0.scene === 'overview' && s0.transition === 'idle');
    check('快照：房子清單含登錄的測試專案與位置', mine.every((p) => { const h = s0.houses.find((x) => x.projectId === p.id); return h && h.name === p.name && Number.isFinite(h.x) && Number.isFinite(h.z); }));
    check('快照：房子外牆狀態欄位已預留', s0.houses.every((h) => 'wall' in h));
    const me = s0.people.find((p) => p.id === 'ext:' + SID);
    check('快照：假外部 session 出現在人物清單，並預留區域／動作欄位', !!me && 'zone' in me && 'action' in me && me.status != null, JSON.stringify(me));
    s0.houses.length = 0; // 快照是複本：改它不影響場景
    check('快照是唯讀複本', (await snap()).houses.length >= 2);

    // ---- 點專案清單飛行 ----
    const titles = await page.$$('#project-list .flyto');
    const idxB = state.projects.findIndex((p) => p.id === mine[1].id);
    const home = (await snap()).camera.pos;
    await titles[idxB].click();
    check('點專案清單：鏡頭開始飛行', (await snap()).camera.flying === true);
    await sleep(1600);
    const sB = await snap(); const hb = sB.houses.find((h) => h.projectId === mine[1].id);
    check('飛行結束：鏡頭停下並移到該房子附近', sB.camera.flying === false && dist(sB.camera.pos, home) > 5 && Math.hypot(sB.camera.target[0] - hb.x, sB.camera.target[2] - hb.z) < 6, JSON.stringify(sB.camera.target));

    // ---- 全景按鈕 ----
    await page.click('#btn-home'); await sleep(1800);
    const sH = await snap();
    check('🏠全景按鈕：鏡頭飛回全景位置', sH.camera.flying === false && sH.camera.mode === 'overview' && dist(sH.camera.target, [0, 0, 0]) < 0.5 && sH.camera.pos[1] > 10 && dist(sH.camera.pos, sB.camera.pos) > 5, JSON.stringify(sH.camera));

    // ---- 拖曳中止動畫 ----
    // 飛行很短（約 1.4 秒），機器忙時按下滑鼠前可能已經飛完；最多重試 3 次，每次都從全景重新出發
    const box = await (await page.$('canvas')).boundingBox();
    let sD, sD2;
    for (let attempt = 0; attempt < 3; attempt++) {
      await page.click('#btn-home'); await sleep(1800);
      await titles[idxB].click();
      for (let i = 0; i < 40 && !(await snap()).camera.flying; i++) await sleep(25);
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down();
      sD = await snap(); await sleep(800);
      sD2 = await snap();
      await page.mouse.up();
      if (dist(sD2.camera.pos, sB.camera.pos) > 1) break; // 有在半路被中止，這次有效
    }
    check('按住畫面（拖曳）：飛行立刻中止', sD.camera.flying === false && dist(sD.camera.pos, sD2.camera.pos) < 0.05 && dist(sD2.camera.pos, sB.camera.pos) > 1, JSON.stringify({ flyingAfterDown: sD.camera.flying, moved: dist(sD.camera.pos, sD2.camera.pos), fromBefore: dist(sD2.camera.pos, sB.camera.pos) }));

    // ---- 房子尺寸、全景不重疊、不被裁切 ----
    await page.click('#btn-home'); await sleep(1800);
    const sO = await snap();
    check('房子放大到約 12×9', sO.houses.length >= 3 && sO.houses.every((h) => h.w === 12 && h.d === 9), JSON.stringify(sO.houses[0]));
    let minGap = Infinity;
    for (let i = 0; i < sO.houses.length; i++) for (let j = i + 1; j < sO.houses.length; j++) {
      const a = sO.houses[i], b = sO.houses[j];
      minGap = Math.min(minGap, Math.hypot(a.x - b.x, a.z - b.z) - Math.hypot(a.w, a.d)); // 兩棟的外接圓不相交 → 一定不重疊
    }
    check(`放大後 ${sO.houses.length} 間房子全景不重疊`, minGap > 0, `(最小間隙 ${minGap.toFixed(1)})`);
    check('全景時每間房子都完整落在畫面內（不被裁切）', sO.houses.every((h) => h.onScreen), JSON.stringify(sO.houses.filter((h) => !h.onScreen).map((h) => h.name)));
    const insO = await page.evaluate(() => window.__scene.inspectScene('overview'));
    check('全景時房子永遠是實心外觀：快照沒有 cutaway 欄位、每間房子的屋頂都不透明且可見', sO.houses.every((h) => !('cutaway' in h)) && insO.exteriors.length === sO.houses.length && insO.exteriors.every((e) => e.roofOpaque), JSON.stringify(insO.exteriors));
    check('主場景只有園區：含中心監控造景、沒有任何室內房間（室內在各自的場景）', insO.monitor === true && insO.rooms.length === 0, JSON.stringify(insO.rooms));

    // ---- 點房子 → 切換到該房子的室內場景（淡出 → 切換 → 淡入；見 docs/21-interior-scenes.md）----
    const clickHouse = async (proj) => { // 點到房子後，回傳點擊當下的快照（目標場景＝該專案）
      await page.evaluate((id) => window.__scene.flyTo(id), proj.id); await sleep(1500);
      for (let y = 120; y < 760; y += 40) for (let x = 200; x < 1100; x += 40) {
        await page.mouse.click(x, y); await sleep(60);
        const s = await snap();
        if (s.targetScene === proj.id) return s;
        await page.evaluate(() => { document.querySelector('#dlg-agent').open && document.querySelector('#dlg-agent').close(); });
      }
      return null;
    };
    const untilIdle = async (ms = 4000) => { const seen = []; const t0 = Date.now(); for (;;) { const s = await snap(); if (!seen.length || seen[seen.length - 1].t !== s.transition || seen[seen.length - 1].scene !== s.scene) seen.push({ t: s.transition, scene: s.scene }); if (s.transition === 'idle' || Date.now() - t0 > ms) return seen; await sleep(30); } };
    const target = mine[0];
    const sIn0 = await clickHouse(target);
    check('點房子：開始轉場（transition=out、目標＝該專案；切換前畫面仍是主地圖）', !!sIn0 && sIn0.transition === 'out' && sIn0.scene === 'overview' && sIn0.targetScene === target.id, JSON.stringify(sIn0 && [sIn0.transition, sIn0.scene, sIn0.targetScene]));
    const tr = await untilIdle();
    check('轉場依序 out → in → idle，淡入時已經是該房子的場景，最後停在室內', tr.some((x) => x.t === 'in' && x.scene === target.id) && tr[tr.length - 1].t === 'idle' && tr[tr.length - 1].scene === target.id, JSON.stringify(tr));
    const sIn = await snap();
    check('進入結束：mode=interior、room＝scene＝該專案、不在飛行，室內鏡頭固定在房子正面上方', sIn.camera.mode === 'interior' && sIn.camera.room === target.id && sIn.scene === target.id && sIn.transition === 'idle' && sIn.camera.flying === false && Math.abs(sIn.camera.pos[1] - 14.5) < 0.5 && Math.abs(sIn.camera.pos[2] - 14.5) < 0.5, JSON.stringify(sIn.camera));
    const insI = await page.evaluate((id) => window.__scene.inspectScene(id), target.id);
    check('室內看不到園區與其他房子：這個場景只有這間的室內，沒有任何房子外觀、沒有中心造景', insI.exteriors.length === 0 && insI.monitor === false && insI.rooms.length === 1 && insI.rooms[0] === target.id, JSON.stringify(insI));
    check('點房子沒有開建立 Agent 視窗', await page.evaluate(() => !document.querySelector('#dlg-agent').open));
    const th = sIn.houses.find((h) => h.projectId === target.id);
    check('室內有 6 張辦公桌（2 排 × 3 桌），ownerId 是桌主 agent id 或 null，位置各不相同且在房子內',
      th.desks.length === 6 && th.desks.every((d, i) => d.index === i && (d.ownerId === null || sIn.people.some((p) => p.id === d.ownerId)) && Math.abs(d.lx) < th.w / 2 && Math.abs(d.lz) < th.d / 2) && new Set(th.desks.map((d) => `${d.x.toFixed(1)},${d.z.toFixed(1)}`)).size === 6 && new Set(th.desks.map((d) => d.lz.toFixed(1))).size === 2, JSON.stringify(th.desks));
    check('無專案可歸屬的人物與已停止者不在房子範圍內（#5 起活著的 agent 住在室內）', sIn.people.filter((p) => p.zone === 'plaza' || p.zone === 'outside').every((p) => p.insideHouse === false));

    // ---- Esc 返回 ----
    await page.keyboard.press('Escape');
    const trEsc = await untilIdle(); const sEsc = await snap();
    check('Esc：淡出 → 回主地圖 → 淡入（mode=overview、room=null、scene=overview）', trEsc.some((x) => x.t === 'out') && sEsc.camera.mode === 'overview' && sEsc.camera.room === null && sEsc.scene === 'overview' && sEsc.transition === 'idle', JSON.stringify([trEsc, sEsc.camera]));

    // ---- 再進一次，用 🏠 全景按鈕返回 ----
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[1].id); await untilIdle();
    check('進入另一間房子：scene＝該專案', (await snap()).scene === mine[1].id && (await snap()).camera.room === mine[1].id);
    await page.click('#btn-home'); await untilIdle();
    const sBtn = await snap();
    check('🏠 全景按鈕：從室內返回主地圖', sBtn.camera.mode === 'overview' && sBtn.camera.room === null && sBtn.scene === 'overview');
    // 專案清單點名稱：在室內時回到主地圖並飛到那間房子前
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[0].id); await untilIdle();
    await titles[idxB].click(); await untilIdle();
    const sList = await snap();
    check('在室內點專案清單名稱：轉場回主地圖，並開始（或已完成）飛到該房子前', sList.scene === 'overview' && sList.camera.mode === 'overview' && (sList.camera.flying || Math.hypot(sList.camera.target[0] - sList.houses.find((h) => h.projectId === mine[1].id).x, sList.camera.target[2] - sList.houses.find((h) => h.projectId === mine[1].id).z) < 6), JSON.stringify(sList.camera));
    await sleep(1400); await page.click('#btn-home'); await sleep(1500);

    // ---- 轉場中的操作：可跳過、不卡死、連續操作的最終狀態一致 ----
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[0].id);
    const sk = await snap();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.mouse.down(); await page.mouse.up();
    const sk2 = await snap();
    check('轉場中按下畫面（拖曳／再點擊）：直接完成切換，進入該房間、transition=idle', sk.transition === 'out' && sk2.transition === 'idle' && sk2.scene === mine[0].id, JSON.stringify([sk.transition, sk2.transition, sk2.scene]));
    await page.evaluate(() => window.__scene.exitRoom()); await page.keyboard.press('Escape'); await untilIdle();
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[0].id); await page.keyboard.press('Escape'); await untilIdle(); await sleep(200);
    check('進入後立刻 Esc：最後停在主地圖（不卡在遮罩、不進錯場景）', (await snap()).scene === 'overview' && (await snap()).transition === 'idle' && (await page.evaluate(() => getComputedStyle(document.querySelector('#scene > div')).opacity)) === '0');
    await page.evaluate((a, b) => { window.__scene.enterRoom(a); window.__scene.enterRoom(b); }, mine[0].id, mine[1].id); await untilIdle();
    check('進入 A 又立刻進入 B：最後停在 B', (await snap()).scene === mine[1].id && (await snap()).transition === 'idle');
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[0].id); await sleep(450); // 淡入途中
    const mid = await snap();
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[1].id); await untilIdle();
    check('淡入途中改進另一間：最後停在另一間（淡入途中 transition=in）', mid.transition === 'in' && (await snap()).scene === mine[1].id && (await snap()).transition === 'idle', mid.transition);
    const seqOk = [];
    for (let round = 0; round < 3; round++) { // 亂數順序的快速連續操作：最後一個要求就是最終狀態
      const ops = []; let last = 'overview';
      for (let i = 0; i < 7; i++) { const r = (round * 7 + i * 3) % 4; ops.push(r); }
      for (const r of ops) { await page.evaluate((r, ids) => { const sc = window.__scene; if (r === 3) sc.exitRoom(); else sc.enterRoom(ids[r % 2]); }, r, [mine[0].id, mine[1].id]); last = r === 3 ? 'overview' : [mine[0].id, mine[1].id][r % 2]; await sleep((r * 90) % 280); }
      await untilIdle(); const f = await snap(); seqOk.push(f.scene === last && f.transition === 'idle');
    }
    check('快速連續操作 3 輪：每輪最終都停在最後一次要求的場景、transition=idle', seqOk.every(Boolean), JSON.stringify(seqOk));
    await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await sleep(450);
    { // 輪詢（最多 2 秒）：機器卡頓時 CSS 淡出可能還沒走完，一次性讀取會讀到中間值（既有偶發，基準版本也會）
      let op = null;
      for (let i = 0; i < 20; i++) { op = await page.evaluate(() => getComputedStyle(document.querySelector('#scene > div')).opacity); if (op === '0') break; await sleep(100); }
      check('轉場全部結束後遮罩是透明的（不會擋住畫面）', op === '0', `opacity=${op}`);
    }

    // ---- 上方「＋ Agent」按鈕仍可建立 ----
    await page.click('#btn-add-agent'); await sleep(300);
    check('上方「＋ Agent」按鈕仍會開啟建立視窗', await page.evaluate(() => { const d = document.querySelector('#dlg-agent'); const o = d.open; if (o) d.close(); return o; }));

    // ---- #5 狀態對應位置與走動 ----
    const waitFor = async (fn, ms = 25000, step = 120) => { const t0 = Date.now(); for (;;) { const s = await snap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(step); } };
    const person = (s, id) => s.people.find((p) => p.id === id);
    const houseOf = (s, proj) => s.houses.find((h) => h.projectId === proj.id);
    const evt = (sid, dir, event, extra = {}) => hook({ session_id: sid, cwd: dir, event, ...extra });
    const PC = mine[2], DC = dirs[2].dir;
    const sidOf = (i) => `uitest-p${i}-${process.pid}`;
    const eid = (i) => 'ext:' + sidOf(i);
    const arrived = (id, zone) => (s) => { const p = person(s, id); return p && p.zone === zone && p.goal === zone ? p : null; };
    const insideLocal = (p) => p.insideHouse && Math.abs(p.lx) < 6 && Math.abs(p.lz) < 4.5;

    await evt(sidOf(1), DC, 'SessionStart');
    const first = await waitFor((s) => person(s, eid(1)));
    const p1a = first.r;
    check('新 agent 出現時不是瞬移到目標：一開始在門外、離目標很遠並在走路', !!p1a && p1a.zone === 'walking' && Math.hypot(p1a.x - p1a.target.x, p1a.z - p1a.target.z) > 3, JSON.stringify(p1a));
    const idle1 = await waitFor((s) => arrived(eid(1), 'rest')(s));
    const pr = idle1.r;
    check('閒置 → 在休息區（右側，房子內）', !!pr && insideLocal(pr) && pr.lx > 2.5 && pr.deskIndex === 0 && pr.action !== 'working', JSON.stringify(pr));
    check('外部 session 半透明、也分配到桌子（desks[].ownerId 為該 agent）', !!pr && pr.opacity < 1 && houseOf(idle1.s, PC).desks[0].ownerId === eid(1), JSON.stringify([pr?.opacity, houseOf(idle1.s, PC).desks.map((d) => d.ownerId)]));

    // 閒置 → 工作中：走過去（取樣驗證沒有瞬移）
    await evt(sidOf(1), DC, 'UserPromptSubmit'); await evt(sidOf(1), DC, 'PreToolUse', { tool: 'Edit' });
    const samples = []; let wk = null;
    const t0w = Date.now();
    while (Date.now() - t0w < 25000) { const p = person(await snap(), eid(1)); samples.push(p); if (p.zone === 'desk' && p.goal === 'desk') { wk = p; break; } await sleep(100); }
    const hC = houseOf(await snap(), PC), dk = wk && hC.desks[wk.deskIndex];
    check('工作中 → 走到自己的辦公桌邊（快照 zone=desk、deskIndex、位置在椅子上）', !!wk && !!dk && dk.ownerId === eid(1) && Math.hypot(wk.x - dk.x, wk.z - dk.z) < 1.7 && Math.abs(wk.lz - (dk.lz + 1.0)) < 0.3 && Math.abs(wk.lx - dk.lx) < 0.3, JSON.stringify([wk, dk]));
    check('狀態改變是走路過渡：途中有 walking 取樣、相鄰取樣位移都很小（沒有瞬移）', samples.some((p) => p.zone === 'walking') && samples.every((p, i) => i === 0 || Math.hypot(p.x - samples[i - 1].x, p.z - samples[i - 1].z) < 3), `${samples.length} 個取樣`);
    // 抵達桌邊後還要轉身（約 0.4 秒，機器忙時更久），所以輪詢等朝向到位（最多 5 秒），不在抵達的第一個取樣點就判斷
    const fd = await waitFor((s) => { const p = person(s, eid(1)); return p && p.zone === 'desk' && p.facingDesk === true ? p : null; }, 5000, 100);
    check('工作中走位到桌邊時面向桌子（後牆方向）', !!wk && !!fd.r, JSON.stringify(person(fd.s, eid(1))));
    const deskOf1 = wk?.deskIndex;

    // 等使用者回覆：舉手、❗、面向鏡頭
    await evt(sidOf(1), DC, 'Notification', { notification_type: 'permission_prompt' });
    const wt = await waitFor((s) => { const p = person(s, eid(1)); return p && p.status === 'waiting' && p.zone !== 'walking' && p.facingCamera ? p : null; });
    check('waiting → 站起來、面向鏡頭、舉手並顯示 ❗', !!wt.r && wt.r.handsUp === true && wt.r.bang === true && wt.r.deskIndex === deskOf1, JSON.stringify(wt.r));
    await evt(sidOf(1), DC, 'Stop');
    const back = await waitFor((s) => arrived(eid(1), 'rest')(s));
    check('Stop 後 → 走回休息區，手放下、❗消失', !!back.r && back.r.handsUp === false && back.r.bang === false && back.r.deskIndex === deskOf1, JSON.stringify(back.r));

    // 座位分配：8 個 agent、6 張桌
    for (let i = 2; i <= 8; i++) { await evt(sidOf(i), DC, 'SessionStart'); await sleep(40); }
    for (let i = 1; i <= 8; i++) await evt(sidOf(i), DC, 'UserPromptSubmit');
    const all = await waitFor((s) => { const ps = [1, 2, 3, 4, 5, 6, 7, 8].map((i) => person(s, eid(i))); return ps.every((p) => p && p.zone !== 'walking') ? ps : null; }, 40000);
    const ps8 = all.r || [];
    const seated = ps8.filter((p) => p.zone === 'desk'), queued = ps8.filter((p) => p.zone === 'waitlist');
    check('超過 6 個：6 個各佔一張不同的桌、其餘 2 個候位且不佔桌', seated.length === 6 && new Set(seated.map((p) => p.deskIndex)).size === 6 && queued.length === 2 && queued.every((p) => p.deskIndex === null), JSON.stringify(ps8.map((p) => [p.zone, p.deskIndex])));
    check('候位者頭上有「候位」標籤、坐桌者沒有', queued.length === 2 && queued.every((p) => p.queueLabel === true) && seated.every((p) => p.queueLabel === false));
    let minD = Infinity; for (let i = 0; i < ps8.length; i++) for (let j = i + 1; j < ps8.length; j++) minD = Math.min(minD, Math.hypot(ps8[i].x - ps8[j].x, ps8[i].z - ps8[j].z));
    check('8 個人不重疊（兩兩距離 > 0.8）', ps8.length === 8 && minD > 0.8, `最小 ${minD.toFixed(2)}`);
    check('桌子的 ownerId 與人物的 deskIndex 一致', ps8.length === 8 && seated.every((p) => houseOf(all.s, PC).desks[p.deskIndex].ownerId === p.id) && houseOf(all.s, PC).desks.every((d) => d.ownerId === null || seated.some((p) => p.id === d.ownerId)));
    check('同一個 agent 的桌子不因別人進出而改變（#1 仍是原本的桌）', person(all.s, eid(1)).deskIndex === deskOf1);
    // 有人離開：其他坐桌者不動，候位者依序遞補空出的桌
    if (ps8.length !== 8) throw new Error('8 個 agent 沒有全部就位');
    const before = Object.fromEntries(seated.map((p) => [p.id, p.deskIndex])); const leaver = seated.find((p) => p.id !== eid(1));
    await evt(leaver.id.slice(4), DC, 'SessionEnd');
    const after = await waitFor((s) => { const q = queued.map((p) => person(s, p.id)); return !person(s, leaver.id) && q[0].zone === 'desk' && q[0].goal === 'desk' ? s : null; }, 40000);
    const aS = after.r || after.s;
    check('有人離開：其餘坐桌者桌子不變，第一位候位者遞補空桌，另一位仍候位', seated.filter((p) => p.id !== leaver.id).every((p) => person(aS, p.id).deskIndex === before[p.id]) && person(aS, queued[0].id).deskIndex === before[leaver.id] && person(aS, queued[1].id).zone === 'waitlist', JSON.stringify(aS.people.filter((p) => p.id.startsWith('ext:uitest-p')).map((p) => [p.id.slice(-9), p.zone, p.deskIndex])));
    for (let i = 1; i <= 8; i++) await evt(sidOf(i), DC, 'SessionEnd');

    // 無專案可歸屬的外部 session：留在廣場訪客區，不進房子
    const VS = 'uitest-visitor-' + process.pid;
    await evt(VS, os.tmpdir(), 'SessionStart'); await evt(VS, os.tmpdir(), 'UserPromptSubmit');
    const vis = await waitFor((s) => person(s, 'ext:' + VS));
    await sleep(1500);
    const vp = person(await snap(), 'ext:' + VS);
    check('無專案可歸屬 → 廣場訪客區（zone=plaza、不在房子內、不走位）', !!vis.r && vp.zone === 'plaza' && vp.insideHouse === false && vp.deskIndex === null && Math.hypot(vp.x, vp.z) < 7.5, JSON.stringify(vp));
    await evt(VS, os.tmpdir(), 'SessionEnd');

    // ---- #8 士兵進出室內（SubagentStart／SubagentStop；快照 soldiers[]，見 docs/18-soldiers-in-room.md）----
    const soldiersOf = (s, parent) => (s.soldiers || []).filter((x) => x.parentId === parent);
    const deskWorld = (s, proj, idx) => houseOf(s, proj).desks[idx];
    const PS = mine[3], DS = dirs[3].dir, SS = `uitest-sold-${process.pid}`, SE = 'ext:' + SS;
    await page.evaluate((id) => window.__scene.enterRoom(id), mine[1].id); await sleep(1700); // 指揮官的房子不是目前看的房間：不應報錯
    await evt(SS, DS, 'SessionStart'); await evt(SS, DS, 'UserPromptSubmit'); await evt(SS, DS, 'PreToolUse', { tool: 'Edit' });
    const cmd = await waitFor((s) => arrived(SE, 'desk')(s), 30000);
    check('士兵測試前置：指揮官走到自己桌邊', !!cmd.r, JSON.stringify(cmd.r));
    await evt(SS, DS, 'SubagentStart', { agent_id: 'sa-1', agent_type: 'Explore' });
    await evt(SS, DS, 'SubagentStart', { agent_id: 'sa-2', agent_type: 'general-purpose' });
    const ent = await waitFor((s) => (soldiersOf(s, SE).length === 2 ? s : null), 8000, 60);
    const e1 = ent.r && soldiersOf(ent.r, SE).find((x) => x.id === 'sa-1');
    check('SubagentStart：出現 2 個士兵（含 id、parentId、type、projectId），一開始 zone=entering、在門外附近、在走路', !!e1 && e1.type === 'Explore' && e1.projectId === PS.id && e1.zone === 'entering' && e1.walking === true && e1.lz > 4, JSON.stringify(ent.r?.soldiers));
    check('指揮官頭上顯示士兵人數「士兵 ×2」', person(ent.s, SE)?.soldierBadge === '士兵 ×2', String(person(ent.s, SE)?.soldierBadge));
    const sSeated = await waitFor((s) => { const l = soldiersOf(s, SE); return l.length === 2 && l.every((x) => x.zone === 'at-desk') ? l : null; }, 30000);
    const sl = sSeated.r || [];
    const myDesk = deskWorld(sSeated.s, PS, person(sSeated.s, SE)?.deskIndex);
    check('士兵走到指揮官的桌旁（zone=at-desk，離該桌 < 2.6、在房子內）', sl.length === 2 && !!myDesk && sl.every((x) => Math.hypot(x.x - myDesk.x, x.z - myDesk.z) < 2.6 && x.insideHouse), JSON.stringify([sl, myDesk]));
    let minS = Infinity; const ppl = sSeated.s.people.filter((p) => p.projectId === PS.id).concat(sl);
    for (let i = 0; i < ppl.length; i++) for (let j = i + 1; j < ppl.length; j++) minS = Math.min(minS, Math.hypot(ppl[i].x - ppl[j].x, ppl[i].z - ppl[j].z));
    check('士兵不與指揮官或彼此重疊（兩兩距離 > 0.6）', minS > 0.6, `最小 ${minS.toFixed(2)}`);
    check('兩個士兵名牌高度錯開（不重疊）', sl.length === 2 && Math.abs(sl[0].labelY - sl[1].labelY) >= 0.35, JSON.stringify(sl.map((x) => x.labelY)));
    await evt(SS, DS, 'SubagentStop', { agent_id: 'sa-1', agent_type: 'Explore' });
    const lv = await waitFor((s) => { const x = soldiersOf(s, SE).find((q) => q.id === 'sa-1'); return x && x.zone === 'leaving' ? x : null; }, 5000, 50);
    check('SubagentStop：該士兵 zone=leaving、另一位仍在桌旁', !!lv.r && soldiersOf(lv.s, SE).some((x) => x.id === 'sa-2' && x.zone === 'at-desk') && person(lv.s, SE)?.soldierBadge === '士兵 ×1', JSON.stringify(lv.s.soldiers));
    const gone = await waitFor((s) => (!soldiersOf(s, SE).some((q) => q.id === 'sa-1') ? s : null), 15000);
    check('走出門口後消失（快照不再有該士兵）', !!gone.r && soldiersOf(gone.s, SE).length === 1);
    await evt(SS, DS, 'SessionEnd'); // 指揮官離開時，還在的士兵也走出去消失
    const gone2 = await waitFor((s) => (soldiersOf(s, SE).length === 0 ? s : null), 20000);
    check('指揮官結束後剩下的士兵也離開', !!gone2.r);
    check('指揮官在別間房（飛到別處）時全程沒有 JS 錯誤', errs.length === 0, errs.join(';'));
    await page.keyboard.press('Escape'); await sleep(1900);

    // 多個士兵（3、4、6、8 個）：名牌在預設室內鏡頭下彼此不重疊（螢幕矩形兩兩不相交）、士兵不出房子；重複／亂序事件不出錯
    {
      const S2 = `uitest-multi-${process.pid}`, E2 = 'ext:' + S2;
      const rectsOverlap = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const TYPES = ['Explore', 'coder', 'general-purpose', 'reviewer', 'tester', 'Plan', 'Explore-2', 'coder-2'];
      await evt(S2, DS, 'SessionStart'); await evt(S2, DS, 'UserPromptSubmit'); await evt(S2, DS, 'PreToolUse', { tool: 'Edit' });
      await waitFor((s) => arrived(E2, 'desk')(s), 30000);
      await evt(S2, DS, 'SubagentStop', { agent_id: 'ghost', agent_type: 'Explore' }); // Stop 比 Start 先到：不報錯、不產生士兵
      await sleep(300);
      check('Stop 先於 Start：沒有士兵出現、沒有 JS 錯誤', soldiersOf(await snap(), E2).length === 0 && errs.length === 0, errs.join(';'));
      await page.evaluate((id) => window.__scene.enterRoom(id), PS.id); await sleep(1800);
      let started = 0;
      for (const N of [3, 4, 6, 8]) {
        for (; started < N; started++) await evt(S2, DS, 'SubagentStart', { agent_id: `m-${started}`, agent_type: TYPES[started] });
        await evt(S2, DS, 'SubagentStart', { agent_id: 'm-0', agent_type: TYPES[0] }); // 同 id 重複 Start：不會多一個士兵
        const ok = await waitFor((s) => { const l = soldiersOf(s, E2); return l.length === N && l.every((x) => x.zone === 'at-desk') ? s : null; }, 40000);
        const l = ok.r ? soldiersOf(ok.r, E2) : soldiersOf(ok.s, E2);
        check(`${N} 個士兵（含重複 Start）：快照剛好 ${N} 個、都站定`, !!ok.r && l.length === N && new Set(l.map((x) => x.id)).size === N, String(l.length));
        let bad = [];
        for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) if (rectsOverlap(l[i].labelRect, l[j].labelRect)) bad.push(`${l[i].type}×${l[j].type}`);
        const cp = person(ok.s, E2);
        if (cp.badgeRect && rectsOverlap(cp.badgeRect, cp.nameRect)) bad.push('徽章×指揮官名牌');
        for (const x of l) if (cp.badgeRect && rectsOverlap(cp.badgeRect, x.labelRect)) bad.push('徽章×' + x.type);
        check(`${N} 個士兵：名牌（含「士兵 ×N」徽章）在室內鏡頭下螢幕矩形兩兩不相交`, bad.length === 0, bad.join(','));
        check(`${N} 個士兵：都站在房子內，且與指揮官、彼此距離 > 0.5`, l.every((x) => x.insideHouse && Math.abs(x.lx) < 5.8 && Math.abs(x.lz) < 4.4) && l.every((x, i) => Math.hypot(x.x - cp.x, x.z - cp.z) > 0.5 && l.every((y, j) => j <= i || Math.hypot(x.x - y.x, x.z - y.z) > 0.5)), JSON.stringify(l.map((x) => [x.lx.toFixed(1), x.lz.toFixed(1)])));
      }
      await evt(S2, DS, 'SessionEnd');
      await waitFor((s) => (soldiersOf(s, E2).length === 0 ? s : null), 30000);
      await page.keyboard.press('Escape'); await sleep(1900);
    }

    // 指揮官在候位區（6 張桌都被佔滿）：士兵站在指揮官附近
    const QS = (i) => `uitest-sq${i}-${process.pid}`;
    for (let i = 1; i <= 7; i++) { await evt(QS(i), DC, 'SessionStart'); await sleep(40); await evt(QS(i), DC, 'UserPromptSubmit'); }
    const Q7 = 'ext:' + QS(7);
    const q7 = await waitFor((s) => arrived(Q7, 'waitlist')(s), 40000);
    check('士兵測試前置：第 7 位指揮官在候位區', !!q7.r, JSON.stringify(q7.r));
    await evt(QS(7), DC, 'SubagentStart', { agent_id: 'sq-1', agent_type: 'Plan' });
    const qs = await waitFor((s) => { const l = soldiersOf(s, Q7); return l.length === 1 && l[0].zone === 'at-desk' ? l[0] : null; }, 30000);
    const qc = person(qs.s, Q7);
    check('指揮官候位（沒有桌）：士兵站在指揮官附近（< 2.0）且在房子內', !!qs.r && !!qc && Math.hypot(qs.r.x - qc.x, qs.r.z - qc.z) < 2.0 && qs.r.insideHouse, JSON.stringify([qs.r, qc]));
    for (let i = 1; i <= 7; i++) await evt(QS(i), DC, 'SessionEnd');
    await waitFor((s) => ((s.soldiers || []).length === 0 ? s : null), 20000);
    // ---- #4 室內空桌「＋」建立 agent（見 docs/15-empty-seat-create.md）；不真的啟動 claude，建立後就座用帶 preferred_desk 的 /hook 假事件模擬 ----
    {
      const PD = mine[3], DD = dirs[3].dir, sidD = (i) => `uitest-seat${i}-${process.pid}`, eD = (i) => 'ext:' + sidD(i);
      const hd = (s) => houseOf(s, PD);
      await page.evaluate((id) => window.__scene.enterRoom(id), PD.id); await sleep(2000);
      const sE = await snap();
      check('空房間室內：6 張桌子都是空位（emptySeat=true、hasPlate=false）且各有可點的「＋」，座標在畫面內',
        hd(sE).desks.length === 6 && hd(sE).desks.every((d) => d.emptySeat === true && d.hasPlate === false && d.plus && d.plus.visible === true && d.plus.sx > 0 && d.plus.sx < 1500 && d.plus.sy > 0 && d.plus.sy < 850), JSON.stringify(hd(sE).desks.map((d) => [d.emptySeat, d.hasPlate, d.plus])));
      check('其他房子的桌子「＋」不顯示（只在目前進入的室內）', sE.houses.filter((h) => h.projectId !== PD.id).every((h) => h.desks.every((d) => d.plus.visible === false)));
      const pl4 = hd(sE).desks[4].plus;
      await page.mouse.click(pl4.sx, pl4.sy); await sleep(400);
      const dlg1 = await page.evaluate(() => ({ open: document.querySelector('#dlg-agent').open, project: document.querySelector('#form-agent select[name=project]').value, desk: document.querySelector('#form-agent').dataset.desk ?? '' }));
      check('點空桌「＋」：開啟建立 Agent 視窗、專案已預選、帶出桌號（#4 → 第 5 張，index=4）', dlg1.open && dlg1.project === PD.id && dlg1.desk === '4', JSON.stringify(dlg1));
      check('點「＋」只開建立視窗，不會順便改變鏡頭模式', (await snap()).camera.mode === 'interior' && (await snap()).camera.room === PD.id);
      await page.evaluate(() => document.querySelector('#dlg-agent').close()); await sleep(200);
      await page.click('#btn-add-agent'); await sleep(300);
      const dlg2 = await page.evaluate(() => { const d = document.querySelector('#dlg-agent'); const r = { open: d.open, desk: document.querySelector('#form-agent').dataset.desk ?? '' }; d.close(); return r; });
      check('取消後再用上方「＋ Agent」開啟：不帶桌號（既有建立流程不受影響）', dlg2.open && dlg2.desk === '', JSON.stringify(dlg2));

      // 建立成功後就座：agent 帶 preferred_desk 出現，應坐到被點的那張桌
      await hook({ session_id: sidD(1), cwd: DD, event: 'SessionStart' }); await sleep(60);
      await hook({ session_id: sidD(2), cwd: DD, event: 'SessionStart', preferred_desk: 4 });
      const sit = await waitFor((s) => { const a = person(s, eD(1)), b = person(s, eD(2)); return a && b && a.deskIndex !== null && b.deskIndex !== null ? [a, b] : null; });
      check('沒指定桌號的 agent 領最小空桌（0）；帶 preferredDesk=4 的 agent 坐到第 4 號桌', !!sit.r && sit.r[0].deskIndex === 0 && sit.r[1].deskIndex === 4, JSON.stringify(sit.r?.map((p) => p.deskIndex)));
      const rested = await waitFor((s) => { const b = person(s, eD(2)); return b && b.zone === 'rest' ? b : null; });
      const dsk = hd(rested.s).desks;
      check('有主人的桌子（人不在座位、在休息區）：ownerId 正確、hasPlate=true、emptySeat=false、不顯示「＋」',
        !!rested.r && dsk[4].ownerId === eD(2) && dsk[0].ownerId === eD(1) && [0, 4].every((i) => dsk[i].hasPlate && !dsk[i].emptySeat && dsk[i].plus.visible === false), JSON.stringify(dsk.map((d) => [d.ownerId, d.hasPlate, d.emptySeat, d.plus.visible])));
      check('其餘 4 張真正無主的桌仍是空位並顯示「＋」', [1, 2, 3, 5].every((i) => dsk[i].emptySeat && !dsk[i].hasPlate && dsk[i].plus.visible === true));
      await hook({ session_id: sidD(3), cwd: DD, event: 'SessionStart', preferred_desk: 4 });
      const fb = await waitFor((s) => { const c = person(s, eD(3)); return c && c.deskIndex !== null ? c : null; });
      check('指定的桌已有人：退回座位規則（最小空桌 1），不搶別人的桌', !!fb.r && fb.r.deskIndex === 1 && hd(fb.s).desks[4].ownerId === eD(2), JSON.stringify(fb.r?.deskIndex));
      await page.keyboard.press('Escape'); await sleep(1900);
      const sOv = await snap();
      check('回到全景：所有桌子的「＋」都不顯示（不可點）', sOv.camera.mode === 'overview' && sOv.houses.every((h) => h.desks.every((d) => d.plus.visible === false)));
      for (let i = 1; i <= 3; i++) await hook({ session_id: sidD(i), cwd: DD, event: 'SessionEnd' });
      const freed = await waitFor((s) => hd(s).desks.every((d) => d.ownerId === null && d.emptySeat && !d.hasPlate) ? s : null, 8000);
      check('agent 離開後桌子釋出：名牌消失、回到空位', !!freed.r);
    }

    // ---- #6 依工具的工作動畫（快照 people[].anim；action 仍維持 #5 的 working） ----
    {
      const TS = `uitest-tool-${process.pid}`, TID = 'ext:' + TS;
      await evt(TS, DC, 'SessionStart'); await evt(TS, DC, 'UserPromptSubmit'); await evt(TS, DC, 'PreToolUse', { tool: 'Read' });
      const seat = await waitFor((s) => { const p = person(s, TID); return p && p.zone === 'desk' && p.goal === 'desk' && p.anim === 'reading' ? p : null; });
      check('坐在桌前、用 Read → anim=reading（action 仍是 working，相容 #5）', !!seat.r && seat.r.action === 'working', JSON.stringify(seat.r));
      const home0 = seat.r; let samePlace = !!home0, sameDesk = !!home0;
      const table = [['Read', 'reading'], ['Grep', 'reading'], ['Glob', 'reading'], ['Edit', 'typing'], ['Write', 'typing'], ['NotebookEdit', 'typing'], ['Bash', 'terminal'], ['PowerShell', 'terminal'], ['Agent', 'summoning'], ['Task', 'summoning'], ['WebFetch', 'browsing'], ['WebSearch', 'browsing'], ['SomeFutureTool', 'working']];
      for (const [tool, anim] of table) {
        await evt(TS, DC, 'PreToolUse', { tool });
        const r = await waitFor((s) => { const p = person(s, TID); return p && p.anim === anim ? p : null; }, 5000, 50);
        check(`工具 ${tool} → anim=${anim}${anim === 'working' ? '（未知工具預設動畫）' : ''}`, !!r.r, JSON.stringify(person(r.s, TID)));
        const p = person(r.s, TID); if (p) { samePlace = samePlace && Math.hypot(p.x - home0.x, p.z - home0.z) < 0.01 && !p.walking; sameDesk = sameDesk && p.zone === 'desk' && p.deskIndex === home0.deskIndex && p.action === 'working'; }
      }
      check('換工具時位置完全不變、不走路、不離開桌子', samePlace && sameDesk);
      await evt(TS, DC, 'PostToolUse');
      const dflt = await waitFor((s) => person(s, TID)?.anim === 'working' ? person(s, TID) : null, 6000, 100);
      check('工具結束（沒有目前工具）→ 回到預設動畫 working，仍在桌邊', !!dflt.r && dflt.r.zone === 'desk', JSON.stringify(dflt.r));
      await evt(TS, DC, 'Stop');
      const idleT = await waitFor((s) => { const p = person(s, TID); return p && p.zone === 'rest' && p.goal === 'rest' ? p : null; });
      check('不是工作狀態時沒有工具動畫（anim=null）', !!idleT.r && idleT.r.anim === null, JSON.stringify(idleT.r));
      await evt(TS, DC, 'SessionEnd');
    }

    // ==== #7 休眠指揮官在室內休息區睡覺（見 docs/17-sleepers-in-room.md）====
    // 休眠者資料正式來自伺服器的 dormant 廣播（磁碟上的 Claude 對話）；測試不能動真實的 ~/.claude，
    // 所以用頁面上的測試掛鉤 window.__test.setDormant(items) 注入假資料（只有測試呼叫才生效，正式使用不受影響）。
    {
      const SD = mine[3], SDIR = dirs[3].dir;
      const dorm = (i, extra = {}) => ({ sessionId: `uitest-dorm-${i}-${process.pid}`, projectId: SD.id, title: `休眠測試 ${i}`, mtime: Date.now() - 3 * 3600e3, bytes: 50000, soldiers: 0, soldierTypes: [], custom: false, origTitle: '', recent: false, ...extra });
      const setDormant = (items) => page.evaluate((it) => window.__test.setDormant(it), items);
      const sleeperGoal = (n) => waitFor((s) => { const h = houseOf(s, SD); return h && h.sleepers === n && s.sleepers.filter((x) => x.projectId === SD.id).length === n ? s : null; }, 15000);
      const mySleepers = (s) => s.sleepers.filter((x) => x.projectId === SD.id);
      check('測試掛鉤 window.__test.setDormant 存在', await page.evaluate(() => typeof window.__test?.setDormant === 'function'));
      // 同一間房子先放一位閒置的 agent（會坐在沙發上），確認睡覺位置不會和閒置位置、候位區重疊
      await evt(sidOf(20), SDIR, 'SessionStart');
      await waitFor((s) => arrived('ext:' + sidOf(20), 'rest')(s), 30000);

      const items = [dorm(1, { recent: true }), dorm(2), dorm(3), dorm(4), dorm(5), dorm(6)];
      await setDormant(items);
      const g6 = await sleeperGoal(4);
      const sl = g6.r ? mySleepers(g6.r) : [], hs = g6.r && houseOf(g6.r, SD);
      check('6 位休眠：只顯示 4 位睡覺，houses[].sleepers=4、moreCount=2（＋N）', !!g6.r && sl.length === 4 && hs.sleepers === 4 && hs.moreCount === 2, JSON.stringify(hs && [hs.sleepers, hs.moreCount]));
      check('休眠者快照：zone=sleep、action=sleeping、在房子室內、躺姿、有蓋小被子、頭上 Zzz、戴睡帽', sl.length === 4 && sl.every((x) => x.zone === 'sleep' && x.action === 'sleeping' && x.insideHouse && Math.abs(x.lx) < 6 && Math.abs(x.lz) < 4.5 && x.lying && x.blanket && x.zzz && x.cap), JSON.stringify(sl[0]));
      check('第 1 位睡在沙發上、其餘睡在地上睡袋；睡的位置各不相同（兩兩距離 > 0.7，睡袋排與排相隔 0.75）', sl.length === 4 && sl.filter((x) => x.spot === 'sofa').length === 1 && sl.filter((x) => x.spot === 'mat').length === 3 && sl.every((x, i) => sl.every((y, j) => i === j || Math.hypot(x.lx - y.lx, x.lz - y.lz) > 0.7)), JSON.stringify(sl.map((x) => [x.spot, x.lx, x.lz])));
      // 獨立來源：docs/14 的休息區站位與候位區座標（文件上的數字，不是從程式碼算來的）
      const REST = [[4.9, -2.2], [4.9, -1.3], [4.9, -0.4], [3.2, 0.7], [4.6, 1.1], [3.5, -3.0]], QUEUE = [[2.4, 3.0], [3.35, 3.0], [4.3, 3.0], [2.4, 4.0], [3.35, 4.0], [4.3, 4.0]];
      const farFrom = (x, pts, d) => pts.every(([px, pz]) => Math.hypot(x.lx - px, x.lz - pz) > d);
      check('睡覺位置不與 idle 的 6 個休息位、6 個候位格重疊（距離 > 1.0）', sl.length === 4 && sl.every((x) => farFrom(x, REST, 1.0) && farFrom(x, QUEUE, 1.0)), JSON.stringify(sl.map((x) => [x.lx, x.lz])));
      const idleP = person(g6.r, 'ext:' + sidOf(20));
      check('實際閒置的 agent（坐沙發）與每位睡覺者都不重疊', !!idleP && sl.every((x) => Math.hypot(x.lx - idleP.lx, x.lz - idleP.lz) > 1.0), JSON.stringify([idleP?.lx, idleP?.lz]));
      check('與已停止 agent 外觀不同：睡覺者不透明、躺姿＋被子＋Zzz（已停止是半透明站姿灰色）', sl.every((x) => x.opacity > 0.9 && x.lying && x.zzz) && sl.every((x) => x.action !== 'stopped'));
      check('休眠者沒有出現在 people[]（不會被當成 agent）', !g6.r.people.some((p) => String(p.id).includes('uitest-dorm')));

      // 點擊：進室內後點睡覺者開狀態卡；喚醒與強制喚醒流程不變（攔截 WebSocket 送出，避免真的喚醒假對話）
      await page.evaluate((id) => { window.__sent = []; window.__origSend = WebSocket.prototype.send; WebSocket.prototype.send = function (d) { window.__sent.push(String(d)); }; window.__scene.enterRoom(id); }, SD.id);
      await sleep(2000);
      const clickSleeper = async (sid) => {
        const s = await snap(), x = mySleepers(s).find((q) => q.id === sid);
        await page.mouse.click(x.screen.x, x.screen.y); await sleep(250);
      };
      const detailText = () => page.evaluate(() => { const d = document.querySelector('#detail'); return d.hidden ? '' : d.innerText; });
      const btn = (label) => page.evaluateHandle((l) => [...document.querySelectorAll('#detail button')].find((b) => b.textContent.includes(l)) || null, label);
      const sent = () => page.evaluate(() => window.__sent.map((x) => JSON.parse(x)));
      await clickSleeper(items[1].sessionId);
      check('點睡覺者：開狀態卡（休眠、標題）', /休眠/.test(await detailText()) && (await detailText()).includes('休眠測試 2'), await detailText());
      const wakeBtn = (await btn('喚醒（接回')).asElement();
      check('非最近更新者：喚醒鈕可按；按下送出 wakeConversation（不帶 force）', !!wakeBtn && await wakeBtn.evaluate((b) => !b.disabled));
      await wakeBtn.click(); await sleep(200);
      const m1 = (await sent()).find((m) => m.t === 'wakeConversation');
      check('wakeConversation 訊息內容正確且沒有 force', !!m1 && m1.sessionId === items[1].sessionId && m1.force === undefined, JSON.stringify(m1));
      await page.evaluate(() => { window.__sent.length = 0; document.querySelector('#detail .x[title=關閉]').click(); }); // 先關掉上一張狀態卡（它蓋在畫面右上角）
      const rec = mySleepers(await snap()).find((q) => q.id === items[0].sessionId);
      await clickSleeper(items[0].sessionId);
      const wk0 = (await btn('喚醒（接回')).asElement(), fk = (await btn('我確認已關閉')).asElement();
      check('15 分鐘內有更新者：喚醒鈕停用、出現「我確認已關閉，仍要喚醒…」', !!wk0 && await wk0.evaluate((b) => b.disabled) && !!fk, JSON.stringify([rec && rec.screen, (await detailText()).slice(0, 60)]));
      await fk.click(); await sleep(300);
      check('強制喚醒：跳出確認視窗，預設焦點在「取消」，尚未送出', await page.evaluate(() => document.querySelector('#dlg-force').open && document.activeElement?.value === 'cancel') && !(await sent()).some((m) => m.t === 'wakeConversation'));
      await page.evaluate(() => { const d = document.querySelector('#dlg-force'); d.returnValue = ''; d.querySelector('button[value=ok]').click(); }); await sleep(300);
      const m2 = (await sent()).find((m) => m.t === 'wakeConversation');
      check('確認後送出 wakeConversation 且 force 嚴格等於 true', !!m2 && m2.sessionId === items[0].sessionId && m2.force === true, JSON.stringify(m2));
      // 「＋N」：點它開對話紀錄面板
      const g7 = await snap(), mp = houseOf(g7, SD).moreScreen;
      await page.mouse.click(mp.x, mp.y); await sleep(300);
      check('點「＋2 休眠」開啟該資料夾的對話紀錄面板', await page.evaluate(() => document.querySelector('#dlg-convs').open) && houseOf(g7, SD).moreCount === 2);
      await page.evaluate(() => { const d = document.querySelector('#dlg-convs'); d.open && d.close(); WebSocket.prototype.send = window.__origSend; document.querySelector('#detail').hidden = true; });
      await page.keyboard.press('Escape'); await sleep(1900);

      // 數量變化：2 位 → 沙發 1、睡袋 1、沒有 ＋N；0 位 → 全部消失
      await setDormant(items.slice(0, 2));
      const g2 = await sleeperGoal(2), s2 = g2.r ? mySleepers(g2.r) : [];
      check('2 位休眠：沙發 1 位、睡袋 1 位、moreCount=0', s2.length === 2 && s2.filter((x) => x.spot === 'sofa').length === 1 && houseOf(g2.r, SD).moreCount === 0, JSON.stringify(s2.map((x) => x.spot)));
      await setDormant([]);
      const g0 = await sleeperGoal(0);
      check('休眠者全部喚醒／消失後，睡覺者與 ＋N 都不見', !!g0.r && mySleepers(g0.r).length === 0 && houseOf(g0.r, SD).moreCount === 0);
      await evt(sidOf(20), SDIR, 'SessionEnd');
    }

    // ==== #9 全景只顯示重要資訊：室內人物名牌／徽章／休眠名牌／「＋N 休眠」只在進入該房子時顯示；空房間提示只在全景顯示（見 docs/20-phase1-summary.md）====
    {
      const SD = mine[3], SDIR = dirs[3].dir, SL = `uitest-lbl-${process.pid}`, LE = 'ext:' + SL;
      const dorm = (i) => ({ sessionId: `uitest-lbl-${i}-${process.pid}`, projectId: SD.id, title: `標籤測試 ${i}`, mtime: Date.now() - 3 * 3600e3, bytes: 50000, soldiers: 0, soldierTypes: [], custom: false, origTitle: '', recent: false });
      await page.evaluate((it) => window.__test.setDormant(it), [1, 2, 3, 4, 5, 6].map(dorm));
      await evt(SL, SDIR, 'SessionStart'); await evt(SL, SDIR, 'UserPromptSubmit'); await evt(SL, SDIR, 'PreToolUse', { tool: 'Edit' });
      await waitFor((s) => arrived(LE, 'desk')(s), 30000);
      await evt(SL, SDIR, 'SubagentStart', { agent_id: 'lb-1', agent_type: 'Explore' });
      await waitFor((s) => (soldiersOf(s, LE).length === 1 ? s : null), 8000, 60);
      await page.evaluate(() => window.__scene.flyHome()); await sleep(1900);
      const ov = await snap();
      const mineP = (s) => s.people.filter((p) => p.projectId === SD.id), mineS = (s) => s.sleepers.filter((x) => x.projectId === SD.id);
      check('全景：這間房子的室內人物名牌、士兵名牌、休眠者名牌、「＋N 休眠」都不顯示（labelVisible=false）', mineP(ov).length >= 1 && mineP(ov).every((p) => p.labelVisible === false && p.badgeVisible === false && p.queueVisible === false) && soldiersOf(ov, LE).length === 1 && soldiersOf(ov, LE).every((x) => x.labelVisible === false) && mineS(ov).length === 4 && mineS(ov).every((x) => x.labelVisible === false) && houseOf(ov, SD).moreCount === 2 && houseOf(ov, SD).moreLabelVisible === false, JSON.stringify([mineP(ov)[0], ov.soldiers[0], mineS(ov)[0], houseOf(ov, SD)].map((x) => x && [x.labelVisible, x.moreLabelVisible])));
      check('全景：等你決定的 ❗ 照舊不受影響（bang 欄位仍存在）', ov.people.every((p) => 'bang' in p));
      await page.evaluate((id) => window.__scene.enterRoom(id), SD.id); await sleep(1900);
      const inn = await snap();
      check('進入該房子：名牌、「士兵 ×N」徽章、士兵名牌、休眠者名牌、「＋N 休眠」都顯示', mineP(inn).every((p) => p.labelVisible === true) && person(inn, LE).badgeVisible === true && soldiersOf(inn, LE).every((x) => x.labelVisible === true) && mineS(inn).every((x) => x.labelVisible === true) && houseOf(inn, SD).moreLabelVisible === true, JSON.stringify([person(inn, LE)?.labelVisible, person(inn, LE)?.badgeVisible, mineS(inn)[0]?.labelVisible, houseOf(inn, SD).moreLabelVisible]));
      check('進入某間房子時，其他房子的人物名牌仍不顯示', inn.people.filter((p) => p.projectId && p.projectId !== SD.id).every((p) => p.labelVisible === false) && inn.houses.filter((h) => h.projectId !== SD.id).every((h) => h.moreLabelVisible !== true));
      // 空房間提示「點房子進入」：只在全景顯示
      const emptyH = inn.houses.find((h) => h.projectId !== SD.id && h.hintVisible !== null && h.hintVisible !== undefined);
      check('空房間有「點房子進入」提示欄位；在別的房子室內時不顯示', !!emptyH && emptyH.hintVisible === false, JSON.stringify(inn.houses.map((h) => [h.name, h.hintVisible])));
      if (emptyH) {
        await page.evaluate((id) => window.__scene.enterRoom(id), emptyH.projectId); await sleep(1900);
        check('在空房間室內：提示「點房子進入」不顯示', houseOf(await snap(), { id: emptyH.projectId }).hintVisible === false);
        await page.evaluate(() => window.__scene.flyHome()); await sleep(1900);
        check('回到全景：空房間提示顯示', houseOf(await snap(), { id: emptyH.projectId }).hintVisible === true);
      }
      // 小幅錯開：室內同一畫面裡，休眠者名牌與名牌之間、與沙發 idle agent 名牌之間不重疊
      await page.evaluate((id) => window.__scene.enterRoom(id), SD.id); await sleep(1900);
      const crowd = await snap(), rects = [...mineS(crowd).map((x) => ['sleeper ' + x.id, x.labelRect]), ...mineP(crowd).map((p) => ['person ' + p.id, p.nameRect])].filter(([, r]) => r);
      const overlap = (a, b) => Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) > 2 && Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0) > 2;
      const bad = []; for (let i = 0; i < rects.length; i++) for (let j = i + 1; j < rects.length; j++) if (overlap(rects[i][1], rects[j][1])) bad.push([rects[i][0], rects[j][0]]);
      check('室內名牌（休眠者彼此、與人物名牌）在畫面上沒有重疊', rects.length >= 5 && bad.length === 0, JSON.stringify(bad));
      await page.evaluate(() => window.__scene.flyHome()); await sleep(1900);
      await page.evaluate(() => window.__test.setDormant([]));
      await evt(SL, SDIR, 'SubagentStop', { agent_id: 'lb-1', agent_type: 'Explore' }); await evt(SL, SDIR, 'SessionEnd');
    }

    // ==== #21 背景場景資料持續更新、人物場景介面（階段三會用到）====
    {
      const BA = mine[0], BB = mine[1], DB = dirs[1].dir, SB = `uitest-bg-${process.pid}`, EB = 'ext:' + SB;
      await page.evaluate((id) => window.__scene.enterRoom(id), BA.id); await untilIdle();
      await evt(SB, DB, 'SessionStart'); await evt(SB, DB, 'UserPromptSubmit'); await evt(SB, DB, 'PreToolUse', { tool: 'Edit' });
      const bg = await waitFor((s) => { const p = person(s, EB); return p && p.zone === 'desk' && p.goal === 'desk' ? s : null; }, 30000);
      const pbg = bg.r && person(bg.r, EB);
      check('背景資料：人在 A 的室內時，B 房子的 agent 仍持續更新（走到桌邊、工作中），快照在任何場景下都可讀', !!pbg && bg.r.scene === BA.id && pbg.scene === BB.id && pbg.status === 'working' && houseOf(bg.r, BB).desks[pbg.deskIndex].ownerId === EB, JSON.stringify(pbg));
      check('背景場景的名牌不算「顯示」（labelVisible=false），但螢幕矩形仍可算', pbg.labelVisible === false && !!pbg.nameRect);
      await page.keyboard.press('Escape'); await untilIdle();
      const back = await snap(), pb2 = person(back, EB);
      check('回主地圖後 B 的狀態正確（仍在自己的室內場景、工作中、桌子不變）', back.scene === 'overview' && !!pb2 && pb2.scene === BB.id && pb2.zone === 'desk' && pb2.deskIndex === pbg.deskIndex && pb2.status === 'working', JSON.stringify(pb2));
      const ins = (id) => page.evaluate((i) => window.__scene.inspectScene(i), id);
      check('人物所在場景查詢：getPersonScene 回傳房子 id；inspectScene 只在那間室內場景列出他', (await page.evaluate((id) => window.__scene.getPersonScene(id), EB)) === BB.id && (await ins(BB.id)).people.includes(EB) && !(await ins('overview')).people.includes(EB) && !(await ins(BA.id)).people.includes(EB));
      // 先讓他閒下來站定，再示範出現／消失
      await evt(SB, DB, 'Stop'); await waitFor((s) => arrived(EB, 'rest')(s), 30000);
      const place = (sc, at) => page.evaluate((id, sc, at) => window.__scene.placePerson(id, sc, at), EB, sc, at);
      check('placePerson：不存在的人或房子 → false', (await page.evaluate(() => window.__scene.placePerson('ext:nobody', 'overview'))) === false && (await place('no-such-room')) === false);
      check('placePerson(overview)：在主地圖該房子門前出現（門前、不在房子內、不切換使用者視角）', await place('overview') === true);
      const po = person(await snap(), EB), snO = await snap(), hB = houseOf(snO, BB);
      check('人物出現在主地圖：scene=overview、名牌顯示（目前就是主地圖）、位置在 B 房子門前，使用者仍在主地圖', po.scene === 'overview' && po.labelVisible === true && po.insideHouse === false && Math.abs(po.lz - 5.6) < 0.05 && Math.hypot(po.x - hB.x, po.z - hB.z) > 5 && Math.hypot(po.x - hB.x, po.z - hB.z) < 7 && snO.scene === 'overview' && (await ins('overview')).people.includes(EB) && !(await ins(BB.id)).people.includes(EB), JSON.stringify(po));
      await place(BA.id);
      const pa = person(await snap(), EB);
      check('人物出現在另一間室內（A）的門口：scene=A、不是使用者目前的場景所以名牌不顯示；B 室內不再有他', pa.scene === BA.id && pa.labelVisible === false && Math.abs(pa.lx) < 0.05 && Math.abs(pa.lz - 5.6) < 0.05 && (await snap()).scene === 'overview' && (await ins(BA.id)).people.includes(EB) && !(await ins(BB.id)).people.includes(EB), JSON.stringify(pa));
      await sleep(600);
      const pa2 = person(await snap(), EB);
      check('被指定的人留在原位（不會自己走回去）', pa2.scene === BA.id && Math.abs(pa2.lz - 5.6) < 0.05 && pa2.walking === false);
      await place(null);
      const pn = person(await snap(), EB);
      check('placePerson(null)：從所有場景消失（scene=null、名牌不顯示），getPersonScene 回 null', pn.scene === null && pn.labelVisible === false && (await page.evaluate((id) => window.__scene.getPersonScene(id), EB)) === null && !(await ins(BA.id)).people.includes(EB) && !(await ins('overview')).people.includes(EB) && !(await ins(BB.id)).people.includes(EB));
      await page.evaluate((id) => window.__scene.unpinPerson(id), EB);
      const home2 = await waitFor((s) => arrived(EB, 'rest')(s) && person(s, EB).scene === BB.id ? s : null, 30000);
      check('unpinPerson：交還自動規則，回到自己房子的室內並走回休息位', !!home2.r);
      await evt(SB, DB, 'SessionEnd');
      await waitFor((s) => (!person(s, EB) ? s : null), 20000);
    }

    // ==== #21 轉場中／室內時房子被刪除、重建不洩漏 GPU 資源 ====
    {
      const addP = async (n) => { const d = path.join(tmp, n); fs.mkdirSync(d, { recursive: true }); ws.send(JSON.stringify({ t: 'addProject', path: d, name: n })); for (let i = 0; i < 80 && !state.projects.some((p) => p.name === n); i++) await sleep(100); return state.projects.find((p) => p.name === n); };
      const rmP = async (p) => { ws.send(JSON.stringify({ t: 'removeProject', id: p.id })); for (let i = 0; i < 80 && state.projects.some((q) => q.id === p.id); i++) await sleep(100); };
      const okOverview = (s) => s.scene === 'overview' && s.targetScene === 'overview' && s.transition === 'idle' && s.camera.mode === 'overview' && s.controlsEnabled === true;
      const enter = (id) => page.evaluate((i) => window.__scene.enterRoom(i), id);
      for (const delay of [0, 100, 250, 450]) {
        const t = await addP('uitest-del' + delay); await sleep(600);
        await enter(t.id); await sleep(delay); await rmP(t); await sleep(1100);
        const s = await snap();
        check(`進入後 ${delay} ms 刪除該專案：回到主地圖（scene、targetScene=overview、transition=idle、主地圖鏡頭控制可用）`, okOverview(s), JSON.stringify([s.scene, s.targetScene, s.transition, s.controlsEnabled]));
      }
      { const t = await addP('uitest-delin'); await sleep(600); await enter(t.id); await untilIdle(); await rmP(t); await sleep(1100);
        check('在室內時刪除正在看的房子：回到主地圖、狀態一致', okOverview(await snap())); }
      { const t = await addP('uitest-delre'); await sleep(600);
        await page.evaluate((a, b) => { window.__scene.enterRoom(a); setTimeout(() => window.__scene.enterRoom(b), 50); }, mine[0].id, t.id); await sleep(120); await rmP(t); await sleep(1100);
        check('轉場 out 中改進別間，再刪除那間：回到主地圖、狀態一致', okOverview(await snap()), JSON.stringify(await snap().then((s) => [s.scene, s.targetScene]))); }
      // 重建不洩漏：重複增刪專案，three 的 geometries／textures 數量不應持續成長
      for (let i = 0; i < 2; i++) { const t = await addP('uitest-warm' + i); await sleep(500); await rmP(t); await sleep(500); }
      const g0 = (await snap()).gpu;
      for (let i = 0; i < 10; i++) { const t = await addP('uitest-leak' + i); await sleep(500); await rmP(t); await sleep(500); }
      const g1 = (await snap()).gpu;
      check('重複增刪專案 10 次：geometries 不持續成長（≤ +10%）', g1.geometries <= g0.geometries * 1.1, JSON.stringify([g0, g1]));
      check('重複增刪專案 10 次：textures 不持續成長（≤ +10%，至少 +3 容許）', g1.textures <= Math.max(g0.textures * 1.1, g0.textures + 3), JSON.stringify([g0, g1]));
    }

    // ---- #10 外牆「等你決定」標示（見 docs/23-exterior-waiting.md）：全景時房子外牆顯示有幾個 agent 在等使用者回覆；快照 houses[].exterior ----
    {
      const PW = mine[3], DW = dirs[3].dir, PX = mine[2], DX = dirs[2].dir;
      const sw = (i) => `uitest-ext${i}-${process.pid}`, ew = (i) => 'ext:' + sw(i);
      const ex = (s, p) => houseOf(s, p).exterior;
      const wait = (sid, dir) => evt(sid, dir, 'Notification', { notification_type: 'permission_prompt' });
      const counts = (s) => JSON.stringify([ex(s, PW), ex(s, PX)]);
      const waitCounts = (w, x, ms = 12000) => waitFor((s) => (ex(s, PW)?.waiting === w && ex(s, PX)?.waiting === x ? s : null), ms, 100);
      const titleIs = (t) => page.waitForFunction((t) => document.title === t, { timeout: 8000 }, t).then(() => true, () => false);
      const used = []; // 用到的 session，結尾一律 SessionEnd
      const start = async (i, dir) => { used.push([sw(i), dir]); await evt(sw(i), dir, 'SessionStart'); };
      try {
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle();
        const z = await waitCounts(0, 0);
        check('外牆待決：快照 houses[].exterior 存在，N=0 時 waiting=0、標示不顯示', !!z.r && z.s.houses.every((h) => h.exterior && h.exterior.waiting === 0 && h.exterior.visible === false), counts(z.s));
        check('外牆待決：N=0 時分頁標題是原標題 agent-office', await titleIs('agent-office'), await page.title());
        await start(1, DW);
        await waitFor((s) => person(s, ew(1)));
        const idleOnly = await snap();
        check('外牆待決：agent 只是閒置（未等待）→ 仍是 0', ex(idleOnly, PW).waiting === 0 && ex(idleOnly, PW).visible === false, counts(idleOnly));
        await wait(sw(1), DW);
        const w1 = await waitCounts(1, 0);
        check('外牆待決：1 個 agent 等待 → 外牆顯示 1（visible、文字含 1、有畫面矩形），另一間不顯示', !!w1.r && ex(w1.s, PW).visible === true && ex(w1.s, PW).text.includes('1') && !!ex(w1.s, PW).rect && ex(w1.s, PX).visible === false, counts(w1.s));
        check('外牆待決：分頁標題 (1) agent-office', await titleIs('(1) agent-office'), await page.title());
        await start(2, DW); await wait(sw(2), DW);
        const w2 = await waitCounts(2, 0);
        check('外牆待決：2 個等待 → 顯示 2', !!w2.r && ex(w2.s, PW).text.includes('2') && ex(w2.s, PW).visible, counts(w2.s));
        await start(3, DX); await wait(sw(3), DX);
        const w3 = await waitCounts(2, 1);
        check('外牆待決：兩間房子各自計數（A=2、B=1），總數 3 → 分頁標題 (3) agent-office', !!w3.r && (await titleIs('(3) agent-office')), `${counts(w3.s)} ${await page.title()}`);
        for (const i of [4, 5, 6]) { await start(i, DW); await wait(sw(i), DW); }
        const wm = await waitCounts(5, 1);
        check('外牆待決：多個（5）→ 顯示 5；標示在房名牌上方、不重疊', !!wm.r && ex(wm.s, PW).text.includes('5') && !!ex(wm.s, PW).rect && ex(wm.s, PW).rect.y1 <= ex(wm.s, PW).nameRect.y0 + 1, JSON.stringify(ex(wm.s, PW)));
        // 遞減：Stop（結束回覆）、UserPromptSubmit（使用者回覆後繼續工作）、SessionEnd（結束）
        await evt(sw(1), DW, 'Stop'); const d4 = await waitCounts(4, 1);
        check('外牆待決：一個等待結束（Stop）→ 遞減為 4', !!d4.r, counts(d4.s));
        await evt(sw(2), DW, 'UserPromptSubmit'); const d3 = await waitCounts(3, 1);
        check('外牆待決：使用者回覆（UserPromptSubmit）→ 遞減為 3', !!d3.r, counts(d3.s));
        await evt(sw(4), DW, 'SessionEnd'); const d2 = await waitCounts(2, 1);
        check('外牆待決：agent 結束（SessionEnd）→ 遞減為 2', !!d2.r, counts(d2.s));
        // 截圖（全景；A 房 2 個、B 房 1 個）
        await sleep(400);
        const shot = process.env.UI_TEST_SHOT || path.join(os.tmpdir(), 'ao-ext-waiting.png');
        await page.screenshot({ path: shot }); console.log('  截圖：' + shot);
        // 點外牆標示 = 點房子（進入室內）
        const sc = await snap(), r = ex(sc, PW).rect, bx = await (await page.$('canvas')).boundingBox();
        await page.mouse.click(bx.x + (r.x0 + r.x1) / 2, bx.y + (r.y0 + r.y1) / 2);
        await untilIdle();
        const sIn = await snap();
        check('外牆待決：點外牆標示 → 進入該房子室內場景', sIn.scene === PW.id && sIn.camera.room === PW.id, JSON.stringify([sIn.scene, r]));
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle();
        for (const i of [5, 6, 2, 3]) await evt(sw(i), i === 3 ? DX : DW, 'Stop');
        const z2 = await waitCounts(0, 0);
        check('外牆待決：全部等待結束 → 兩間都歸 0、標示消失、標題回原標題', !!z2.r && z2.s.houses.every((h) => h.exterior.visible === false) && (await titleIs('agent-office')), `${counts(z2.s)} ${await page.title()}`);
      } finally {
        for (const [sid, dir] of used) await evt(sid, dir, 'SessionEnd');
        await waitFor((s) => (s.people.some((p) => used.some(([sid]) => p.id === 'ext:' + sid)) ? null : true), 8000, 150);
      }
    }

    // ---- #12 外牆錯誤標示與處理提示（見 docs/25-exterior-errors.md）：StopFailure 假事件 → 外牆依類型的牌子、室內人物圖示、狀態卡「怎麼處理」 ----
    {
      const PE = mine[3], DE = dirs[3].dir, PF = mine[2];
      const sg = (i) => `uitest-err${i}-${process.pid}`, eg = (i) => 'ext:' + sg(i);
      const exo = (s, p) => houseOf(s, p).exterior;
      const errsOf = (s, p) => exo(s, p).errors || [];
      const errT = (s, p, t) => errsOf(s, p).find((e) => e.type === t);
      const ov = (a, b) => !!a && !!b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1; // 兩個矩形是否相交
      const used = [];
      const start = async (i, dir = DE) => { used.push([sg(i), dir]); await evt(sg(i), dir, 'SessionStart'); };
      const fail = (i, extra, dir = DE) => evt(sg(i), dir, 'StopFailure', extra);
      const errTypes = (s, p = PE) => errsOf(s, p).map((e) => e.type).sort().join(',');
      const wantTypes = (types, p = PE, ms = 12000) => waitFor((s) => (errTypes(s, p) === types ? s : null), ms, 100);
      const dump = (s) => JSON.stringify([errsOf(s, PE), exo(s, PE).waiting, exo(s, PE).rect, exo(s, PE).nameRect]);
      const MIN_H = 13.5; // 牌子螢幕高度下限（約 14px，容許 0.5px 誤差）
      const hgt = (r) => r.y1 - r.y0;
      const canvasTop = await page.evaluate(() => document.querySelector('canvas').getBoundingClientRect().top);
      const overlayBottom = await page.evaluate(() => document.querySelector('#overlay-top').getBoundingClientRect().bottom) - canvasTop; // 上方工具列底緣（畫布座標），牌子要在它下面才看得到
      const cvSize = await page.evaluate(() => { const c = document.querySelector('canvas'); return { w: c.clientWidth, h: c.clientHeight }; }); // 畫布實際大小（右側有終端機面板，比視窗窄）
      const inView = (r) => !!r && r.x0 >= 0 && r.x1 <= cvSize.w && r.y0 >= overlayBottom && r.y1 <= cvSize.h;
      const plates = (s) => [exo(s, PE).waiting > 0 && exo(s, PE).rect, ...errsOf(s, PE).map((e) => e.rect)].filter(Boolean);
      const shotDir = process.env.UI_TEST_SHOT_DIR || os.tmpdir();
      const shot = async (name) => { const f = path.join(shotDir, `ao-err-${name}.png`); await page.screenshot({ path: f }); console.log('  截圖：' + f); };
      const clickRect = async (r) => { const bx = await (await page.$('canvas')).boundingBox(); await page.mouse.click(bx.x + (r.x0 + r.x1) / 2, bx.y + (r.y0 + r.y1) / 2); };
      const titleIs = (t) => page.waitForFunction((t) => document.title === t, { timeout: 8000 }, t).then(() => true, () => false);
      const LABEL = { quota: '額度用完', login: '需要 /login', billing: '帳務問題', other: '其他錯誤' };
      try {
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle();
        await page.click('#btn-home'); await sleep(1800);
        const z = await wantTypes('');
        check('外牆錯誤：沒有錯誤時 exterior.errors 為空陣列、沒有牌子', !!z.r && z.s.houses.every((h) => Array.isArray(h.exterior.errors) && h.exterior.errors.length === 0), JSON.stringify(z.s.houses.map((h) => h.exterior)));
        for (const i of [1, 2, 3, 4]) await start(i);
        await waitFor((s) => person(s, eg(4)));
        await fail(1, { error: 'rate_limit' }); await fail(2, { error_type: 'authentication_error' }); await fail(3, { error: 'billing_error' }); await fail(4, { error: 'some_unknown_thing' });
        const four = await wantTypes('billing,login,other,quota');
        const E = four.s && errsOf(four.s, PE);
        check('外牆錯誤：四種類型（rate_limit／authentication_error／billing_error／未知）各一塊牌子：quota／login／billing／other', !!four.r, errTypes(four.s) + ' ' + dump(four.s));
        check('外牆錯誤：牌子文字依類型（額度用完／需要 /login／帳務問題／其他錯誤）、各自可見且有畫面矩形，另一間房沒有', !!four.r && E.every((e) => e.text.includes(LABEL[e.type]) && e.visible === true && !!e.rect) && errsOf(four.s, PF).length === 0, dump(four.s));
        check('外牆錯誤：四種牌子的圖示與顏色都不同，且都不是「等你決定」的琥珀色 #ffc233', !!four.r && new Set(E.map((e) => e.icon)).size === 4 && new Set(E.map((e) => e.color.toLowerCase())).size === 4 && E.every((e) => e.color.toLowerCase() !== '#ffc233'), JSON.stringify(E.map((e) => [e.type, e.icon, e.color])));
        check('外牆錯誤：四塊牌子彼此不相交、都在房名牌上方（不蓋房名）', !!four.r && E.every((a, i) => E.every((b, j) => i === j || !ov(a.rect, b.rect)) && a.rect.y1 <= exo(four.s, PE).nameRect.y0 + 1), dump(four.s));
        check('外牆錯誤：只有錯誤、沒有等待時分頁標題不變（仍只算等你決定）', await titleIs('agent-office'), await page.title());
        // 同類型數量
        await start(5); await fail(5, { error_type: 'authentication_error' });
        const two = await waitFor((s) => (errT(s, PE, 'login')?.count === 2 ? s : null), 12000, 100);
        check('外牆錯誤：同房兩個 login 錯誤 → 合併成一塊「需要 /login ×2」；其他類型（1 個）不帶 ×', !!two.r && errT(two.s, PE, 'login').text.includes('需要 /login') && errT(two.s, PE, 'login').text.includes('×2') && errsOf(two.s, PE).filter((e) => e.type !== 'login').every((e) => e.count === 1 && !e.text.includes('×')), dump(two.s));
        // 清除：UserPromptSubmit／PreToolUse；Stop 不清除
        await evt(sg(1), DE, 'UserPromptSubmit'); const c1 = await wantTypes('billing,login,other');
        check('外牆錯誤：UserPromptSubmit 清除後 quota 牌子消失，其餘仍在', !!c1.r, errTypes(c1.s));
        await evt(sg(3), DE, 'Stop'); await sleep(500);
        check('外牆錯誤：Stop（正常結束）不清除錯誤', errTypes(await snap()) === 'billing,login,other');
        await evt(sg(2), DE, 'PreToolUse', { tool: 'Read' }); const c2 = await waitFor((s) => (errT(s, PE, 'login')?.count === 1 ? s : null), 12000, 100);
        check('外牆錯誤：PreToolUse 清除一個後 login 回到 1 個（不帶 ×），仍有牌子', !!c2.r && !errT(c2.s, PE, 'login').text.includes('×') && errTypes(c2.s) === 'billing,login,other', dump(c2.s));
        // 與「等你決定」同時存在
        await start(6); await evt(sg(6), DE, 'Notification', { notification_type: 'permission_prompt' });
        const both = await waitFor((s) => (exo(s, PE).waiting === 1 && errTypes(s) === 'billing,login,other' ? s : null), 12000, 100);
        const w = both.s && exo(both.s, PE);
        check('錯誤＋等你決定同時存在：兩者都可見、有矩形', !!both.r && w.visible === true && !!w.rect && errsOf(both.s, PE).every((e) => e.visible && e.rect), both.r ? dump(both.s) : dump(both.s));
        check('錯誤＋等你決定：所有牌子（等待＋三塊錯誤）彼此不相交，也不蓋房名牌', !!both.r && plates(both.s).every((a, i, all) => all.every((b, j) => i === j || !ov(a, b)) && !ov(a, w.nameRect)), dump(both.s));
        check('錯誤＋等你決定：優先度——「等你決定」在最上（螢幕位置比所有錯誤牌子高），錯誤牌子在其下、房名牌之上', !!both.r && errsOf(both.s, PE).every((e) => w.rect.y1 <= e.rect.y0 + 1 && e.rect.y1 <= w.nameRect.y0 + 1), dump(both.s));
        check('錯誤＋等你決定：分頁標題 (1) agent-office（只算等待）', await titleIs('(1) agent-office'), await page.title());
        await sleep(300); await shot('overview-both');
        // 點錯誤牌子進房
        await clickRect(errT(both.s, PE, 'billing').rect); await untilIdle();
        const sIn = await snap();
        check('點錯誤牌子 → 進入該房子室內場景', sIn.scene === PE.id && sIn.camera.room === PE.id, JSON.stringify([sIn.scene, errT(both.s, PE, 'billing').rect]));
        // 室內：有錯誤的人物名牌旁有圖示，與名牌不重疊、不影響舉手❗
        await evt(sg(3), DE, 'StopFailure', { error: 'billing_error' }); // 3 號本來就有 billing（Stop 沒清除），再送一次確認覆蓋仍是 billing
        const inn = await waitFor((s) => { const p = person(s, eg(3)), q = person(s, eg(4)), n = person(s, eg(5)); return p && q && n && p.errorVisible && q.errorVisible && n.errorVisible && p.labelVisible ? s : null; }, 30000, 150);
        const pb = inn.s && person(inn.s, eg(3)), pl = inn.s && person(inn.s, eg(5)), pn = inn.s && person(inn.s, eg(6));
        check('室內：有錯誤的人物 people[].error.type 對應（3=billing、4=other、5=login）、圖示可見', !!inn.r && pb.error?.type === 'billing' && person(inn.s, eg(4)).error?.type === 'other' && pl.error?.type === 'login' && pb.errorVisible, JSON.stringify([pb?.error, pb?.errorRect]));
        check('室內：沒有錯誤的人物（6 號只是等待）error=null、無圖示', !!inn.r && pn.error === null && pn.errorVisible === false);
        check('室內：錯誤圖示與自己的名牌不重疊、貼在名牌旁（左側）', !!inn.r && ['3', '4', '5'].every((i) => { const p = person(inn.s, eg(i)); return !!p.errorRect && !!p.nameRect && !ov(p.errorRect, p.nameRect) && p.errorRect.x1 <= p.nameRect.x0 + 2 && Math.abs((p.errorRect.y0 + p.errorRect.y1) / 2 - (p.nameRect.y0 + p.nameRect.y1) / 2) < 30; }), JSON.stringify(person(inn.s, eg(3))));
        // 同時舉手 ❗ 與錯誤：Notification 後狀態 waiting，錯誤仍在
        await evt(sg(3), DE, 'Notification', { notification_type: 'permission_prompt' });
        const bw = await waitFor((s) => { const p = person(s, eg(3)); return p && p.bang && p.errorVisible && p.zone !== 'walking' ? p : null; }, 30000, 150);
        check('室內：同一人物同時舉手❗與錯誤圖示——兩者都在，圖示與名牌仍不重疊', !!bw.r && bw.r.bang === true && bw.r.error?.type === 'billing' && !ov(bw.r.errorRect, bw.r.nameRect), JSON.stringify(bw.r));
        await sleep(300); await shot('interior');
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle();
        const tOut = await snap();
        check('回全景後室內圖示不渲染（errorVisible=false），外牆牌子仍在', person(tOut, eg(3)).errorVisible === false && exo(tOut, PE).errors.length === 3);

        // 狀態卡「怎麼處理」：外部 session（agent-office 沒有終端機）
        const guestDir = (n) => path.join(tmp, 'guest-err' + n);
        const card = async (name) => { // 點左側 agent 列表裡含此名字的那一列 → 狀態卡
          await page.evaluate((n) => { const row = [...document.querySelectorAll('#agent-list .row')].find((r) => r.textContent.includes(n)); row?.click(); }, name);
          await page.waitForFunction((n) => !document.querySelector('#detail').hidden && document.querySelector('#detail').textContent.includes(n), { timeout: 8000 }, name).catch(() => {});
          return page.evaluate(() => ({ text: document.querySelector('#detail').textContent, buttons: [...document.querySelectorAll('#detail button')].map((b) => b.textContent), fix: [...document.querySelectorAll('#detail .fix')].map((f) => f.dataset.type) }));
        };
        const closeCard = () => page.evaluate(() => document.querySelector('#detail .x[title=關閉]')?.click());
        const pad = (n) => String(n).padStart(2, '0');
        const EXT_WHERE = '請到開啟它的 VS Code／終端機視窗處理';
        const kinds = [['quota', { error: 'rate_limit' }, '等額度重置'], ['login', { error: 'authentication_error' }, '/login'], ['billing', { error: 'billing_error' }, '付款方式'], ['other', { error: 'zzz' }, '完整錯誤訊息']];
        for (const [k, [type, extra, hint]] of kinds.entries()) {
          const gd = guestDir(type); const gsid = `uitest-guest${type}-${process.pid}`; used.push([gsid, gd]);
          await evt(gsid, gd, 'SessionStart'); await evt(gsid, gd, 'StopFailure', extra);
          const st = await waitFor((s) => (state.agents.find((a) => a.id === 'ext:' + gsid)?.error?.type === type ? s : null), 8000, 100);
          const at = state.agents.find((a) => a.id === 'ext:' + gsid)?.error?.at; const d = new Date(at);
          const c = await card('guest-err' + type);
          check(`狀態卡（外部 session，${type}）：顯示錯誤類型「${LABEL[type]}」與發生時間（${pad(d.getHours())}:${pad(d.getMinutes())}）`, !!st.r && c.fix.includes(type) && c.text.includes(LABEL[type]) && c.text.includes(`${pad(d.getHours())}:${pad(d.getMinutes())}`), JSON.stringify(c).slice(0, 400));
          check(`狀態卡（外部 session，${type}）：處理說明含「${hint}」與「${EXT_WHERE}」，且不顯示「開啟終端機」按鈕`, c.text.includes(hint) && c.text.includes(EXT_WHERE) && !c.buttons.some((b) => b.includes('終端機')) && !c.text.includes('到該 agent 的終端機'), JSON.stringify(c).slice(0, 500));
          if (type === 'quota') { await sleep(200); await shot('card-external-quota'); }
          await closeCard();
        }
        { // 外部 session「等你回覆」的指引
          const gd = guestDir('wait'); const gsid = `uitest-guestwait-${process.pid}`; used.push([gsid, gd]);
          await evt(gsid, gd, 'SessionStart'); await evt(gsid, gd, 'Notification', { notification_type: 'permission_prompt' });
          await waitFor((s) => (state.agents.find((a) => a.id === 'ext:' + gsid)?.status === 'waiting' ? s : null), 8000, 100);
          const c = await card('guest-errwait');
          check('狀態卡（外部 session 等你回覆）：寫明「這是外部 session，請回到你開啟它的 VS Code／終端機視窗按核准或回答問題」，沒有開啟終端機按鈕，沒有錯誤區塊（只有「等你回覆」區塊）', c.text.includes('這是外部 session，請回到你開啟它的 VS Code／終端機視窗按核准或回答問題') && !c.buttons.some((b) => b.includes('終端機')) && c.fix.length === 1 && c.fix[0] === 'waiting' && !c.text.includes('⚠️'), JSON.stringify(c).slice(0, 500));
          await closeCard();
          const gd2 = guestDir('none'); const gsid2 = `uitest-guestnone-${process.pid}`; used.push([gsid2, gd2]);
          await evt(gsid2, gd2, 'SessionStart'); await sleep(500);
          const c2 = await card('guest-errnone');
          check('狀態卡（外部 session 閒置、無錯誤）：沒有錯誤區塊，也沒有「按核准」指引', c2.fix.length === 0 && !c2.text.includes('按核准或回答問題'), JSON.stringify(c2).slice(0, 300));
          await closeCard();
        }
        // 狀態卡：UI 啟動的 agent（沒有真的啟動 claude，用測試掛鉤預覽假的 agent 卡片）
        for (const [type, , hint] of kinds) {
          const at = Date.now() - 65000; const d = new Date(at);
          await page.evaluate((t, a, pid) => window.__test.previewAgent({ id: 'fake-ui-' + t, kind: 'ui', name: '假指揮官', status: 'idle', projectId: pid, subagents: [], sessionId: 'fake-session-id', cwd: '', role: '', tool: '', exited: false, resumable: false, error: { type: t, at: a } }), type, at, PE.id);
          const c = await page.evaluate(() => ({ text: document.querySelector('#detail').textContent, buttons: [...document.querySelectorAll('#detail button')].map((b) => b.textContent), fix: [...document.querySelectorAll('#detail .fix')].map((f) => f.dataset.type) }));
          check(`狀態卡（UI 啟動的 agent，${type}）：顯示類型「${LABEL[type]}」、發生時間，處理說明含「${hint}」`, c.fix.includes(type) && c.text.includes(LABEL[type]) && c.text.includes(`${pad(d.getHours())}:${pad(d.getMinutes())}`) && c.text.includes(hint), JSON.stringify(c).slice(0, 500));
          check(`狀態卡（UI 啟動的 agent，${type}）：說明寫「到該 agent 的終端機」、有「開啟終端機」按鈕、不出現 VS Code 指引`, c.text.includes('到該 agent 的終端機') && c.buttons.includes('開啟終端機') && !c.text.includes('VS Code'), JSON.stringify(c).slice(0, 500));
          if (type === 'login') await shot('card-ui-login');
          await closeCard();
        }

        // (A) 從專案清單點專案飛到房子前：兩種牌子與房名牌都要在畫面內
        const titles2 = await page.$$('#project-list .flyto');
        const idxE = state.projects.findIndex((p) => p.id === PE.id);
        await titles2[idxE].click();
        await waitFor((s) => (s.camera.flying === false ? s : null), 8000, 100); await sleep(700);
        const fly = await snap(); const fw = exo(fly, PE);
        check('flyTo：飛到房子前後，「等你決定」牌子、三塊錯誤牌子與房名牌都在畫面內（不被上緣／工具列切掉）', fly.camera.flying === false && inView(fw.rect) && errsOf(fly, PE).every((e) => inView(e.rect)) && inView(fw.nameRect), `overlayBottom=${overlayBottom} canvas=${JSON.stringify(cvSize)} ` + dump(fly));
        check('flyTo：近景時牌子仍不互相重疊', plates(fly).every((a, i, all) => all.every((b, j) => i === j || !ov(a, b)) && !ov(a, fw.nameRect)), dump(fly));
        await sleep(200); await shot('flyto-near');
        // (B) 最遠距離：牌子有最小螢幕尺寸
        await page.click('#btn-home'); await sleep(1900);
        const home1 = await snap();
        check('全景：牌子高度不小於 ~14px（原本約 7px）、仍不重疊', plates(home1).length === 4 && plates(home1).every((r) => hgt(r) >= MIN_H) && plates(home1).every((a, i, all) => all.every((b, j) => i === j || !ov(a, b))), JSON.stringify(plates(home1).map((r) => [Math.round(hgt(r) * 10) / 10, Math.round(r.x1 - r.x0)])));
        await sleep(200); await shot('overview-both-min');
        const hp = home1.camera.pos, ht = home1.camera.target;
        await page.evaluate((p, t) => window.__scene.setPose(p, t), hp.map((v, i) => (v - ht[i]) * 2 + ht[i]), ht); await sleep(500);
        const far = await snap();
        check('鏡頭拉到更遠（全景距離的 2 倍）：兩種牌子高度仍 ≥ ~14px，且彼此不重疊、不蓋房名牌', plates(far).length === 4 && plates(far).every((r) => hgt(r) >= MIN_H) && plates(far).every((a, i, all) => all.every((b, j) => i === j || !ov(a, b)) && !ov(a, exo(far, PE).nameRect)), JSON.stringify(plates(far).map((r) => [Math.round(hgt(r) * 10) / 10, Math.round(r.x1 - r.x0)])));
        await sleep(200); await shot('overview-farthest');
        await page.click('#btn-home'); await sleep(1900);

        // 清除後消失
        for (const i of [2, 3, 4, 5]) await evt(sg(i), DE, 'UserPromptSubmit');
        const gone = await wantTypes('');
        check('外牆錯誤：全部錯誤清除（UserPromptSubmit）後錯誤牌子全部消失', !!gone.r && exo(gone.s, PE).errors.length === 0 && exo(gone.s, PE).waiting >= 1, dump(gone.s));
        const gone2 = await waitFor((s) => { const p = person(s, eg(3)); return p && p.error === null ? s : null; }, 8000, 100);
        check('清除後室內人物的 error 欄位回 null', !!gone2.r);

        // GPU 資源：反覆增減／換類型 12 次，貼圖與幾何不持續成長
        const g0 = (await snap()).gpu;
        const cyc = ['rate_limit', 'authentication_error', 'billing_error', 'zzz'];
        for (let k = 0; k < 12; k++) {
          await fail(1, { error: cyc[k % 4] }); await fail(2, { error: cyc[(k + 1) % 4] });
          await waitFor((s) => (errsOf(s, PE).length >= 1 ? s : null), 8000, 60);
          await evt(sg(1), DE, 'UserPromptSubmit'); await evt(sg(2), DE, 'UserPromptSubmit');
          await waitFor((s) => (errsOf(s, PE).length === 0 ? s : null), 8000, 60);
        }
        const g1 = (await snap()).gpu;
        check('反覆增減錯誤牌子 12 次：geometries 不成長', g1.geometries <= g0.geometries + 2, JSON.stringify([g0, g1]));
        check('反覆增減錯誤牌子 12 次：textures 不成長（容許 +3）', g1.textures <= g0.textures + 3, JSON.stringify([g0, g1]));
        // 變動數量（同類型 1→2→3→2→1）
        const g2 = (await snap()).gpu;
        for (let k = 0; k < 6; k++) { for (const i of [1, 2, 3]) await fail(i, { error: 'authentication_error' }); await waitFor((s) => (errT(s, PE, 'login')?.count === 3 ? s : null), 8000, 60); for (const i of [1, 2, 3]) await evt(sg(i), DE, 'PreToolUse', { tool: 'Read' }); await waitFor((s) => (errsOf(s, PE).length === 0 ? s : null), 8000, 60); }
        const g3 = (await snap()).gpu;
        check('反覆變動同類型數量 6 輪（×1→×3→消失）：textures／geometries 不成長', g3.geometries <= g2.geometries + 2 && g3.textures <= g2.textures + 3, JSON.stringify([g2, g3]));
      } finally {
        await closeCardSafe();
        for (const [sid, dir] of used) await evt(sid, dir, 'SessionEnd');
        await waitFor((s) => (s.people.some((p) => used.some(([sid]) => p.id === 'ext:' + sid)) ? null : true), 8000, 150);
      }
      async function closeCardSafe() { try { await page.evaluate(() => document.querySelector('#detail .x[title=關閉]')?.click()); } catch {} }
    }

    // ---- #12 補強：牌子在「螢幕空間」排版（任何俯角、距離，等你決定／錯誤列／房名牌不重疊；多房遠距離鄰房牌子不重疊）----
    {
      const PE = mine[3], DE = dirs[3].dir;
      const lay = (i) => `uitest-lay${i}-${process.pid}`;
      const used = [], extraProj = [];
      const ov = (a, b) => !!a && !!b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const exo = (s, p) => houseOf(s, p).exterior;
      const TYPES = [{ error: 'rate_limit' }, { error: 'authentication_error' }, { error: 'billing_error' }, { error: 'zzz' }];
      const setPoseAround = async (t, d, deg) => { const th = (deg * Math.PI) / 180; await page.evaluate((p, tg) => window.__scene.setPose(p, tg), [t[0], t[1] + d * Math.sin(th), t[2] + d * Math.cos(th)], t); await sleep(450); return snap(); };
      try {
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle();
        await page.click('#btn-home'); await sleep(1800);
        for (let i = 0; i < 4; i++) { used.push([lay(i), DE]); await evt(lay(i), DE, 'SessionStart'); await evt(lay(i), DE, 'StopFailure', TYPES[i]); }
        used.push([lay(9), DE]); await evt(lay(9), DE, 'SessionStart'); await evt(lay(9), DE, 'Notification', { notification_type: 'permission_prompt' });
        const ready = await waitFor((s) => (exo(s, PE).waiting === 1 && exo(s, PE).errors.length === 4 ? s : null), 15000, 100);
        const hh = ready.s && houseOf(ready.s, PE);
        check('排版補強：準備好一間房 4 種錯誤＋1 個等待', !!ready.r);
        const tgt = [hh.x, 8, hh.z];
        const look = (d, deg) => setPoseAround(tgt, d, deg);
        const bad = (s) => { // 回傳有問題的描述（空字串＝正常）：等你決定、每塊錯誤牌、房名牌兩兩不相交，且順序（螢幕上）等你決定 > 錯誤列 > 房名牌
          const e = exo(s, PE), items = [['等待', e.rect], ...e.errors.map((x) => [x.type, x.rect]), ['房名', e.nameRect]], out = [];
          if (items.some(([, r]) => !r)) return 'rect 缺：' + JSON.stringify(items.map(([n, r]) => [n, !!r]));
          for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (ov(items[i][1], items[j][1])) out.push(`${items[i][0]}×${items[j][0]}`);
          if (!e.errors.every((x) => e.rect.y1 <= x.rect.y0 + 1 && x.rect.y1 <= e.nameRect.y0 + 1)) out.push('順序錯');
          return out.join(',');
        };
        for (const [d, deg] of [[77, 30], [77, 45], [77, 50], [77, 60], [77, 70], [77, 80], [77, 85], [30, 40], [30, 60]]) {
          const s = await look(d, deg);
          check(`排版補強：距離 ${d}、俯角 ${deg}°——等你決定／4 塊錯誤牌／房名牌兩兩不相交且順序正確`, bad(s) === '', bad(s) + ' ' + JSON.stringify(exo(s, PE)).slice(0, 500));
        }
        const shotDir = process.env.UI_TEST_SHOT_DIR || os.tmpdir();
        await setPoseAround(tgt, 77, 60); await page.screenshot({ path: path.join(shotDir, 'ao-lay-pitch60.png') });
        await setPoseAround(tgt, 77, 80); await page.screenshot({ path: path.join(shotDir, 'ao-lay-pitch80.png') });
        console.log('  截圖：' + path.join(shotDir, 'ao-lay-pitch60.png') + '、ao-lay-pitch80.png');

        // 多房：湊到 8 間、12 間，每間 4 種錯誤；預設全景距離的 1.0／1.3／1.5 倍，不同房子的牌子不相交
        const addMore = async (n) => {
          const before = extraProj.length;
          for (let k = 0; k < n; k++) { const d = path.join(tmp, 'lay-proj' + (before + k)); fs.mkdirSync(d); extraProj.push({ name: 'uitest-lay' + (before + k), dir: d }); ws.send(JSON.stringify({ t: 'addProject', path: d, name: 'uitest-lay' + (before + k) })); }
          for (let i = 0; i < 80 && !extraProj.every((x) => state.projects.some((p) => p.name === x.name)); i++) await sleep(250);
        };
        const errorize = async (projs, tag) => { // 每間 4 種錯誤
          for (const p of projs) for (let i = 0; i < 4; i++) { const sid = `uitest-${tag}-${p.name}-${i}-${process.pid}`; used.push([sid, p.path]); await evt(sid, p.path, 'SessionStart'); await evt(sid, p.path, 'StopFailure', TYPES[i]); }
        };
        const crowd = async (N) => {
          await addMore(Math.max(N - state.projects.length, 0));
          const projs = state.projects.filter((p) => !used.some(([, d]) => d === p.path));
          await errorize(projs, 'n' + N);
          const all = await waitFor((s) => (s.houses.length >= N && s.houses.every((h) => h.exterior.errors.length === 4 || !state.projects.some((p) => p.id === h.projectId)) ? s : null), 40000, 200);
          check(`多房 ${N}：每間房都有 4 種錯誤牌`, !!all.r, `houses=${all.s.houses.length} ` + JSON.stringify(all.s.houses.map((h) => h.exterior.errors.length)));
          await page.click('#btn-home'); await sleep(2000);
          const base = await snap(), t = base.camera.target, p0 = base.camera.pos;
          const crossBad = (s) => {
            const hs = s.houses.filter((h) => h.exterior.errors.length), out = [];
            const rects = (h) => [h.exterior.rect, ...h.exterior.errors.map((x) => x.rect)].filter(Boolean);
            for (let i = 0; i < hs.length; i++) for (let j = i + 1; j < hs.length; j++) if (rects(hs[i]).some((a) => rects(hs[j]).some((b) => ov(a, b)))) out.push(`${hs[i].name}×${hs[j].name}`);
            for (const h of hs) { const r = rects(h); for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (ov(r[i], r[j])) out.push('同房:' + h.name); }
            return out;
          };
          for (const m of [1.0, 1.3, 1.5, 1.7, 2.0]) {
            await page.evaluate((p, tg) => window.__scene.setPose(p, tg), p0.map((v, i) => (v - t[i]) * m + t[i]), t); await sleep(500);
            const s = await snap(), b = crossBad(s);
            const hts = s.houses.flatMap((h) => h.exterior.errors.map((x) => x.rect.y1 - x.rect.y0));
            if (m <= 1.5) check(`多房 ${N}：預設全景距離 ×${m}，不同房子的牌子（與同房牌子）不相交`, b.length === 0, `${b.length} 組：${b.slice(0, 5).join(' ')}`);
            console.log(`  [資訊] ${N} 房 ×${m}：重疊 ${b.length} 組；錯誤牌高度 ${Math.min(...hts).toFixed(1)}~${Math.max(...hts).toFixed(1)}px`);
            if (m === 1.5 && N === 8) await page.screenshot({ path: path.join(shotDir, 'ao-lay-8houses-x1.5.png') });
          }
        };
        await crowd(8);
        await crowd(12);
      } finally {
        for (const [sid, dir] of used) await evt(sid, dir, 'SessionEnd');
        for (const x of extraProj) { const p = state.projects.find((q) => q.name === x.name); if (p) ws.send(JSON.stringify({ t: 'removeProject', id: p.id })); }
        for (let i = 0; i < 60 && state.projects.some((p) => extraProj.some((x) => x.name === p.name)); i++) await sleep(250);
        await waitFor((s) => (s.people.some((p) => used.some(([sid]) => p.id === 'ext:' + sid)) ? null : true), 15000, 150);
        await page.click('#btn-home'); await sleep(1500);
      }
    }

    // ---- #15 互動模型與「互動中」清單（來源①：士兵；見 docs/27-interactions.md）：SubagentStart／Stop 假事件 → 上方清單、點項目飛到事發地點、單筆跟隨與自動跟隨總開關 ----
    {
      const PA = mine[2], DA = dirs[2].dir, PB = mine[3], DB = dirs[3].dir;
      const GUESTDIR = path.join(tmp, 'guest-ia'); fs.mkdirSync(GUESTDIR, { recursive: true }); // 不在任何已登錄專案底下 → 訪客區
      const sidOf = (n) => `uitest-ia${n}-${process.pid}`;
      const used = [];
      const open = async (n, dir) => { used.push([sidOf(n), dir]); await evt(sidOf(n), dir, 'SessionStart'); };
      const sub = (n, dir, aid, type) => evt(sidOf(n), dir, 'SubagentStart', { agent_id: aid, agent_type: type });
      const unsub = (n, dir, aid) => evt(sidOf(n), dir, 'SubagentStop', { agent_id: aid });
      const iaSnap = () => page.evaluate(() => window.__ia.snapshot());
      const iaWait = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(60); } };
      const sceneWait = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const s = await snap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(60); } };
      const inRoom = (id) => (s) => s.scene === id && s.transition === 'idle' && s.camera.room === id;
      const gotoHome = async () => { await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await page.click('#btn-home'); await untilIdle(); await sleep(1500); };
      const secs = (t) => t.split(':').reduce((a, v) => a * 60 + Number(v), 0);
      const dump = (s) => JSON.stringify({ items: s.items.map((i) => [i.text, i.elapsedText, i.follow, i.projectId]), auto: s.autoFollow, followId: s.followId });
      const ovl = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
      const shotDir = process.env.UI_TEST_SHOT_DIR || os.tmpdir();
      const shot = async (name) => { const f = path.join(shotDir, `ao-ia-${name}.png`); await page.screenshot({ path: f }); console.log('  截圖：' + f); };
      const canvasBox = await (await page.$('canvas')).boundingBox();
      const cx = canvasBox.x + canvasBox.width / 2, cy = canvasBox.y + canvasBox.height / 2;
      const clickRow = (id) => page.click(`.ia-row[data-id="${id}"] .ia-text`);
      const clickFollow = (id) => page.click(`.ia-row[data-id="${id}"] .ia-follow input`);
      const clearAll = async () => { // 結束所有進行中的士兵，等清單回到空
        for (const [sid, dir] of used) await hook({ session_id: sid, cwd: dir, event: 'SessionStart' }); // SessionStart 會清空士兵 → 互動正常結束
        return (await iaWait((s) => s.items.length === 0, 10000)).r;
      };
      try {
        await gotoHome();
        await page.evaluate(() => localStorage.clear());
        const z = await iaWait((s) => s.items.length === 0, 15000);
        check('互動清單：沒有互動時沒有任何項目（空狀態），面板收合成一條小列、不蓋住上方工具列', !!z.r && z.s.panel.visible === true && z.s.panel.rect.y0 >= z.s.toolbarRect.y1 && z.s.panel.rect.y1 - z.s.panel.rect.y0 < 60 && (await page.$$('.ia-row')).length === 0, JSON.stringify(z.s.panel));
        check('互動清單：自動跟隨總開關預設是關閉（畫面與 localStorage 都沒有開）', z.s.autoFollow === false && z.s.followId === null && (await page.evaluate(() => document.querySelector('#ia-auto').checked)) === false && (await page.evaluate(() => localStorage.getItem('agent-office.autoFollow'))) !== '1');
        const nodes0 = await page.evaluate(() => document.querySelectorAll('#ia-panel *').length);

        // ---- 派士兵 → 出現一筆；時間遞增；結束 → 消失 ----
        await open(1, DA); await sub(1, DA, 'a-1', 'Explore');
        const one = await iaWait((s) => s.items.length === 1);
        const it = one.r && one.s.items[0];
        check('派士兵（SubagentStart）→ 清單出現一筆，文字是「發起者 ➜ 對象」：外部：uitest-C ➜ Explore', !!it && it.initiator === '外部：uitest-C' && it.label === 'Explore' && it.text.includes('外部：uitest-C ➜ Explore'), one.s && dump(one.s));
        check('這一筆：所在房子是發起者的房子、跟隨預設關閉、項目在畫面上有大小並在工具列下方', !!it && it.projectId === PA.id && it.follow === false && it.rect.y1 - it.rect.y0 >= 16 && it.rect.y0 >= one.s.toolbarRect.y1, JSON.stringify(it));
        const t0s = it && secs(it.elapsedText);
        const tick = await iaWait((s) => s.items[0] && secs(s.items[0].elapsedText) >= t0s + 2, 8000);
        check('進行時間每秒更新：2 秒後顯示的秒數至少多 2（時間格式 m:ss）', !!tick.r && /^\d+:\d\d$/.test(tick.s.items[0].elapsedText), `${it && it.elapsedText} → ${tick.s.items[0] && tick.s.items[0].elapsedText}`);
        await shot('1-one-row');
        await unsub(1, DA, 'a-1');
        const gone = await iaWait((s) => s.items.length === 0);
        check('士兵結束（SubagentStop）→ 該項目從清單消失（DOM 也沒有殘留）', !!gone.r && (await page.$$('.ia-row')).length === 0, gone.s && dump(gone.s));
        check('結束的互動仍保留在「剛結束」紀錄（不顯示在清單，快照 recentCount 可見）', gone.s.recentCount >= 1, String(gone.s.recentCount));

        // ---- 點項目 → 鏡頭飛到事發地點（發起者所在房子的室內場景）----
        await gotoHome();
        await sub(1, DA, 'a-2', 'Plan');
        const two = await iaWait((s) => s.items.length === 1);
        await clickRow(two.s.items[0].id);
        const inA = await sceneWait(inRoom(PA.id));
        check('點清單項目 → 淡出後進入發起者房子的室內場景（scene／camera.room＝該專案）', !!inA.r, JSON.stringify(inA.s.camera) + inA.s.scene);
        check('點項目是單純飛過去：沒有開啟跟隨', (await iaSnap()).items[0].follow === false);
        await gotoHome();
        // 訪客區：發起者沒有房子 → 飛到訪客區（主地圖中央廣場旁）
        await open(9, GUESTDIR); await sub(9, GUESTDIR, 'g-1', 'Explore');
        const gi = await iaWait((s) => s.items.some((x) => x.projectId === null));
        const gItem = gi.r && gi.s.items.find((x) => x.projectId === null);
        check('沒有房子的發起者（訪客區的外部 session）→ 互動所在房子為 null，仍出現在清單', !!gItem && gItem.initiator.startsWith('外部：guest-ia'), gi.s && dump(gi.s));
        await clickRow(gItem.id);
        const gFly = await sceneWait((s) => s.scene === 'overview' && s.transition === 'idle' && s.camera.flying === false && Math.hypot(s.camera.target[0] - 0, s.camera.target[2] - 3.4) < 3, 8000);
        check('點訪客區的互動 → 留在主地圖，鏡頭飛到訪客區（目標點離訪客區 < 3）', !!gFly.r, JSON.stringify(gFly.s.camera));
        await unsub(9, GUESTDIR, 'g-1'); await iaWait((s) => !s.items.some((x) => x.projectId === null));
        await gotoHome();

        // ---- 單筆跟隨 ----
        const fid = (await iaWait((s) => s.items.length === 1)).s.items[0].id; // a-2 還在
        await clickFollow(fid);
        const f1 = await sceneWait(inRoom(PA.id));
        const fs1 = await iaSnap();
        check('開啟單筆跟隨 → 鏡頭進入並停在那間房；清單的跟隨開關與快照都是開', !!f1.r && fs1.items[0].follow === true && fs1.followId === fid && (await page.evaluate((id) => document.querySelector(`.ia-row[data-id="${id}"] .ia-follow input`).checked, fid)) === true && f1.s.follow.active === true, JSON.stringify([fs1.followId, f1.s.follow]));
        await shot('2-following');
        await sleep(600);
        check('跟隨中：持續停在那間房（不會自己離開）', (await snap()).scene === PA.id);
        await page.mouse.move(cx, cy); await page.mouse.down(); await page.mouse.move(cx + 60, cy + 20, { steps: 5 }); await page.mouse.up();
        const f2 = await iaWait((s) => s.items[0] && s.items[0].follow === false && s.followId === null);
        check('使用者拖曳畫面 → 取消跟隨（開關變關、快照 follow.active=false），人還在那間房', !!f2.r && (await snap()).follow.active === false && (await snap()).scene === PA.id, f2.s && dump(f2.s));
        check('取消跟隨後 localStorage 的單筆跟隨也清掉', (await page.evaluate(() => localStorage.getItem('agent-office.followId'))) === null || (await page.evaluate(() => localStorage.getItem('agent-office.followId'))) === '');
        await clickFollow(fid); await iaWait((s) => s.followId === fid);
        await page.mouse.move(cx, cy); await page.mouse.wheel({ deltaY: 120 });
        const f3 = await iaWait((s) => s.items[0] && s.items[0].follow === false);
        check('使用者滾輪縮放 → 取消跟隨', !!f3.r, f3.s && dump(f3.s));
        await clickFollow(fid); await iaWait((s) => s.followId === fid);
        await page.keyboard.press('Escape');
        const f4 = await sceneWait((s) => s.scene === 'overview' && s.transition === 'idle');
        const f4i = await iaWait((s) => s.items[0] && s.items[0].follow === false);
        check('跟隨中按 Esc 離開房間 → 回主地圖，且取消跟隨', !!f4.r && !!f4i.r, JSON.stringify([f4.s.scene, f4i.s && f4i.s.followId]));
        await clickFollow(fid); await sceneWait(inRoom(PA.id));
        await unsub(1, DA, 'a-2');
        const f5 = await iaWait((s) => s.items.length === 0 && s.followId === null);
        check('被跟隨的互動結束 → 清單項目消失、跟隨狀態清掉；鏡頭留在原地（不自動離開）', !!f5.r && (await snap()).follow.active === false && (await snap()).scene === PA.id, f5.s && dump(f5.s));
        await gotoHome();

        // ---- 自動跟隨總開關 ----
        await sub(1, DA, 'a-3', 'Explore');
        await iaWait((s) => s.items.length === 1);
        await sleep(1300);
        check('總開關關閉時，有互動不會自動飛過去（鏡頭仍在主地圖、沒有跟隨）', (await snap()).scene === 'overview' && (await snap()).follow.active === false && (await iaSnap()).items[0].follow === false);
        await page.click('#ia-auto');
        const au = await iaSnap();
        check('開啟總開關：快照 autoFollow=true、localStorage 記下', au.autoFollow === true && (await page.evaluate(() => localStorage.getItem('agent-office.autoFollow'))) === '1', JSON.stringify(au.autoFollow));
        await sleep(500);
        check('開啟總開關不會去跟隨「已經在進行的」舊互動，只有之後新出現的才會', (await snap()).scene === 'overview' && (await iaSnap()).items[0].follow === false);
        { // 開啟總開關後，一個「無關」的狀態變動（別的 session 的 PreToolUse）不能讓舊互動被跟隨、鏡頭也不動
          const cam0 = (await snap()).camera.pos;
          await open(3, DB); await evt(sidOf(3), DB, 'PreToolUse', { tool: 'Read' });
          await waitFor((s) => (person(s, 'ext:' + sidOf(3))?.status === 'working' ? s : null), 8000, 100);
          await sleep(900);
          const after = await snap(), ai = await iaSnap();
          check('總開關開著、有進行中的舊互動時，無關的狀態變動（別的 session 的 PreToolUse）→ 鏡頭不動、舊互動仍沒有跟隨', after.scene === 'overview' && after.follow.active === false && dist(after.camera.pos, cam0) < 0.01 && ai.items.length === 1 && ai.items[0].follow === false && ai.followId === null, dump(ai) + JSON.stringify([after.scene, after.camera.pos, cam0]));
        }
        await open(2, DB); await sub(2, DB, 'b-1', 'general-purpose');
        const auto1 = await sceneWait(inRoom(PB.id), 10000);
        const autoItems = await iaWait((s) => s.items.length === 2 && s.items.find((x) => x.label === 'general-purpose' && x.follow === true));
        check('總開關開啟時，新互動自動飛過去並跟隨（進入那間房；新互動的跟隨開關為開、舊的維持關）', !!auto1.r && !!autoItems.r && autoItems.s.items.filter((x) => x.follow).length === 1, autoItems.s && dump(autoItems.s));
        // 重新整理：總開關保持；單筆跟隨「不」恢復（也不會被傳送進房間），舊版殘留的 followId 被清掉
        await page.evaluate(() => localStorage.setItem('agent-office.followId', 'stale-old-value'));
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__ia && window.__scene?.snapshot().houses.length > 0 && window.__ia.snapshot().items.length > 0, { timeout: 20000 }).catch(() => {});
        const rl = await iaSnap();
        check('重新整理後：總開關仍是開（快照、畫面、localStorage 一致）', rl.autoFollow === true && (await page.evaluate(() => document.querySelector('#ia-auto').checked)) === true && (await page.evaluate(() => localStorage.getItem('agent-office.autoFollow'))) === '1', dump(rl));
        await sleep(1500);
        check('重新整理後：單筆跟隨不恢復（沒有任何跟隨、followId=null、沒有被傳送進房間、舊的 followId 殘值已清掉）', rl.items.length > 0 && rl.items.every((x) => x.follow === false) && (await iaSnap()).followId === null && (await snap()).scene === 'overview' && (await snap()).follow.active === false && (await page.evaluate(() => localStorage.getItem('agent-office.followId'))) === null, dump(rl) + (await snap()).scene);
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); // 程式呼叫等同使用者手動離開：取消跟隨
        await page.click('#ia-auto');
        check('關閉總開關 → autoFollow=false、localStorage 記下 0', (await iaSnap()).autoFollow === false && (await page.evaluate(() => localStorage.getItem('agent-office.autoFollow'))) === '0');
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.waitForFunction(() => window.__ia && window.__scene?.snapshot().houses.length > 0, { timeout: 20000 }).catch(() => {});
        const rl2 = await iaSnap();
        check('重新整理後：總開關仍是關', rl2.autoFollow === false && (await page.evaluate(() => document.querySelector('#ia-auto').checked)) === false);
        check('清理：結束所有進行中的士兵後清單回到空', await clearAll());
        await gotoHome();

        // ---- 同一份 state 內同時出現兩筆新互動（不同發起者）＋總開關開 → 跟「最新」（startedAt 較大）的一筆 ----
        await page.click('#ia-auto');
        const two2 = await page.evaluate(async (ia, ib, pa, pb) => { // 較舊的排在前面（伺服器的順序）；兩筆同時進到同一份 state
          const t = Date.now(), mk = (id, init, pid, label, ago) => ({ id, type: 'soldier', source: 'hook-subagent', confidence: 'certain', initiatorId: init, target: { kind: 'soldier', label }, startedAt: t - ago, endedAt: null, projectId: pid, sourceRef: id });
          window.__test.pushInteractions([mk('fake-old', ia, pa, 'Old', 5000), mk('fake-new', ib, pb, 'New', 1000)]);
          const s = window.__ia.snapshot();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          return { ia: s, sc: window.__scene.snapshot().follow };
        }, 'ext:' + sidOf(1), 'ext:' + sidOf(2), PA.id, PB.id);
        check('兩個發起者各一筆新互動同時出現＋總開關開 → 只跟「最新」（startedAt 較大）的那一筆，另一筆的跟隨開關為關', two2.ia.items.length === 2 && two2.ia.followId === 'fake-new' && two2.ia.items.filter((x) => x.follow).map((x) => x.label).join() === 'New' && two2.sc.active === true && two2.sc.place?.scene === PB.id, JSON.stringify(two2));
        await page.evaluate(() => window.__test.pushInteractions([]));
        await page.click('#ia-auto');
        await gotoHome();

        // ---- 多筆並存：排序、不重疊、單筆跟隨互斥 ----
        const order = [[1, DA, 'c-1', 'Explore'], [1, DA, 'c-2', 'Plan'], [1, DA, 'c-3', 'general-purpose'], [2, DB, 'd-1', 'Explore'], [2, DB, 'd-2', 'code-reviewer']];
        for (const [n, dir, aid, type] of order) { await sub(n, dir, aid, type); await sleep(45); } // 依序派出（開始時間遞增）
        const many = await iaWait((s) => s.items.length === 5);
        const labels = many.s.items.map((x) => x.label).join();
        check('多筆並存：5 筆依「開始時間」由舊到新排列', !!many.r && labels === 'Explore,Plan,general-purpose,Explore,code-reviewer', labels);
        check('多筆並存：每筆都顯示正確的發起者（前 3 筆外部：uitest-C、後 2 筆外部：uitest-D）', many.s.items.map((x) => x.initiator).join() === '外部：uitest-C,外部：uitest-C,外部：uitest-C,外部：uitest-D,外部：uitest-D', many.s.items.map((x) => x.initiator).join());
        let overlap = [], rs = many.s.items.map((x) => x.rect);
        for (let i = 0; i < rs.length; i++) for (let j = i + 1; j < rs.length; j++) if (ovl(rs[i], rs[j])) overlap.push([i, j]);
        const pr = many.s.panel.rect;
        check('多筆並存：項目由上而下依序排列、彼此不重疊、都在面板內、面板在工具列下方', overlap.length === 0 && rs.every((r, i) => r.y1 - r.y0 >= 16 && (i === 0 || r.y0 >= rs[i - 1].y1 - 0.5) && r.x0 >= pr.x0 - 1 && r.x1 <= pr.x1 + 1 && r.y0 >= pr.y0 - 1 && r.y1 <= pr.y1 + 1) && pr.y0 >= many.s.toolbarRect.y1, JSON.stringify({ overlap, rs, pr }));
        check('多筆並存：每筆有各自的跟隨開關、全部預設關', many.s.items.every((x) => x.follow === false) && (await page.$$('.ia-row .ia-follow input')).length === 5);
        await clickFollow(many.s.items[1].id); await iaWait((s) => s.followId === many.s.items[1].id);
        await clickFollow(many.s.items[3].id);
        const ex2 = await iaWait((s) => s.followId === many.s.items[3].id);
        check('單筆跟隨互斥：開第 4 筆時第 2 筆的跟隨自動關閉（鏡頭同時只跟一個）', !!ex2.r && ex2.s.items.filter((x) => x.follow).length === 1 && ex2.s.items[3].follow === true, ex2.s && dump(ex2.s));
        await sceneWait(inRoom(PB.id));
        check('跟隨第 4 筆（發起者在 uitest-D）→ 鏡頭在 uitest-D 的房間', (await snap()).scene === PB.id);
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await page.click('#btn-home'); await untilIdle(); await sleep(1500);
        await shot('3-many-rows');
        // ---- 節點不累積：反覆派出／結束 15 輪，面板 DOM 節點回到原本數量 ----
        check('清理：5 筆全部結束', await clearAll());
        const nodes1 = await page.evaluate(() => document.querySelectorAll('#ia-panel *').length);
        check('清單 DOM 節點數：5 筆全部結束後回到沒有互動時的數量（不殘留）', nodes1 === nodes0, `${nodes0} → ${nodes1}`);
        for (let r = 0; r < 15; r++) {
          await sub(1, DA, `cy-${r}`, 'Explore'); await sub(2, DB, `cz-${r}`, 'Plan');
          if (r % 3 === 0) await iaWait((s) => s.items.length >= 1, 3000);
          await unsub(1, DA, `cy-${r}`); await unsub(2, DB, `cz-${r}`);
        }
        const settled = await iaWait((s) => s.items.length === 0, 10000);
        const nodes2 = await page.evaluate(() => document.querySelectorAll('#ia-panel *').length);
        check('反覆派出／結束 15 輪後：清單空、DOM 節點數不成長', !!settled.r && nodes2 === nodes0 && (await page.$$('.ia-row')).length === 0, `${nodes0} → ${nodes2}`);

        // ---- follow(fn) 的 fn 丟例外：不能每幀 pageerror、不能讓 3D 畫面凍結；自動解除跟隨並只記錄一次錯誤 ----
        {
          const consoleErrs = []; const onConsole = (m) => { if (m.type() === 'error') consoleErrs.push(m.text()); }; page.on('console', onConsole);
          const e0 = errs.length, f0 = (await snap()).frames;
          await page.evaluate(() => window.__scene.follow(() => { throw new Error('boom-follow') }));
          await sleep(900);
          const sf = await snap();
          page.off('console', onConsole);
          check('follow(fn) 的 fn 丟例外：解除跟隨（follow.active=false）、pageerror 不超過 1 次、console.error 只記錄 1 次', sf.follow.active === false && errs.length - e0 <= 1 && consoleErrs.filter((t) => t.includes('boom-follow')).length === 1, JSON.stringify({ active: sf.follow.active, pageerrors: errs.length - e0, consoleErrs }));
          check('follow(fn) 丟例外後 3D 畫面沒有凍結（render 幀數持續增加）', sf.frames - f0 >= 5 && (await sleep(400), (await snap()).frames > sf.frames), `${f0} → ${sf.frames}`);
          errs.length = e0; // 這個刻意製造的錯誤不算頁面錯誤
        }

        // ---- 小視窗版面：面板與工具列、🏠 按鈕、左下清單、右側面板兩兩不相交；「（12）」不換行；0／1／5／12 筆 ----
        {
          const rectsOf = () => page.evaluate(() => {
            const r = (sel) => { const n = document.querySelector(sel); if (!n || !n.getClientRects().length) return null; const b = n.getBoundingClientRect(); return b.width * b.height > 0 ? { x0: b.left, x1: b.right, y0: b.top, y1: b.bottom } : null; };
            const list = document.querySelector('#ia-list');
            return { panel: r('#ia-panel'), toolbar: r('#overlay-top'), home: r('#btn-home'), left: r('#overlay-left'), right: r('#panel'), title: r('.ia-title'), list: r('#ia-list'), listScrolls: list.scrollHeight > list.clientHeight + 1, rows: [...document.querySelectorAll('.ia-row')].map((x) => { const b = x.getBoundingClientRect(); return b.height; }) };
          });
          const SOLD = Array.from({ length: 12 }, (_, i) => `lay-${i}`);
          const setN = async (n) => { // 讓 session 1 的進行中士兵剛好 n 筆
            await hook({ session_id: sidOf(1), cwd: DA, event: 'SessionStart' });
            for (let i = 0; i < n; i++) await sub(1, DA, SOLD[i], 'Explore');
            return (await iaWait((x) => x.items.length === n, 10000)).r;
          };
          try {
            for (const [W, H] of [[800, 600], [1100, 700], [1500, 850]]) {
              await page.setViewport({ width: W, height: H });
              for (const n of [0, 1, 5, 12]) {
                const okN = await setN(n); await sleep(500);
                const R = await rectsOf();
                const others = { 工具列: R.toolbar, '🏠 全景按鈕': R.home, 左下清單: R.left, 右側面板: R.right };
                const hit = Object.entries(others).filter(([, o]) => o && R.panel && ovl(R.panel, o)).map(([k]) => k);
                check(`版面 ${W}×${H}、${n} 筆：面板與工具列、🏠 按鈕、左下清單、右側面板兩兩不相交`, okN && !!R.panel && hit.length === 0, JSON.stringify({ hit, panel: R.panel, others }));
                check(`版面 ${W}×${H}、${n} 筆：面板在場景區內（不被右側面板切掉）、項目高度 ≥16`, !!R.panel && R.panel.x0 >= 0 && R.panel.x1 <= (R.right ? R.right.x0 : W) + 0.5 && R.panel.y0 >= 0 && R.panel.y1 <= H && R.rows.every((h) => h >= 16), JSON.stringify({ panel: R.panel, rows: R.rows }));
                if (n === 12) check(`版面 ${W}×${H}、12 筆：標題「（12）」不換行（標題只有一行高）`, R.title.y1 - R.title.y0 < 30 && (await page.evaluate(() => document.querySelector('#ia-count').textContent)) === '（12）', JSON.stringify(R.title));
                if (n === 12 && W === 800) { await page.screenshot({ path: path.join(shotDir, 'ao-ia-4-800x600-12rows.png') }); console.log('  截圖：ao-ia-4-800x600-12rows.png（清單內捲動：' + R.listScrolls + '）'); }
                if (n === 5 && W === 1500) await page.screenshot({ path: path.join(shotDir, 'ao-ia-5-1500x850-5rows.png') });
              }
            }
          } finally { await page.setViewport({ width: 1500, height: 850 }); await hook({ session_id: sidOf(1), cwd: DA, event: 'SessionStart' }); await sleep(300); }
        }
      } finally {
        for (const [sid, dir] of used) await hook({ session_id: sid, cwd: dir, event: 'SessionEnd' });
        await iaWait((s) => s.items.length === 0, 8000).catch(() => {});
        await page.evaluate(() => localStorage.clear()).catch(() => {});
        await gotoHome().catch(() => {});
      }
    }

    // ---- #16 SendMessage 互動＋同房往返動畫（見 docs/28-sendmessage.md）：POST /hook 假的 PreToolUse(SendMessage) → 清單、發起者走過去／泡泡／回原位／回報、各種中止與同時多筆 ----
    {
      const PC = mine[2], PD = mine[3];
      const NAMES = ['alice', 'bob', 'carol', 'dave', 'erin', 'frank', 'gina'];
      const adir = Object.fromEntries(NAMES.map((n) => { const d = path.join(dirs[2].dir, n); fs.mkdirSync(d, { recursive: true }); return [n, d]; }));
      const zdir = path.join(dirs[3].dir, 'zed'); fs.mkdirSync(zdir, { recursive: true });
      adir.hank = path.join(dirs[2].dir, 'hank'); fs.mkdirSync(adir.hank, { recursive: true }); // 中途加入（觸發場景重建）用，不在 NAMES 裡
      const SIDS = Object.fromEntries([...NAMES, 'hank', 'zed'].map((n) => [n, `uitest-sm-${n}-${process.pid}`]));
      const idOf = (n) => 'ext:' + SIDS[n];
      const cwdOf = (n) => (n === 'zed' ? zdir : adir[n]);
      const E = (n, event, extra) => evt(SIDS[n], cwdOf(n), event, extra);
      const say = async (from, to) => { await E(from, 'PreToolUse', { tool: 'SendMessage', recipient: to }); await E(from, 'PostToolUse', { tool: 'SendMessage' }); };
      const pe = (s, n) => s.people.find((p) => p.id === idOf(n));
      const vis = (s, n) => s.visits.filter((v) => v.initiatorId === idOf(n));
      const iaSnap = () => page.evaluate(() => window.__ia.snapshot());
      const sample = () => page.evaluate(() => ({ t: performance.now(), s: window.__scene.snapshot() }));
      const traceUntil = async (pred, ms = 30000, onRow = null) => { const rows = []; const t0 = Date.now(); for (;;) { const r = await sample(); rows.push(r); if (onRow) await onRow(r); if (pred(r.s)) return { rows, last: r.s, ok: true }; if (Date.now() - t0 > ms) return { rows, last: r.s, ok: false }; await sleep(40); } };
      const shotDir = process.env.UI_TEST_SHOT_DIR || os.tmpdir();
      const shot = async (name) => { const f = path.join(shotDir, `ao-sm-${name}.png`); await page.screenshot({ path: f }); console.log('  截圖：' + f); };
      const RAW = [...[-3, 0].flatMap((dz) => [-4.0, -1.3, 1.4].map((dx) => ({ x0: dx - 1.05, x1: dx + 1.05, z0: dz - 0.5, z1: dz + 0.5 }))), { x0: 4.4, x1: 5.6, z0: -2.7, z1: 0.1 }, { x0: 2.85, x1: 3.85, z0: -2.3, z1: 0.2 }]; // 桌子、沙發、午睡沙發（原始尺寸，不含餘量）
      const inFurn = (x, z) => RAW.some((o) => x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1);
      const gap = (a, b) => Math.hypot(a.lx - b.lx, a.lz - b.lz);
      // 逐幀軌跡檢查：位移上限（不瞬移；上限＝速度×經過時間＋1.1：畫面卡頓後的第一幀最多走 0.25 秒＝1.0，真正的瞬移是好幾個單位）、不在家具裡、在房內（不穿牆）
      const trackProblems = (rows, id) => {
        const bad = []; let prev = null;
        for (const { t, s } of rows) {
          const p = s.people.find((q) => q.id === id); if (!p || p.lx === null) { prev = null; continue; }
          if (prev) { const d = Math.hypot(p.lx - prev.lx, p.lz - prev.lz), allow = 4.0 * ((t - prev.t) / 1000) + 1.1; if (d > allow) bad.push(`瞬移 ${d.toFixed(2)} > ${allow.toFixed(2)} @(${p.lx.toFixed(1)},${p.lz.toFixed(1)})`); }
          if (inFurn(p.lx, p.lz)) bad.push(`在家具裡 (${p.lx.toFixed(2)},${p.lz.toFixed(2)})`);
          if (Math.abs(p.lx) > 5.75 || p.lz < -4.1 || p.lz > 4.7 || p.insideHouse !== true) bad.push(`穿牆／出房 (${p.lx.toFixed(2)},${p.lz.toFixed(2)} inside=${p.insideHouse})`);
          prev = { lx: p.lx, lz: p.lz, t };
        }
        return bad;
      };
      const waitS = async (fn, ms = 30000) => { const t0 = Date.now(); for (;;) { const s = await snap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(60); } };
      const noVisits = (s) => s.visits.length === 0 && s.people.every((p) => p.bubble === null);
      const calm = (s) => noVisits(s) && s.people.filter((p) => p.projectId === PC.id).every((p) => !p.walking);
      const endAll = async () => { for (const n of NAMES) await E(n, 'UserPromptSubmit'); return waitS((s) => (noVisits(s) ? true : null), 40000); };
      const used = [];
      const open = async (n, dir) => { used.push(n); await evt(SIDS[n], dir, 'SessionStart'); await sleep(25); };
      try {
        await page.click('#btn-home'); await untilIdle(); await sleep(800);
        await page.evaluate(() => localStorage.clear());
        // 場景：alice 桌邊工作（讀檔）、bob 休息區坐沙發、carol 桌邊工作、dave 等你決定（桌前舉手）、erin／frank 休息區站著、gina 候位；zed 在另一間房子
        for (const n of NAMES) await open(n, adir[n]);
        await open('zed', zdir);
        await E('alice', 'PreToolUse', { tool: 'Read' }); await E('carol', 'PreToolUse', { tool: 'Edit' }); await E('dave', 'Notification', { notification_type: 'permission_prompt' });
        await page.evaluate((id) => window.__scene.enterRoom(id), PC.id); await untilIdle(); await sleep(300);
        const set = await waitS((s) => (NAMES.every((n) => pe(s, n)) && calm(s) && pe(s, 'alice').zone === 'desk' && pe(s, 'bob').zone === 'rest' && pe(s, 'gina').zone === 'waitlist' && pe(s, 'dave').action === 'handsup' ? true : null), 30000);
        const s0 = set.s;
        check('SendMessage 場景就緒：alice 桌邊工作、bob 休息區、dave 桌前舉手、gina 候位，且沒有任何出差動畫', !!set.r && s0.scene === PC.id, JSON.stringify(NAMES.map((n) => { const p = pe(s0, n); return [n, p && p.zone, p && p.action]; })));
        const homeOf = (s, n) => { const p = pe(s, n); return { lx: p.lx, lz: p.lz }; };
        const home0 = { alice: homeOf(s0, 'alice'), bob: homeOf(s0, 'bob') };

        // ---- 1. 基本流程：alice（桌邊工作）→ bob（休息區坐沙發）----
        await say('alice', 'bob');
        const iaw = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length === 1) return s; if (Date.now() - t0 > 8000) return s; await sleep(60); } })();
        const it1 = iaw.items[0];
        check('清單：一筆「外部：alice ➜ 外部：bob」（發起者 ➜ 收件人名稱）、type=message、確定、同房，附進行時間', iaw.items.length === 1 && it1.text === '外部：alice ➜ 外部：bob' && it1.type === 'message' && it1.confidence === 'certain' && it1.projectId === PC.id && /^\d+:\d\d$/.test(it1.elapsedText), JSON.stringify(iaw.items.map((i) => [i.text, i.type, i.confidence, i.elapsedText])));
        let shotHalf = false;
        const out = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'talk', 30000, async (r) => { const p = pe(r.s, 'alice'); if (!shotHalf && p.walking && p.bubble === 'chat' && p.lx > 0.5) { shotHalf = true; await shot('0-walking'); } }); // 走到一半時截圖
        const midRow = out.rows.find((r) => { const p = pe(r.s, 'alice'); return vis(r.s, 'alice')[0]?.phase === 'out' && p.walking && p.bubble === 'chat'; });
        check('發起者離開座位開始走：phase=out、正在走路、頭上出現 💬 對話泡泡（bubble=chat，畫面上看得到）', !!midRow && pe(midRow.s, 'alice').bubbleVisible === true && pe(midRow.s, 'alice').visit.away === true, JSON.stringify(midRow && pe(midRow.s, 'alice')));
        check('走過去的整段軌跡（逐幀）：不瞬移、不穿桌子／沙發、不穿牆（人一直在房內）', out.ok && trackProblems(out.rows, idOf('alice')).length === 0, trackProblems(out.rows, idOf('alice')).slice(0, 4).join(' | '));
        const talkS = (await waitS((s) => (pe(s, 'alice')?.visit?.facingTarget === true && vis(s, 'alice')[0]?.phase === 'talk' ? s : null), 2000)).s || out.last, a1 = pe(talkS, 'alice'), b1 = pe(talkS, 'bob'); // 到了還要轉向對方：輪詢等朝向到位（#23 畫面變快後，first-talk 取樣會早於轉身完成）
        check('到了：站在 bob 身旁 0.6～1.6 之內（不重疊），面向對方', out.ok && gap(a1, b1) >= 0.6 && gap(a1, b1) <= 1.6 && a1.visit.facingTarget === true, `距離 ${out.ok && gap(a1, b1).toFixed(2)} ${JSON.stringify(a1.visit)}`);
        const bf = await waitS((s) => (pe(s, 'bob').facingFace === true && pe(s, 'alice').bubble === 'chat' ? pe(s, 'bob') : null), 4000);
        check('對話期間兩人面對面：收件人 bob 也轉過來面向 alice，泡泡仍在', !!bf.r && pe(bf.s, 'alice').visit.facingTarget === true && pe(bf.s, 'alice').bubbleVisible === true, JSON.stringify(bf.r));
        await shot('1-talk');
        const back = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'wait', 30000);
        const home1 = pe((await waitS((s) => (pe(s, 'alice')?.facingDesk === true ? s : null), 5000)).s, 'alice'); // 走到原位後還要轉身（約 0.4 秒）：輪詢等朝向到位再斷言（#23 畫面變快後，在 phase=wait 的那一幀取樣會早於轉身完成）
        check('對話結束 → 走回原位（逐幀軌跡不瞬移、不穿家具牆）', back.ok && trackProblems(back.rows, idOf('alice')).length === 0, trackProblems(back.rows, idOf('alice')).slice(0, 4).join(' | '));
        check('回到原位並恢復原本的狀態表現：桌邊、工作中動畫（anim 不為空）、面向桌子、泡泡消失；互動仍在清單', back.ok && Math.hypot(home1.lx - home0.alice.lx, home1.lz - home0.alice.lz) < 0.2 && home1.zone === 'desk' && home1.action === 'working' && home1.anim !== null && home1.facingDesk === true && home1.bubble === null && (await iaSnap()).items.length === 1, JSON.stringify(home1));
        // 結束互動 → 再走一趟回報
        await E('alice', 'UserPromptSubmit');
        const rep = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'report', 30000);
        const ar = pe(rep.last, 'alice');
        check('互動結束 → 再走一趟「回報」：走到 bob 面前（phase=report）、泡泡換成 ✅（bubble=done）、面向對方', rep.ok && ar.bubble === 'done' && ar.bubbleVisible === true && gap(ar, pe(rep.last, 'bob')) <= 1.6 && ar.visit.facingTarget === true, JSON.stringify(ar));
        check('回報那一趟逐幀軌跡也不瞬移、不穿家具牆', trackProblems(rep.rows, idOf('alice')).length === 0, trackProblems(rep.rows, idOf('alice')).slice(0, 4).join(' | '));
        await shot('2-report');
        const fin = await waitS((s) => (noVisits(s) ? s : null), 30000);
        const af = fin.r && pe(fin.s, 'alice');
        check('回報後走回原位、泡泡與動畫狀態清空（visits 為空）、回到桌邊工作', !!fin.r && Math.hypot(af.lx - home0.alice.lx, af.lz - home0.alice.lz) < 0.2 && af.zone === 'desk' && af.walking === false, JSON.stringify(af));
        check('互動結束後清單項目消失', (await iaSnap()).items.length === 0);
        check('收件人 bob 回到原位、不再被指定面向', (() => { const b = pe(fin.s, 'bob'); return Math.hypot(b.lx - home0.bob.lx, b.lz - home0.bob.lz) < 0.2 && b.facingFace === null; })());

        // ---- 2. 收件人在不同位置：桌邊、桌前舉手、休息區站著、候位 ----
        for (const [rcp, desc] of [['carol', '桌邊工作'], ['dave', '桌前舉手（等你決定）'], ['erin', '休息區站著'], ['frank', '休息區站著（靠後牆）'], ['gina', '候位']]) {
          await endAll();
          await say('alice', rcp);
          const tr = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'talk', 30000);
          const tl = (await waitS((s) => (pe(s, 'alice')?.visit?.facingTarget === true && vis(s, 'alice')[0]?.phase === 'talk' ? s : null), 2000)).s; // 到了還要轉向對方（約 0.4 秒；談話停留 2.5 秒）：輪詢等朝向到位再斷言
          const a = pe(tl, 'alice'), r = pe(tl, rcp);
          const others = tl.people.filter((p) => p.projectId === PC.id && p.id !== idOf('alice') && p.id !== idOf(rcp) && p.lx !== null);
          const near = others.map((p) => gap(a, p)).sort((x, y) => x - y)[0];
          const probs = trackProblems(tr.rows, idOf('alice'));
          check(`收件人在「${desc}」：走到面前 0.6～1.7、面向對方、不重疊（離其他人 ≥0.5）、軌跡不瞬移不穿家具牆`, tr.ok && gap(a, r) >= 0.6 && gap(a, r) <= 1.7 && a.visit?.facingTarget === true && near >= 0.5 && probs.length === 0, `距離=${tr.ok && gap(a, r).toFixed(2)} 最近別人=${near && near.toFixed(2)} ${probs.slice(0, 3).join('|')}`);
          if (rcp === 'gina') await shot('3-talk-waitlist');
        }
        await endAll();

        // ---- 3. 多筆同時：alice→carol、bob→carol（同一收件人兩位來訪）、erin→dave、alice→dave（同一發起者第二筆，排隊）----
        await say('alice', 'carol'); await say('bob', 'carol'); await say('erin', 'dave'); await say('alice', 'dave');
        const mi = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length === 4) return s; if (Date.now() - t0 > 8000) return s; await sleep(60); } })();
        check('同時多筆：清單 4 筆（每筆「發起者 ➜ 收件人」）', mi.items.length === 4 && ['外部：alice ➜ 外部：carol', '外部：bob ➜ 外部：carol', '外部：erin ➜ 外部：dave', '外部：alice ➜ 外部：dave'].every((t) => mi.items.some((i) => i.text === t)), JSON.stringify(mi.items.map((i) => i.text)));
        const multi = await traceUntil((s) => vis(s, 'alice').some((v) => v.phase === 'talk') && vis(s, 'bob').some((v) => v.phase === 'talk') && vis(s, 'erin').some((v) => v.phase === 'talk'), 40000);
        const ms = multi.last, ma = pe(ms, 'alice'), mb = pe(ms, 'bob'), mc = pe(ms, 'carol');
        const aliceAway = vis(ms, 'alice').filter((v) => ['out', 'talk', 'out2', 'report', 'back', 'back2'].includes(v.phase)).length;
        check('同時多筆：alice 與 bob 同時站在 carol 身旁，兩人彼此離開 ≥0.8、各自離 carol 0.6～1.7', multi.ok && gap(ma, mb) >= 0.8 && gap(ma, mc) >= 0.6 && gap(ma, mc) <= 1.7 && gap(mb, mc) >= 0.6 && gap(mb, mc) <= 1.7, `a-b=${multi.ok && gap(ma, mb).toFixed(2)} a-c=${multi.ok && gap(ma, mc).toFixed(2)} b-c=${multi.ok && gap(mb, mc).toFixed(2)}`);
        check('同時多筆：同一發起者（alice）同時只出差一筆，另一筆排隊（queued）', aliceAway === 1 && vis(ms, 'alice').some((v) => v.phase === 'queued'), JSON.stringify(vis(ms, 'alice').map((v) => v.phase)));
        const probsM = ['alice', 'bob', 'erin'].flatMap((n) => trackProblems(multi.rows, idOf(n)).map((x) => n + ':' + x));
        check('同時多筆：逐幀軌跡不瞬移、不穿家具牆', probsM.length === 0, probsM.slice(0, 4).join(' | '));
        await shot('4-multi');
        const done = await endAll();
        check('同時多筆：結束後全部演完（不卡死）：visits 清空、泡泡全消失', !!done.r, JSON.stringify(done.s.visits));
        const calmS = await waitS((s) => (calm(s) ? s : null), 15000);
        check('同時多筆：每個人都回到原位（沒有人停在半路、沒有人在走）', !!calmS.r && ['alice', 'bob', 'erin', 'carol', 'dave'].every((n) => !pe(calmS.s, n).walking) && Math.hypot(pe(calmS.s, 'alice').lx - home0.alice.lx, pe(calmS.s, 'alice').lz - home0.alice.lz) < 0.2, JSON.stringify(calmS.s.visits));

        // ---- 4. 中止：途中收件人被刪、發起者被刪、發起者狀態改變（睡眠＝刪除；停止／閒置）----
        // 4a 收件人被刪（走到一半）
        await say('alice', 'gina');
        await waitS((s) => (vis(s, 'alice')[0]?.phase === 'out' && pe(s, 'alice').walking ? true : null), 10000);
        await E('gina', 'SessionEnd');
        const ab = await traceUntil((s) => noVisits(s) && !pe(s, 'alice').walking, 40000);
        const aa = pe(ab.last, 'alice');
        check('途中收件人被刪：中止（沒有回報那一趟）、發起者走回原位、泡泡消失、回到桌邊工作', ab.ok && Math.hypot(aa.lx - home0.alice.lx, aa.lz - home0.alice.lz) < 0.2 && aa.zone === 'desk' && aa.bubble === null && !ab.rows.some((r) => ['out2', 'report'].includes(vis(r.s, 'alice')[0]?.phase)) && trackProblems(ab.rows, idOf('alice')).length === 0, JSON.stringify([aa, ab.ok]));
        await endAll();
        // 4b 發起者被刪（走到一半）
        await say('bob', 'carol');
        await waitS((s) => (vis(s, 'bob')[0]?.phase === 'out' && pe(s, 'bob').walking ? true : null), 10000);
        const e0 = errs.length;
        await E('bob', 'SessionEnd');
        const bd = await waitS((s) => (!pe(s, 'bob') && noVisits(s) ? s : null), 15000);
        await sleep(600);
        const sAfter = await snap();
        check('途中發起者被刪：人物消失、出差紀錄與泡泡清空、收件人不再被指定面向、沒有 JS 錯誤', !!bd.r && noVisits(sAfter) && pe(sAfter, 'carol').facingFace === null && errs.length === e0, JSON.stringify([bd.r && 1, errs.slice(e0)]));
        await open('bob', adir.bob); // 讓 bob 回來（後面還要用）
        await waitS((s) => (pe(s, 'bob') ? true : null), 10000);
        await endAll();
        // 4c 發起者狀態改變：走到一半 Stop（閒置）→ 互動結束、不再回報，最後回到「新的」原位（休息區）
        const homeBefore = pe(await snap(), 'alice');
        await say('alice', 'carol');
        await waitS((s) => (vis(s, 'alice')[0]?.phase === 'out' && pe(s, 'alice').walking ? true : null), 10000);
        await E('alice', 'Stop');
        const st = await traceUntil((s) => noVisits(s) && !pe(s, 'alice').walking, 60000);
        const sa = pe(st.last, 'alice');
        const stProbs = trackProblems(st.rows, idOf('alice')).filter((x) => !x.startsWith('在家具裡')); // 最後走進沙發座位本來就在「沙發」範圍內，不算穿家具
        check('途中發起者狀態改變（Stop→閒置）：演完後回到新的位置（休息區），不是舊的桌邊；沒有卡死', st.ok && sa.zone === 'rest' && sa.status === 'idle' && stProbs.length === 0 && homeBefore.goal === 'desk', JSON.stringify([sa.zone, sa.status, st.ok, stProbs.slice(0, 3)]));
        await E('alice', 'PreToolUse', { tool: 'Read' }); await waitS((s) => (pe(s, 'alice').zone === 'desk' && calm(s) ? true : null), 20000);

        // 4d 走到一半場景重建（有新 agent 加入）：動畫不中斷——不瞬移、泡泡還在、照樣走到對方面前
        await endAll(); await waitS((s) => (calm(s) ? true : null), 20000);
        await say('alice', 'carol');
        await waitS((s) => (vis(s, 'alice')[0]?.phase === 'out' && pe(s, 'alice').walking ? true : null), 10000);
        await open('hank', adir.hank);
        const rb = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'talk', 30000);
        const rbl = (await waitS((s) => (pe(s, 'alice')?.visit?.facingTarget === true && vis(s, 'alice')[0]?.phase === 'talk' ? s : null), 2000)).s || rb.last; // 到了還要轉向對方：輪詢等朝向到位
        const rba = pe(rbl, 'alice'), rbc = pe(rbl, 'carol');
        check('走到一半有新 agent 加入（場景重建、人物物件換新）：動畫不中斷，不瞬移、不穿家具牆，仍走到 carol 身旁（對方也在動）、泡泡一路都在', rb.ok && !!pe(rb.last, 'hank') && trackProblems(rb.rows, idOf('alice')).length === 0 && rba.bubble === 'chat' && rb.rows.filter((r) => vis(r.s, 'alice')[0]?.phase === 'out').every((r) => pe(r.s, 'alice').bubble === 'chat') && gap(rba, rbc) >= 0.6 && gap(rba, rbc) <= 3.5 && rba.visit.facingTarget === true, JSON.stringify([rb.ok, trackProblems(rb.rows, idOf('alice')).slice(0, 3), rba.bubble, gap(rba, rbc)])); // 重建後每個人會依既有規則重新走一趟到自己的座位（已存在的行為，carol 也在走），所以對方可能還在移動：距離容許到追趕門檻 2.6
        await endAll(); await waitS((s) => (calm(s) ? true : null), 30000);
        await E('hank', 'SessionEnd'); await waitS((s) => (!pe(s, 'hank') ? true : null), 10000);

        // ---- 5. 找不到收件人：不建立互動、不走動 ----
        await waitS((s) => (calm(s) ? true : null), 20000);
        await say('alice', 'nobody-here');
        await sleep(1200);
        const nf = await snap(), nfi = await iaSnap();
        check('收件人找不到：清單沒有新項目、沒有出差動畫、發起者沒有離開座位、沒有泡泡', nfi.items.length === 0 && noVisits(nf) && pe(nf, 'alice').zone === 'desk' && pe(nf, 'alice').walking === false, JSON.stringify([nfi.items.length, nf.visits.length, pe(nf, 'alice').zone]));

        // ---- 6. 跨房：#17 起會演動畫（完整驗證在「#17」區段）；這裡只確認它建立了跨房 visit，並能正常收尾 ----
        await say('alice', 'zed');
        const ci = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length === 1) return s; if (Date.now() - t0 > 8000) return s; await sleep(60); } })();
        const cs = await waitS((s) => (s.visits.some((v) => v.initiatorId === idOf('alice') && v.cross) ? s : null), 8000);
        check('跨房（收件人在別的專案）：清單有一筆「外部：alice ➜ 外部：zed」、標示「→ 他房」，並建立跨房 visit（動畫細節見 #17 區段）', ci.items.length === 1 && ci.items[0].text === '外部：alice ➜ 外部：zed' && /^→ 他房：/.test(ci.items[0].crossText || '') && !!cs.r, JSON.stringify([ci.items.map((i) => [i.text, i.crossText]), cs.s.visits.map((v) => [v.phase, v.cross])]));
        await endAll();

        // ---- 7. 跟隨：被跟隨的互動，室內鏡頭跟著發起者走位平移 ----
        await endAll(); await waitS((s) => (calm(s) ? true : null), 15000);
        await say('alice', 'bob');
        const row = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length === 1) return s.items[0]; if (Date.now() - t0 > 8000) return null; await sleep(60); } })();
        await page.click(`.ia-row[data-id="${row.id}"] .ia-follow input`);
        const fo = await traceUntil((s) => vis(s, 'alice')[0]?.phase === 'talk', 30000);
        const xs = fo.rows.map((r) => r.s.follow.roomOffset.x), locs = fo.rows.map((r) => r.s.follow.place?.local?.x).filter((v) => v != null);
        const fsn = fo.last;
        check('跟隨：follow.place 帶室內位置（local）且隨發起者走位變化；室內鏡頭平移量隨之改變（alice 從左邊走到右邊的 bob）', fsn.follow.active === true && locs.length > 5 && Math.max(...locs) - Math.min(...locs) > 3 && Math.max(...xs) - Math.min(...xs) > 1.0, `local.x 範圍=${locs.length && (Math.max(...locs) - Math.min(...locs)).toFixed(2)} offset.x 範圍=${(Math.max(...xs) - Math.min(...xs)).toFixed(2)}`);
        check('跟隨：鏡頭平移後視角不變（鏡頭與注視點同量平移）、仍在室內', fsn.scene === PC.id && Math.abs((fsn.camera.pos[0] - fsn.camera.target[0]) - (0 - 0)) < 0.01 && Math.abs((fsn.camera.pos[1] - fsn.camera.target[1]) - (14.5 - 0.8)) < 0.05, JSON.stringify(fsn.camera));
        await page.click(`.ia-row[data-id="${row.id}"] .ia-follow input`); // 關掉跟隨
        await endAll();
        const afterOff = await snap();
        check('互動結束後跟隨已解除（鏡頭停在原地，不會自己離開房間）', afterOff.follow.active === false && afterOff.scene === PC.id);
        await page.evaluate((id) => window.__scene.enterRoom(id), PC.id); await untilIdle(); // 重新進房間：鏡頭回到預設位置
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await page.evaluate((id) => window.__scene.enterRoom(id), PC.id); await untilIdle();
        check('重新進入房間時室內鏡頭回到預設位置（平移量歸零）', (await snap()).follow.roomOffset.x === 0);

        // ---- 8. 資源：互動反覆 30 次（假互動快速開關），DOM 與 GPU 資源不成長 ----
        await endAll(); await waitS((s) => (calm(s) ? true : null), 15000);
        {
          const fake = (n, over = {}) => ({ id: `fake-sm-${n}`, type: 'message', source: 'hook-sendmessage', confidence: 'certain', initiatorId: idOf('alice'), target: { kind: 'agent', label: '外部：bob', agentId: idOf('bob') }, startedAt: Date.now(), endedAt: null, projectId: PC.id, sourceRef: '', crossHouse: false, targetProjectId: PC.id, ...over });
          const cycle = async (n) => {
            await page.evaluate((f) => window.__test.pushInteractions([f]), fake(n));
            const ok = await waitS((s) => (pe(s, 'alice').bubble === 'chat' ? true : null), 8000);
            await page.evaluate(() => window.__test.pushInteractions([])); // 紀錄消失＝中止
            const ok2 = await waitS((s) => (pe(s, 'alice').bubble === null && s.visits.length === 0 ? true : null), 30000);
            if (!ok.r || !ok2.r) console.log(`  [資訊] 互動反覆第 ${n} 次未正常收尾：泡泡出現=${!!ok.r} 收尾=${!!ok2.r} ` + JSON.stringify({ alice: ok.r ? ok2.s.people.find((p) => p.id === idOf('alice')) : ok.s.people.find((p) => p.id === idOf('alice')), visits: (ok.r ? ok2.s : ok.s).visits })); // 只印診斷資訊，不影響判定
            return !!ok.r && !!ok2.r;
          };
          await cycle(0); await waitS((s) => (calm(s) ? true : null), 20000);
          const g0 = (await snap()).gpu, d0 = await page.evaluate(() => document.querySelectorAll('*').length);
          let allOk = true; for (let i = 1; i <= 30; i++) { allOk = (await cycle(i)) && allOk; }
          await waitS((s) => (calm(s) ? true : null), 30000);
          const g1 = (await snap()).gpu, d1 = await page.evaluate(() => document.querySelectorAll('*').length);
          check('資源：互動反覆 30 次（每次泡泡出現→消失）都正常收尾', allOk);
          check('資源：30 次後 GPU 幾何體／貼圖數與 DOM 節點數都沒有成長', g1.geometries <= g0.geometries && g1.textures <= g0.textures && d1 <= d0, JSON.stringify({ g0, g1, d0, d1 }));
          await page.evaluate(() => window.__test.pushInteractions([]));
        }
        // 清單項目文字：發起者改名後跟著變（對象名稱用目前名稱）— 以假互動驗證 label 與目前 agent 名稱不同時以 agent 名稱為準
        await page.evaluate((f) => window.__test.pushInteractions([f]), { id: 'fake-sm-label', type: 'message', source: 'hook-sendmessage', confidence: 'inferred', initiatorId: idOf('alice'), target: { kind: 'agent', label: '舊名字', agentId: idOf('carol') }, startedAt: Date.now(), endedAt: null, projectId: PD.id, sourceRef: '', crossHouse: true, targetProjectId: PC.id });
        const lab = await iaSnap();
        check('清單：對象名稱取 agent 目前的名稱（label 過期也以目前名稱為準），推測的互動標示 inferred', lab.items.length === 1 && lab.items[0].text === '外部：alice ➜ 外部：carol' && lab.items[0].confidence === 'inferred', JSON.stringify(lab.items.map((i) => [i.text, i.confidence])));
        await page.evaluate(() => window.__test.pushInteractions([]));
        check('這一區沒有 JS 錯誤', errs.length === 0, errs.join(';'));
      } finally {
        for (const n of [...NAMES, 'hank', 'zed']) await evt(SIDS[n], cwdOf(n), 'SessionEnd').catch(() => {});
        await waitS((s) => (s.people.some((p) => NAMES.concat('hank', 'zed').some((n) => p.id === idOf(n))) ? null : true), 15000).catch(() => {});
        await page.evaluate(() => localStorage.clear()).catch(() => {});
        await page.evaluate(() => window.__scene.exitRoom()).catch(() => {}); await untilIdle().catch(() => {});
        await page.click('#btn-home').catch(() => {}); await sleep(1200);
      }
    }

    // ---- #17 跨房往返動畫、連線、外牆「互動進行中」、桌上「外出中」（見 docs/29-cross-house.md）----
    // 發起者 amy（房子 A＝PC）→ 收件人 cal（房子 B＝PD）：走出自己房子 → 主地圖沿小徑 → 對方房子室內面對面 → 走回 → 回報；三種視角（A 室內、全景、B 室內）、各種中止與邊界、連線樣式、外牆標示、資源不成長
    {
      const PC = mine[2], PD = mine[3];
      const mkd = (root, n) => { const d = path.join(root, n); fs.mkdirSync(d, { recursive: true }); return d; };
      const CW = { amy: mkd(dirs[2].dir, 'amy'), ben: mkd(dirs[2].dir, 'ben'), cal: mkd(dirs[3].dir, 'cal'), dot: mkd(dirs[3].dir, 'dot'), gus: mkd(dirs[3].dir, 'gus'), eve: mkd(dirs[0].dir, 'eve'), visx: mkd(tmp, 'visx') }; // visx 不在任何登錄專案底下 → 訪客區
      const SIDX = (n) => `uitest-x17-${n}-${process.pid}`, idOf = (n) => 'ext:' + SIDX(n);
      const E = (n, event, extra) => evt(SIDX(n), CW[n], event, extra);
      const say = async (from, to) => { await E(from, 'PreToolUse', { tool: 'SendMessage', recipient: to }); await E(from, 'PostToolUse', { tool: 'SendMessage' }); };
      const pe = (s, n) => s.people.find((p) => p.id === idOf(n));
      const vis = (s, n) => s.visits.filter((v) => v.initiatorId === idOf(n));
      const BUSY = ['out', 'talk', 'out2', 'report', 'back', 'back2'];
      const iaSnap = () => page.evaluate(() => window.__ia.snapshot());
      const sampleX = (id) => page.evaluate((id) => { const sc = window.__scene, s = sc.snapshot(); return { t: performance.now(), s, where: ['overview', ...s.houses.map((h) => h.projectId)].filter((k) => sc.inspectScene(k).people.includes(id)) }; }, id);
      const trace = async (n, pred, ms = 90000, onRow = null) => { const rows = [], t0 = Date.now(), id = idOf(n); for (;;) { const r = await sampleX(id); rows.push(r); if (onRow) await onRow(r, rows); if (pred(r.s)) return { rows, last: r.s, ok: true }; if (Date.now() - t0 > ms) return { rows, last: r.s, ok: false }; await sleep(40); } };
      const waitS = async (fn, ms = 60000) => { const t0 = Date.now(); for (;;) { const s = await snap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(60); } };
      const shotDir = process.env.UI_TEST_SHOT_DIR || os.tmpdir();
      const shot = async (name) => { const f = path.join(shotDir, `ao-x17-${name}.png`); await page.screenshot({ path: f }); console.log('  截圖：' + f); };
      const NAMES = ['amy', 'ben', 'cal', 'dot', 'eve'];
      const RAW = [...[-3, 0].flatMap((dz) => [-4.0, -1.3, 1.4].map((dx) => ({ x0: dx - 1.05, x1: dx + 1.05, z0: dz - 0.5, z1: dz + 0.5 }))), { x0: 4.4, x1: 5.6, z0: -2.7, z1: 0.1 }, { x0: 2.85, x1: 3.85, z0: -2.3, z1: 0.2 }];
      const inFurn = (x, z) => RAW.some((o) => x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1);
      const gap = (a, b) => Math.hypot(a.lx - b.lx, a.lz - b.lz);
      const hOf = (s, pid) => s.houses.find((h) => h.projectId === pid);
      const exitW = (s, pid) => { const h = hOf(s, pid), l = Math.hypot(h.x, h.z); return { x: h.x - (h.x / l) * 7.6, z: h.z - (h.z / l) * 7.6 }; }; // 房子門外（本地 z=7.6）的世界座標（房子正面朝向園區中心）
      const distPoly = (p, pts) => { let best = Infinity; for (let i = 0; i < pts.length - 1; i++) { const a = pts[i], b = pts[i + 1], dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0; best = Math.min(best, Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t)); } return best; };
      const RANK = { home: 0, W: 1, B: 2 };
      // 逐幀檢查一條軌跡（rows＝sampleX 的結果）：場景歸屬唯一且與 frame 一致、同一段內位移不瞬移、不穿家具牆、世界段貼著小徑且不進房子、換段處在門口、各段順序單調
      const xProblems = (rows, id, o) => {
        const bad = []; let prev = null; const seq = { out: -1, back: 9 };
        for (const { t, s, where } of rows) {
          const p = s.people.find((q) => q.id === id); if (!p) { prev = null; continue; }
          const sceneWant = p.frame === 'home' ? o.A : p.frame === 'W' ? 'overview' : o.B;
          if (where.length !== 1) bad.push(`同時在 ${JSON.stringify(where)}（frame=${p.frame}）`); else if (where[0] !== sceneWant && !o.looseScene) bad.push(`場景 ${where[0]} 與 frame ${p.frame} 不符`);
          const ph = p.visit?.phase;
          if (ph && p.visit.cross) { const r = RANK[p.frame]; if (ph === 'out' || ph === 'out2') { if (r < seq.out) bad.push(`往對方途中 frame 倒退 ${p.frame}`); seq.out = Math.max(seq.out, r); seq.back = 9; } else if (ph === 'back' || ph === 'back2') { if (r > seq.back) bad.push(`回家途中 frame 倒退 ${p.frame}`); seq.back = Math.min(seq.back, r); seq.out = -1; } else { seq.out = -1; seq.back = 9; } }
          const cur = p.frame === 'W' ? { x: p.x, z: p.z } : { x: p.lx, z: p.lz };
          if (prev && prev.frame === p.frame) { const d = Math.hypot(cur.x - prev.x, cur.z - prev.z), allow = (p.frame === 'W' ? 8.0 : 4.0) * ((t - prev.t) / 1000) + 1.1; if (d > allow) bad.push(`瞬移 ${d.toFixed(2)} > ${allow.toFixed(2)}（${p.frame}）`); }
          if (prev && prev.frame !== p.frame) { // 換段：位置要在門口
            if (p.frame === 'W') { const ex = exitW(s, prev.frame === 'home' ? o.A : o.B); if (Math.hypot(p.x - ex.x, p.z - ex.z) > 2.8) bad.push(`進世界段不在門口 ${Math.hypot(p.x - ex.x, p.z - ex.z).toFixed(1)}`); }
            else if (prev.frame === 'W') { const ex = exitW(s, p.frame === 'home' ? o.A : o.B); if (Math.hypot(prev.x - ex.x, prev.z - ex.z) > 2.8) bad.push(`離開世界段不在門口 ${Math.hypot(prev.x - ex.x, prev.z - ex.z).toFixed(1)}`); if (p.lz < 5.5 || Math.abs(p.lx) > 1.3) bad.push(`進房間不在門口 (${p.lx.toFixed(1)},${p.lz.toFixed(1)})`); }
          }
          if (p.frame === 'W') { const conn = s.connections.find((c) => (c.from === o.A && c.to === o.B) || (c.from === o.B && c.to === o.A)); if (conn && distPoly({ x: p.x, z: p.z }, conn.points) > 1.2) bad.push(`世界段偏離小徑 ${distPoly({ x: p.x, z: p.z }, conn.points).toFixed(1)}`); if (p.insideHouse) bad.push('世界段走進房子'); }
          else { if (!(p.frame === 'home' && p.goal === 'rest') && inFurn(p.lx, p.lz)) bad.push(`在家具裡 (${p.lx.toFixed(2)},${p.lz.toFixed(2)})`); if (Math.abs(p.lx) > 5.75 || p.lz < -4.1 || p.lz > 7.9 || (p.lz > 4.7 && Math.abs(p.lx) > 1.3)) bad.push(`穿牆／出房 (${p.lx.toFixed(2)},${p.lz.toFixed(2)})`); }
          prev = { ...cur, frame: p.frame, t };
        }
        return bad;
      };
      // 視角檢查：使用者看的場景 V 不變時，人物／泡泡／桌上標示「看得到」恰好等於「人在 V 這個場景」
      const viewProblems = (rows, id, V, o) => {
        const bad = []; let seen = 0, unseen = 0;
        for (const { s } of rows) {
          const p = s.people.find((q) => q.id === id); if (!p || s.scene !== V || s.transition !== 'idle' || p.scene === null) continue;
          const here = p.scene === V; if (p.labelVisible === here) { if (here) seen++; else unseen++; } else bad.push(`labelVisible=${p.labelVisible} 但人在 ${p.scene}（看 ${V}）`);
          if (p.bubble && p.bubbleVisible !== here) bad.push('泡泡可見性與場景不符');
          if (p.awayTag && p.awayTag.visible !== (V === o.A)) bad.push(`桌上標示可見性 ${p.awayTag.visible}（看 ${V}）`);
        }
        return { bad, seen, unseen };
      };
      const frames = (rows, n) => { const f = []; for (const { s } of rows) { const x = pe(s, n).frame; if (f[f.length - 1] !== x) f.push(x); } return f.join('>'); };
      const setView = async (id) => { if (id === 'overview') { await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await page.click('#btn-home'); await untilIdle(); await sleep(1600); } else { await page.evaluate((x) => window.__scene.enterRoom(x), id); await untilIdle(); await sleep(300); } };
      const noVis = (s) => s.visits.length === 0 && s.people.every((p) => p.bubble === null && p.awayTag === null);
      const calm = (s) => noVis(s) && s.connections.length === 0 && NAMES.every((n) => !pe(s, n) || !pe(s, n).walking) && s.houses.every((h) => h.exterior.interaction.count === 0);
      const endAll = async () => { for (const n of NAMES) await E(n, 'UserPromptSubmit'); return waitS((s) => (calm(s) ? true : null), 120000); };
      const open = async (n) => { await E(n, 'SessionStart'); await sleep(25); };
      const whereOf = (id) => page.evaluate((id) => { const sc = window.__scene; return ['overview', ...sc.snapshot().houses.map((h) => h.projectId)].filter((k) => sc.inspectScene(k).people.includes(id)); }, id);
      const A = PC.id, B = PD.id, O = { A, B };
      const nerr = () => errs.length;
      const toW = () => waitS((s) => (pe(s, 'amy').frame === 'W' && pe(s, 'amy').walking ? s : null), 60000);
      const backHome = (n = 'amy') => (s) => noVis(s) && pe(s, n).frame === 'home' && !pe(s, n).walking;
      try {
        await page.evaluate(() => window.__scene.exitRoom()); await untilIdle(); await page.click('#btn-home'); await sleep(1500);
        await page.evaluate(() => localStorage.clear());
        for (const n of NAMES) await open(n);
        await open('visx');
        await E('amy', 'PreToolUse', { tool: 'Edit' }); await E('cal', 'PreToolUse', { tool: 'Edit' });
        const set = await waitS((s) => (NAMES.every((n) => pe(s, n)) && pe(s, 'amy').zone === 'desk' && pe(s, 'cal').zone === 'desk' && pe(s, 'ben').zone === 'rest' && calm(s) ? true : null), 40000);
        const s0 = set.s;
        check('#17 場景就緒：amy（房子 A）與 cal（房子 B）桌邊工作、ben／dot 休息區、沒有任何連線與出差', !!set.r && s0.connections.length === 0, JSON.stringify(NAMES.map((n) => { const p = pe(s0, n); return [n, p && p.zone]; })));
        const homeAmy = { lx: pe(s0, 'amy').lx, lz: pe(s0, 'amy').lz };
        check('#17 快照介面：people[].frame／awayTag、visits[].cross、connections、houses[].exterior.interaction 都存在', pe(s0, 'amy').frame === 'home' && pe(s0, 'amy').awayTag === null && Array.isArray(s0.connections) && s0.houses.every((h) => h.exterior.interaction && h.exterior.interaction.count === 0 && h.exterior.interaction.visible === false), JSON.stringify([pe(s0, 'amy').frame, s0.houses[0].exterior.interaction]));

        // ================= 流程一：使用者看「發起者的房子 A 室內」；完整流程（出門 → 小徑 → 對方室內 → 對話 → 走回 → 等待 → 回報 → 回家）=================
        await setView(A);
        await say('amy', 'cal');
        const ia1 = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length >= 1) return s; if (Date.now() - t0 > 8000) return s; await sleep(60); } })();
        check('清單：跨房項目「外部：amy ➜ 外部：cal」並標示「→ 他房：' + PD.name + '」', ia1.items.length === 1 && ia1.items[0].text === '外部：amy ➜ 外部：cal' && ia1.items[0].crossText === '→ 他房：' + PD.name, JSON.stringify(ia1.items.map((i) => [i.text, i.crossText])));
        let shotLeave = false, shotAway = false;
        const out1 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk', 90000, async (r) => { const p = pe(r.s, 'amy'); if (!shotLeave && p.frame === 'home' && p.walking && p.lz > 3 && p.bubbleVisible) { shotLeave = true; await shot('1-leaving-A-interior'); } if (!shotAway && p.frame === 'W' && p.awayTag?.visible) { shotAway = true; await sleep(150); await shot('2-away-tag-A-interior'); } });
        check('三段式走位：出發後 frame 依序 home（自己室內）→ W（主地圖小徑）→ B（對方室內），一段一次、不回頭', out1.ok && frames(out1.rows, 'amy') === 'home>W>B', frames(out1.rows, 'amy'));
        const p1 = xProblems(out1.rows, idOf('amy'), O);
        check('出門那一程（逐幀）：場景歸屬永遠只有一處且與 frame 一致、不瞬移、不穿家具牆、世界段貼著小徑不進房子、換段都在門口', out1.ok && p1.length === 0, p1.slice(0, 5).join(' | '));
        const out1t = (await waitS((s) => (pe(s, 'amy')?.visit?.facingTarget === true && pe(s, 'amy')?.visit?.phase !== 'out' ? s : null), 2000)).s || out1.last; // 到了還要轉向對方：輪詢等朝向到位
        const t1 = pe(out1t, 'amy'), c1 = pe(out1t, 'cal');
        check('到了對方房子：在 cal 身旁 0.6～1.7、面向對方、phase=talk、泡泡 💬', out1.ok && t1.frame === 'B' && t1.scene === B && gap(t1, c1) >= 0.6 && gap(t1, c1) <= 1.7 && t1.visit.facingTarget === true && t1.bubble === 'chat', JSON.stringify([t1.frame, t1.scene, gap(t1, c1), t1.visit, t1.bubble]));
        const cf = await waitS((s) => (pe(s, 'cal').facingFace === true ? pe(s, 'cal') : null), 5000);
        check('對話期間 cal 轉身面向 amy（收件人也面對面）', !!cf.r);
        const vp1 = viewProblems(out1.rows, idOf('amy'), A, O);
        check('視角＝發起者房子 A 的室內：發起者走出門後從畫面消失（看不到人與泡泡），途中桌上標示「外出中 → 外部：cal」看得到', vp1.bad.length === 0 && vp1.seen > 2 && vp1.unseen > 5 && out1.rows.some((r) => pe(r.s, 'amy').awayTag?.visible && pe(r.s, 'amy').awayTag.text === '外出中 → 外部：cal'), JSON.stringify([vp1.bad.slice(0, 3), vp1.seen, vp1.unseen]));
        const tagRow = out1.rows.find((r) => pe(r.s, 'amy').awayTag?.visible && pe(r.s, 'amy').awayTag.rect && pe(r.s, 'amy').frame === 'W');
        check('桌上標示在座位上方：螢幕矩形在畫面內、寬度夠看清楚', !!tagRow && (() => { const r = pe(tagRow.s, 'amy').awayTag.rect; return r.x0 >= 0 && r.y0 >= 0 && r.x1 - r.x0 > 60 && r.y1 - r.y0 > 12; })(), JSON.stringify(tagRow && pe(tagRow.s, 'amy').awayTag));
        const cn1 = out1.last.connections;
        const ptsOk = (c, s) => c.points.length >= 4 && Math.hypot(c.points[0].x - exitW(s, c.from).x, c.points[0].z - exitW(s, c.from).z) < 0.5 && Math.hypot(c.points.at(-1).x - exitW(s, c.to).x, c.points.at(-1).z - exitW(s, c.to).z) < 0.5;
        check('連線：互動期間兩房之間有一條（實線 solid），路徑沿小徑、端點在兩房門外', cn1.length === 1 && cn1[0].style === 'solid' && cn1[0].from === A && cn1[0].to === B && ptsOk(cn1[0], out1.last), JSON.stringify(cn1.map((c) => [c.from, c.to, c.style, c.points.length])));
        check('外牆：A、B 兩間房子都標示「互動進行中」（count=1），其他房子沒有', hOf(out1.last, A).exterior.interaction.count === 1 && hOf(out1.last, B).exterior.interaction.count === 1 && out1.last.houses.filter((h) => h.projectId !== A && h.projectId !== B).every((h) => h.exterior.interaction.count === 0), JSON.stringify(out1.last.houses.map((h) => h.exterior.interaction.count)));
        // 走回
        const back1 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'wait', 90000, null);
        const p2 = xProblems(back1.rows, idOf('amy'), O), vp2 = viewProblems(back1.rows, idOf('amy'), A, O), h1 = pe((await waitS((s) => (pe(s, 'amy')?.facingDesk === true ? s : null), 5000)).s, 'amy'); // 走到原位後還要轉身：輪詢等朝向到位再斷言
        check('走回那一程：frame 依序 B → W → home（反向、不重複）、逐幀不瞬移不穿牆、視角 A 看到人從門口走回來', back1.ok && frames(back1.rows, 'amy') === 'B>W>home' && p2.length === 0 && vp2.bad.length === 0 && vp2.seen > 2, JSON.stringify([frames(back1.rows, 'amy'), p2.slice(0, 4), vp2.bad.slice(0, 2), vp2.seen]));
        check('回到原位並恢復：frame=home、桌邊工作（anim 不為空）、面向桌子、泡泡與桌上標示消失；互動仍在清單、連線仍在', back1.ok && h1.frame === 'home' && h1.scene === A && Math.hypot(h1.lx - homeAmy.lx, h1.lz - homeAmy.lz) < 0.2 && h1.zone === 'desk' && h1.anim !== null && h1.facingDesk === true && h1.bubble === null && h1.awayTag === null && (await iaSnap()).items.length === 1 && back1.last.connections.length === 1, JSON.stringify([h1.frame, h1.zone, h1.anim, h1.awayTag, back1.last.connections.length]));
        // 結束互動 → 回報趟
        await E('amy', 'UserPromptSubmit');
        const rep1 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'report', 90000, null);
        const r1 = pe(rep1.last, 'amy'), pr1 = xProblems(rep1.rows, idOf('amy'), O);
        check('互動結束後再走一趟回報（跨房）：到 cal 面前、泡泡 ✅、frame=B、逐幀合理；此時連線與外牆標示仍在（回報趟還沒結束）', rep1.ok && r1.frame === 'B' && r1.bubble === 'done' && gap(r1, pe(rep1.last, 'cal')) <= 1.7 && rep1.last.connections.length === 1 && hOf(rep1.last, A).exterior.interaction.count === 1 && hOf(rep1.last, B).exterior.interaction.count === 1 && pr1.length === 0, JSON.stringify([r1.frame, r1.bubble, rep1.last.connections.length, pr1.slice(0, 3)]));
        const fin1 = await trace('amy', backHome(), 90000, null);
        const f1 = pe(fin1.last, 'amy'), pf1 = xProblems(fin1.rows, idOf('amy'), O);
        check('回報後走回家：逐幀合理；回到原位桌邊工作；visits 清空、泡泡與桌上標示消失', fin1.ok && pf1.length === 0 && Math.hypot(f1.lx - homeAmy.lx, f1.lz - homeAmy.lz) < 0.2 && f1.zone === 'desk', JSON.stringify([fin1.ok, pf1.slice(0, 3), f1.zone]));
        const calm1 = await waitS((s) => (calm(s) ? s : null), 10000);
        check('回報趟結束後：連線移除、兩房外牆「互動進行中」消失、清單項目消失', !!calm1.r && calm1.s.connections.length === 0 && (await iaSnap()).items.length === 0, JSON.stringify(calm1.s.connections));
        { const cb = pe(calm1.s, 'cal'); check('收件人 cal 回到原位、不再被指定面向', cb.facingFace === null && cb.zone === 'desk'); }

        // ================= 流程二：使用者看「全景」；談到一半結束（直接換成 ✅ 回報）=================
        await setView('overview');
        await say('amy', 'cal');
        let shotW = false, shotC = false;
        const out2 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk', 90000, async (r) => {
          const p = pe(r.s, 'amy');
          if (!shotW && p.frame === 'W' && p.walking) { shotW = true; await shot('3-world-path-overview'); }
          else if (shotW && !shotC && p.frame === 'W' && p.walking) { shotC = true; await page.evaluate((x, z) => window.__scene.setPose([x + 9, 11, z + 13], [x, 0.5, z]), p.x, p.z); await sleep(120); await shot('4-world-path-closeup-with-link'); await page.click('#btn-home'); await sleep(1200); }
        });
        const vp3 = viewProblems(out2.rows, idOf('amy'), 'overview', O), p3 = xProblems(out2.rows, idOf('amy'), O);
        check('視角＝全景：發起者只有在小徑上走時看得到（人、泡泡、連線都在畫面），在房子室內時看不到；走位仍逐幀合理', out2.ok && vp3.bad.length === 0 && vp3.seen > 5 && vp3.unseen > 3 && p3.length === 0 && out2.rows.filter((r) => pe(r.s, 'amy').frame === 'W').every((r) => r.s.connections.length === 1 && r.s.connections[0].visible), JSON.stringify([vp3.bad.slice(0, 3), vp3.seen, vp3.unseen, p3.slice(0, 3)]));
        const exW = out2.rows.find((r) => pe(r.s, 'amy').frame === 'W' && hOf(r.s, A).exterior.interaction.visible && hOf(r.s, B).exterior.interaction.visible);
        check('視角＝全景：A、B 房子外牆的「互動進行中」徽章看得到（文字含「互動進行中」、矩形在畫面內、不蓋房名牌）', !!exW && [A, B].every((pid) => { const h = hOf(exW.s, pid), r = h.exterior.interaction.rect, nm = h.exterior.nameRect; return /互動進行中/.test(h.exterior.interaction.text) && r && r.x0 >= 0 && r.y0 >= 0 && !(r.x0 < nm.x1 && nm.x0 < r.x1 && r.y0 < nm.y1 && nm.y0 < r.y1); }), JSON.stringify(exW && [hOf(exW.s, A).exterior.interaction, hOf(exW.s, B).exterior.nameRect]));
        await E('amy', 'UserPromptSubmit');
        const rep2 = await trace('amy', backHome(), 90000, null);
        check('談到一半結束：直接換成 ✅ 回報，再走回家；整段逐幀合理', rep2.ok && rep2.rows.some((r) => pe(r.s, 'amy').bubble === 'done') && xProblems(rep2.rows, idOf('amy'), O).length === 0, JSON.stringify(xProblems(rep2.rows, idOf('amy'), O).slice(0, 3)));
        await waitS((s) => (calm(s) ? true : null), 20000);

        // ================= 流程三：使用者看「對方房子 B 室內」；對話中途場景重建（有新 agent 加入）=================
        await setView(B);
        await say('amy', 'cal');
        let shotB = false;
        const out3 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk', 90000, async (r) => { const p = pe(r.s, 'amy'); if (!shotB && p.frame === 'B' && p.walking && p.lz > 3.5) { shotB = true; await shot('5-entering-B-interior'); } });
        const vp4 = viewProblems(out3.rows, idOf('amy'), B, O), p4 = xProblems(out3.rows, idOf('amy'), O);
        check('視角＝對方房子 B 室內：發起者平常看不到，從門口走進來才出現（泡泡 💬 跟著），走到 cal 面前', out3.ok && vp4.bad.length === 0 && vp4.unseen > 5 && vp4.seen > 2 && p4.length === 0 && pe(out3.last, 'amy').labelVisible === true && pe(out3.last, 'amy').bubbleVisible === true, JSON.stringify([vp4.bad.slice(0, 3), vp4.seen, vp4.unseen, p4.slice(0, 3)]));
        await sleep(500); await shot('6-face-to-face-B-interior');
        const bRow = await sampleX(idOf('amy'));
        await open('gus'); // 對話中途加入新 agent → 場景重建
        const after = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'wait', 90000, null);
        after.rows.unshift(bRow);
        const pAfter = xProblems(after.rows, idOf('amy'), O);
        check('對話中途場景重建（人物物件換新）：發起者仍在對方房子、不瞬移（含重建那一刻）、之後正常走回家並回到原位', after.ok && pAfter.length === 0 && pe(after.last, 'amy').frame === 'home' && after.rows.some((r) => pe(r.s, 'amy').frame === 'B') && after.rows.some((r) => r.s.people.some((p) => p.id === idOf('gus'))), JSON.stringify([pAfter.slice(0, 4), after.ok]));
        await E('gus', 'SessionEnd');
        await endAll();

        // ================= 連線樣式（實線／虛線）、同一對房子不重複堆疊、多對各自一條、訪客區 =================
        const fake = (n, from, to, over = {}) => ({ id: `fake-x17-${n}`, type: 'message', source: 'hook-sendmessage', confidence: 'certain', initiatorId: idOf(from), target: { kind: 'agent', label: to, agentId: idOf(to) }, startedAt: Date.now() + n, endedAt: null, projectId: pe(s0, from).projectId, sourceRef: '', crossHouse: true, targetProjectId: pe(s0, to).projectId, ...over });
        const push = (list) => page.evaluate((l) => window.__test.pushInteractions(l), list);
        await setView('overview');
        await push([fake(1, 'amy', 'cal', { confidence: 'inferred' })]);
        const dsh = await waitS((s) => (s.connections.length === 1 ? s : null), 8000);
        check('連線樣式：推測（inferred）的互動畫成虛線（style=dashed）；確定的是實線（solid，見流程一）', !!dsh.r && dsh.s.connections[0].style === 'dashed', JSON.stringify(dsh.s.connections.map((c) => c.style)));
        await push([fake(1, 'amy', 'cal', { confidence: 'inferred' }), fake(2, 'ben', 'dot', { confidence: 'inferred' })]);
        const dd = await waitS((s) => (hOf(s, A).exterior.interaction.count === 2 ? s : null), 8000);
        check('同一對房子多筆互動：連線只有 1 條不重複堆疊（皆推測仍是虛線）；外牆標示合併成「互動進行中 ×2」', !!dd.r && dd.s.connections.length === 1 && dd.s.connections[0].style === 'dashed' && /×2/.test(hOf(dd.s, A).exterior.interaction.text) && hOf(dd.s, B).exterior.interaction.count === 2, JSON.stringify([dd.s.connections.length, hOf(dd.s, A).exterior.interaction.text]));
        await push([fake(1, 'amy', 'cal', { confidence: 'inferred' }), fake(2, 'ben', 'dot', { confidence: 'certain' })]);
        const mx = await waitS((s) => (s.connections[0]?.style === 'solid' ? s : null), 8000);
        check('同一對房子混有確定與推測：用實線（只要有一筆確定）、仍只有 1 條', !!mx.r && mx.s.connections.length === 1, JSON.stringify(mx.s.connections.map((c) => c.style)));
        await push([fake(1, 'amy', 'cal'), fake(3, 'eve', 'ben')]);
        const mp = await waitS((s) => (s.connections.length === 2 ? s : null), 8000);
        check('不同兩對房子（A–B、PA–A）各自一條連線', !!mp.r && mp.s.connections.length === 2 && new Set(mp.s.connections.map((c) => c.key)).size === 2, JSON.stringify(mp.s.connections.map((c) => c.key)));
        await push([]);
        const gone = await waitS((s) => (s.connections.length === 0 && s.houses.every((h) => h.exterior.interaction.count === 0) ? s : null), 8000);
        check('互動全部消失 → 連線與外牆標示立即移除', !!gone.r);
        await waitS((s) => (noVis(s) && NAMES.every((n) => !pe(s, n).walking) ? true : null), 60000);
        await say('amy', 'visx');
        const gi = await waitS((s) => (hOf(s, A).exterior.interaction.count === 1 ? s : null), 8000), gl = await iaSnap();
        await sleep(1500); const gs = await snap();
        check('訪客區（對象）：清單標示「→ 他房：訪客區」、發起者房子外牆有「互動進行中」，但沒有出差動畫、沒有連線、amy 沒離開座位', !!gi.r && gl.items.length === 1 && gl.items[0].crossText === '→ 他房：訪客區' && gs.visits.length === 0 && gs.connections.length === 0 && pe(gs, 'amy').zone === 'desk' && pe(gs, 'amy').frame === 'home', JSON.stringify([gl.items.map((i) => [i.text, i.crossText]), gs.visits.length, gs.connections.length]));
        await E('amy', 'UserPromptSubmit');
        await waitS((s) => (calm(s) ? true : null), 20000);
        await E('visx', 'PreToolUse', { tool: 'SendMessage', recipient: 'amy' }); await E('visx', 'PostToolUse', { tool: 'SendMessage' });
        const gi2 = await waitS((s) => (hOf(s, A).exterior.interaction.count === 1 ? s : null), 8000);
        await sleep(1200); const gs2 = await snap();
        check('訪客區（發起者）：收件人房子外牆有「互動進行中」，沒有動畫與連線', !!gi2.r && gs2.visits.length === 0 && gs2.connections.length === 0 && pe(gs2, 'amy').zone === 'desk', JSON.stringify([gs2.visits.length, gs2.connections.length]));
        await E('visx', 'UserPromptSubmit'); await waitS((s) => (calm(s) ? true : null), 20000);

        // ================= 外牆版面：互動進行中徽章與「等你決定」、錯誤牌子、房名牌不重疊 =================
        await E('cal', 'Notification', { notification_type: 'permission_prompt' }); await E('dot', 'StopFailure', { error: 'rate_limit' });
        await waitS((s) => (hOf(s, B).exterior.waiting === 1 && hOf(s, B).exterior.errors.length >= 1 ? true : null), 15000);
        await push([fake(5, 'amy', 'cal')]);
        await waitS((s) => (hOf(s, B).exterior.interaction.count === 1 ? true : null), 8000);
        const ov = (a, b) => !!a && !!b && a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;
        const hB = hOf(await snap(), B);
        const poseBad = async (d, deg) => { const th = (deg * Math.PI) / 180, t = [hB.x, 8, hB.z]; await page.evaluate((p, tg) => window.__scene.setPose(p, tg), [t[0], t[1] + d * Math.sin(th), t[2] + d * Math.cos(th)], t); await sleep(450); const e = hOf(await snap(), B).exterior; const items = [['互動', e.interaction.rect], ['等待', e.rect], ...e.errors.map((x) => ['錯誤', x.rect]), ['房名', e.nameRect]]; if (items.some(([, r]) => !r)) return '缺 rect ' + JSON.stringify(items.map(([n, r]) => [n, !!r])); const out = []; for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) if (ov(items[i][1], items[j][1])) out.push(items[i][0] + '×' + items[j][0]); return out.join(','); };
        for (const [d, deg] of [[77, 45], [77, 70], [30, 40], [30, 60]]) { const b = await poseBad(d, deg); check(`外牆版面（互動進行中＋等你決定＋錯誤牌＋房名牌）距離 ${d}、俯角 ${deg}°：兩兩不重疊`, b === '', b); }
        await poseBad(30, 40); await shot('7-exterior-badges'); await page.click('#btn-home'); await sleep(1500);
        const base = await snap(), t0c = base.camera.target, p0c = base.camera.pos;
        for (const m of [1.0, 1.5]) { await page.evaluate((p, tg) => window.__scene.setPose(p, tg), p0c.map((v, i) => (v - t0c[i]) * m + t0c[i]), t0c); await sleep(450); const s = await snap(); const rects = (h) => [h.exterior.interaction.rect, h.exterior.rect, ...h.exterior.errors.map((x) => x.rect), h.exterior.nameRect].filter(Boolean); const out = []; for (let i = 0; i < s.houses.length; i++) for (let j = i + 1; j < s.houses.length; j++) if (rects(s.houses[i]).some((a) => rects(s.houses[j]).some((b) => ov(a, b)))) out.push(s.houses[i].name + '×' + s.houses[j].name); check(`外牆版面：全景距離 ×${m}，相鄰房子的牌子（含互動進行中徽章）不重疊`, out.length === 0, out.join(' ')); }
        await page.click('#btn-home'); await sleep(1200);
        await push([]);
        await E('cal', 'SessionEnd'); await E('dot', 'SessionEnd'); await sleep(400); await open('cal'); await open('dot'); await E('cal', 'PreToolUse', { tool: 'Edit' });
        await waitS((s) => (NAMES.every((n) => pe(s, n)) && pe(s, 'cal').zone === 'desk' && calm(s) ? true : null), 40000);

        // ================= 中止與邊界 =================
        // 5a 途中收件人被刪（人在小徑上）：中止，沒有回報趟，走回自己家
        await say('amy', 'cal'); await toW();
        const b5a = await sampleX(idOf('amy'));
        await E('cal', 'SessionEnd');
        const a5 = await trace('amy', backHome(), 90000, null);
        a5.rows.unshift(b5a);
        const pa5 = xProblems(a5.rows, idOf('amy'), O);
        check('途中收件人被刪（人在小徑上，含場景重建）：不繼續進對方房子（frame 不進 B）、沒有回報趟、軌跡連續不瞬移、走回家回到原位', a5.ok && !a5.rows.some((r) => pe(r.s, 'amy').frame === 'B') && !a5.rows.some((r) => ['out2', 'report'].includes(vis(r.s, 'amy')[0]?.phase)) && pe(a5.last, 'amy').zone === 'desk' && pa5.length === 0 && Math.hypot(pe(a5.last, 'amy').lx - homeAmy.lx, pe(a5.last, 'amy').lz - homeAmy.lz) < 0.2, JSON.stringify([a5.ok, pa5.slice(0, 4), pe(a5.last, 'amy').zone]));
        await endAll(); await open('cal'); await E('cal', 'PreToolUse', { tool: 'Edit' });
        await waitS((s) => (pe(s, 'cal') && pe(s, 'cal').zone === 'desk' && calm(s) ? true : null), 40000);
        // 5b 途中發起者被刪（人在小徑上）：人物消失、所有場景都沒有殘留
        await say('amy', 'cal'); await toW();
        const e5b = nerr();
        await E('amy', 'SessionEnd');
        const b5 = await waitS((s) => (!pe(s, 'amy') && noVis(s) && s.connections.length === 0 ? s : null), 15000);
        await sleep(500);
        const insAll = await whereOf(idOf('amy'));
        check('途中發起者被刪（人在小徑上）：人物從所有場景消失（沒有殘影）、visits／連線／外牆標示／桌上標示全部清除、沒有 JS 錯誤', !!b5.r && insAll.length === 0 && b5.s.houses.every((h) => h.exterior.interaction.count === 0) && nerr() === e5b, JSON.stringify([insAll, errs.slice(e5b)]));
        await open('amy'); await E('amy', 'PreToolUse', { tool: 'Edit' }); await waitS((s) => (pe(s, 'amy') && pe(s, 'amy').zone === 'desk' && calm(s) ? true : null), 40000);
        // 5c 發起者狀態改變（Stop → 閒置）：照樣演完（含回報），最後回到「新的」位置（休息區）
        await say('amy', 'cal'); await toW();
        await E('amy', 'Stop');
        const c5 = await trace('amy', backHome(), 120000, null);
        const pc5 = xProblems(c5.rows, idOf('amy'), O);
        check('途中發起者狀態改變（Stop→閒置）：演完（含回報）後回到新的位置（休息區，不是舊的桌邊）、frame 順序與逐幀合理、沒有卡死', c5.ok && pe(c5.last, 'amy').zone === 'rest' && pc5.length === 0, JSON.stringify([c5.ok, pe(c5.last, 'amy').zone, pc5.slice(0, 4)]));
        await endAll(); await E('amy', 'PreToolUse', { tool: 'Edit' }); await waitS((s) => (pe(s, 'amy').zone === 'desk' && calm(s) ? true : null), 40000);
        // 5d 被手動指定位置（placePerson）：旅程結束，人物只在指定的場景；同一筆互動不會重新開演
        await say('amy', 'cal'); await toW();
        await page.evaluate((id, pid) => window.__scene.placePerson(id, pid, { x: 0, z: 2 }), idOf('amy'), A);
        const d5 = await waitS((s) => (vis(s, 'amy').length === 0 && pe(s, 'amy').frame === 'home' && pe(s, 'amy').scene === A ? s : null), 10000);
        const ins5 = await whereOf(idOf('amy'));
        await sleep(800);
        check('被手動指定位置（placePerson）：跨房旅程中止、人物只出現在指定的場景（A 室內）、泡泡與桌上標示清除、互動還在進行也不會重新開演', !!d5.r && JSON.stringify(ins5) === JSON.stringify([A]) && pe(d5.s, 'amy').bubble === null && pe(d5.s, 'amy').awayTag === null && (await snap()).visits.length === 0, JSON.stringify([ins5, pe(d5.s, 'amy') && pe(d5.s, 'amy').awayTag]));
        await page.evaluate((id) => window.__scene.unpinPerson(id), idOf('amy'));
        await endAll();
        // 5e 跟隨：鏡頭在室內／世界之間切換
        await setView(A);
        await say('amy', 'cal');
        const row = await (async () => { const t0 = Date.now(); for (;;) { const s = await iaSnap(); if (s.items.length === 1) return s.items[0]; if (Date.now() - t0 > 8000) return null; await sleep(60); } })();
        await page.click(`.ia-row[data-id="${row.id}"] .ia-follow input`);
        const e5e = nerr(), scenesSeen = [];
        const fo = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk', 90000, async (r) => { if (scenesSeen[scenesSeen.length - 1] !== r.s.scene) scenesSeen.push(r.s.scene); });
        const wRows = fo.rows.filter((r) => pe(r.s, 'amy').frame === 'W' && r.s.follow.active && r.s.follow.place?.world);
        const lateW = wRows.slice(Math.floor(wRows.length * 0.6));
        check('跟隨：鏡頭場景隨發起者所在的段切換（A 室內 → 全景 → B 室內），主地圖段 follow.place 帶世界座標且貼著人', fo.ok && scenesSeen.join('>').includes(`${A}>overview>${B}`) && wRows.length > 3 && wRows.every((r) => Math.hypot(r.s.follow.place.world.x - pe(r.s, 'amy').x, r.s.follow.place.world.z - pe(r.s, 'amy').z) < 1.5), JSON.stringify([scenesSeen, wRows.length]));
        const camD = lateW.map((r) => Math.round(Math.hypot(r.s.camera.target[0] - pe(r.s, 'amy').x, r.s.camera.target[2] - pe(r.s, 'amy').z)));
        check('跟隨：世界段後半鏡頭注視點已追到人物附近（≤10）、進到對方室內後鏡頭平移量合理、沒有 JS 錯誤', lateW.some((r) => r.s.scene === 'overview') && camD.some((d) => d <= 10) && Math.abs(fo.last.follow.roomOffset.x) <= 4 && Math.abs(fo.last.follow.roomOffset.z) <= 4 && nerr() === e5e, JSON.stringify([camD.slice(0, 14), fo.last.follow.roomOffset, errs.slice(e5e)]));
        await page.click(`.ia-row[data-id="${row.id}"] .ia-follow input`).catch(() => {});
        // 發起者在門外時使用者來回切換房間（不跟隨）
        await endAll(); await setView('overview');
        await say('amy', 'cal'); await toW();
        let multi = 0; for (const v of [A, 'overview', B, 'overview']) { await setView(v); const w = await whereOf(idOf('amy')); if (w.length !== 1) multi++; }
        const sw = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk' || vis(s, 'amy').length === 0, 90000, null);
        check('發起者在門外時使用者來回切換房間（全景→A→全景→B→全景）：旅程不受影響，照樣走到對方面前對話；人物一直只在一個場景', sw.ok && multi === 0 && vis(sw.last, 'amy')[0]?.phase === 'talk' && xProblems(sw.rows, idOf('amy'), { ...O, looseScene: true }).length === 0, JSON.stringify([sw.ok, multi, xProblems(sw.rows, idOf('amy'), O).slice(0, 3)]));
        await endAll();

        // ================= 同一發起者多筆（排隊）、互相跨房（A→B 同時 B→A）=================
        await setView('overview');
        await say('amy', 'cal'); await say('amy', 'dot');
        let maxBusy = 0;
        const q = await trace('amy', (s) => vis(s, 'amy').some((v) => v.phase === 'out' && v.targetId === idOf('dot')), 150000, async (r) => { maxBusy = Math.max(maxBusy, vis(r.s, 'amy').filter((v) => BUSY.includes(v.phase)).length); });
        check('同一發起者兩筆跨房（amy→cal、amy→dot）：同時只出差一筆（排隊），第一筆走完（回到原位）後才出發第二筆；逐幀合理', q.ok && maxBusy <= 1 && xProblems(q.rows, idOf('amy'), O).length === 0, JSON.stringify([q.ok, maxBusy, xProblems(q.rows, idOf('amy'), O).slice(0, 3)]));
        await endAll();
        await say('amy', 'cal'); await say('cal', 'amy');
        let both = 0, talkSeen = new Set();
        const mu = await (async () => { const t0 = Date.now(); for (;;) { const s = await snap(); if (['amy', 'cal'].every((n) => pe(s, n).frame !== 'home')) both++; for (const v of s.visits) if (v.phase === 'talk') talkSeen.add(v.initiatorId); if (talkSeen.size >= 1) return { ok: true }; if (Date.now() - t0 > 150000) return { ok: false }; await sleep(30); } })();
        check('互相跨房（amy→cal 與 cal→amy 同時）：任何一幀兩人都不會同時離開自己的房子（總有一人在家等），而且至少一人真的走到對方面前談過（talk）、不卡死', mu.ok && both === 0 && talkSeen.size >= 1, JSON.stringify([mu.ok, both, [...talkSeen]]));
        const endMu = await endAll();
        check('互相跨房：結束後全部演完（visits 清空、連線與標示移除、兩人都回原位）', !!endMu.r && ['amy', 'cal'].every((n) => pe(endMu.s, n).frame === 'home' && !pe(endMu.s, n).walking), JSON.stringify(endMu.s.visits));

        // ===== #17 補強 開始 =====
        // ================= 補強：三方循環、世界路徑不穿造景、對話中回覆直接回報、同路徑多人錯開 =================
        const C = mine[0].id;
        const segMinR = (a, b) => { const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, -(a.x * dx + a.z * dz) / l2)) : 0; return Math.hypot(a.x + dx * t, a.z + dz * t); };
        {
          await setView('overview');
          await say('amy', 'cal'); await say('cal', 'eve'); await say('eve', 'amy');
          const talked = new Set(), connPts = new Map(); let deadlock = null; const t0 = Date.now(); let talkedAt = null;
          for (;;) {
            const s = await snap();
            for (const v of s.visits) if (v.phase === 'talk') talked.add(v.initiatorId);
            for (const c of s.connections) if (!connPts.has(c.key)) connPts.set(c.key, c.points);
            if (talked.size >= 2 && talkedAt === null) { talkedAt = Date.now(); for (const n of ['amy', 'cal', 'eve']) await E(n, 'UserPromptSubmit'); }
            if (talkedAt !== null && backHome('amy')(s) && backHome('cal')(s) && backHome('eve')(s) && s.connections.length === 0) break;
            if (Date.now() - t0 > 120000) { deadlock = { talked: [...talked].length, visits: s.visits.map((v) => [v.initiatorId.slice(-8), v.phase]) }; break; }
            await sleep(60);
          }
          check('三方循環（amy→cal、cal→eve、eve→amy）：不死鎖，120 秒內全部回到各自原位、visits 與連線全部清空；至少兩趟真的走到對方面前談過', deadlock === null && talked.size >= 2, JSON.stringify([deadlock, [...talked].length, Math.round((Date.now() - t0) / 1000)])); // 跨房一趟約 35 秒且同一時間只出一趟，第三趟可能在輪到之前就過了 60 秒紀錄逾時而被略過（已知限制，見 docs/29），所以只要求至少兩趟
          const pairs = [...connPts.entries()];
          const bad = []; for (const [k, pts] of pairs) { pts.forEach((q, i) => { if (Math.hypot(q.x, q.z) < 8 - 1e-6) bad.push(`${k} 點${i} 半徑 ${Math.hypot(q.x, q.z).toFixed(2)}`); if (i && segMinR(pts[i - 1], q) < 8 - 1e-6) bad.push(`${k} 線段${i} 最近離原點 ${segMinR(pts[i - 1], q).toFixed(2)}`); }); }
          check('世界路徑（connections[].points）不穿造景：每點離原點 ≥ 8、相鄰兩點的線段也不穿進半徑 8 的圓（涵蓋 A-B、B-C、C-A 三條）', pairs.length >= 3 && bad.length === 0, JSON.stringify([pairs.length, bad.slice(0, 4)]));
          await endAll();
        }
        { // 對話中收件人回覆 → 直接 report（✅），不先走回去
          await say('amy', 'cal');
          const seen = []; let replied = false;
          const rp = await trace('amy', (s) => !vis(s, 'amy').length && pe(s, 'amy').frame === 'home' && replied, 150000, async (r) => { const v = vis(r.s, 'amy').find((x) => x.targetId === idOf('cal')); if (v && seen[seen.length - 1] !== v.phase) seen.push(v.phase); if (v && v.phase === 'talk' && !replied) { replied = true; await say('cal', 'amy'); } });
          check('對話中收件人回覆：amy 的階段直接 talk → report（✅）→ back2，中間沒有 back（不先走回去再出一趟）', rp.ok && seen.filter((x) => x !== 'queued').join('>') === 'out>talk>report>back2', JSON.stringify([rp.ok, seen]));
          await endAll();
        }
        { // 兩人同時走同一條路（A→B）：世界段各走自己的側位（約 ±0.5），不疊成一人
          await say('amy', 'cal'); await say('ben', 'dot');
          let n2 = 0, minD = Infinity, minAt = null, minR = Infinity; const lanes = new Map(); const t1 = Date.now();
          for (;;) {
            const s = await snap(), a = pe(s, 'amy'), b = pe(s, 'ben');
            for (const v of s.visits) if (v.lane !== undefined) lanes.set(v.initiatorId, v.lane);
            for (const q of [a, b]) if (q.frame === 'W') minR = Math.min(minR, Math.hypot(q.x, q.z));
            if (a.frame === 'W' && b.frame === 'W') { n2++; const dd = Math.hypot(a.x - b.x, a.z - b.z); if (dd < minD) { minD = dd; minAt = [a.x, a.z, b.x, b.z].map((x) => +x.toFixed(2)).concat(vis(s, 'amy').map((v) => v.phase + '/' + v.dest), vis(s, 'ben').map((v) => v.phase + '/' + v.dest)); } }
            if (lanes.size === 2 && backHome('amy')(s) && backHome('ben')(s) && lanes.size && [...lanes.keys()].length === 2 && s.visits.length === 0) break;
            if (Date.now() - t1 > 150000) break;
            if (s.visits.some((v) => v.phase === 'talk')) { for (const n of ['amy', 'ben']) await E(n, 'UserPromptSubmit'); }
            await sleep(25);
          }
          const lv = [...lanes.values()];
          check('兩人同時走同一條路（amy→cal、ben→dot）：兩人的側位不同、都約 ±0.5，且同時在主地圖的每一幀兩人距離 ≥ 0.5（至少有一些同時在主地圖的幀）', lv.length === 2 && lv.every((x) => Math.abs(Math.abs(x) - 0.5) < 1e-6) && lv[0] !== lv[1] && n2 >= 5 && minD >= 0.5 && minR >= 7.9, JSON.stringify([lv, n2, minD, minR, minAt])); // 偏移後的人也不走進半徑 8 的廣場造景（容許弦的下垂 0.1）
          await endAll();
        }
        // ===== #17 補強 結束 =====

        // ================= 目標房子被刪（含轉場競態）與版面變動：額外的臨時房子 T =================
        const tdir = path.join(tmp, 'x17-T'); fs.mkdirSync(tdir); CW.tom = mkd(tdir, 'tom');
        const addT = async () => { ws.send(JSON.stringify({ t: 'addProject', path: tdir, name: 'uitest-T17' })); let p = null; for (let i = 0; i < 80 && !(p = state.projects.find((x) => x.name === 'uitest-T17')); i++) await sleep(250); return p; };
        const delT = async () => { const p = state.projects.find((x) => x.name === 'uitest-T17'); if (p) ws.send(JSON.stringify({ t: 'removeProject', id: p.id })); for (let i = 0; i < 80 && state.projects.some((x) => x.name === 'uitest-T17'); i++) await sleep(250); };
        let PT = await addT();
        if (PT) {
          await open('tom'); await waitS((s) => (pe(s, 'tom') && s.houses.some((h) => h.projectId === PT.id) && !pe(s, 'tom').walking ? true : null), 30000);
          await setView('overview');
          // 6a 世界段中途目標房子被刪
          await say('amy', 'tom'); await toW();
          const e6 = nerr();
          await delT();
          const r6 = await trace('amy', backHome(), 90000, null);
          check('世界段中途目標房子被刪：不卡死、不進已消失的房子、發起者回到自己房子的原位、人物每個時刻只在一個場景、沒有 JS 錯誤', r6.ok && pe(r6.last, 'amy').zone === 'desk' && r6.rows.every((r) => r.where.length === 1) && nerr() === e6, JSON.stringify([r6.ok, r6.rows.filter((r) => r.where.length !== 1).length, errs.slice(e6)]));
          await endAll();
          // 6d 發起者所在的房子被刪：連線消失後，對方（B）外牆的「互動進行中」徽章也一併消失
          PT = await addT();
          await open('tom'); await waitS((s) => (pe(s, 'tom') && s.houses.some((h) => h.projectId === PT.id) ? true : null), 30000);
          await push([fake(900, 'amy', 'cal', { initiatorId: idOf('tom'), projectId: PT.id })]);
          const hv = await waitS((s) => (s.connections.length === 1 && s.houses.find((h) => h.projectId === B).exterior.interaction.count === 1 ? true : null), 10000);
          const e9 = nerr();
          await delT();
          const hg = await waitS((s) => (s.connections.length === 0 && s.houses.every((h) => h.exterior.interaction.count === 0) ? true : null), 10000);
          check('發起者所在的房子被刪：連線消失，對方房子外牆的「互動進行中」也一併消失（不留空徽章），沒有 JS 錯誤', !!hv.r && !!hg.r && nerr() === e9, JSON.stringify([!!hv.r, !!hg.r, hg.s.houses.map((h) => h.exterior.interaction.count), errs.slice(e9)]));
          await push([]); await endAll();
          // 6b 發起者在對方室內、使用者正在轉場進入那間房子時，目標房子被刪（#21 的轉場競態）
          PT = await addT();
          await open('tom'); await waitS((s) => (pe(s, 'tom') && s.houses.some((h) => h.projectId === PT.id) ? true : null), 30000); await sleep(1500);
          await say('amy', 'tom');
          await waitS((s) => (pe(s, 'amy').frame === 'B' ? true : null), 90000);
          const e7 = nerr();
          await page.evaluate((id) => window.__scene.enterRoom(id), PT.id); // 轉場淡出中……
          await delT();                                                   // ……目標房子被刪
          const r7 = await trace('amy', backHome(), 90000, null);
          const t7 = await waitS((s) => (s.transition === 'idle' ? s : null), 5000);
          check('對方室內時目標房子被刪（且使用者正在轉場進入那間房子）：畫面回到有效的場景、發起者從自己房子門口走回原位、不卡死、沒有 JS 錯誤', r7.ok && !!t7.r && ['overview', A, B].includes(t7.s.scene) && pe(r7.last, 'amy').zone === 'desk' && r7.rows.every((r) => r.where.length === 1) && nerr() === e7, JSON.stringify([r7.ok, t7.s.scene, t7.s.transition, errs.slice(e7)]));
          await endAll();
          await setView('overview');
          // 6c 世界段中途加入一間房子（版面重排）：發起者仍沿新的小徑走完（連線端點跟著新版面）
          await say('amy', 'cal'); await toW();
          const e8 = nerr();
          PT = await addT();
          const r8 = await trace('amy', (s) => vis(s, 'amy')[0]?.phase === 'talk', 90000, null);
          const pr8 = r8.rows.filter((r) => pe(r.s, 'amy').frame === 'W' && r.s.connections[0]), offs = pr8.filter((r) => distPoly({ x: pe(r.s, 'amy').x, z: pe(r.s, 'amy').z }, r.s.connections[0].points) >= 1.5).length;
          check('世界段中途房子數量改變（版面重排）：發起者仍走到對方房子對話；重排後仍貼著新的小徑；人物每個時刻只在一個場景；沒有 JS 錯誤', r8.ok && offs === 0 && r8.rows.every((r) => r.where.length === 1) && nerr() === e8, JSON.stringify([r8.ok, offs, errs.slice(e8)]));
          await endAll();
          await delT();
        } else check('臨時房子登錄', false);
        await waitS((s) => (calm(s) ? true : null), 60000);

        // ================= 資源：跨房旅程反覆 20 次（各種中止點）後，DOM 與 GPU 資源不成長 =================
        {
          const cycle = async (n, stage) => {
            const trail = [], tStart = Date.now();
            // 假的互動只存在於「這一份 state」：伺服器下一份真正的 state（任何 hook／掃描都會觸發）會把它蓋掉。
            // 蓋掉的當下本功能的行為是對的（紀錄消失 → 中止回家），但這一輪就等於沒演到；所以偵測到被蓋掉（出現 back2 卻還沒到目標階段）就等回家後換個 id 重來，最多 4 次
            let a = { s: null, r: null }, attempt = 0;
            for (; attempt < 4 && !a.r; attempt++) {
              const id = 100 + n + attempt * 1000, t1 = Date.now();
              await push([fake(id, 'amy', 'cal')]);
              while (!a.r && Date.now() - t1 < 50000) {
                const s0 = await snap(), am = pe(s0, 'amy'), k = [am.frame, !!am.awayTag, s0.connections.length, s0.visits.map((v) => v.phase).join('/'), am.zone, am.x?.toFixed(1), am.z?.toFixed(1)].join(',');
                if (trail.k !== k) { trail.k = k; if (trail.length < 60) trail.push(Math.round((Date.now() - tStart) / 100) + 'ds:' + k); }
                a = { s: s0, r: am.awayTag && s0.connections.length === 1 && (stage === 'home' || am.frame === 'W') ? true : null };
                if (!a.r && s0.visits.some((v) => v.phase === 'back2')) break; // 被蓋掉了（或真的出問題）：結束這一次
                if (!a.r) await sleep(60);
              }
              if (!a.r && attempt < 3) { await push([]); await waitS((s) => (calm(s) ? true : null), 40000); }
            }
            if (attempt > 1) console.log(`  [資訊] 第 ${n} 輪（${stage}）：假互動被伺服器下一份 state 蓋掉 ${attempt - 1} 次，已重送`);
            await push([]);
            const b = await waitS((s) => (calm(s) ? true : null), 40000);
            if (!a.r || !b.r) { const fps = await page.evaluate(() => new Promise((res) => { let c = 0; const t0 = performance.now(); const f = () => { c++; if (performance.now() - t0 > 1000) res(c); else requestAnimationFrame(f); }; requestAnimationFrame(f); })); console.log(`  [資訊] 畫面更新率 ${fps} fps；已用 ${Math.round((Date.now() - tStart) / 1000)} 秒`); }
            if (!a.r || !b.r) console.log(`  [資訊] 第 ${n} 輪（${stage}）未正常收尾：出門階段=${!!a.r} 收尾=${!!b.r} 軌跡=${trail.join(' | ')} ` + JSON.stringify({ visits: (a.r && b.s || a.s).visits.map((v) => [v.phase, v.noReport, v.cross]), amy: [pe(b.s, 'amy').frame, pe(b.s, 'amy').zone, pe(b.s, 'amy').walking, pe(b.s, 'amy').awayTag?.text], conns: b.s.connections.length, ia: b.s.houses.map((h) => h.exterior.interaction.count), walking: NAMES.map((n2) => [n2, pe(b.s, n2).walking]) }));
            return !!a.r && !!b.r;
          };
          { // 固定一個低視角的鏡頭（看著 A、B 兩房門外的中點，俯角約 37°、天空的雲不在畫面內）：雲繞著園區慢慢飄，雲進入畫面時 GPU 才第一次上傳它的幾何體，會讓計數隨時間自己增加（與本功能無關）
            const sx = await snap(), ea = exitW(sx, A), eb = exitW(sx, B), mx = (ea.x + eb.x) / 2, mz = (ea.z + eb.z) / 2;
            await page.evaluate((p, t) => window.__scene.setPose(p, t), [mx, 12, mz + 16], [mx, 0.3, mz]); await sleep(300);
          }
          await cycle(0, 'home'); await cycle(-1, 'W'); await cycle(-2, 'W'); // 暖機：人物在主地圖第一次被畫出來時 GPU 會一次性上傳她的幾何體（不是洩漏），先讓它發生
          const g0 = (await snap()).gpu, d0 = await page.evaluate(() => document.querySelectorAll('*').length);
          let allOk = true; for (let i = 1; i <= 20; i++) allOk = (await cycle(i, i % 5 === 0 ? 'W' : 'home')) && allOk;
          const g1 = (await snap()).gpu, d1 = await page.evaluate(() => document.querySelectorAll('*').length);
          check('資源：跨房旅程反覆 20 次（出門→連線／桌上標示出現→中止→全部消失）都正常收尾', allOk);
          check('資源：20 次後 GPU 幾何體／貼圖數與 DOM 節點數都沒有成長（連線幾何、泡泡、標示牌貼圖都有釋放）', g1.geometries <= g0.geometries + 3 && g1.textures <= g0.textures + 1 && d1 <= d0, JSON.stringify({ g0, g1, d0, d1 })); // 容許常數級的一次性上傳（例如雲／別的場景物件剛好第一次進畫面；實測 60 輪才 +1）；真的洩漏每輪至少 +1 條連線幾何，20 輪會 ≥ +20
          await push([]);
        }
        check('#17 這一區沒有 JS 錯誤', errs.length === 0, errs.join(';'));
      } finally {
        await page.evaluate(() => window.__test.pushInteractions([])).catch(() => {});
        for (const n of [...NAMES, 'visx', 'gus', 'tom']) await evt(SIDX(n), CW[n] || tmp, 'SessionEnd').catch(() => {});
        for (const p of state.projects.filter((q) => q.name === 'uitest-T17')) ws.send(JSON.stringify({ t: 'removeProject', id: p.id }));
        await waitS((s) => (s.people.some((p) => [...NAMES, 'visx', 'gus', 'tom'].some((n) => p.id === idOf(n))) ? null : true), 20000).catch(() => {});
        await page.evaluate(() => localStorage.clear()).catch(() => {});
        await page.evaluate(() => window.__scene.exitRoom()).catch(() => {}); await untilIdle().catch(() => {});
        await page.click('#btn-home').catch(() => {}); await sleep(1200);
      }
    }

    // ---- 系統監控造景（園區正中心；見 docs/19-system-monitor.md）----
    {
      const mon = async () => (await snap()).monitor;
      await page.waitForFunction(() => window.__scene.snapshot().monitor?.cpu != null, { timeout: 8000 }).catch(() => {});
      const m0 = await mon(), sM = await snap();
      check('監控：連線後 monitor 有數值，且 0≤cpu、mem≤100，總記憶體 > 0', !!m0 && Number.isFinite(m0.cpu) && Number.isFinite(m0.mem) && m0.cpu >= 0 && m0.cpu <= 100 && m0.mem >= 0 && m0.mem <= 100 && m0.memTotalGB > 0 && m0.memUsedGB >= 0 && m0.memUsedGB <= m0.memTotalGB + 0.05, JSON.stringify(m0));
      check('監控：看板文字含 CPU 與記憶體（例 CPU 37%｜記憶體 62%（9.8/16 GB））', !!m0 && /^CPU \d+%｜記憶體 \d+%（[\d.]+\/[\d.]+ GB）$/.test(m0.label), m0?.label);
      check('監控：位置在園區原點附近，且與每間房子都不重疊（離房子外接圓有空隙）', !!m0 && Math.hypot(m0.x, m0.z) < 1 && sM.houses.every((h) => Math.hypot(h.x - m0.x, h.z - m0.z) - Math.hypot(h.w, h.d) / 2 > 2.6), JSON.stringify([m0?.x, m0?.z]));
      check('監控：全景鏡頭下造景在畫面內（visible=true），水位在 0~1', !!m0 && m0.visible === true && m0.waterLevel >= 0 && m0.waterLevel <= 1, JSON.stringify(m0));
      // 注入假資料（hold：暫時不接受伺服器的新訊息）
      const inject = (msg, hold = true) => page.evaluate((m, h) => window.__scene.setSysinfo(m, { hold: h }), msg, hold);
      const settle = async (pred) => (await waitFor((s) => (pred(s.monitor) ? s.monitor : null), 12000, 200)).r;
      await inject({ t: 'sysinfo', cpu: 10, mem: 25, memUsedGB: 4, memTotalGB: 16 });
      const lo = await settle((m) => Math.abs(m.waterLevel - 0.25) < 0.03 && m.spin > 0 && m.spin < 1.2); // 轉速也要收斂到低檔（目標 0.9），否則先前電腦很忙時起點太高會讓 4 倍比較不可能成立
      await inject({ t: 'sysinfo', cpu: 90, mem: 80, memUsedGB: 12.8, memTotalGB: 16 });
      const hi = await settle((m) => Math.abs(m.waterLevel - 0.8) < 0.03);
      check('監控：注入 mem=25%→水位 0.25；mem=80%→水位 0.8（平滑後收斂）', !!lo && !!hi, JSON.stringify([lo?.waterLevel, hi?.waterLevel]));
      const hi2 = await settle((m) => m.spin > (lo?.spin ?? 0) * 4);
      check('監控：cpu=10% → 90% 後風車轉速明顯變快（≥4 倍）', !!lo && !!hi2 && hi2.spin > lo.spin * 4, JSON.stringify([lo?.spin, hi2?.spin]));
      check('監控：注入後看板文字照假資料（CPU 90%｜記憶體 80%（12.8/16 GB））', hi2?.label === 'CPU 90%｜記憶體 80%（12.8/16 GB）', hi2?.label);
      await sleep(2600); // hold 期間伺服器每 2 秒送新資料，不應蓋掉假資料
      const held = await mon();
      check('監控：hold 期間不接受伺服器的新訊息（假資料維持）', held.cpu === 90 && held.mem === 80, JSON.stringify(held));
      await inject(null);
      const none = await settle((m) => m.spin === 0 && m.waterLevel === 0);
      check('監控：無資料 → 顯示「—」、風車靜止（spin=0）、水位 0', !!none && none.label.includes('—') && none.cpu === null && none.mem === null, JSON.stringify(none));
      await sleep(600);
      check('監控：無資料時持續靜止', (await mon()).spin === 0);
      await inject(null, false); // 解除 hold，之後伺服器的資料又會進來
      const back = await waitFor((s) => (s.monitor.cpu != null ? s.monitor : null), 8000, 200);
      check('監控：解除 hold 後恢復接收伺服器資料', !!back.r && back.r.mem >= 0 && back.r.mem <= 100, JSON.stringify(back.r));
    }

    check('頁面沒有 JS 錯誤', errs.length === 0, errs.join(';'));
  } catch (e) {
    check('測試流程未出例外', false, e.stack || e.message);
  } finally {
    // 清理：結束假 session、移除測試專案、刪暫存資料夾、關瀏覽器、只關自己啟動的伺服器
    try { await hook({ session_id: SID, cwd: dirs[0].dir, event: 'SessionEnd' }); await sleep(300); } catch {}
    for (const p of mine) if (p) ws.send(JSON.stringify({ t: 'removeProject', id: p.id }));
    for (let i = 0; i < 40 && state.projects.some((p) => dirs.some((d) => d.name === p.name)); i++) await sleep(250); // 等移除完成（伺服器每次移除都會重掃休眠對話，機器忙時較慢）
    check('清理：測試專案與假 session 已移除', !state.projects.some((p) => dirs.some((d) => d.name === p.name)) && !state.agents.some((a) => a.id === 'ext:' + SID), JSON.stringify([state.projects.map((p) => p.name), state.agents.map((a) => a.id)]));
    ws.close(); try { await browser?.close(); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    stopOwn();
  }
  console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); stopOwn(); process.exit(1); });
