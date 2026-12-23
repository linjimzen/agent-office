// 方塊像素風檢查（#23）：材質庫規則、資源不成長、人物肢體角度、標示高度、draw call 與幀時間記錄。用法：npm run test:voxel
// 安全邊界：只連 127.0.0.1；自己啟動伺服器在專屬埠（環境變數 VOXEL_TEST_PORT，預設 4833，拒絕 4317），資料與執行期資料夾都用暫存資料夾，結束只關自己啟動的那個。
// 瀏覽器：本機 Edge（找不到預設路徑時讀環境變數 EDGE_PATH）。軟體繪圖（swiftshader）。
const puppeteer = require('puppeteer-core');
const WebSocket = require('ws');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const PORT = Number(process.env.VOXEL_TEST_PORT) || 4833;
if (PORT === 4317) { console.error('拒絕使用 4317（那是使用者的主伺服器）'); process.exit(2); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, total = 0;
const check = (name, ok, extra = '') => { total++; console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };
const findEdge = () => { const hit = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean).find((p) => fs.existsSync(p)); if (!hit) throw new Error('找不到 Edge，請設定 EDGE_PATH'); return hit; };
const ping = () => new Promise((resolve) => { const r = http.get({ host: '127.0.0.1', port: PORT, path: '/' }, (res) => { res.resume(); resolve(res.statusCode === 200); }); r.on('error', () => resolve(false)); r.setTimeout(1500, () => { r.destroy(); resolve(false); }); });
let child = null, browser = null;
const stopOwn = () => { if (child?.pid) spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' }); child = null; };

(async () => {
  if (await ping()) throw new Error(`埠 ${PORT} 已有伺服器在跑；請用 VOXEL_TEST_PORT 換一個埠`);
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) throw new Error('dist 不存在，請先 npm run build');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-voxel-')), DATA = path.join(tmp, 'data'), RUN = path.join(tmp, 'runtime');
  fs.mkdirSync(DATA); fs.mkdirSync(RUN);
  child = spawn(process.execPath, ['server/index.js'], { cwd: ROOT, env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: DATA, AGENT_OFFICE_RUNTIME_DIR: RUN, AGENT_OFFICE_MSG_MIN_MS: '1500' }, stdio: 'ignore' });
  let info = null;
  for (let i = 0; i < 50 && !info; i++) { await sleep(200); try { const j = JSON.parse(fs.readFileSync(path.join(RUN, 'server.json'), 'utf8')); if (j.port === PORT && await ping()) info = j; } catch {} }
  if (!info) { stopOwn(); throw new Error('自己啟動伺服器失敗'); }
  console.log(`伺服器：http://127.0.0.1:${PORT}（本測試自己啟動）`);
  const base = `http://127.0.0.1:${PORT}`;
  const hook = (p) => new Promise((resolve) => { const r = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': info.token } }, (res) => { res.resume(); resolve(res.statusCode); }); r.end(JSON.stringify(p)); });
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: base } });
  let state = null; ws.on('message', (r) => { const m = JSON.parse(r); if (m.t === 'state') state = m; });
  await new Promise((r) => ws.on('open', r)); await sleep(400);
  const names = ['vxa', 'vxb'];
  const dirs = names.map((n) => { const d = path.join(tmp, n); fs.mkdirSync(d); return d; });
  names.forEach((n, i) => ws.send(JSON.stringify({ t: 'addProject', path: dirs[i], name: n })));
  for (let i = 0; i < 60 && !(state && names.every((n) => state.projects.some((p) => p.name === n))); i++) await sleep(250);
  const proj = names.map((n) => state.projects.find((p) => p.name === n));
  if (proj.some((p) => !p)) throw new Error('測試專案登錄失敗');
  const A = proj[0], B = proj[1];
  const W = (n) => { const d = path.join(dirs[0], n); fs.mkdirSync(d, { recursive: true }); return d; };
  const cwd = {}; for (const n of ['amy', 'ben', 'cal', 'dot', 'eve', 'sol']) cwd[n] = W(n);
  const SID = (n) => `voxeltest-${n}-${process.pid}`, ID = (n) => 'ext:' + SID(n);
  const E = (n, event, extra) => hook({ session_id: SID(n), cwd: cwd[n], event, ...extra });
  try {
    browser = await puppeteer.launch({ executablePath: findEdge(), headless: 'new', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], defaultViewport: { width: 1500, height: 850 } });
    const page = await browser.newPage(); const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__scene?.snapshot && window.__scene.snapshot().houses.length >= 2, { timeout: 20000 });
    const snap = () => page.evaluate(() => window.__scene.snapshot());
    const audit = () => page.evaluate(() => window.__scene.audit());
    const waitS = async (fn, ms = 30000) => { const t0 = Date.now(); for (;;) { const s = await snap(); const r = fn(s); if (r) return { s, r }; if (Date.now() - t0 > ms) return { s, r: null }; await sleep(80); } };
    const pe = (s, n) => s.people.find((p) => p.id === ID(n));
    const idle = async () => { await waitS((s) => (s.transition === 'idle' ? s : null), 6000); };

    // ---- 場景設定：amy 桌邊工作（Edit）、ben 工作（Bash）、cal 等你決定（舉手）、dot／eve 閒置（休息區坐沙發）、sol 派出 2 個士兵 ----
    for (const n of ['amy', 'ben', 'cal', 'dot', 'eve', 'sol']) { await E(n, 'SessionStart'); await sleep(30); }
    await E('amy', 'UserPromptSubmit'); await E('amy', 'PreToolUse', { tool: 'Edit' });
    await E('ben', 'UserPromptSubmit'); await E('ben', 'PreToolUse', { tool: 'Bash' });
    await E('cal', 'UserPromptSubmit'); await E('cal', 'Notification', { notification_type: 'permission_prompt' });
    await E('sol', 'UserPromptSubmit'); await E('sol', 'PreToolUse', { tool: 'Read' });
    await E('sol', 'SubagentStart', { agent_id: 'v-1', agent_type: 'Explore' }); await E('sol', 'SubagentStart', { agent_id: 'v-2', agent_type: 'general-purpose' });
    await page.evaluate((pid) => window.__test.setDormant([{ sessionId: 'vdorm-1', projectId: pid, title: 'old one', recent: true }, { sessionId: 'vdorm-2', projectId: pid, title: 'old two', recent: false }]), A.id);
    const set = await waitS((s) => (['amy', 'ben', 'cal', 'sol'].every((n) => pe(s, n)?.zone === 'desk') && ['dot', 'eve'].every((n) => pe(s, n)?.zone === 'rest') && s.soldiers.length === 2 && s.soldiers.every((x) => x.zone === 'at-desk') && pe(s, 'cal').facingCamera ? s : null), 60000);
    check('場景就緒：4 人在桌邊（1 人舉手）、2 人休息區、2 個士兵到位', !!set.r, JSON.stringify(set.s.people.map((p) => [p.id.slice(-12), p.zone])));
    await page.evaluate((id) => window.__scene.enterRoom(id), A.id); await idle(); await sleep(700);

    // ---- 1. 材質庫規則 ----
    const a1 = await audit();
    check('沒有 MeshToonMaterial（掃描主地圖與所有室內場景的所有材質）', !('MeshToonMaterial' in a1.materialTypes) && a1.gradientMaps === 0, JSON.stringify(a1.materialTypes));
    check('沒有發光（emissive）材質、沒有任何燈光、沒有陰影；抗鋸齒關閉、像素比 1', a1.emissive === 0 && a1.lights === 0 && a1.shadowMap === false && a1.antialias === false && a1.pixelRatio === 1, JSON.stringify([a1.emissive, a1.lights, a1.shadowMap, a1.antialias, a1.pixelRatio]));
    check('只用 MeshBasicMaterial（方塊與純色）與 SpriteMaterial（文字牌）', Object.keys(a1.materialTypes).every((k) => ['MeshBasicMaterial', 'SpriteMaterial'].includes(k)), JSON.stringify(a1.materialTypes));
    const pix = a1.textures.filter((t) => t.pixel), lab = a1.textures.filter((t) => !t.pixel);
    check('像素貼圖（材質庫的圖集）：NearestFilter、關 mipmap、sRGB', pix.length >= 1 && pix.every((t) => t.mag === 'nearest' && t.min === 'nearest' && t.mipmaps === false && t.srgb), JSON.stringify(pix));
    check('文字牌貼圖（名牌、泡泡、看板…）沒有套用 NearestFilter（字才不會糊成像素）', lab.length > 5 && lab.every((t) => t.mag !== 'nearest' && t.min !== 'nearest'), `${lab.length} 張；` + JSON.stringify(lab[0]));

    // ---- 2. 人物肢體角度與標示高度 ----
    const s2 = (await waitS((s) => (pe(s, 'amy')?.pose.sitK === 1 ? s : null), 8000)).s;
    const amy = pe(s2, 'amy'), cal = pe(s2, 'cal');
    const near = (a, b, e = 0.06) => Math.abs(a - b) < e;
    check('桌邊工作：腿水平往前（rotation.x≈-π/2）、身體下沉 0.25（坐在椅面上）', amy.zone === 'desk' && amy.pose.legX.every((v) => near(v, -Math.PI / 2)) && near(amy.pose.rigY, -0.25, 0.01), JSON.stringify(amy.pose));
    check('舉手待決：站著（腿 0、不下沉）、兩手舉高（rotation.x≈-2.4）', cal.handsUp === true && cal.pose.legX.every((v) => near(v, 0)) && near(cal.pose.rigY, 0, 0.001) && cal.pose.armX.every((v) => near(v, -2.4, 0.05)), JSON.stringify(cal.pose));
    await E('amy', 'Stop'); // amy 停手：回休息區 0 號位（沙發，坐姿）
    const sofa = await waitS((s) => { const p = pe(s, 'amy'); return p && p.zone === 'rest' && p.action === 'sitting' && p.pose.sitK === 1 ? p : null; }, 40000);
    check('休息區沙發：坐姿（腿水平往前、身體下沉）', !!sofa.r && sofa.r.pose.legX.every((v) => near(v, -Math.PI / 2)) && near(sofa.r.pose.rigY, -0.25, 0.01), JSON.stringify(sofa.r));
    const stand = pe(sofa.s, 'dot'); // 3 號桌以後的休息位是站著
    check('休息區站位：站著（腿 0、不下沉）', stand.zone === 'rest' && stand.action === 'standing' && stand.pose.legX.every((v) => near(v, 0)) && near(stand.pose.rigY, 0, 0.001), JSON.stringify([stand.action, stand.pose]));
    // 走路：新 agent 從門外走進來——腿與手反向擺動（左右腿角度相反且不為 0）
    await E('eve', 'UserPromptSubmit'); await E('eve', 'PreToolUse', { tool: 'Edit' });
    const walk = await waitS((s) => { const p = pe(s, 'eve'); return p && p.walking && Math.abs(p.pose.legX[0]) > 0.15 ? p : null; }, 30000);
    const wp = walk.r;
    check('走路：兩腿角度相反且擺動（|rot|>0.15）、兩手也反向擺動、身體不下沉', !!wp && near(wp.pose.legX[0], -wp.pose.legX[1], 0.01) && Math.abs(wp.pose.legX[0]) > 0.15 && near(wp.pose.armX[0], -wp.pose.armX[1], 0.01) && near(wp.pose.rigY, 0, 0.12), JSON.stringify(wp?.pose));
    const hs = walk.s.people.filter((p) => p.pose);
    check('名牌高於頭頂（每個人：nameY > headTopY + 0.2）、❗高於名牌、泡泡高於名牌', hs.every((p) => p.pose.nameY > p.pose.headTopY + 0.2 && p.pose.bangY > p.pose.nameY), JSON.stringify(hs.map((p) => [p.pose.headTopY.toFixed(2), p.pose.nameY.toFixed(2), p.pose.bangY.toFixed(2)])));
    check('士兵名牌高於士兵頭頂（labelY ≥ 1.5；士兵身高約 1.25）、兩個名牌錯開', walk.s.soldiers.length === 2 && walk.s.soldiers.every((x) => x.labelY >= 1.5) && Math.abs(walk.s.soldiers[0].labelY - walk.s.soldiers[1].labelY) >= 0.35, JSON.stringify(walk.s.soldiers.map((x) => x.labelY)));

    // ---- 3. 資源不成長：反覆切換房間 30 次 ----
    for (const id of [B.id, A.id]) { await page.evaluate(() => window.__scene.exitRoom()); await idle(); await page.evaluate((id) => window.__scene.enterRoom(id), id); await idle(); await sleep(500); } // 先各進一次（第一次繪製才會把貼圖上傳到 GPU）再取基準
    const g0 = (await snap()).gpu, a0 = await audit();
    for (let i = 0; i < 30; i++) {
      await page.evaluate((id) => window.__scene.enterRoom(id), i % 2 ? A.id : B.id); await page.evaluate(() => window.__scene.skipTransition());
      await page.evaluate(() => window.__scene.exitRoom()); await page.evaluate(() => window.__scene.skipTransition());
    }
    await page.evaluate((id) => window.__scene.enterRoom(id), A.id); await idle(); await sleep(800);
    const g1 = (await snap()).gpu, a1b = await audit();
    check('切換房間 30 次：GPU 幾何體／貼圖數不成長', g1.geometries <= g0.geometries + 2 && g1.textures <= g0.textures + 2, JSON.stringify({ g0, g1 }));
    check('切換房間 30 次：材質數不成長、材質庫的共用材質仍在（圖集仍是 1 張像素貼圖）', a1b.materials <= a0.materials + 2 && a1b.textures.filter((t) => t.pixel).length === pix.length, JSON.stringify([a0.materials, a1b.materials]));

    // ---- 4. 資源不成長：反覆重建場景（增減 agent）20 次 ----
    await E('dot', 'UserPromptSubmit');
    const g2 = (await snap()).gpu, a2 = await audit();
    for (let i = 0; i < 20; i++) {
      await E('dot', 'SessionStart'); await waitS((s) => (pe(s, 'dot') ? s : null), 8000);
      await E('dot', 'SessionEnd'); await waitS((s) => (!pe(s, 'dot') ? s : null), 8000);
    }
    await E('dot', 'SessionStart'); await waitS((s) => (pe(s, 'dot')?.zone ? s : null), 20000); await sleep(800);
    const g3 = (await snap()).gpu, a3 = await audit();
    check('增減 agent 20 次（場景重建 20 次）：GPU 幾何體／貼圖數不成長（共用材質庫不被誤釋放）', g3.geometries <= g2.geometries + 6 && g3.textures <= g2.textures + 3, JSON.stringify({ g2, g3 }));
    check('增減 agent 20 次：材質數不成長、頁面沒有 JS 錯誤', a3.materials <= a2.materials + 6 && errs.length === 0, JSON.stringify([a2.materials, a3.materials, errs.slice(0, 2)]));

    // ---- 5. draw call 與幀時間（只記錄；上限用舊粉彩風的量測值當作「不能更差」的底線）----
    const perf = async (name) => page.evaluate(async (name) => {
      const sc = window.__scene, ms = []; let last = performance.now();
      await new Promise((res) => { let n = 0; const f = () => { const t = performance.now(); ms.push(t - last); last = t; if (++n < 40) requestAnimationFrame(f); else res(); }; requestAnimationFrame(f); });
      const s = sc.snapshot(); ms.shift(); ms.sort((a, b) => a - b);
      return { name, calls: s.gpu.calls, triangles: s.gpu.triangles, medianMs: +ms[ms.length >> 1].toFixed(1) };
    }, name);
    const pRoom = await perf('室內（6 人＋2 士兵＋2 睡覺者）');
    await page.evaluate(() => window.__scene.exitRoom()); await idle(); await page.evaluate(() => window.__scene.flyHome()); await sleep(2200);
    const pOver = await perf('主地圖全景');
    console.log('  [記錄] ' + JSON.stringify(pRoom)); console.log('  [記錄] ' + JSON.stringify(pOver));
    check('draw call 不比舊粉彩風差（室內 ≤ 358、全景 ≤ 933；實測遠低於）', pRoom.calls <= 358 && pOver.calls <= 933, JSON.stringify([pRoom.calls, pOver.calls]));
    check('每間房子的 draw call 很少：全景 ≤ 120 個 draw call（含 2 間房子、造景、雲、人物、牌子）', pOver.calls <= 120, String(pOver.calls));
    check('頁面全程沒有 JS 錯誤', errs.length === 0, JSON.stringify(errs.slice(0, 3)));
  } finally {
    try { await browser?.close(); } catch {}
    try { ws.close(); } catch {}
    stopOwn();
  }
  console.log(`\n共 ${total} 項，失敗 ${failed} 項`);
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error('測試腳本出錯：', e); stopOwn(); process.exit(2); });
