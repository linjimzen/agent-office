// 3D 園區：每個專案一棟建築，圍著中央廣場；每個 agent 是建築前的一個小人。
// M4：建築與發光窗戶、小徑與樹、噴水池動畫、小人的手臂與登場動畫、鏡頭飛行。#23 起整個場景是方塊像素風（程式生成的貼圖與材質庫在 voxel.js；見 docs/30-voxel-style.md）。
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import * as V from './voxel.js';

const hue = (s) => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) % 360; return h; };
const hsl = (s, l = 55, sat = 60) => new THREE.Color(`hsl(${hue(s)}, ${sat}%, ${l}%)`);

function labelSprite(text, { color = '#fff', size = 64, bg = null } = {}) {
  const c = document.createElement('canvas');
  const ctx = c.getContext('2d');
  ctx.font = `bold ${size}px "Microsoft JhengHei", sans-serif`;
  const w = Math.ceil(ctx.measureText(text).width) + 40;
  c.width = w; c.height = size + 30;
  ctx.font = `bold ${size}px "Microsoft JhengHei", sans-serif`;
  if (bg) { ctx.fillStyle = bg; ctx.roundRect(0, 0, c.width, c.height, 20); ctx.fill(); }
  ctx.fillStyle = color; ctx.textBaseline = 'middle'; ctx.fillText(text, 20, c.height / 2 + 2);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(V.mat.sprite(tex)); // 文字牌用線性過濾（不是像素貼圖），字才清楚
  sp.scale.set((c.width / c.height) * 1.1, 1.1, 1);
  sp.renderOrder = 10;
  return sp;
}

// 錯誤類型的外觀（外牆牌子與室內人物圖示共用；顏色刻意避開「等你決定」的琥珀色 #ffc233）。見 docs/25-exterior-errors.md
const ERR_STYLE = {
  quota: { label: '額度用完', icon: '⛽', color: '#7b4fd6' },
  login: { label: '需要 /login', icon: '🔑', color: '#1f7ae0' },
  billing: { label: '帳務問題', icon: '💳', color: '#d6336c' },
  other: { label: '其他錯誤', icon: '⚠️', color: '#4b5563' },
};
const ERR_ORDER = ['quota', 'login', 'billing', 'other'];
const errTypeOf = (a) => (a.status !== 'stopped' && a.error ? (ERR_STYLE[a.error.type] ? a.error.type : 'other') : null); // 已停止的 agent（程序已結束）不標錯誤

// ---- 方塊像素風工具：材質、貼圖與方塊幾何都在 voxel.js；這裡只放小工具 ----
const pastel = (s, l = 74, sat = 55) => hsl(s, l, sat);
const put = (parent, mesh, x, y, z) => { mesh.position.set(x, y, z); parent.add(mesh); return mesh; };
const SKY = 0x8fcbf2; // 天空（純色背景＋同色霧）
const hash2 = (i, j) => { let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0; h = Math.imul(h ^ (h >>> 13), 1274126177); return ((h ^ (h >>> 16)) >>> 0) / 4294967296; }; // 格子座標 → 固定的 0~1（地面草色變化用）

// 房子尺寸與室內格局（房子本地座標：+z 是正面，朝向中央廣場）
const HW = 12, HD = 9, WALL_H = 4.4, FLOOR_Y = 0.3, WALL_T = 0.4, DOOR_W = 2.4;
const DESK_XS = [-4.0, -1.3, 1.4], DESK_ZS = [-3.0, 0.0]; // 2 排 × 3 桌；椅子在桌子的 +z 側（人面向後牆）
const FRONT_ROW_Z = 6.4; // 房子外的站位（已停止的 agent、休眠指揮官）：第一排離正面牆 1.9（避開門前台階）

// ---- agent 在室內的位置與走動（房子本地座標；規則見 docs/14-agent-placement.md）----
const WALK_SPEED = 4.0; // 走路速度（世界單位／秒）
const DOOR_OUT = { x: 0, z: 5.6 }, DOOR_IN = { x: 0, z: 3.9 }, CORRIDOR_Z = 2.5; // 門外、門內、前排桌子前的走道
const GAP_XS = [-2.65, 0.05]; // 桌子欄與欄之間的空隙（後排的人從這裡走出來）
const SOFA_LANE_X = 4.25;     // 沙發與咖啡桌之間的走道
const REST_SLOTS = [ // 休息區站位，以桌號對應：0~2 坐沙發（面向 -x）、3~5 站著
  { x: 4.9, z: -2.2, sit: true, yaw: -Math.PI / 2 }, { x: 4.9, z: -1.3, sit: true, yaw: -Math.PI / 2 }, { x: 4.9, z: -0.4, sit: true, yaw: -Math.PI / 2 },
  { x: 3.2, z: 0.7, yaw: -Math.PI / 2 }, { x: 4.6, z: 1.1, yaw: -Math.PI / 2 }, { x: 3.5, z: -3.0, yaw: -Math.PI / 2 },
];
const queueSlot = (k) => ({ x: 2.4 + (k % 3) * 0.95 - Math.floor(k / 6) * 0.5, z: 3.0 + (Math.floor(k / 3) % 2) * 1.0 }); // 候位：休息區旁、門口右側，3 欄 × 2 排
// ---- #7 休眠指揮官的睡覺位置（房子本地座標；規則見 docs/17-sleepers-in-room.md）----
// 第 1 位睡「午睡沙發」（休息區原本咖啡桌的位置，與坐沙發的 idle 位置、站位都至少相隔 1.5），其餘睡左前方「午睡區」的睡袋（一排兩個、後面再一個）。
// 不放在 idle 休息位（REST_SLOTS）、候位區（queueSlot，x≥1.9）、走道（z=2.5、x=4.25）上。yaw：模型頭朝本地 -z，睡袋橫放（頭朝 -x）。
const SLEEP_SPOTS = [
  { spot: 'sofa', lx: 3.35, lz: -1.05, y: 0.62, yaw: 0 },
  { spot: 'mat', lx: -4.5, lz: 3.1, y: 0.13, yaw: Math.PI / 2 },
  { spot: 'mat', lx: -2.4, lz: 3.1, y: 0.13, yaw: Math.PI / 2 },
  { spot: 'mat', lx: -4.5, lz: 3.85, y: 0.13, yaw: Math.PI / 2 },
];
const SLEEP_SCALE = 0.75, SLEEP_MORE = { lx: -2.4, lz: 3.85 }; // 睡覺者縮小比例；「＋N」放在第 4 個睡袋位置（只有 4 位都滿時才需要）
const baseY = (z) => (z <= 4.4 ? FLOOR_Y : z >= 5.6 ? 0 : FLOOR_Y * (1 - (z - 4.4) / 1.2)); // 地板高度：室內 0.3，過門檻慢慢降到 0
const wrapPi = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const cmpAgent = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0); // 座位分配的穩定順序：建立時間，再比 id
const isOut = (p) => p.z > HD / 2 - 0.35; // 在房子外（正面牆之外）
function lane(p) { // 從室內某點走到前排桌子前走道（z=2.5）的路徑，避開桌子與沙發
  if (p.z >= CORRIDOR_Z - 0.1) return [];
  if (p.x > 2.7) return p.z < 0.2 ? [{ x: SOFA_LANE_X, z: p.z }, { x: SOFA_LANE_X, z: CORRIDOR_Z }] : [{ x: p.x, z: CORRIDOR_Z }];
  if (p.z > -0.8) return [{ x: p.x, z: CORRIDOR_Z }];
  const gx = GAP_XS.reduce((b, g) => (Math.abs(g - p.x) < Math.abs(b - p.x) ? g : b));
  return [{ x: gx, z: -1.0 }, { x: gx, z: CORRIDOR_Z }];
}
function buildRoute(A, B) { // 簡單路徑：不處理牆壁避障，但進出一定經過門口，室內沿走道繞開桌子
  const to = { x: B.x, z: B.z };
  if (isOut(A) && isOut(B)) return [to];
  if (isOut(A)) return [DOOR_OUT, DOOR_IN, ...lane(B).reverse(), to];
  if (isOut(B)) return [...lane(A), DOOR_IN, DOOR_OUT, to];
  return [...lane(A), ...lane(B).reverse(), to];
}

// ---- #16 SendMessage 往返動畫：站位、可走性、路徑檢查（房子本地座標；規則見 docs/28-sendmessage.md）----
const CONVERSE_MS = 2500, REPORT_MS = 1600, OUT_MAX_MS = 15000; // 對話停留、回報停留、「走過去」最長等待（逾時就當作到了，避免卡住）
const VISIT_BOUNDS = { x0: -5.2, x1: 5.2, z0: -3.6, z1: 4.4 }; // 室內可站的範圍（牆內側留出身體寬度）
const VISIT_OBSTACLES = [ // 不能站、不能穿過的東西（已含身體寬度的餘量）：桌子、沙發、午睡沙發、飲水機、盆栽、睡袋區
  ...DESK_ZS.flatMap((dz) => DESK_XS.map((dx) => ({ x0: dx - 1.05 - 0.25, x1: dx + 1.05 + 0.25, z0: dz - 0.5 - 0.25, z1: dz + 0.5 + 0.25 }))),
  { x0: 4.3, x1: 5.7, z0: -2.8, z1: 0.2 }, { x0: 2.55, x1: 4.15, z0: -2.6, z1: 0.5 }, { x0: 4.7, x1: 5.9, z0: 1.2, z1: 2.4 }, { x0: 4.35, x1: 6.05, z0: 2.65, z1: 4.35 }, { x0: -5.6, x1: -1.3, z0: 2.7, z1: 4.3 },
];
const visitBlocked = (x, z) => x < VISIT_BOUNDS.x0 || x > VISIT_BOUNDS.x1 || z < VISIT_BOUNDS.z0 || z > VISIT_BOUNDS.z1 || VISIT_OBSTACLES.some((o) => x > o.x0 && x < o.x1 && z > o.z0 && z < o.z1);
function routeStats(from, route, others) { // 路徑長度、是否穿過家具、是否穿過別人（起點與終點附近不算）
  let len = 0, blocked = false, bump = false, prev = from;
  const total = route.reduce((a, q) => { const d = Math.hypot(q.x - prev.x, q.z - prev.z); prev = q; return a + d; }, 0);
  prev = from;
  for (const q of route) {
    const d = Math.hypot(q.x - prev.x, q.z - prev.z), n = Math.max(1, Math.ceil(d / 0.2));
    for (let i = 1; i <= n; i++) {
      const x = prev.x + ((q.x - prev.x) * i) / n, z = prev.z + ((q.z - prev.z) * i) / n, at = len + (d * i) / n;
      if (at > 0.75 && total - at > 0.4) { if (visitBlocked(x, z)) blocked = true; if (others.some((o) => Math.hypot(x - o.x, z - o.z) < 0.5)) bump = true; }
    }
    len += d; prev = q;
  }
  return { len, blocked, bump };
}
// 在收件人 ref 身旁挑一個站位：環繞收件人的多個候選點（半徑 1.15／0.85／0.7，各 16 方向），
// 不能在家具或牆裡、離別人（others）至少 0.85；路徑要不穿家具、不穿別人，再選最短的。都不行就退而求其次（最短）。
function pickVisitSpot(from, ref, others) {
  let best = null;
  for (const rad of [1.15, 0.85, 0.7]) for (let k = 0; k < 16; k++) {
    const a = (k / 16) * Math.PI * 2, c = { x: ref.x + Math.sin(a) * rad, z: ref.z + Math.cos(a) * rad };
    if (visitBlocked(c.x, c.z)) continue;
    const crowded = others.some((o) => Math.hypot(c.x - o.x, c.z - o.z) < 0.85);
    const st = routeStats(from, buildRoute(from, c), others);
    const cost = st.len + (st.blocked ? 40 : 0) + (st.bump ? 25 : 0) + (crowded ? 200 : 0) + (rad < 1 ? 3 : 0) + (rad < 0.8 ? 3 : 0);
    if (!best || cost < best.cost) best = { cost, x: c.x, z: c.z };
  }
  return best ? { x: best.x, z: best.z } : { x: ref.x, z: Math.min(ref.z + 1.0, VISIT_BOUNDS.z1) };
}
const VISIT_AWAY = new Set(['out', 'talk', 'out2', 'report']), VISIT_BUSY = new Set(['out', 'talk', 'out2', 'report', 'back', 'back2']);
const BUBBLE_OF = { out: 'chat', talk: 'chat', out2: 'done', report: 'done' };
// ---- #17 跨房往返：路徑常數（見 docs/29-cross-house.md）----
const EXIT_Z = 7.6, ARC_R = 8.6, WORLD_SPEED = 8.0, OUT_MAX_X_MS = 60000; // 房子本地 z=7.6＝門外（室內場景畫面下緣附近，人從這裡「走出畫面」／「走進來」）；ARC_R＝繞廣場外緣的半徑；世界段小跑步速度；跨房「走過去」最長等待
const EXIT = { x: 0, z: EXIT_Z };
const toWorld = (h, p) => { const c = Math.cos(h.ry), s = Math.sin(h.ry); return { x: h.x + p.x * c + p.z * s, z: h.z - p.x * s + p.z * c }; }; // 房子本地座標 → 世界座標（h.ry＝房子外觀的轉角）
function worldPathOf(hA, hB, off = 0) { // 主地圖上的路徑：A 門外 → 沿 A 的小徑到廣場外緣 → 沿外緣繞到 B → 沿 B 的小徑到 B 門外；off＝這個人走的側位（沿垂直方向偏移，0＝連線中線；弧在半徑 ARC_R+off ≥ 8，不穿進廣場造景）
  const a0 = Math.atan2(hA.z, hA.x), a1 = Math.atan2(hB.z, hB.x), diff = wrapPi(a1 - a0), R = ARC_R + off, at = (a, r = R, tan = 0) => ({ x: Math.cos(a) * r - Math.sin(a) * tan, z: Math.sin(a) * r + Math.cos(a) * tan });
  const dA = toWorld(hA, { x: off, z: EXIT_Z }), dB = toWorld(hB, { x: off, z: EXIT_Z }), neck = (d, a) => { const dr = Math.hypot(d.x, d.z); return dr > R + 0.8 ? [at(a, (dr + R) / 2, off)] : []; }; // 門口端點在門口的側位（本地 x＝off，仍在門寬內）；往廣場走一半時偏到弧線的側位（平滑接回，仍在半徑 ≥ R 處）
  const n = Math.max(1, Math.ceil(Math.abs(diff) / 0.3)), pts = [dA, ...neck(dA, a0), at(a0, R, off)]; // 小徑（沿徑向、偏到側位）接上弧線的起點也帶著側位：兩個側位的人在接弧處仍相距 ≥ 1，不會交叉
  for (let i = 1; i < n; i++) pts.push(at(a0 + (diff * i) / n));
  pts.push(at(a1, R, off), ...neck(dB, a1).reverse(), dB); return pts;
}
const laneOf = (id) => (hue(id) % 2 ? 0.5 : -0.5); // 依發起者 id 雜湊的偏好側位
const segDist = (p, a, b) => { const dx = b.x - a.x, dz = b.z - a.z, l2 = dx * dx + dz * dz, t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0; return { d: Math.hypot(p.x - (a.x + dx * t), p.z - (a.z + dz * t)), t }; };
function nearestSeg(wp, pos) { let best = 0, bd = Infinity; for (let i = 0; i < wp.length - 1; i++) { const { d } = segDist(pos, wp[i], wp[i + 1]); if (d < bd) { bd = d; best = i; } } return best; }
function routeAhead(wp, pos, dest) { const i = nearestSeg(wp, pos); return dest === 'B' ? wp.slice(i + 1) : wp.slice(0, i + 1).reverse(); } // 路徑上「前方」的點：往 B＝後面的點；往 A＝走過的點倒著走
function pathFrac(wp, pos) { const i = nearestSeg(wp, pos); let before = 0, total = 0; wp.forEach((q, k) => { if (k) { const l = Math.hypot(q.x - wp[k - 1].x, q.z - wp[k - 1].z); if (k <= i) before += l; total += l; } }); return total ? Math.min(1, (before + segDist(pos, wp[i], wp[i + 1]).t * Math.hypot(wp[i + 1].x - wp[i].x, wp[i + 1].z - wp[i].z)) / total) : 0; }
function pointAtFrac(wp, f) { let total = 0; for (let k = 1; k < wp.length; k++) total += Math.hypot(wp[k].x - wp[k - 1].x, wp[k].z - wp[k - 1].z); let rem = f * total; for (let k = 1; k < wp.length; k++) { const l = Math.hypot(wp[k].x - wp[k - 1].x, wp[k].z - wp[k - 1].z); if (rem <= l || k === wp.length - 1) { const t = l ? Math.min(1, rem / l) : 0; return { x: wp[k - 1].x + (wp[k].x - wp[k - 1].x) * t, z: wp[k - 1].z + (wp[k].z - wp[k - 1].z) * t }; } rem -= l; } return { ...wp[0] }; }
const BUBBLE_ICON = { chat: '💬', done: '✅' }; // 對話泡泡（不含任何文字內容）；回報那一趟換成 ✅

const STATUS_COLOR = { starting: 0x5b9dff, idle: 0xb8bfd0, working: 0x3ecf8e, waiting: 0xffc233, stopped: 0x555b69 };

// ---- 依工具的工作動畫（#6）：只看工具名稱，不收集任何工具輸入。快照欄位 people[].anim，見 docs/16-tool-animations.md ----
const TOOL_ANIM = { Read: 'reading', Grep: 'reading', Glob: 'reading', Edit: 'typing', Write: 'typing', NotebookEdit: 'typing', Bash: 'terminal', PowerShell: 'terminal', Agent: 'summoning', Task: 'summoning', WebFetch: 'browsing', WebSearch: 'browsing' };
const animForTool = (tool) => TOOL_ANIM[tool] || 'working';
const ANIM_HOLD_MS = 1500; // 工具之間 PostToolUse 到下一個 PreToolUse 的空檔：沿用上一個動畫，避免動畫閃爍
function makeToolProps(g) { // 小道具（平常隱藏）：文件、放大鏡、地球儀（方塊做的）；掛在人物上，不影響座位與走路
  const W = V.mat.world();
  const geo = (key, fn) => V.cache('prop:' + key, () => { const b = new V.Builder({ bottom: true }); fn(b); return b.build(); });
  const sheetG = geo('sheet', (b) => b.box(0, 0, 0, 0.5, 0.05, 0.65, 'pillow'));
  const pageG = geo('page', (b) => b.box(0, 0, 0, 0.5, 0.03, 0.65, 'plate'));
  const rimG = geo('rim', (b) => { for (const [x, y, w, h] of [[0, 0.22, 0.5, 0.07], [0, -0.22, 0.5, 0.07], [-0.22, 0, 0.07, 0.4], [0.22, 0, 0.07, 0.4]]) b.box(x, y, 0, w, h, 0.07, 'plank_dark'); });
  const lensG = geo('lens', (b) => b.box(0, 0, 0, 0.38, 0.38, 0.03, 'glass'));
  const handleG = geo('handle', (b) => b.box(0, 0, 0, 0.08, 0.4, 0.08, 'log'));
  const globeG = geo('globe', (b) => { b.box(0, 0, 0, 0.5, 0.5, 0.5, 'water'); b.box(0.02, 0.05, 0.02, 0.53, 0.18, 0.53, 'grass_a'); b.box(0, 0.22, 0, 0.2, 0.1, 0.2, 'plaster'); });
  const doc = new THREE.Group(); doc.position.set(0, 1.05, 0.75);
  doc.add(new THREE.Mesh(sheetG, W)); const page = put(doc, new THREE.Mesh(pageG, W), 0.25, 0.04, 0);
  const glass = new THREE.Group(); glass.position.set(0.55, 1.2, 0.7);
  glass.add(new THREE.Mesh(rimG, W)); glass.add(new THREE.Mesh(lensG, V.mat.ghost(0.55))); put(glass, new THREE.Mesh(handleG, W), 0, -0.45, 0);
  const globe = new THREE.Mesh(globeG, W); globe.position.set(0, 3.2, 0);
  const props = { doc, page, glass, globe };
  for (const o of Object.values(props).filter((o) => o !== page)) { o.visible = false; g.add(o); }
  return props;
}
function applyToolAnim(p, t, walking) { // 每幀：依 p.anim 擺手臂與道具（只在坐著工作時；其他狀態由原本的邏輯處理）
  const { doc, page, glass, globe } = p.props;
  doc.visible = glass.visible = globe.visible = false;
  p.arms.forEach((a) => { a.rotation.z = 0; });
  if (!p.anim || walking) return 0;
  const [L, R] = p.arms; let bob = 0.04;
  switch (p.anim) {
    case 'reading': // 兩手捧著文件，書頁來回翻
      doc.visible = true; L.rotation.x = R.rotation.x = -1.1; doc.rotation.x = -0.35;
      page.rotation.z = -Math.abs(Math.sin(t * 2.2)) * 2.6; bob = 0.02; break;
    case 'typing': // 兩手快速交替敲鍵盤，身體輕快跳動
      L.rotation.x = -1.15 + Math.sin(t * 26) * 0.4; R.rotation.x = -1.15 - Math.sin(t * 26) * 0.4; bob = 0.1 * Math.abs(Math.sin(t * 13)); break;
    case 'terminal': { // 盯著螢幕，手放在鍵盤上，偶爾（每 2.4 秒）敲一小串
      const burst = (t % 2.4) < 0.7 ? Math.sin(t * 24) * 0.3 : 0; L.rotation.x = -1.0 + burst; R.rotation.x = -1.0 - burst; bob = 0; break; }
    case 'summoning': // 一手高高舉起左右揮動叫人，另一手放下
      L.rotation.x = 0.1; R.rotation.x = -2.9; R.rotation.z = Math.sin(t * 8) * 0.45; bob = 0.12 * Math.abs(Math.sin(t * 8)); break;
    case 'browsing': // 一手拿放大鏡，頭上有轉動的小地球儀
      glass.visible = globe.visible = true; R.rotation.x = -1.35; L.rotation.x = 0.1;
      glass.position.set(0.55, 1.2 + Math.sin(t * 2) * 0.08, 0.7); glass.rotation.z = Math.sin(t * 2.4) * 0.25; globe.rotation.y = t * 2; bob = 0.03; break;
    default: // 'working'：未知工具的預設動畫（原本的擺臂）
      L.rotation.x = Math.sin(t * 9) * 0.9; R.rotation.x = -L.rotation.x; bob = 0.25 * Math.abs(Math.sin(t * 6));
  }
  return bob;
}

// 目前動畫名稱：只有「住在房子裡、坐在桌前、working、沒在走路」才有（其他 null）。有工具就用工具對應動畫；工具空檔沿用上一個 1.5 秒再回預設。
function resolveAnim(p, nowMs, walking) {
  if (!p.house || p.status !== 'working' || walking || p.visitAway || p.goal?.zone !== 'desk' || p.goal.action !== 'working') return null;
  if (p.tool) { p.animName = animForTool(p.tool); p.animAt = nowMs; }
  else if (nowMs - p.animAt > ANIM_HOLD_MS) p.animName = 'working';
  return p.animName;
}


export function createScene(container, { onPickAgent, onPickProject, onPickDormant, onPickMore, onPickDesk, onFollowCancel }) {
  const renderer = new THREE.WebGLRenderer({ antialias: false }); // 方塊像素風：不抗鋸齒、像素比固定 1（邊緣硬、像素不糊）；不開陰影、不用燈光（亮度烘進頂點色）
  renderer.setPixelRatio(1);
  container.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(SKY); // 天空：純色背景＋同色霧
  scene.fog = new THREE.Fog(SKY, 110, 260);
  const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 400);
  camera.position.set(0, 24, 30);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0, 0);
  controls.maxPolarAngle = Math.PI / 2.05;
  controls.enableDamping = true;
  // 室內：固定的俯視斜角鏡頭（從房子正面上方看進來）。所有房子的室內場景共用這一台鏡頭與控制器，進入時重設到預設角度
  const icam = new THREE.PerspectiveCamera(50, 1, 0.1, 200);
  const IPOS = [0, 14.5, 14.5], ITARGET = [0, 0.8, -0.3];
  const icontrols = new OrbitControls(icam, renderer.domElement);
  Object.assign(icontrols, { enableDamping: true, enablePan: false, minDistance: 8, maxDistance: 32, maxPolarAngle: Math.PI / 2.2, enabled: false });
  let roomOff = { x: 0, z: 0 }; // 跟隨走位時室內鏡頭相對預設位置的平移量（#16）
  const resetInterior = () => { icam.position.set(...IPOS); icontrols.target.set(...ITARGET); roomOff = { x: 0, z: 0 }; icontrols.update(); };
  resetInterior();
  // 目前渲染的場景（'overview' 或房子 id）；轉場時用 DOM 遮罩淡出 → 切換 → 淡入（見 docs/21-interior-scenes.md）
  let view = 'overview', target = 'overview', transition = 'idle', fadeTimer = null, afterSwitch = null;
  const FADE_MS = 300;
  const fadeEl = document.createElement('div');
  fadeEl.style.cssText = `position:absolute;inset:0;background:#141826;opacity:0;pointer-events:none;transition:opacity ${FADE_MS}ms ease;z-index:5`;
  container.appendChild(fadeEl);

  // 地面（全部合併成幾個 Mesh、共用同一張圖集）：草地（每格 2×2、三種草色變化）＋ 廣場（方塊鋪石）＋ 噴水池 ＋ 路燈；方塊雲
  const T = new V.Builder();
  const CELL = 2;
  for (let i = -55; i < 55; i++) for (let j = -55; j < 55; j++) {
    const cx = (i + 0.5) * CELL, cz = (j + 0.5) * CELL; if (Math.hypot(cx, cz) > 108 || Math.hypot(cx, cz) < 5.5) continue;
    const h = hash2(i, j), patch = hash2(Math.floor(i / 3) + 99, Math.floor(j / 3) - 7);
    T.top(cx, 0, cz, CELL, CELL, patch > 0.72 ? 'grass_c' : h < 0.5 ? 'grass_a' : 'grass_b');
  }
  for (let i = -8; i < 8; i++) for (let j = -8; j < 8; j++) { // 廣場：半徑 7.3 的方塊盤，外環與內環換鋪石花樣
    const cx = i + 0.5, cz = j + 0.5, r = Math.hypot(cx, cz); if (r > 7.3) continue;
    const ring = (r > 5.4 && r < 6.8) || (r > 2.8 && r < 3.5);
    T.box(cx, 0.15, cz, 1, 0.3, 1, { top: ring ? 'cobble' : (i + j) % 2 ? 'paving_a' : 'paving_b', side: 'cobble' });
  }
  for (let i = -3; i < 3; i++) for (let j = -3; j < 3; j++) { // 噴水池：石頭水盆＋水面
    const cx = i + 0.5, cz = j + 0.5, r = Math.hypot(cx, cz); if (r > 2.3) continue;
    if (r > 1.6) T.box(cx, 0.65, cz, 1, 0.7, 1, { top: 'stone', side: 'cobble' }); else T.top(cx, 0.85, cz, 1, 1, 'water');
  }
  for (let i = 0; i < 5; i++) { // 廣場邊緣的路燈：木桿＋發亮的方燈籠
    const a = (i / 5) * Math.PI * 2 + 0.3, x = Math.cos(a) * 6.5, z = Math.sin(a) * 6.5;
    T.box(x, 1.4, z, 0.16, 2.2, 0.16, { all: 'log', top: 'log_top' }); T.box(x, 2.75, z, 0.5, 0.5, 0.5, 'lamp', 0xffffff, { bottom: true });
  }
  const terrain = T.mesh(); terrain.name = 'terrain'; scene.add(terrain);
  const guest = labelSprite('訪客區', { color: '#5a6b8a', size: 40 }); guest.position.set(0, 1.6, 3.4); guest.scale.multiplyScalar(0.6); scene.add(guest);
  const clouds = (() => { // 雲：白色扁方塊群（全部合併成一個 Mesh），慢慢繞著園區轉
    const C = new V.Builder({ bottom: true });
    for (let i = 0; i < 9; i++) {
      const a = i * 0.7 + 0.4, rad = 45 + (i % 4) * 14, cx = Math.cos(a) * rad, cz = Math.sin(a) * rad, cy = 26 + (i % 3) * 5;
      for (const [dx, dy, dz, w, h, d] of [[0, 0, 0, 7, 1.8, 5], [3.5, -0.2, 1, 5, 1.6, 4], [-3.6, -0.2, -1, 5, 1.6, 4.5], [0.8, 1.4, 0, 4, 1.4, 3], [-1.6, 1.2, 1.4, 3, 1.2, 2.4]]) C.box(cx + dx, cy + dy, cz + dz, w, h, d, 'cloud');
    }
    const m = C.mesh(); m.name = 'clouds'; scene.add(m); return m;
  })();
  // （蝴蝶已移除：用兩片平面圓片當翅膀看起來很假，2026-12-14 依使用者意見拿掉）

  // ---- 系統監控造景（園區正中心）：水塔的水位 = 記憶體、頂端風車轉速 = CPU、看板顯示數字。見 docs/19-system-monitor.md ----
  const mon = { data: null, hold: false, level: 0, spin: 0, angle: 0, label: '', cpuC: new THREE.Color(0x4cd964) };
  const monitorG = new THREE.Group(); scene.add(monitorG); // 世界原點，與噴水池同位置
  const TANK_Y = 1.3, TANK_H = 2.2;
  const levelColor = (v, out = new THREE.Color()) => { // 0~1：綠 → 黃（0.6）→ 紅（0.9 以上）
    const G = [0.30, 0.85, 0.40], Y = [1.0, 0.82, 0.25], Rr = [1.0, 0.33, 0.30];
    const k = v <= 0.6 ? v / 0.6 : Math.min((v - 0.6) / 0.3, 1), a = v <= 0.6 ? G : Y, b = v <= 0.6 ? Y : Rr;
    return out.setRGB(a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k);
  };
  {
    const M = new V.Builder(); // 水塔的固定部分（合併成一個 Mesh）：底座、水塔箍環（兼當水位刻度）、屋頂（階梯狀）、旗桿
    M.box(0, 1.05, 0, 2.0, 0.35, 2.0, { top: 'paving_a', side: 'paving_b' }, 0xffe9c0, { bottom: true });
    for (const y of [TANK_Y, TANK_Y + TANK_H * 0.5, TANK_Y + TANK_H]) M.box(0, y, 0, 1.7, 0.14, 1.7, 'wool', 0xff9d6e, { bottom: true });
    [[2.4, 0], [1.7, 1], [1.0, 2]].forEach(([w, k]) => M.box(0, TANK_Y + TANK_H + 0.3 + k * 0.28, 0, w, 0.28, w, 'shingle', 0xff7a8a, { bottom: true }));
    M.box(0, TANK_Y + TANK_H + 1.15, 0, 0.14, 0.9, 0.14, { all: 'log', top: 'log_top' });
    monitorG.add(M.mesh());
    const G = new V.Builder({ bottom: true }); G.box(0, TANK_Y + TANK_H / 2, 0, 1.6, TANK_H, 1.6, 'glass'); // 玻璃水槽（半透明）
    monitorG.add(new THREE.Mesh(G.build(), V.mat.unique({ transparent: true, opacity: 0.38, depthWrite: false })));
  }
  const WB = new V.Builder({ bottom: true }); WB.box(0, 0, 0, 1.3, 1, 1.3, 'white'); // 水位：單位高度的方塊，用 scale.y 長高、用顏色表示用量
  const monWater = new THREE.Mesh(WB.build(), V.mat.unique({ color: 0x4cd964 })); monWater.position.y = TANK_Y; monitorG.add(monWater);
  const monRotor = new THREE.Group(); monRotor.position.y = TANK_Y + TANK_H + 1.5; monitorG.add(monRotor);
  const rotorMat = V.mat.unique({ color: 0x4cd964 }), rotorMats = [rotorMat]; // 風車：水平旋轉的四片葉子，顏色表示 CPU（四片共用一個材質）
  for (let i = 0; i < 4; i++) {
    const RB = new V.Builder({ bottom: true }); RB.box(0.8, 0, 0, 1.35, 0.1, 0.4, 'white');
    const arm = new THREE.Mesh(RB.build(), rotorMat); arm.rotation.y = (i * Math.PI) / 2; monRotor.add(arm);
  }
  const HB = new V.Builder({ bottom: true }); HB.box(0, 0.05, 0, 0.4, 0.4, 0.4, 'lamp'); monRotor.add(HB.mesh());
  const boardCv = document.createElement('canvas'); boardCv.width = 1024; boardCv.height = 384;
  const boardTex = new THREE.CanvasTexture(boardCv); boardTex.colorSpace = THREE.SRGBColorSpace; boardTex.anisotropy = 4;
  const board = new THREE.Mesh(new THREE.PlaneGeometry(5.6, 2.1), V.mat.textured(boardTex, { side: THREE.DoubleSide, transparent: true })); // 看板：每幀轉向鏡頭
  board.position.y = TANK_Y + TANK_H + 3.45; monitorG.add(board);
  const fmtGB = (n) => (Math.round(n * 10) / 10).toFixed(1).replace(/\.0$/, '');
  const monLabel = (d) => d ? `CPU ${Math.round(d.cpu)}%｜記憶體 ${Math.round(d.mem)}%（${fmtGB(d.memUsedGB)}/${fmtGB(d.memTotalGB)} GB）` : 'CPU —｜記憶體 —';
  function drawBoard(d) { // 兩行大字：上面 CPU／記憶體百分比，下面記憶體用量；顏色跟水位與風車一致
    const x = boardCv.getContext('2d'), W = boardCv.width, H = boardCv.height;
    x.clearRect(0, 0, W, H);
    x.fillStyle = '#1b2233ee'; x.beginPath(); x.roundRect(8, 8, W - 16, H - 16, 48); x.fill();
    x.lineWidth = 10; x.strokeStyle = '#ffd36b'; x.stroke();
    x.textBaseline = 'middle'; x.textAlign = 'center';
    const hex = (v) => '#' + levelColor(v).getHexString();
    const a = 'CPU ' + (d ? Math.round(d.cpu) + '%' : '—'), b = '記憶體 ' + (d ? Math.round(d.mem) + '%' : '—'), gap = 60;
    let fs = 118; // 字要塞得進看板：太寬就縮小字級
    for (; fs > 50; fs -= 4) { x.font = `bold ${fs}px "Microsoft JhengHei", sans-serif`; if (x.measureText(a).width + x.measureText(b).width + gap < W - 150) break; }
    const wa = x.measureText(a).width, wb = x.measureText(b).width, left = (W - (wa + wb + gap)) / 2;
    x.textAlign = 'left'; x.fillStyle = d ? hex(d.cpu / 100) : '#9aa3b8'; x.fillText(a, left, H * 0.36);
    x.fillStyle = d ? hex(d.mem / 100) : '#9aa3b8'; x.fillText(b, left + wa + gap, H * 0.36);
    x.textAlign = 'center'; x.fillStyle = '#ffffff'; x.font = 'bold 100px "Microsoft JhengHei", sans-serif';
    x.fillText(d ? `${fmtGB(d.memUsedGB)} / ${fmtGB(d.memTotalGB)} GB` : '無資料', W / 2, H * 0.72);
    boardTex.needsUpdate = true;
  }
  drawBoard(null); mon.label = monLabel(null);
  function setSysinfo(msg, opts) { // msg：伺服器的 sysinfo 訊息（或 null＝無資料）；opts.hold=true：暫不接受伺服器的新訊息（測試注入假資料用）
    if (opts && 'hold' in opts) mon.hold = !!opts.hold;
    else if (mon.hold) return; // 伺服器來的訊息（沒帶選項）在 hold 時忽略
    const ok = msg && [msg.cpu, msg.mem, msg.memUsedGB, msg.memTotalGB].every(Number.isFinite);
    mon.data = ok ? { cpu: Math.min(100, Math.max(0, msg.cpu)), mem: Math.min(100, Math.max(0, msg.mem)), memUsedGB: msg.memUsedGB, memTotalGB: msg.memTotalGB } : null;
    const label = monLabel(mon.data);
    if (label !== mon.label) { mon.label = label; drawBoard(mon.data); }
  }
  function stepMonitor(dt, t) { // 數值平滑插值：水位、風車轉速逐漸靠近目標
    const d = mon.data, k = 1 - Math.exp(-dt / 0.35);
    const goalLevel = d ? d.mem / 100 : 0, goalSpin = d ? 0.3 + (d.cpu / 100) * 6 : 0; // 有資料時至少慢慢轉；無資料完全靜止
    mon.level += (goalLevel - mon.level) * k; if (Math.abs(goalLevel - mon.level) < 0.001) mon.level = goalLevel;
    mon.spin += (goalSpin - mon.spin) * k; if (Math.abs(goalSpin - mon.spin) < 0.005) mon.spin = goalSpin;
    mon.angle += mon.spin * dt; monRotor.rotation.y = mon.angle;
    const h = Math.max(mon.level * TANK_H, 0.001);
    monWater.scale.y = h; monWater.position.y = TANK_Y + h / 2; monWater.visible = mon.level > 0.004;
    levelColor(mon.level, monWater.material.color);
    const cpuV = d ? d.cpu / 100 : 0; levelColor(cpuV, mon.cpuC); for (const m of rotorMats) m.color.copy(d ? mon.cpuC : new THREE.Color(0xb8bfd0));
    board.rotation.y = Math.atan2(camera.position.x, camera.position.z); // 面向鏡頭（水平轉）
  }
  const RP = new V.Builder(); for (const [x, z, w, d] of [[0, -1.5, 3.1, 0.12], [0, 1.5, 3.1, 0.12], [-1.5, 0, 0.12, 2.9], [1.5, 0, 0.12, 2.9]]) RP.box(x, 0, z, w, 0.04, d, 'white'); // 水波：方形細框，往外擴散變淡
  const ripple = new THREE.Mesh(RP.build(), V.mat.plain(0x9ed0ff, { transparent: true, opacity: 0.6 }));
  ripple.position.y = 0.9; scene.add(ripple);
  const clock = new THREE.Clock();

  const world = new THREE.Group(); scene.add(world); // 會被重建的內容（建築與人物）
  const people = new Map(); // agentId → { group, status, ... }
  const lamps = [];         // 有人等待時閃黃燈的屋頂燈
  const dormants = [];      // 舊版休眠指揮官（站在房外；#7 起不再使用，保留以免動到其他人的程式）
  const sleepers = [];      // #7：睡在室內的休眠指揮官（呼吸、Zzz 動畫與快照用）
  const sleepInfo = new Map(); // projectId → { shown, more, moreGroup }
  const MAX_DORMANT = 4;    // 每間房子最多顯示幾位休眠指揮官，其餘用「+N」表示
  const pickables = [];
  const smokes = [];        // 煙囪的煙
  const treeSway = [];      // （#23 起方塊樹不再搖擺，保留空表）
  const windows = [];       // 建築窗戶（有人時亮燈）
  const houses = new Map(); // projectId → 位置與朝向（鏡頭飛行用）
  // 每間房子有兩部分：houses.get(id).grp＝主地圖上的外觀（實心、永遠不淡出）、.room＝自己的室內場景（.scene）裡的房間，室內原點＝房子中心、座標與房子本地座標相同。
  const rootOf = (o) => { while (o.parent) o = o.parent; return o; };
  function sceneIdOf(o) { // 物件目前在哪個場景：'overview'、房子 id；不在任何場景（已被移除）則 null
    const r = rootOf(o);
    if (r === scene) return 'overview';
    for (const [id, h] of houses) if (h.scene === r) return id;
    return null;
  }
  const camOf = (id) => (id === 'overview' ? camera : icam);
  // 標籤（名牌、徽章、＋N、空房提示…）此刻是否會畫出來：要在「目前渲染的場景」裡，且自己與所有上層都可見
  const labelShown = (sp) => { if (!sp) return null; if (sp.material.visible === false || sceneIdOf(sp) !== view) return false; for (let o = sp; o; o = o.parent) if (!o.visible) return false; return true; };
  const placed = new Map(); // agentId → { pid, x, z, yaw, scene, pinned }：重建場景時保留小人的位置與所在場景（不瞬移）
  const seats = new Map();  // projectId → Map(agentId → 桌號)：座位分配，不因別人進出而改變
  const seen = new Set();   // 已經登場過的小人（只有新來的才播放登場動畫）
  let home = { pos: new THREE.Vector3(0, 24, 30), target: new THREE.Vector3(0, 0, 0) };

  // 釋放舊場景的 GPU 資源。共用資源（圖集貼圖、材質庫的材質、共用的人物／道具幾何；voxel.js 標記 userData.shared）不能釋放，由材質庫統一管理；
  // Sprite 的幾何是 three 內部共用的，也不釋放。其餘（合併的房子幾何、各自的窗戶／煙材質、文字牌貼圖…）都釋放。
  function disposeTree(root) {
    root.traverse((o) => {
      if (o.geometry && !o.isSprite && !o.geometry.userData.shared) o.geometry.dispose();
      for (const m of o.material ? [].concat(o.material) : []) {
        if (m.userData.shared) continue;
        for (const v of Object.values(m)) if (v && v.isTexture && !v.userData.shared) v.dispose();
        m.dispose();
      }
    });
  }
  function rebuild(projects, agents, dormant) {
    for (const h of houses.values()) disposeTree(h.scene); // 舊室內場景
    disposeTree(world);                                    // 舊主地圖內容（房子外觀、造景、廣場訪客、已停止者）
    for (const pr of people.values()) disposeTree(pr.group); // 已從場景移除（placePerson null）的人物也要釋放
    sleepers.length = 0; sleepInfo.clear(); // #7：休眠睡覺者每次重建都重新建立
    for (const [id, pr] of people) if (pr.house) placed.set(id, { pid: pr.projectId, x: pr.pos.x, z: pr.pos.z, yaw: pr.yaw, scene: pr.scene, pinned: pr.pinned });
    const xsave = new Map(); // #17：正在跨房出差的人（家裡、世界、對方房子）：重建後依 visit 與目前座標還原（版面會變，世界段依「走了幾成」重新擺到新路徑上）
    for (const v of visits.values()) {
      const pr = people.get(v.initiatorId);
      if (v.cross && VISIT_BUSY.has(v.phase) && pr?.house) xsave.set(pr.id, { vid: v.id, frame: pr.frame, pos: { ...pr.pos }, yaw: pr.yaw, frac: pr.frame === 'W' && v.wp ? pathFrac(v.wp, pr.pos) : null });
    }
    awayTags.clear(); layoutVer++; // 桌上標示隨舊室內場景一起釋放
    world.clear(); people.clear(); lamps.length = 0; pickables.length = 0; dormants.length = 0; windows.length = 0; houses.clear(); smokes.length = 0; treeSway.length = 0;
    const n = Math.max(projects.length, 1);
    // 環形半徑：相鄰兩棟中心距離至少 18（房子對角線約 15），最小 26（要容納正面前方 3 排人與廣場）
    const R = Math.max(26, n > 1 ? 18 / (2 * Math.sin(Math.PI / n)) : 0);
    home = { pos: new THREE.Vector3(0, 24 + R * 1.05, 14 + R * 1.65), target: new THREE.Vector3(0, 0, 0) };
    addScenery(R, projects.map((_, i) => { const an = (i / n) * Math.PI * 2 - Math.PI / 2; return { x: Math.cos(an) * R, z: Math.sin(an) * R }; }));
    const pinnedBack = [];
    projects.forEach((p, i) => {
      const ang = (i / n) * Math.PI * 2 - Math.PI / 2;
      const cx = Math.cos(ang) * R, cz = Math.sin(ang) * R;
      const grp = new THREE.Group(); grp.position.set(cx, 0, cz); grp.rotation.y = Math.atan2(-Math.cos(ang), -Math.sin(ang)); // 正面（+z）朝向中央廣場
      world.add(grp);

      // ---- 主地圖上的外觀：永遠是實心的（牆、屋頂、門、窗），沒有室內的東西。靜態部分合併成 shell＋roof 兩個 Mesh，窗玻璃另一個（亮度會變）----
      const wallTint = pastel(p.id, 80, 55), roofTint = pastel(p.id + 'r', 56, 46), trimTint = pastel(p.id + 'x', 62, 70);
      const pick = (m) => { m.userData.projectId = p.id; pickables.push(m); return m; }; // 點到房子的任何一部分 → 進入室內場景
      const S = new V.Builder({ yaw: grp.rotation.y }), wy = FLOOR_Y + WALL_H / 2;
      S.box(0, 0.15, 0, HW + 0.6, 0.3, HD + 0.6, { top: 'paving_b', side: 'cobble' });
      S.box(0, wy, -HD / 2 + WALL_T / 2, HW, WALL_H, WALL_T, 'plaster', wallTint);
      S.box(-HW / 2 + WALL_T / 2, wy, 0, WALL_T, WALL_H, HD, 'plaster', wallTint);
      S.box(HW / 2 - WALL_T / 2, wy, 0, WALL_T, WALL_H, HD, 'plaster', wallTint);
      const fz = HD / 2 - WALL_T / 2, segW = HW / 2 - DOOR_W / 2; // 前牆：門口左右兩段＋門上橫樑
      for (const sx of [-1, 1]) S.box(sx * (DOOR_W / 2 + segW / 2), wy, fz, segW, WALL_H, WALL_T, 'plaster', wallTint);
      S.box(0, FLOOR_Y + 2.9 + (WALL_H - 2.9) / 2, fz, DOOR_W, WALL_H - 2.9, WALL_T, 'plaster', wallTint);
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) S.box(sx * (HW / 2), wy, sz * (HD / 2), 0.55, WALL_H, 0.55, { all: 'log', top: 'log_top' }); // 牆角木柱
      S.box(0, FLOOR_Y + 1.35, HD / 2 - 0.1, DOOR_W - 0.3, 2.7, 0.12, { all: 'door' }); // 門板
      S.box(0.5, FLOOR_Y + 1.3, HD / 2 + 0.0, 0.16, 0.16, 0.12, 'lamp'); // 門把
      for (let k = 0; k < 7; k++) S.box(-1.35 + k * 0.45, FLOOR_Y + 3.3, HD / 2 + 0.5, 0.45, 0.16, 1.1, 'wool', k % 2 ? 0xffffff : trimTint); // 門上的條紋遮陽棚
      for (const wx of [-3.6, 3.6]) { // 窗戶：木框＋十字窗櫺＋花箱（玻璃另做一塊，有人在裡面時亮燈，見 lampsUpdate）
        S.box(wx, FLOOR_Y + 2.5, HD / 2, 1.8, 1.8, 0.14, 'plaster', 0xffffff);
        S.box(wx, FLOOR_Y + 2.5, HD / 2 + 0.16, 0.1, 1.4, 0.06, 'plank_dark'); S.box(wx, FLOOR_Y + 2.5, HD / 2 + 0.16, 1.4, 0.1, 0.06, 'plank_dark');
        S.box(wx, FLOOR_Y + 1.45, HD / 2 + 0.3, 1.9, 0.32, 0.45, 'plank_dark');
        [0xff8fb1, 0xffd45e, 0xff8fb1, 0xffffff].forEach((col, f) => { S.box(wx - 0.7 + f * 0.46, FLOOR_Y + 1.68, HD / 2 + 0.3, 0.2, 0.2, 0.2, 'leaf'); S.box(wx - 0.7 + f * 0.46, FLOOR_Y + 1.86, HD / 2 + 0.3, 0.26, 0.2, 0.26, 'petal', col, { bottom: true }); });
      }
      for (const bx of [-5.2, 5.2]) { // 牆角灌木（方塊葉堆）＋一朵花
        S.box(bx, 0.55, HD / 2 + 0.5, 1.5, 1.1, 1.5, 'leaf'); S.box(bx, 1.25, HD / 2 + 0.5, 0.9, 0.4, 0.9, 'leaf'); S.box(bx + 0.3, 1.1, HD / 2 + 1.28, 0.22, 0.22, 0.12, 'petal', 0xff7aa8);
      }
      S.box(0, 0.11, HD / 2 + 0.75, 3.4, 0.22, 1.1, 'paving_b');
      S.box(3.4, 6.5, -1.5, 0.9, 2.0, 0.9, { all: 'brick', top: 'cobble' }, 0xffe3cf); // 煙囪
      const L = R - 7 - (HD / 2 + 1.3); // 從廣場通到門口的小徑（石板路，比草地高一點點；連線貼在它上面）
      for (let z = HD / 2 + 1.3; z < HD / 2 + 1.3 + L - 0.01; z += 1.2) { const len = Math.min(1.2, HD / 2 + 1.3 + L - z); S.box(0, 0.04, z + len / 2, 2.4, 0.08, len, { top: 'path', side: 'path' }); }
      const shell = S.mesh(); shell.name = 'shell'; grp.add(shell); pick(shell);
      const Rf = new V.Builder({ yaw: grp.rotation.y, bottom: true }); // 階梯狀屋頂（四角錐的方塊版）：5 層，一層比一層小
      [[12.6, 9.4], [10.2, 7.5], [7.8, 5.6], [5.4, 3.7], [3.0, 1.8]].forEach(([w, d], k) => Rf.box(0, FLOOR_Y + WALL_H + 0.34 + k * 0.68, 0, w, 0.68, d, 'shingle', roofTint));
      const roof = Rf.mesh(); roof.name = 'roof'; grp.add(roof); pick(roof);
      const Pn = new V.Builder({ yaw: grp.rotation.y });
      for (const wx of [-3.6, 3.6]) Pn.box(wx, FLOOR_Y + 2.5, HD / 2 + 0.09, 1.4, 1.4, 0.1, 'glass');
      const wmat = V.mat.unique({ color: 0x6f8fb4 }); windows.push({ mat: wmat, projectId: p.id });
      pick(put(grp, new THREE.Mesh(Pn.build(), wmat), 0, 0, 0));
      for (let k = 0; k < 3; k++) { // 煙囪冒出的煙（方塊，動畫在 animation loop）
        const puff = new THREE.Mesh(V.cache('puff', () => new V.Builder({ bottom: true }).box(0, 0, 0, 0.8, 0.8, 0.8, 'cloud').build()), V.mat.unique({ transparent: true, opacity: 0.8 }));
        puff.position.set(3.4, 8.0, -1.5); grp.add(puff); smokes.push({ m: puff, ph: k / 3, x: 3.4, z: -1.5, y: 8.0 });
      }
      const lamp = new THREE.Mesh(V.cache('roofLamp', () => new V.Builder({ bottom: true }).box(0, 0, 0, 0.9, 0.9, 0.9, 'white').build()), V.mat.plain(0x777777)); // 屋頂燈：有人等你決定時閃黃光
      lamp.position.y = FLOOR_Y + WALL_H + 3.4 + 0.45; grp.add(lamp); lamps.push({ lamp, projectId: p.id });

      // ---- 室內：自己的場景（桌子、休息區、人物…）；主地圖看不到，進入該房子時才渲染 ----
      const { iscene, room, desks } = buildInterior(p, wallTint);
      const house = { name: p.name, x: cx, z: cz, ry: grp.rotation.y, ux: -Math.cos(ang), uz: -Math.sin(ang), grp, room, scene: iscene, desks, roof }; // ux,uz：從房子指向廣場中心的單位向量
      houses.set(p.id, house);
      const label = labelSprite(p.name, { size: 56, bg: '#12151ccc' }); label.position.y = 10.4; grp.add(label); house.nameSp = label;
      house.waiting = 0; house.waitSp = null; // 外牆「等你決定」標示（#10）：由 exteriorUpdate 依等待人數建立／更新／移除
      house.iaSp = null; house.iaN = 0; house.rowSps = []; // 外牆「互動進行中」（#17）：與錯誤牌子同一列
      house.errSps = []; house.errSig = ''; // 外牆錯誤標示（#12）：每個錯誤類型一塊牌子
      const exGrp = new THREE.Group(); exGrp.position.y = NAME_Y + NAME_HALF_H + 0.05; grp.add(exGrp); house.exGrp = exGrp; // 牌子群組：原點＝房名牌上緣；整組依距離放大（最小螢幕尺寸），往上長，不會壓到房名牌
      const myDormant = dormant.filter((d) => d.projectId === p.id);
      if (!agents.some((a) => a.projectId === p.id) && !myDormant.length) { // 完全空的辦公室：提示怎麼建立 agent
        const hint = labelSprite('點房子進入', { color: '#9ec5ff', size: 44, bg: '#12151caa' }); hint.position.set(0, 1.0, FRONT_ROW_Z - 0.4); hint.scale.multiplyScalar(0.7); grp.add(hint); house.hint = hint;
      }

      // 活著的 agent（UI 與外部 session）住在室內場景，位置由 retarget() 決定；已停止的留在主地圖的房子前面（第一排）
      const mineA = agents.filter((a) => a.projectId === p.id);
      const attach = (a, k, pos) => {
        const person = makePerson(a, k), sv = placed.get(a.id);
        const st = sv && sv.pid === p.id ? sv : { x: pos.x, z: pos.z, yaw: 0 };
        Object.assign(person, { house, projectId: p.id, pos: { x: st.x, z: st.z }, yaw: st.yaw, goal: null, route: [], moving: false, baseY: baseY(st.z), scene: null, pinned: false });
        person.group.position.set(st.x, person.baseY, st.z); person.group.rotation.y = st.yaw;
        people.set(a.id, person); personTo(person, a.status === 'stopped' ? 'overview' : p.id);
        if (sv && sv.pid === p.id && sv.pinned) { person.pinned = true; pinnedBack.push([person, sv.scene]); }
      };
      const stoppedHere = mineA.filter((a) => a.status === 'stopped').sort(cmpAgent);
      mineA.filter((a) => a.status !== 'stopped').forEach((a, k) => attach(a, k, { x: ((hue(a.id) % 5) - 2) * 0.7, z: FRONT_ROW_Z })); // 新來的從門外走進來
      stoppedHere.forEach((a, k) => attach(a, k, { x: (k - (stoppedHere.length - 1) / 2) * 2.2, z: FRONT_ROW_Z }));
      buildSleepers(room, p.id, myDormant); // #7：休眠指揮官睡在室內（沙發／睡袋），最多 4 位加「＋N」
    });
    for (const [id, sv] of xsave) restoreTrip(id, sv);
    for (const [person, sc] of pinnedBack) personTo(person, sc === null || sc === 'overview' || houses.has(sc) ? sc : person.scene); // 被指定在某個場景的人（placePerson）重建後仍在那裡
    // 訪客區：不屬於任何已登錄專案的外部 session，站在廣場上
    const visitors = agents.filter((a) => !a.projectId);
    visitors.forEach((a, k) => {
      const person = makePerson(a);
      const ang = (k / Math.max(visitors.length, 1)) * Math.PI * 2 + Math.PI / 2;
      person.group.position.set(Math.cos(ang) * 4.6, 0.3, Math.sin(ang) * 4.6); // 站在廣場上（石面高 0.3）
      person.group.rotation.y = Math.atan2(-Math.cos(ang), -Math.sin(ang));
      Object.assign(person, { scene: null, pinned: false }); people.set(a.id, person); personTo(person, 'overview');
    });
    for (const id of [...placed.keys()]) if (!people.has(id)) placed.delete(id);
    for (const [id, s] of soldiers) if (!attachSoldier(s)) soldiers.delete(id); // 士兵模型隨重建消失，依表重新掛回房子室內
    if (target !== 'overview' && !houses.has(target)) target = 'overview'; // 正在看或正要進入的房子不在了：目標改回主地圖（排隊的動作會自己檢查房子還在不在）
    if (view !== 'overview' && !houses.has(view)) switchView('overview'); // 正在看的房子不在了：直接回主地圖（controls 重新啟用）
    lampsUpdate(agents);
  }

  // 一間房子的室內場景：獨立的背景；原點＝房子中心，座標與房子本地座標相同（人物的位置不必轉換）。
  // 靜態的東西（地面、牆、地板、家具）全部合併成一個 Mesh（頂點色烘好面向亮度），只有桌上的名牌小物件與「＋」是分開的。
  function buildInterior(p, wallTint) {
    const iscene = new THREE.Scene();
    iscene.background = new THREE.Color(SKY);
    const room = new THREE.Group(); iscene.add(room);
    const B = new V.Builder();
    const chairTint = pastel(p.id + 'c', 66, 60);
    for (let i = -9; i < 9; i++) for (let j = -8; j < 10; j++) { // 門外的地面（人物從門口進出的地方）：草地
      const cx = (i + 0.5) * 2, cz = (j + 0.5) * 2 + 2; if (Math.hypot(cx, cz - 2) > 17.4) continue;
      B.top(cx, 0, cz, 2, 2, hash2(i, j) < 0.5 ? 'grass_a' : 'grass_b');
    }
    for (let z = HD / 2 + 1.3; z < HD / 2 + 9.3; z += 1.2) B.box(0, 0.04, z + 0.6, 2.4, 0.08, 1.2, { top: 'path', side: 'path' });
    B.box(0, 0.15, 0, HW + 0.6, 0.3, HD + 0.6, { top: 'paving_b', side: 'cobble' });
    const fw = (HW - 0.2) / 12, fd = (HD - 0.2) / 9;
    for (let i = 0; i < 12; i++) for (let j = 0; j < 9; j++) B.top(-(HW - 0.2) / 2 + (i + 0.5) * fw, FLOOR_Y + 0.02, -(HD - 0.2) / 2 + (j + 0.5) * fd, fw, fd, (i + j) % 2 ? 'floor_a' : 'floor_b'); // 木地板（兩種拼法交錯）
    const wy = FLOOR_Y + WALL_H / 2; // 後牆與左右牆；沒有前牆（鏡頭從正面看進來）
    B.box(0, wy, -HD / 2 + WALL_T / 2, HW, WALL_H, WALL_T, 'plaster', wallTint);
    B.box(-HW / 2 + WALL_T / 2, wy, 0, WALL_T, WALL_H, HD, 'plaster', wallTint);
    B.box(HW / 2 - WALL_T / 2, wy, 0, WALL_T, WALL_H, HD, 'plaster', wallTint);
    for (const sx of [-1, 1]) B.box(sx * HW / 2, wy, -HD / 2, 0.55, WALL_H, 0.55, { all: 'log', top: 'log_top' }); // 後面兩根牆角木柱
    B.box(0, FLOOR_Y + 0.03, HD / 2 - 0.2, DOOR_W + 0.6, 0.06, 0.5, 'plank_dark'); // 門檻
    B.box(0, 0.11, HD / 2 + 0.75, 3.4, 0.22, 1.1, 'paving_b'); // 門前台階
    const desks = [];
    DESK_ZS.forEach((dz, r) => DESK_XS.forEach((dx, c) => { // 辦公桌 2 排 × 3 桌（桌面高 0.96，椅子座面高 0.45：坐下時大腿剛好在桌下）
      const y0 = FLOOR_Y;
      B.box(dx, y0 + 0.9, dz, 2.1, 0.12, 1.0, 'plank');
      for (const sx of [-0.9, 0.9]) B.box(dx + sx, y0 + 0.42, dz, 0.12, 0.84, 0.9, 'plank_dark');
      B.box(dx, y0 + 1.5, dz - 0.25, 0.86, 0.62, 0.08, 'stone', 0x3a4256); B.box(dx, y0 + 1.5, dz - 0.2, 0.7, 0.46, 0.02, 'screen'); // 螢幕：深色外殼＋亮的畫面
      B.box(dx, y0 + 1.08, dz - 0.25, 0.14, 0.2, 0.14, 'stone', 0x8d93a6);
      B.box(dx, y0 + 0.99, dz + 0.15, 0.6, 0.04, 0.22, 'keyboard');
      B.box(dx, y0 + 0.38, dz + 1.0, 0.75, 0.14, 0.75, 'wool', chairTint); // 椅子：座面＋椅背＋椅腳
      B.box(dx, y0 + 0.9, dz + 1.38, 0.75, 0.75, 0.12, 'wool', chairTint);
      B.box(dx, y0 + 0.155, dz + 1.0, 0.14, 0.31, 0.14, { all: 'log', top: 'log_top' });
      desks.push({ index: r * DESK_XS.length + c, lx: dx, lz: dz, ...makeDeskExtras(room, dx, dz, p.id, r * DESK_XS.length + c) });
    }));
    B.box(4.4, FLOOR_Y + 0.04, -1.3, 3.0, 0.04, 5.4, 'wool', 0xffc9dc); // 休息區地毯
    B.box(5.0, FLOOR_Y + 0.195, -1.3, 1.2, 0.39, 2.8, 'fabric', 0x9fb7f5); B.box(5.0, FLOOR_Y + 0.42, -1.3, 0.9, 0.06, 2.4, 'fabric', 0xb6c8f8); // 沙發：座面（頂 0.45）＋坐墊
    B.box(5.6, FLOOR_Y + 0.7, -1.3, 0.3, 1.0, 2.8, 'fabric', 0x8aa5ee);
    for (const sz of [-1.4, 1.4]) B.box(5.0, FLOOR_Y + 0.4, -1.3 + sz, 1.2, 0.8, 0.3, 'fabric', 0x8aa5ee);
    buildSleepFurniture(B); // #7：午睡沙發（原咖啡桌的位置）與左前方午睡區睡袋
    B.box(4.3, FLOOR_Y + 1.15, -HD / 2 + WALL_T + 0.25, 2.2, 2.3, 0.5, { '+z': 'books', all: 'plank_dark' }); // 書架（正面是排滿書的格子）
    B.box(5.3, FLOOR_Y + 0.75, 1.8, 0.8, 1.5, 0.8, 'metal'); B.box(5.3, FLOOR_Y + 1.75, 1.8, 0.5, 0.5, 0.5, 'water'); // 飲水機
    B.box(5.2, FLOOR_Y + 0.3, 3.5, 0.7, 0.6, 0.7, { all: 'brick', top: 'soil' }, 0xffe3cf); B.box(5.2, FLOOR_Y + 1.05, 3.5, 1.1, 0.9, 1.1, 'leaf'); B.box(5.2, FLOOR_Y + 1.75, 3.5, 0.7, 0.5, 0.7, 'leaf'); // 盆栽
    B.box(0, FLOOR_Y + 0.04, 3.7, 2.0, 0.04, 1.2, 'doormat', 0xff9d6e); // 門口地墊
    DESK_XS.forEach((dx, i) => B.box(dx, FLOOR_Y + 3.0, -HD / 2 + WALL_T + 0.04, 1.3, 0.9, 0.06, ['paint_a', 'paint_b', 'paint_c'][i])); // 後牆掛畫
    const furniture = B.mesh(); furniture.name = 'room'; room.add(furniture);
    return { iscene, room, desks };
  }

  // 外圍的樹等造景：位置固定（用編號算，不是亂數），在建築外側；全部合併成一個 Mesh（樹不再搖擺——方塊樹站得直直的）
  function addScenery(R, spots) {
    const tooClose = (x, z, rad) => spots.some((h) => { // 避開房子與通往廣場的小徑
      if (Math.hypot(x - h.x, z - h.z) < rad + 6) return true;
      const dx = -h.x, dz = -h.z, l2 = dx * dx + dz * dz, t = Math.max(0, Math.min(1, ((x - h.x) * dx + (z - h.z) * dz) / l2));
      return Math.hypot(x - (h.x + dx * t), z - (h.z + dz * t)) < rad + 1.6;
    });
    const SB = new V.Builder();
    const log = { all: 'log', top: 'log_top' };
    for (let i = 0; i < 44; i++) {
      const ang = i * 2.399963 + 0.4, rad = R + 9 + ((i * 37) % 30);
      const x = Math.cos(ang) * rad, z = Math.sin(ang) * rad; if (tooClose(x, z, 1.5)) continue;
      const k = 0.85 + ((i * 17) % 10) / 14, kind = i % 4; // 0 松樹、1 櫻花樹、其他 橡樹
      const th = 2.2 * k; // 樹幹高
      SB.box(x, th / 2, z, 0.64 * k, th, 0.64 * k, log);
      if (kind === 0) { // 松樹：越往上越小的四層
        [[3.0, 1.1, 0], [2.3, 1.1, 1], [1.6, 1.1, 2], [0.9, 1.1, 3]].forEach(([w, h, n]) => SB.box(x, th + (n * 1.0 + 0.55) * k, z, w * k, h * k, w * k, 'leaf_dark'));
      } else { // 橡樹／櫻花樹：方塊樹冠（大塊＋上面一小塊＋兩側凸出）
        const tint = kind === 1 ? 0xf7a8c4 : kind === 2 ? 0xffffff : 0xd9f5c8;
        SB.box(x, th + 1.2 * k, z, 3.2 * k, 2.4 * k, 3.2 * k, 'leaf', tint); SB.box(x, th + 2.8 * k, z, 2.0 * k, 1.0 * k, 2.0 * k, 'leaf', tint);
        SB.box(x + 1.9 * k, th + 0.9 * k, z + 0.4 * k, 1.2 * k, 1.2 * k, 1.2 * k, 'leaf', tint); SB.box(x - 1.8 * k, th + 1.0 * k, z - 0.5 * k, 1.1 * k, 1.1 * k, 1.1 * k, 'leaf', tint);
      }
    }
    const colors = [0xff8fb1, 0xffd45e, 0xffffff, 0xb7a6ff, 0xff9d6e];
    for (let i = 0; i < 120; i++) { // 野花
      const ang = i * 2.399963 * 1.7 + 1, rad = 9 + ((i * 29) % (R + 28)), x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (tooClose(x, z, 0.4) || rad < 8) continue;
      SB.box(x, 0.2, z, 0.1, 0.4, 0.1, 'leaf'); SB.box(x, 0.5, z, 0.3, 0.2, 0.3, 'petal', colors[i % 5], { bottom: true });
    }
    for (let i = 0; i < 14; i++) { // 灌木與石頭
      const ang = i * 2.399963 * 2.3 + 2, rad = 10 + ((i * 41) % (R + 22)), x = Math.cos(ang) * rad, z = Math.sin(ang) * rad;
      if (tooClose(x, z, 1.2) || rad < 9) continue;
      if (i % 3 === 0) { SB.box(x, 0.35, z, 1.4, 0.7, 1.1, 'cobble'); SB.box(x + 0.2, 0.85, z, 0.8, 0.4, 0.7, 'cobble'); } else { SB.box(x, 0.5, z, 1.6, 1.0, 1.6, 'leaf'); SB.box(x, 1.15, z, 1.0, 0.4, 1.0, 'leaf'); }
    }
    const m = SB.mesh(); m.name = 'scenery'; world.add(m);
  }

  // ---- 桌子：名牌與小物件（有主人）／「＋」（真正無主、只在室內視角顯示；點了開建立 Agent，帶桌號）----
  // 規則見 docs/15-empty-seat-create.md。這些都是桌子上的獨立物件，不影響 agent 位置與動作邏輯。
  function makeDeskExtras(room, dx, dz, projectId, index) {
    const d = new THREE.Group(); d.position.set(dx, FLOOR_Y, dz); room.add(d); // 桌子的座標原點（只放名牌、小物件與「＋」；桌椅本體在合併的室內 Mesh 裡）
    const plus = labelSprite('＋', { color: '#ffffff', size: 110, bg: '#ff7aa8dd' }); plus.position.set(0, 2.3, 0.25); plus.scale.multiplyScalar(0.55); plus.visible = false;
    plus.userData.emptyDesk = { projectId, index }; pickables.push(plus); d.add(plus);
    const deco = new THREE.Group(); deco.visible = false; d.add(deco); // 名牌座＋杯子＋小盆栽（有主人時才出現）
    deco.add(new THREE.Mesh(V.cache('deskDeco', () => {
      const b = new V.Builder({ bottom: true });
      b.box(0, 1.08, 0.42, 0.7, 0.2, 0.06, 'plate'); b.box(0, 1.0, 0.42, 0.1, 0.05, 0.06, 'plank_dark'); // 桌前的名牌板
      b.box(0.75, 1.06, 0.1, 0.18, 0.2, 0.18, 'wool', 0xff8fb1); // 杯子
      b.box(-0.8, 1.04, -0.1, 0.22, 0.16, 0.22, { all: 'brick', top: 'soil' }, 0xffe3cf); b.box(-0.8, 1.2, -0.1, 0.26, 0.2, 0.26, 'leaf'); // 小盆栽
      return b.build();
    }), V.mat.world()));
    return { plus, deco, plate: null, plateFor: '' };
  }
  function claimPreferredDesks(alive, seat, used) { // 新來且指定了桌號、桌子還空著的人：先領那張桌；否則照一般規則（最小空桌）
    for (const a of alive.filter((x) => !seat.has(x.id) && Number.isInteger(x.preferredDesk)).sort(cmpAgent)) {
      if (a.preferredDesk >= 0 && a.preferredDesk < DESK_XS.length * DESK_ZS.length && !used.has(a.preferredDesk)) { seat.set(a.id, a.preferredDesk); used.add(a.preferredDesk); }
    }
  }
  function refreshDeskDecor(agents) { // 桌主在（不論人在哪）就有名牌與小物件；沒有主人就收起來
    for (const [pid, h] of houses) {
      const seat = seats.get(pid) ?? new Map();
      for (const d of h.desks) {
        const ownerId = [...seat].find(([, i]) => i === d.index)?.[0], owner = ownerId && agents.find((a) => a.id === ownerId);
        const text = owner ? owner.name : '';
        if (d.plateFor !== text) {
          if (d.plate) { d.deco.remove(d.plate); d.plate.material.map.dispose(); d.plate.material.dispose(); d.plate = null; }
          if (text) { d.plate = labelSprite(text.length > 12 ? text.slice(0, 11) + '…' : text, { size: 40, color: '#4a3a5c', bg: '#fff8e8ee' }); d.plate.position.set(0, 1.62, 0.45); d.plate.scale.multiplyScalar(0.5); d.deco.add(d.plate); }
          d.plateFor = text;
        }
        d.deco.visible = !!owner;
      }
    }
  }
  function updateDeskPlus() { // 「＋」只要桌子無主就顯示（它在室內場景裡，只有進入那間房子才看得到、點得到）
    for (const [pid, h] of houses) {
      const seat = seats.get(pid), taken = new Set(seat ? seat.values() : []);
      for (const d of h.desks) d.plus.visible = !taken.has(d.index);
    }
  }
  function deskSnapshot(d, empty, pid) { // plus.visible：此刻畫面上看得到「＋」（要正在看這間房子）；sx/sy 用室內鏡頭投影
    const v = d.plus.getWorldPosition(new THREE.Vector3()).project(icam), r = renderer.domElement.getBoundingClientRect();
    const sx = r.left + ((v.x + 1) / 2) * r.width, sy = r.top + ((1 - v.y) / 2) * r.height; // 頁面（viewport）座標：測試直接拿來點
    return { emptySeat: empty, hasPlate: !!d.deco.visible, plus: { visible: !!d.plus.visible && view === pid, sx, sy } };
  }

  // 方塊人物（頭 8×8×8、身 8×12×4、手腳 4×12×4 像素，1 像素＝0.07；站著約 2.24 高）。
  // 結構：g（位置、轉向、縮放、浮動；名牌等標示與光環掛這裡）→ rig（坐下時整個往下沉）→ 身體（頭＋頭髮＋身體，不動）、兩隻手（pivot 在肩）、兩條腿（pivot 在髖）；
  // 旋轉 pivot 就是動畫：手 rotation.x 負＝往前舉，腿 rotation.x＝-π/2 是坐姿（大腿水平往前）。
  const SIT_DROP = 0.25; // 坐下時 rig 下沉量（髖關節從 0.84 降到 0.59＝椅面 0.45＋半個大腿厚 0.14）
  const RING_GEO = () => V.cache('ring', () => { const b = new V.Builder(); for (const [x, z, w, d] of [[0, -0.72, 1.5, 0.1], [0, 0.72, 1.5, 0.1], [-0.72, 0, 0.1, 1.34], [0.72, 0, 0.1, 1.34]]) b.box(x, 0.07, z, w, 0.06, d, 'white'); return b.build(); }); // 腳下的方形光環（狀態顏色）
  function makePerson(a, k = 0) {
    const g = new THREE.Group(), rig = new THREE.Group(); g.add(rig);
    const external = a.kind === 'external', stopped = a.status === 'stopped', ghost = external || stopped; // 外部／已停止：半透明
    const shirt = external ? 0xb9c3d9 : stopped ? 0x8d93a6 : a.role ? V.shirtColor(hue(a.role)) : 0xa9c4ee;
    const parts = V.personParts({ kind: 'civil', shirt, hair: V.hairColor(hue(a.name || 'x')) });
    const bodyMat = ghost ? V.mat.ghost(external ? 0.5 : 0.65) : V.mat.world();
    rig.add(new THREE.Mesh(parts.body, bodyMat));
    const mkLimb = (geo, x, y) => { const pv = new THREE.Group(); pv.position.set(x, y, 0); pv.add(new THREE.Mesh(geo, bodyMat)); rig.add(pv); return pv; };
    const arms = [-1, 1].map((sd) => mkLimb(parts.arm, sd * V.BODY.armX, V.BODY.shoulderY)); // 手臂：從肩膀轉動（工作中會擺動）
    const legs = [-1, 1].map((sd) => mkLimb(parts.leg, sd * V.BODY.hipX, V.BODY.hipY));       // 腿：從髖關節轉動（走路擺動、坐下時往前平舉）
    const headTop = new THREE.Object3D(); headTop.position.y = V.BODY.legH + V.BODY.torsoH + V.BODY.headS; rig.add(headTop); // 頭頂的量測點（測試用）
    const ring = new THREE.Mesh(RING_GEO(), V.mat.plain(STATUS_COLOR[a.status] || 0xb8bfd0)); g.add(ring);
    const shortName = a.name.length > 14 ? a.name.slice(0, 13) + '…' : a.name;
    const name = labelSprite(shortName, { size: 44, bg: '#12151caa' }); name.position.y = 2.75 + (k % 2) * 0.6; name.scale.multiplyScalar(0.6); g.add(name); // 同一排的名牌交錯高度，避免互相蓋住
    const bang = labelSprite('!', { color: '#ffc233', size: 90 }); bang.position.y = 3.6; bang.scale.multiplyScalar(0.7); bang.visible = a.status === 'waiting'; g.add(bang);
    const queue = labelSprite('候位', { color: '#ffd27a', size: 60, bg: '#12151ccc' }); queue.position.y = 4.4; queue.scale.multiplyScalar(0.5); queue.visible = false; g.add(queue); // 超過 6 個 agent 時沒有桌子，頭上標示「候位」
    g.traverse((o) => { o.userData.agentId = a.id; });
    pickables.push(g);
    const subs = new Map(); // 士兵不再掛在指揮官身上，改由 syncSoldiers 管理（見下方「士兵」區塊）；保留空表讓動畫迴圈不必改
    const badgeText = `士兵 ×${a.subagents.length}`; let badgeSp = null;
    if (a.subagents.length) { // 指揮官派出的士兵人數
      const badge = labelSprite(badgeText, { color: '#9ec5ff', size: 44, bg: '#12151ccc' });
      badge.position.set(0, 5.0, 0.4); badge.scale.multiplyScalar(0.55); g.add(badge); badgeSp = badge; // 5.0：高過名牌（最高 3.4）、❗（3.6）與「候位」（4.4）
    }
    const isNew = !seen.has(a.id); seen.add(a.id);
    if (isNew) g.scale.setScalar(0.001);
    return { group: g, rig, legs, headTop, sitK: 0, ring, bang, arms, born: isNew ? clock.getElapsedTime() : -1, status: a.status, id: a.id, subs, kind: a.kind, bodyMat, queue, badgeText: a.subagents.length ? badgeText : null, name, badgeSp, props: makeToolProps(g), tool: a.tool || '', anim: null, animName: 'working', animAt: 0, house: null, pos: null, goal: null, route: [], moving: false, frame: 'home', bh: null };
  }

  function makeMore(projectId, n) { // 「+N 休眠」：點它打開這個資料夾的對話紀錄
    const g = new THREE.Group();
    const sp = labelSprite(`+${n} 休眠`, { color: '#9ec5ff', size: 52, bg: '#2c3242' }); sp.position.y = 1.0; sp.scale.multiplyScalar(0.8); g.add(sp);
    g.traverse((o) => { o.userData.moreFor = projectId; });
    pickables.push(g);
    return g;
  }

  // ---- #7 休眠指揮官睡在室內 ----
  function buildSleepFurniture(B) { // 家具合併進室內的 Builder（座標＝房子本地座標）
    const s0 = SLEEP_SPOTS[0], y0 = FLOOR_Y; // 午睡沙發：面向 +x，沿 z 方向長 2.5
    B.box(s0.lx, y0 + 0.25, s0.lz, 1.0, 0.5, 2.5, 'fabric', 0xc9b8f2); B.box(s0.lx - 0.5, y0 + 0.7, s0.lz, 0.3, 1.0, 2.5, 'fabric', 0xb09ce6);
    for (const sz of [-1.2, 1.2]) B.box(s0.lx, y0 + 0.35, s0.lz + sz, 1.0, 0.7, 0.2, 'fabric', 0xb09ce6);
    B.box(s0.lx + 0.02, y0 + 0.56, s0.lz, 0.9, 0.12, 2.2, 'fabric', 0xe8def9); // 坐墊（頂＝0.62＝睡覺者的高度）
    B.box(-3.45, y0 + 0.035, 3.475, 4.4, 0.04, 1.95, 'wool', 0xcfe3ff); // 午睡區的地毯
    for (const sp of SLEEP_SPOTS.slice(1)) B.box(sp.lx, y0 + 0.09, sp.lz, 2.1, 0.08, 0.74, 'mat_quilt', 0x9fb7f5); // 睡袋墊（橫放，沿 x 長 2.1）
  }
  // 睡覺的指揮官：躺姿（頭在 -z 端，枕頭上）＝站著的方塊人物整個往後倒（rotation.x=-π/2）、閉眼、睡帽、蓋小被子，頭上 Zzz。與「已停止」（半透明灰色站姿）一眼可分辨。
  function makeSleeper(d, spot, k, projectId) {
    const g = new THREE.Group(), inner = new THREE.Group(); inner.scale.setScalar(SLEEP_SCALE); g.add(inner);
    const W = V.mat.world();
    const parts = V.personParts({ kind: 'civil', shirt: 0x9aa6c8, hair: V.hairColor(hue(d.sessionId)), asleep: true });
    inner.add(new THREE.Mesh(V.cache('pillow', () => new V.Builder({ bottom: true }).box(0, 0, 0, 0.9, 0.2, 0.8, 'pillow').build()), W)).position.set(0, 0.1, -0.62);
    const fig = new THREE.Group(); fig.rotation.x = -Math.PI / 2; fig.position.set(0, 0.3, 1.34); inner.add(fig); // 站姿的臉朝 +z、頭朝 +y；倒下後臉朝上、頭在 -z
    const body = new THREE.Mesh(parts.body, W); fig.add(body);
    for (const sd of [-1, 1]) {
      const a = new THREE.Mesh(parts.arm, W); a.position.set(sd * V.BODY.armX, V.BODY.shoulderY, 0); fig.add(a);
      const l = new THREE.Mesh(parts.leg, W); l.position.set(sd * V.BODY.hipX, V.BODY.hipY, 0); fig.add(l);
    }
    const cap = new THREE.Group(); fig.add(cap); // 睡帽（與頭一起倒下；頭頂在 fig 的 +y）：帽身蓋住頭頂、帽尾垂向 -x 側、白色小球
    const hy = V.BODY.legH + V.BODY.torsoH + V.BODY.headS;
    cap.add(new THREE.Mesh(V.cache('sleepCap', () => { const b = new V.Builder({ bottom: true }); b.box(0, hy - 0.02, 0, 0.66, 0.24, 0.66, 'wool', 0x8aa0e0); b.box(-0.45, hy - 0.06, 0, 0.45, 0.2, 0.3, 'wool', 0x8aa0e0); b.box(-0.74, hy - 0.08, 0, 0.18, 0.18, 0.18, 'wool', 0xffffff); return b.build(); }), W));
    const blanket = new V.Builder({ bottom: true }).box(0, 0.4, 0.72, 1.0, 0.52, 1.3, 'blanket', pastel(d.sessionId, 70, 70)).box(0, 0.67, 0.12, 1.02, 0.06, 0.24, 'pillow').mesh(); inner.add(blanket); // 小被子（折邊在胸口）
    const ring = new THREE.Mesh(V.cache('sleepRing', () => { const b = new V.Builder(); for (const [x, z, w, dd] of [[0, -1.0, 1.1, 0.1], [0, 1.0, 1.1, 0.1], [-0.55, 0, 0.1, 2.1], [0.55, 0, 0.1, 2.1]]) b.box(x, 0.04, z, w, 0.06, dd, 'white'); return b.build(); }), V.mat.plain(d.recent ? 0xd08a2e : 0x39425a)); // 光環：橘色＝最近 15 分鐘有更新（可能在別處使用中）
    ring.position.set(0, 0.0, 0.2); inner.add(ring);
    const headZ = -0.62 * SLEEP_SCALE; // 頭的位置（本地 z），讓 Zzz 與名牌飄在頭上
    const name = labelSprite(`💤 ${(d.title || '(無標題)').slice(0, 12)}`, { size: 40, color: '#b8bfd0', bg: '#12151caa' }); name.position.set(0, [1.9, 3.8, 2.6, 1.9][k % 4], headZ); name.scale.multiplyScalar(0.55); g.add(name);
    const zz = labelSprite('Zzz', { color: '#6f8fe8', size: 70 }); zz.position.set(0.35, 1.25, headZ); zz.scale.multiplyScalar(0.55); g.add(zz);
    g.position.set(spot.lx, FLOOR_Y + spot.y, spot.lz); g.rotation.y = spot.yaw;
    g.traverse((o) => { o.userData.dormantId = d.sessionId; }); // 點到 → 開狀態卡（喚醒流程在 main.js，不變）
    pickables.push(g);
    const e = { id: d.sessionId, projectId, group: g, inner, name, zz, zBase: zz.position.y, phase: k * 0.9, spot, blanket, cap, recent: !!d.recent, body };
    sleepers.push(e);
    return g;
  }
  function buildSleepers(grp, projectId, list) {
    const shown = list.slice(0, SLEEP_SPOTS.length), more = list.length - shown.length;
    shown.forEach((d, k) => grp.add(makeSleeper(d, SLEEP_SPOTS[k], k, projectId)));
    let moreGroup = null;
    if (more > 0) { moreGroup = makeMore(projectId, more); moreGroup.position.set(SLEEP_MORE.lx, FLOOR_Y, SLEEP_MORE.lz); grp.add(moreGroup); }
    sleepInfo.set(projectId, { shown: shown.length, more: Math.max(more, 0), moreGroup });
  }

  // 外牆標示（#10 等你決定、#12 錯誤）：都是 Sprite（永遠面向鏡頭、不被屋頂擋住），點牌子＝點房子（userData.projectId 進 pickables）。
  // 排版（由下而上，原點＝房名牌上緣）：房名牌 → 錯誤牌子列（每個類型一塊，左到右 quota→login→billing→other，總寬超過 14 會等比縮小）→「等你決定」（最上、最醒目）。
  // 沒有錯誤時「等你決定」直接貼在房名牌上方。N=0／沒有錯誤就整塊移除；數量或類型組合變了才重畫貼圖（舊貼圖釋放、從 pickables 移除）。
  const ERR_ROW_Y = 0.6, WAIT_Y_WITH_ERR = 2.0, WAIT_Y_ALONE = 0.95, ERR_ROW_MAX_W = 14, ERR_GAP = 0.25;
  const MIN_PLATE_PX = 15, MAX_PLATE_BOOST = 8, NAME_Y = 10.4, NAME_HALF_H = 0.55, STACK_MARGIN_PX = 2; // 牌子螢幕高度下限（像素；目標 15，驗收門檻 ~14，吸收透視造成的差異）；放大倍率上限，避免遠距離時牌子過大
  function dropSprite(sp) {
    sp.parent?.remove(sp); const i = pickables.indexOf(sp); if (i >= 0) pickables.splice(i, 1);
    sp.material.map?.dispose(); sp.material.dispose();
  }
  function exteriorUpdate(agents) {
    for (const [pid, h] of houses) {
      const mine = agents.filter((a) => a.projectId === pid);
      let changed = false;
      const n = mine.filter((a) => a.status === 'waiting').length;
      if (!(n === h.waiting && (n === 0) === !h.waitSp)) {
        if (h.waitSp) { dropSprite(h.waitSp); h.waitSp = null; }
        h.waiting = n; h.waitText = ''; changed = true;
        if (n > 0) {
          h.waitText = `❗ ${n} 個等你決定`;
          const sp = labelSprite(h.waitText, { color: '#3b2300', size: 60, bg: '#ffc233' });
          sp.scale.multiplyScalar(1.25); sp.renderOrder = 20; sp.userData.projectId = pid;
          h.exGrp.add(sp); pickables.push(sp); h.waitSp = sp;
        }
      }
      const nIa = exCounts.get(pid)?.size ?? 0; // #17：跨房互動進行中的筆數（與牆上的錯誤牌子同一列，排在最左）
      if (nIa !== (h.iaN ?? 0)) {
        if (h.iaSp) { dropSprite(h.iaSp); h.iaSp = null; }
        h.iaN = nIa; h.iaText = ''; changed = true;
        if (nIa > 0) {
          h.iaText = `🔗 互動進行中${nIa > 1 ? ` ×${nIa}` : ''}`;
          const sp = labelSprite(h.iaText, { color: '#06384f', size: 46, bg: '#8fd8ff' });
          sp.scale.multiplyScalar(0.82); sp.userData.bw = sp.scale.x; sp.userData.bh = sp.scale.y; sp.renderOrder = 19; sp.userData.projectId = pid;
          h.exGrp.add(sp); pickables.push(sp); h.iaSp = sp;
        }
      }
      const cnt = Object.fromEntries(ERR_ORDER.map((t) => [t, mine.filter((a) => errTypeOf(a) === t).length]));
      const sig = ERR_ORDER.map((t) => `${t}:${cnt[t]}`).join('|');
      if (sig !== h.errSig) {
        for (const sp of h.errSps) dropSprite(sp);
        h.errSps = []; h.errSig = sig; changed = true;
        for (const t of ERR_ORDER) {
          if (!cnt[t]) continue;
          const st = ERR_STYLE[t], text = `${st.icon} ${st.label}${cnt[t] > 1 ? ` ×${cnt[t]}` : ''}`;
          const sp = labelSprite(text, { color: '#ffffff', size: 46, bg: st.color });
          sp.scale.multiplyScalar(0.82); sp.userData.bw = sp.scale.x; sp.userData.bh = sp.scale.y; sp.renderOrder = 19; sp.userData.projectId = pid; sp.userData.errType = t; sp.userData.errCount = cnt[t]; sp.userData.errText = text;
          h.exGrp.add(sp); pickables.push(sp); h.errSps.push(sp);
        }
      }
      if (!changed) continue;
      const row = [h.iaSp, ...h.errSps].filter(Boolean); h.rowSps = row; // 一列牌子：互動進行中（最左）＋錯誤類型
      const total = row.reduce((w, sp) => w + sp.userData.bw, 0) + ERR_GAP * Math.max(row.length - 1, 0), k = Math.min(1, ERR_ROW_MAX_W / total || 1);
      let x = -total * k / 2;
      for (const sp of row) { sp.scale.set(sp.userData.bw * k, sp.userData.bh * k, 1); sp.userData.dx = x + sp.scale.x / 2; sp.position.y = ERR_ROW_Y; x += sp.scale.x + ERR_GAP * k; } // dx＝沿「畫面水平方向」的偏移，位置在 exteriorScale 每幀依鏡頭換算（房子環形排列、朝向各異，沿房子本地 x 排會在畫面上歪斜）
      if (h.waitSp) h.waitSp.userData.dy = row.length ? WAIT_Y_WITH_ERR : WAIT_Y_ALONE;
      for (const sp of row) sp.userData.dy = ERR_ROW_Y;
      const all = [h.waitSp, ...row].filter(Boolean);
      h.minPlateH = Math.min(...all.map((sp) => sp.scale.y), Infinity); // 群組放大倍率以最矮的牌子為準
      h.stackHW = Math.max(0, ...all.map((sp) => (sp.userData.dx ? Math.abs(sp.userData.dx) : 0) + sp.scale.x / 2)); // 整疊牌子（畫面平面上、群組單位）的半寬與高度，供重疊檢查
      h.stackTop = Math.max(0, ...all.map((sp) => sp.userData.dy + sp.scale.y / 2));
    }
  }
  // 外牆牌子的「螢幕空間」排版（每幀）：所有牌子都排在「鏡頭平面」上——偏移量用鏡頭的右方向（水平）與上方向（垂直）換算回房子本地座標，
  // 不用世界 y。牌子是面向鏡頭的 Sprite，鏡頭平面上的偏移與牌子大小用同一個透視縮放，所以不論俯角多大，牌子之間的畫面間距都不變、不會互相蓋住。
  // 群組原點＝房名牌上緣（沿鏡頭上方向）。另外：遠距離放大後，相鄰房子的整疊牌子若在畫面上相交，就把放大倍率往 1 收（不重疊優先於最小尺寸）。
  const _fwd = new THREE.Vector3(), _ep = new THREE.Vector3(), _hr = new THREE.Vector3(), _hu = new THREE.Vector3(), _hq = new THREE.Quaternion(), _wp = new THREE.Vector3();
  function exteriorScale() {
    if (view !== 'overview') return;
    const W = renderer.domElement.clientWidth, H = renderer.domElement.clientHeight, k = H / 2 / Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    camera.getWorldDirection(_fwd);
    const items = [];
    for (const h of houses.values()) {
      const g = h.exGrp; if (!g) continue;
      _hq.copy(h.grp.quaternion).invert();
      _hr.setFromMatrixColumn(camera.matrixWorld, 0).normalize().applyQuaternion(_hq); // 鏡頭右方向（房子本地座標）
      _hu.setFromMatrixColumn(camera.matrixWorld, 1).normalize().applyQuaternion(_hq); // 鏡頭上方向（房子本地座標）
      g.position.set(0, NAME_Y, 0).addScaledVector(_hu, NAME_HALF_H + 0.05); // 房名牌（中心 NAME_Y、高 2×NAME_HALF_H）上緣再往上一點
      for (const sp of h.rowSps ?? h.errSps) sp.position.copy(_hr).multiplyScalar(sp.userData.dx).addScaledVector(_hu, sp.userData.dy);
      if (h.waitSp) h.waitSp.position.copy(_hu).multiplyScalar(h.waitSp.userData.dy);
      if (!Number.isFinite(h.minPlateH)) { g.scale.setScalar(1); continue; }
      _wp.copy(g.position); h.grp.localToWorld(_wp);
      const depth = Math.max(_ep.copy(_wp).sub(camera.position).dot(_fwd), 0.5), pp = k / depth; // pp：群組單位 → 畫面像素
      _wp.project(camera);
      const it = { h, g, pp, sx: (_wp.x + 1) * W / 2, sy: (1 - _wp.y) * H / 2, f: Math.min(MAX_PLATE_BOOST, Math.max(1, MIN_PLATE_PX / (h.minPlateH * pp))) };
      items.push(it);
    }
    const box = (it) => ({ x0: it.sx - it.f * it.pp * it.h.stackHW, x1: it.sx + it.f * it.pp * it.h.stackHW, y0: it.sy - it.f * it.pp * it.h.stackTop, y1: it.sy });
    const hit = (a, b) => a.x0 < b.x1 + STACK_MARGIN_PX && b.x0 < a.x1 + STACK_MARGIN_PX && a.y0 < b.y1 + STACK_MARGIN_PX && b.y0 < a.y1 + STACK_MARGIN_PX;
    for (let iter = 0; iter < 80; iter++) {
      let shrunk = false;
      for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
        if (!hit(box(items[i]), box(items[j]))) continue;
        for (const it of [items[i], items[j]]) if (it.f > 1) { it.f = Math.max(1, it.f * 0.93); shrunk = true; }
      }
      if (!shrunk) break;
    }
    for (const it of items) it.g.scale.setScalar(it.f);
  }

  // 室內人物頭上的錯誤圖示：固定在名牌的畫面左側（偏移量取鏡頭的右方向換算回人物本地座標，所以人物轉身時不會跑到名牌另一邊）；類型變了才重畫
  function setPersonError(pr, type) {
    if ((pr.errType ?? null) === type) return;
    if (pr.errSp) { pr.group.remove(pr.errSp); pr.errSp.material.map?.dispose(); pr.errSp.material.dispose(); pr.errSp = null; }
    pr.errType = type;
    if (!type) return;
    const st = ERR_STYLE[type], sp = labelSprite(st.icon, { size: 60, bg: st.color });
    sp.scale.multiplyScalar(0.6); sp.renderOrder = 11; sp.position.y = pr.name.position.y; pr.group.add(sp); pr.errSp = sp;
  }
  const _q = new THREE.Quaternion(), _r = new THREE.Vector3();
  function placeErrIcon(p) {
    const cam = camOf(p.scene ?? 'overview');
    _r.setFromMatrixColumn(cam.matrixWorld, 0); p.group.getWorldQuaternion(_q).invert(); _r.applyQuaternion(_q);
    const dx = -(p.name.scale.x / 2 + p.errSp.scale.x / 2 + 0.06);
    p.errSp.position.set(_r.x * dx, p.name.position.y + _r.y * dx, _r.z * dx);
  }

  function lampsUpdate(agents) {
    exteriorUpdate(agents);
    for (const l of lamps) l.waiting = agents.some((a) => a.projectId === l.projectId && a.status === 'waiting');
    for (const w of windows) { // 有人工作：亮暖黃光；有人在但閒置：微亮；沒人：暗
      const here = agents.filter((a) => a.projectId === w.projectId && a.status !== 'stopped');
      const lvl = here.some((a) => a.status === 'working' || a.status === 'waiting') ? 1 : here.length ? 0.35 : 0;
      w.mat.color.setHex(lvl === 1 ? 0xffd24a : lvl ? 0xb89a5a : 0x6f8fb4); // 窗玻璃：有人工作＝亮暖黃、有人閒置＝微亮、沒人＝暗藍灰（沒有發光材質，直接換顏色）
    }
  }

  // ---- 座位分配與目標位置 ----
  // 規則：每個專案內「活著」（不是 stopped）的 agent 依 (createdAt, id) 的順序，領最小的空桌；領到的桌子一直保留到它離開（死亡／stopped）。
  // 沒桌可領的依同樣順序候位，空出桌子時依序遞補。位置依狀態：working→桌邊、waiting→桌邊站起來面向鏡頭舉手、idle/starting→休息區（桌號對應休息位）、候位→休息區旁。
  function goalFor(a, desk, qi) {
    if (desk == null) { const q = queueSlot(qi); return { key: `q${qi}`, zone: 'waitlist', action: a.status === 'waiting' ? 'handsup' : 'queued', deskIndex: null, lx: q.x, lz: q.z, yaw: -Math.PI / 2, face: a.status === 'waiting' }; }
    const dx = DESK_XS[desk % DESK_XS.length], dz = DESK_ZS[Math.floor(desk / DESK_XS.length)];
    if (a.status === 'working') return { key: `d${desk}w`, zone: 'desk', action: 'working', deskIndex: desk, lx: dx, lz: dz + 1.0, yaw: Math.PI };
    if (a.status === 'waiting') return { key: `d${desk}h`, zone: 'desk', action: 'handsup', deskIndex: desk, lx: dx, lz: dz + 1.9, yaw: 0, face: true };
    const r = REST_SLOTS[desk];
    return { key: `r${desk}`, zone: 'rest', action: r.sit ? 'sitting' : 'standing', deskIndex: desk, lx: r.x, lz: r.z, yaw: r.yaw, sit: !!r.sit };
  }
  function setGoal(pr, g) {
    const changed = !pr.goal || pr.goal.key !== g.key;
    pr.goal = g; pr.queue.visible = g.zone === 'waitlist';
    if (changed && !pr.visitAway && pr.frame === 'home') pr.route = buildRoute(pr.pos, { x: g.lx, z: g.lz }); // 出差中（SendMessage 往返）路徑由訪談動畫管，回來時再依最新目標重算
  }
  function retarget(agents) {
    for (const pid of houses.keys()) {
      const mine = agents.filter((a) => a.projectId === pid && people.get(a.id)?.house);
      const alive = mine.filter((a) => a.status !== 'stopped');
      let seat = seats.get(pid); if (!seat) seats.set(pid, seat = new Map());
      for (const id of [...seat.keys()]) if (!alive.some((a) => a.id === id)) seat.delete(id); // 離開的人釋出桌子
      const used = new Set(seat.values()), queue = [];
      claimPreferredDesks(alive, seat, used);
      for (const a of alive.filter((x) => !seat.has(x.id)).sort(cmpAgent)) {
        let d = 0; while (used.has(d)) d++;
        if (d < DESK_XS.length * DESK_ZS.length) { seat.set(a.id, d); used.add(d); } else queue.push(a);
      }
      for (const a of alive) { const qi = queue.indexOf(a); setGoal(people.get(a.id), goalFor(a, seat.get(a.id) ?? null, qi)); }
      const dead = mine.filter((a) => a.status === 'stopped').sort(cmpAgent);
      dead.forEach((a, k) => setGoal(people.get(a.id), { key: `o${k}`, zone: 'outside', action: 'stopped', deskIndex: null, lx: (k - (dead.length - 1) / 2) * 2.2, lz: FRONT_ROW_Z, yaw: 0 }));
    }
  }
  // 小人所在的場景：'overview'（主地圖；房子的人掛在房子外觀的本地座標下）、房子 id（那間室內）、null（不在任何場景）。
  // 室內與房子外觀的本地座標系相同，所以換場景時 p.pos 不必轉換。
  function personTo(p, sceneId) {
    p.group.parent?.remove(p.group);
    p.scene = sceneId;
    if (sceneId === null) return;
    if (sceneId === 'overview') (p.house ? p.house.grp : world).add(p.group); else houses.get(sceneId).room.add(p.group);
  }
  // 自動規則（沒被 placePerson 指定時）：活著的人住在自己房子的室內；目標是「房外」（已停止）的人走出門口（越過門外 OUT_Z）就換到主地圖，
  // 之後若又要進屋（目標不是房外），回到室內場景在門外出現、走進來。
  const OUT_Z = 5.4;
  const autoScene = (p, g) => (g.zone === 'outside' && (p.pos.z > OUT_Z || p.scene === 'overview') ? 'overview' : p.projectId);
  // 每幀：朝目標（沿路徑點）走；走路時面向行進方向，到了轉向定位（工作→面向桌子、waiting→面向鏡頭）
  function stepPeople(dt) {
    const tmp = new THREE.Vector3();
    for (const p of people.values()) {
      const g = p.goal; if (!p.house || !g) continue;
      if (!p.pinned && p.frame === 'home') { const want = autoScene(p, g); if (want !== p.scene) personTo(p, want); }
      if (p.scene === null) continue;
      let budget = (p.frame === 'W' ? WORLD_SPEED : WALK_SPEED) * dt, travel = null; p.moving = false; // 跨房出差的世界段用小跑步
      while (budget > 1e-6 && p.route.length) {
        const q = p.route[0], dx = q.x - p.pos.x, dz = q.z - p.pos.z, d = Math.hypot(dx, dz);
        if (d <= budget) { p.pos.x = q.x; p.pos.z = q.z; budget -= d; p.route.shift(); if (d > 1e-4) travel = Math.atan2(dx, dz); }
        else { p.pos.x += (dx / d) * budget; p.pos.z += (dz / d) * budget; travel = Math.atan2(dx, dz); budget = 0; }
        p.moving = true;
      }
      let want = g.yaw;
      if (travel !== null) want = travel;
      else if (p.facePos) want = Math.atan2(p.facePos.x - p.pos.x, p.facePos.z - p.pos.z); // 對話中面對對方（#16）
      else if (p.frame !== 'home') want = p.yaw; // 跨房出差途中（世界／對方房子）：不依自己的目標轉向
      else if (g.face) { const fr = p.group.parent, cam = camOf(p.scene); tmp.set(p.pos.x, 0, p.pos.z); fr.localToWorld(tmp); want = Math.atan2(cam.position.x - tmp.x, cam.position.z - tmp.z) - fr.rotation.y; }
      const turn = wrapPi(want - p.yaw), maxT = (travel !== null ? 16 : 8) * dt;
      p.yaw = wrapPi(p.yaw + Math.max(-maxT, Math.min(maxT, turn)));
      p.baseY = p.frame === 'W' ? 0 : baseY(p.pos.z);
      p.group.position.set(p.pos.x, p.baseY, p.pos.z); p.group.rotation.y = p.yaw;
    }
  }


  // ---- 士兵（subagent）進出室內（見 docs/18-soldiers-in-room.md）----
  // soldiers 表獨立於 people：SubagentStart 出現（從門外走進來、站到指揮官的桌旁），SubagentStop 走出門口後移除。
  // 場景重建（rebuild）時表會保留，重新掛回房子（不瞬移）。指揮官在訪客區（沒有房子）時不畫士兵，只在指揮官頭上顯示人數。
  const soldiers = new Map(); // 士兵 id → { id, parentId, type, pid, house, group, pos, yaw, route, moving, goal, slot, arrived, leaving, label, phase }
  const SOLDIER_Y = 1.65, SOLDIER_STAGGER = 0.7, SOLDIER_LABEL_DX = 1.2; // 名牌：第 k 個士兵比第一個高 k×0.7，並往站位那一側（左／右）外移 1.2，斜視鏡頭下不互相蓋住
function placeLabel(s) { s.label.position.set(s.pos.x + (s.side || 0) * SOLDIER_LABEL_DX, SOLDIER_Y + Math.max(s.slot, 0) * SOLDIER_STAGGER, s.pos.z); }
  function makeSoldierMesh(type) { // 士兵：縮小的方塊人物（頭盔、護甲），依類型換顏色；站著，只上下彈跳
    const sg = new THREE.Group(), parts = V.personParts({ kind: 'soldier', shirt: pastel(type, 62, 70).getHex(), hair: pastel(type + '!', 48, 70).getHex() }), W = V.mat.world();
    const inner = new THREE.Group(); inner.scale.setScalar(0.55); sg.add(inner);
    inner.add(new THREE.Mesh(parts.body, W));
    for (const sd of [-1, 1]) {
      const a = new THREE.Mesh(parts.arm, W); a.position.set(sd * V.BODY.armX, V.BODY.shoulderY, 0); a.rotation.x = -0.25; inner.add(a); // 手微微往前
      const l = new THREE.Mesh(parts.leg, W); l.position.set(sd * V.BODY.hipX, V.BODY.hipY, 0); inner.add(l);
    }
    const sl = labelSprite(type, { size: 36, bg: '#12151caa' }); sl.scale.multiplyScalar(0.45); // 名牌不掛在會轉身的士兵身上，掛在房子上（見 attachSoldier），位置才能往外側錯開
    return { sg, sl };
  }
  function attachSoldier(s) { // 把士兵的模型掛到（重建後的）房子上；房子不在了就回傳 false
    const house = houses.get(s.pid); if (!house) return false;
    const { sg, sl } = makeSoldierMesh(s.type);
    s.house = house; s.group = sg; s.label = sl;
    sg.position.set(s.pos.x, baseY(s.pos.z), s.pos.z); sg.rotation.y = s.yaw;
    placeLabel(s); house.room.add(sg, sl); return true;
  }
  // 站位：指揮官有桌→站在那張桌旁（桌子左右兩側的走道，依序往前排）；沒桌（候位等）→站在指揮官目標位置旁
  function soldierSpot(parent, slot) {
    const g = parent.goal, ring = Math.min(Math.floor(slot / 2), 4);
    if (g.deskIndex != null) {
      const col = g.deskIndex % DESK_XS.length, dx = DESK_XS[col], dz = DESK_ZS[Math.floor(g.deskIndex / DESK_XS.length)];
      const side = (col === DESK_XS.length - 1 ? 1 : -1) * (slot % 2 === 0 ? 1 : -1); // 最左兩欄先站左側、最右欄先站右側（外側比較空）
      return { key: `d${g.deskIndex}s${slot}`, side, lx: dx + side * 1.2, lz: dz + 1.0 + ring * 0.7 };
    }
    const side = slot % 2 === 0 ? 1 : -1;
    return { key: `p${g.key}s${slot}`, side, lx: g.lx + side * 0.7, lz: g.lz - 0.6 - ring * 0.6 };
  }
  function syncSoldiers(agents) {
    const want = new Map(); // 士兵 id → { parent person, sub }
    for (const a of agents) { const pr = people.get(a.id); if (pr?.house) for (const sub of a.subagents) want.set(sub.id, { pr, sub }); }
    for (const [id, { pr, sub }] of want) { // 新出勤：從門外走進來
      if (soldiers.has(id)) continue;
      const k = [...soldiers.values()].filter((s) => s.parentId === pr.id).length;
      const s = { id, parentId: pr.id, type: sub.type, pid: pr.projectId, house: null, group: null, label: null, pos: { x: ((k % 5) - 2) * 0.7, z: FRONT_ROW_Z + 0.4 + Math.floor(k / 5) * 0.8 }, yaw: Math.PI, route: [], moving: false, goal: null, slot: -1, arrived: false, leaving: false, phase: k * 1.3 };
      if (attachSoldier(s)) soldiers.set(id, s);
    }
    for (const s of soldiers.values()) { // 收工（或指揮官不見了）：走出門口，到了就消失
      if (!want.has(s.id) && !s.leaving) {
        s.leaving = true; s.goal = { key: 'out', lx: s.pos.x, lz: FRONT_ROW_Z + 0.6, yaw: 0 };
        s.route = buildRoute(s.pos, { x: ((hue(s.id) % 5) - 2) * 0.7, z: FRONT_ROW_Z + 0.6 });
      }
    }
    const taken = new Map(); // 指揮官 id → 已被占用的站位編號
    for (const s of soldiers.values()) if (!s.leaving && s.slot >= 0) { if (!taken.has(s.parentId)) taken.set(s.parentId, new Set()); taken.get(s.parentId).add(s.slot); }
    for (const s of soldiers.values()) {
      if (s.leaving) continue;
      const parent = people.get(s.parentId); if (!parent?.goal) continue;
      if (s.slot < 0) { const t = taken.get(s.parentId) ?? new Set(); let k = 0; while (t.has(k)) k++; s.slot = k; t.add(k); taken.set(s.parentId, t); }
      const spot = soldierSpot(parent, s.slot);
      if (!s.goal || s.goal.key !== spot.key) { s.goal = { key: spot.key, lx: spot.lx, lz: spot.lz, yaw: Math.PI }; s.route = buildRoute(s.pos, { x: spot.lx, z: spot.lz }); }
      s.side = spot.side;
    }
  }
  function stepSoldiers(dt, t) {
    for (const [id, s] of soldiers) {
      if (!s.goal) continue;
      let budget = WALK_SPEED * dt, travel = null; s.moving = false;
      while (budget > 1e-6 && s.route.length) {
        const q = s.route[0], dx = q.x - s.pos.x, dz = q.z - s.pos.z, d = Math.hypot(dx, dz);
        if (d <= budget) { s.pos.x = q.x; s.pos.z = q.z; budget -= d; s.route.shift(); if (d > 1e-4) travel = Math.atan2(dx, dz); }
        else { s.pos.x += (dx / d) * budget; s.pos.z += (dz / d) * budget; travel = Math.atan2(dx, dz); budget = 0; }
        s.moving = true;
      }
      if (!s.route.length && !s.moving) { // 抵達：出勤者轉向桌子（後牆）開始忙；離開者到門外後消失
        if (s.leaving) { s.group.parent?.remove(s.group, s.label); soldiers.delete(id); continue; }
        s.arrived = true;
      }
      const want = travel !== null ? travel : s.goal.yaw, maxT = (travel !== null ? 16 : 8) * dt;
      s.yaw = wrapPi(s.yaw + Math.max(-maxT, Math.min(maxT, wrapPi(want - s.yaw))));
      const walking = s.moving || s.route.length > 0;
      s.group.position.set(s.pos.x, baseY(s.pos.z) + (walking ? Math.abs(Math.sin(t * 10 + s.phase)) * 0.1 : Math.abs(Math.sin(t * 7 + s.phase)) * 0.18), s.pos.z);
      s.group.rotation.y = s.yaw; placeLabel(s);
    }
  }

  // ---- #16 SendMessage 往返動畫（見 docs/28-sendmessage.md）＋ #17 跨房往返（見 docs/29-cross-house.md）----
  // 每筆訊息互動有一個 visit（獨立於人物，重建場景時保留）。狀態機：
  //   queued → out（走到收件人身旁，頭上 💬）→ talk（面對面，停留 CONVERSE_MS）→ back（走回原位）→ wait（回到原本狀態，互動還在進行）
  //   → 互動結束 → out2（再走一趟，頭上 ✅）→ report（面對面短暫停留 REPORT_MS）→ back2（走回原位）→ 結束（visit 移除）
  // 捷徑：還沒開始談就結束了 → 到了直接 report；談到一半結束 → 直接 report；中止（收件人不見／停止、發起者停止…）→ back2（沒有回報）或直接移除。
  // 同一發起者同時只會「出差」一筆（away）；其他的排隊（queued）或在原位等（wait），輪流出發。
  // 跨房（cross=true，發起者與收件人在不同專案的房子）：out／back 這幾段的「路」多了三段——自己房子室內走到門外（frame='home'）→ 主地圖沿小徑走到對方房子門外（frame='W'，世界座標）
  //   → 對方房子室內走到收件人面前（frame='B'，對方房子的室內座標）。人物同一時刻只掛在一個場景底下；換段（走完當前這段的路徑）時才換場景與座標系。
  const visits = new Map(); // 互動 id → { id, initiatorId, targetId, pid, order, phase, ended, noReport, t0, route, spot, spotRef, planAt, cross, tpid, dest, wp, wpVer, conf }
  let layoutVer = 0; // 房子版面（rebuild）版本：世界路徑依它重算
  function setBubble(p, kind) {
    if ((p.bubble?.kind ?? null) === kind) return;
    if (p.bubble) { p.group.remove(p.bubble.sp); p.bubble.sp.material.map?.dispose(); p.bubble.sp.material.dispose(); p.bubble = null; }
    if (!kind) return;
    const sp = labelSprite(BUBBLE_ICON[kind], { size: 80, bg: '#ffffffee' });
    sp.scale.multiplyScalar(0.62); sp.position.y = p.name.position.y + 0.85; sp.renderOrder = 12; p.group.add(sp); p.bubble = { kind, sp }; // 泡泡緊貼在自己名牌上方（名牌高度有交錯，泡泡跟著）
  }
  const played = new Set(); // 已經演過（演完或中止）的互動 id：同一筆互動不會因為還在進行中而重新開演（紀錄消失後才忘記）
  let iaList = [], lastAgents = []; // 最近一次的互動清單與 agent 清單（連線與外牆標示用）
  function syncVisits(list) { // 由 main.js 在每份 state 之後呼叫：list＝state.interactions
    iaList = list || [];
    const msgs = new Map(iaList.filter((i) => i.target && i.target.kind === 'agent').map((i) => [i.id, i]));
    for (const i of msgs.values()) {
      const v = visits.get(i.id), ended = i.endedAt !== null;
      if (v) { v.ended = ended; v.conf = i.confidence; continue; }
      if (ended || !i.projectId || played.has(i.id)) continue; // 沒看過它進行中就不演；發起者在訪客區：不演動畫（只有清單與外牆提示）
      const base = { id: i.id, initiatorId: i.initiatorId, targetId: i.target.agentId, pid: i.projectId, order: i.startedAt, phase: 'queued', ended: false, noReport: false, t0: 0, route: null, spot: null, spotRef: null, planAt: 0, cross: false, tpid: i.projectId, dest: 'B', wp: null, wpVer: -1, conf: i.confidence };
      if (i.crossHouse) { if (i.targetProjectId && houses.has(i.projectId) && houses.has(i.targetProjectId)) visits.set(i.id, { ...base, cross: true, tpid: i.targetProjectId }); } // 收件人在訪客區：不演動畫
      else visits.set(i.id, base);
    }
    for (const id of [...played]) if (!msgs.has(id)) played.delete(id);
    for (const v of visits.values()) if (!msgs.has(v.id)) { v.ended = true; v.noReport = true; } // 紀錄消失（發起者被刪、保留期過了）：不再回報
  }
  const rpidOf = (v) => (v.cross ? v.tpid : v.pid); // 收件人所在房子
  const personOk = (p, pid) => !!p && !!p.house && p.projectId === pid && p.scene === pid && p.frame === 'home' && p.status !== 'stopped' && !p.pinned && p.goal && p.goal.zone !== 'outside';
  // ---- 跨房：換場景與座標系（人物一律先從舊父節點移除再加到新的，不會同時出現在兩處）----
  function goWorld(p, h) { // 從某間房子的室內（家或對方）走出門外 → 主地圖（世界座標）
    const w = toWorld(h, p.pos);
    p.pos = w; p.yaw = wrapPi(p.yaw + h.ry); p.frame = 'W'; p.bh = null; p.baseY = 0;
    p.group.parent?.remove(p.group); world.add(p.group); p.scene = 'overview';
    p.group.position.set(w.x, 0, w.z); p.group.rotation.y = p.yaw;
  }
  function goRoom(p, frame, h, hid, lane = 0) { // 從主地圖走到某間房子的門外 → 進入它的室內場景（家：依自動規則決定場景；對方：直接進那間的室內）
    p.pos = { x: lane, z: EXIT_Z }; p.yaw = wrapPi(p.yaw - h.ry); p.frame = frame; p.bh = frame === 'B' ? h : null; p.baseY = baseY(EXIT_Z);
    if (frame === 'home') personTo(p, autoScene(p, p.goal)); else { p.group.parent?.remove(p.group); h.room.add(p.group); p.scene = hid; }
    p.group.position.set(p.pos.x, p.baseY, p.pos.z); p.group.rotation.y = p.yaw;
  }
  // 依發起者目前所在的段（frame）與目的地（dest：'B' 對方、'A' 回家）算出「這一段」的路徑
  function xRoute(ini, v) {
    if (v.dest === 'B') {
      if (ini.frame === 'home') return buildRoute(ini.pos, { x: v.lane || 0, z: EXIT_Z });
      if (ini.frame === 'W') return v.wp ? routeAhead(v.wp, ini.pos, 'B') : [];
      return buildRoute(ini.pos, v.spot || EXIT);
    }
    if (ini.frame === 'B') return buildRoute(ini.pos, { x: v.lane || 0, z: EXIT_Z });
    if (ini.frame === 'W') return v.wp ? routeAhead(v.wp, ini.pos, 'A') : [];
    return ini.goal ? buildRoute(ini.pos, { x: ini.goal.lx, z: ini.goal.lz }) : [];
  }
  function advanceX(ini, v, now) { // 這一段走完了就換下一段；回傳 true＝已在終點段（往對方：對方室內；回家：自己室內）
    if (ini.route.length) return false;
    if (v.dest === 'A' && ini.frame === 'home') return true; // 已經在自己房子裡（含對方房子不見了、從自家門口重新出現的情況）
    const hA = houses.get(v.pid), hB = houses.get(v.tpid); if (!hA || !hB || !v.wp) return false;
    if (v.dest === 'B') {
      if (ini.frame === 'home') { goWorld(ini, hA); ini.route = routeAhead(v.wp, ini.pos, 'B'); return false; }
      if (ini.frame === 'W') { goRoom(ini, 'B', hB, v.tpid, v.lane || 0); const tg = people.get(v.targetId); if (tg?.pos) planOut(v, ini, tg, now); else ini.route = xRoute(ini, v); return false; } // 進入對方房子：依收件人此刻的位置重新挑站位
      return true;
    }
    if (ini.frame === 'B') { goWorld(ini, hB); ini.route = routeAhead(v.wp, ini.pos, 'A'); return false; }
    if (ini.frame === 'W') { goRoom(ini, 'home', hA, v.pid, v.lane || 0); ini.route = xRoute(ini, v); return false; }
    return true;
  }
  function goHome(v, ini, phase) { // 走回原位（依發起者「現在」的目標位置；狀態變了就回到新的位置）
    v.phase = phase; v.t0 = performance.now(); v.route = null;
    if (v.cross) { v.dest = 'A'; ini.route = xRoute(ini, v); } else ini.route = ini.goal ? buildRoute(ini.pos, { x: ini.goal.lx, z: ini.goal.lz }) : [];
  }
  function planOut(v, ini, tg, now) { // 在收件人身旁挑站位並規劃路徑（跨房：發起者此刻已在對方房子的室內座標系）
    const rp = rpidOf(v), others = [];
    for (const q of people.values()) if (q !== ini && q !== tg && q.house && q.scene === rp && q.pos) others.push({ x: q.pos.x, z: q.pos.z });
    for (const w of visits.values()) if (w !== v && w.spot && w.targetId === v.targetId && VISIT_AWAY.has(w.phase)) others.push({ x: w.spot.x, z: w.spot.z }); // 別人保留的站位
    v.spot = pickVisitSpot(ini.pos, tg.pos, others); v.spotRef = { x: tg.pos.x, z: tg.pos.z }; v.planAt = now;
    ini.route = buildRoute(ini.pos, v.spot); if (!v.cross) v.route = ini.route;
  }
  function dropVisit(v) { visits.delete(v.id); played.add(v.id); }
  function restoreTrip(id, sv) { // rebuild 之後：把跨房出差的人擺回他該在的段與座標（人物物件是新的）
    const p = people.get(id), v = visits.get(sv.vid); if (!p) return;
    const hA = p.house, hB = v && houses.get(v.tpid);
    const home = () => { p.pos = { ...EXIT }; p.frame = 'home'; p.bh = null; personTo(p, p.projectId); p.route = []; /* 路徑由 retarget→setGoal 依新目標算 */ if (v) { v.noReport = true; v.ended = true; v.dest = 'A'; if (VISIT_AWAY.has(v.phase)) { v.phase = 'back2'; v.t0 = performance.now(); } } }; // 對方房子不見了：從自家門口重新出現、走回去（沒有回報）
    if (!v || !hA) return void (v && dropVisit(v));
    v.wp = hB ? worldPathOf(hA, hB, v.lane || 0) : null; v.wpVer = layoutVer;
    if (sv.frame === 'home') { p.route = VISIT_AWAY.has(v.phase) || v.phase === 'back' || v.phase === 'back2' ? xRoute(p, v) : []; return; }
    if (sv.frame === 'W' && v.wp) { p.pos = pointAtFrac(v.wp, sv.frac ?? 0); p.yaw = sv.yaw; p.frame = 'W'; p.bh = null; p.group.parent?.remove(p.group); world.add(p.group); p.scene = 'overview'; p.route = xRoute(p, v); return; }
    if (sv.frame === 'B' && hB) { p.pos = { ...sv.pos }; p.yaw = sv.yaw; p.frame = 'B'; p.bh = hB; p.group.parent?.remove(p.group); hB.room.add(p.group); p.scene = v.tpid; p.route = v.phase === 'talk' || v.phase === 'report' ? [] : xRoute(p, v); return; }
    home();
  }
  const someoneComingTo = (iid, except) => [...visits.values()].some((w) => w !== except && w.cross && w.targetId === iid && VISIT_AWAY.has(w.phase));
  function stepVisits(now) { // 每幀（在 stepPeople 之前）
    for (const p of people.values()) { p.visitAway = null; p.visitCur = null; p.facePos = null; p.wantBubble = null; }
    for (const v of visits.values()) if (v.cross && v.wpVer !== layoutVer) { const a = houses.get(v.pid), b = houses.get(v.tpid); v.wp = a && b ? worldPathOf(a, b, v.lane || 0) : null; v.wpVer = layoutVer; }
    const byIni = new Map();
    for (const v of visits.values()) { if (!byIni.has(v.initiatorId)) byIni.set(v.initiatorId, []); byIni.get(v.initiatorId).push(v); }
    for (const [iid, list0] of byIni) {
      const ini = people.get(iid);
      let list = list0.sort((a, b) => a.order - b.order);
      const xaway = !!ini && ini.frame !== 'home';
      const okIni = !!ini && !!ini.house && ini.projectId === list[0].pid && ini.status !== 'stopped' && !ini.pinned && !!ini.goal && ini.goal.zone !== 'outside' && (xaway || ini.scene === list[0].pid);
      if (!okIni) { // 發起者不見了／停止／被指定位置／不在房裡：全部中止（人還在的話，走回該去的位置）
        const busyX = list.find((v) => v.cross && VISIT_BUSY.has(v.phase));
        if (xaway && busyX && ini.house && !ini.pinned) { // 跨房出差到一半被中止（例如停止）：留下這一筆走回家（不回報），其餘丟掉；到家後由自動規則處理他的新位置
          for (const v of list) if (v !== busyX) dropVisit(v);
          list = [busyX]; busyX.noReport = true; busyX.ended = true;
          if (busyX.phase !== 'back2') { busyX.phase = 'back2'; busyX.t0 = now; busyX.route = null; busyX.dest = 'A'; ini.route = xRoute(ini, busyX); }
        } else {
          const wasAway = list.some((v) => VISIT_AWAY.has(v.phase));
          if (ini?.house && wasAway && ini.frame === 'home') { ini.route = ini.goal ? buildRoute(ini.pos, { x: ini.goal.lx, z: ini.goal.lz }) : []; }
          for (const v of list) dropVisit(v);
          continue;
        }
      }
      for (const v of [...list]) { // 收件人不見了／停止／不在這間房：這筆不再回報（跨房：還沒出發時，收件人只是暫時外出就先等著）
        const tg = people.get(v.targetId), rp = rpidOf(v);
        const gone = !tg || !tg.house || tg.projectId !== rp || tg.status === 'stopped' || tg.pinned || !tg.goal || tg.goal.zone === 'outside';
        const bad = v.cross ? gone || (!personOk(tg, rp) && VISIT_BUSY.has(v.phase)) : !personOk(tg, rp);
        if (bad && !v.noReport) { v.noReport = true; v.ended = true; }
      }
      for (const v of [...list]) { // 已結束、還沒出發（或不用回報）的：直接移除
        if ((v.phase === 'queued' || v.phase === 'wait') && v.noReport) dropVisit(v);
        else if (v.phase === 'queued' && v.ended) dropVisit(v);
      }
      let cur = list.find((v) => visits.has(v.id) && VISIT_BUSY.has(v.phase));
      if (!cur) {
        const canGo = (v) => { // 跨房要等：收件人在家（不在外出途中）、沒有別人正走向發起者（避免兩人同時出門錯身而過後撲空）、世界路徑可用
          if (!v.cross) return true;
          const tg = people.get(v.targetId);
          return !!v.wp && personOk(tg, v.tpid) && !someoneComingTo(iid, v);
        };
        cur = [...list.filter((v) => visits.has(v.id) && v.phase === 'wait' && v.ended), ...list.filter((v) => visits.has(v.id) && v.phase === 'queued')].find(canGo);
        if (cur) {
          const tg = people.get(cur.targetId);
          cur.phase = cur.phase === 'wait' ? 'out2' : 'out'; cur.t0 = now;
          if (cur.cross) {
            if (cur.lane === undefined) { // 世界段的側位：依發起者 id 雜湊；同一對房子上已有別人佔了同一側就換另一側（同時走同一條路也不會疊在一起）
              const same = (o) => o !== cur && o.cross && VISIT_BUSY.has(o.phase) && ((o.pid === cur.pid && o.tpid === cur.tpid) || (o.pid === cur.tpid && o.tpid === cur.pid));
              let ln = laneOf(cur.initiatorId); if ([...visits.values()].some((o) => same(o) && o.lane === ln)) ln = -ln;
              cur.lane = ln; const ha = houses.get(cur.pid), hb = houses.get(cur.tpid); cur.wp = ha && hb ? worldPathOf(ha, hb, ln) : cur.wp; cur.wpVer = layoutVer;
            }
            cur.dest = 'B'; cur.spot = null; cur.spotRef = null; ini.route = xRoute(ini, cur);
          } else planOut(cur, ini, tg, now);
        }
      }
      ini.visitCur = cur || null;
      if (!cur) continue;
      const tg = people.get(cur.targetId), ph = cur.phase;
      if (VISIT_AWAY.has(ph)) {
        ini.visitAway = cur; ini.wantBubble = BUBBLE_OF[ph];
        if (!cur.cross && ini.route !== cur.route && cur.route) ini.route = cur.route; // 場景重建後人物換了新物件：接回原本的路徑（不瞬移）
        const atEnd = cur.cross ? advanceX(ini, cur, now) : true; // 跨房：這一段走完就換下一段（出門→小徑→對方房子）
        const inB = !cur.cross || ini.frame === 'B'; // 與收件人同一個座標系（才能面對面、重新規劃站位）
        const tgOk = !!tg && personOk(tg, rpidOf(cur));
        if (inB && tgOk) {
          ini.facePos = tg.pos;
          const arrived = !ini.route.length && !ini.moving, d = Math.hypot(ini.pos.x - tg.pos.x, ini.pos.z - tg.pos.z);
          if (!tg.visitAway && arrived && d < 2.6) tg.facePos = ini.pos; // 收件人轉過來面對發起者
          if ((ph === 'out' || ph === 'out2') && cur.spotRef && !arrived && now - cur.planAt > 400 && Math.hypot(tg.pos.x - cur.spotRef.x, tg.pos.z - cur.spotRef.z) > 0.9) planOut(cur, ini, tg, now); // 收件人走開了：重新規劃
          if ((ph === 'talk' || ph === 'report') && d > 2.6) { cur.phase = ph === 'talk' ? 'out' : 'out2'; cur.t0 = now; planOut(cur, ini, tg, now); continue; } // 收件人走遠了：追過去
        }
        const arrived = atEnd && !ini.route.length && !ini.moving;
        if (cur.cross && !cur.noReport && now - cur.t0 > OUT_MAX_X_MS && (ph === 'out' || ph === 'out2')) { cur.noReport = true; cur.ended = true; } // 跨房路上卡太久：中止（走回家）
        if (ph === 'out' && !cur.noReport && (arrived || (!cur.cross && now - cur.t0 > OUT_MAX_MS))) { cur.phase = cur.ended ? 'report' : 'talk'; cur.t0 = now; ini.route = []; }
        else if (ph === 'out2' && !cur.noReport && (arrived || (!cur.cross && now - cur.t0 > OUT_MAX_MS))) { cur.phase = 'report'; cur.t0 = now; ini.route = []; }
        else if (ph === 'talk' && (cur.ended || now - cur.t0 >= CONVERSE_MS)) { if (cur.ended && !cur.noReport) { cur.phase = 'report'; cur.t0 = now; } else goHome(cur, ini, 'back'); ini.visitAway = null; ini.wantBubble = null; }
        else if (ph === 'report' && now - cur.t0 >= REPORT_MS) { goHome(cur, ini, 'back2'); ini.visitAway = null; ini.wantBubble = null; }
        if (cur.phase === 'out' || cur.phase === 'out2' || cur.phase === 'talk' || cur.phase === 'report') { ini.visitAway = cur; ini.wantBubble = BUBBLE_OF[cur.phase]; }
        if (cur.noReport && VISIT_AWAY.has(cur.phase)) { goHome(cur, ini, 'back2'); ini.visitAway = null; ini.wantBubble = null; } // 中止：不回報，直接回去
      } else { // back／back2：走回原位（路徑跟著目標走），到了
        const home = cur.cross ? advanceX(ini, cur, now) : true; // 跨房：對方室內 → 門外 → 小徑 → 自己房子門外 → 室內回原位
        if (home && !ini.route.length && !ini.moving) {
          if (ph === 'back') { if (cur.noReport) { dropVisit(cur); ini.visitCur = null; } else cur.phase = 'wait'; } // 回到原位：沒事了（或被中止）就移除，否則在原位等互動結束
          else { dropVisit(cur); ini.visitCur = null; } // back2：回到原位，這筆演完了
        }
      }
    }
    for (const p of people.values()) setBubble(p, p.wantBubble);
  }
  function visitPlace(id) { // 給跟隨用：這筆互動的發起者「現在」在哪個場景、什麼位置（沒有動畫就 null）。室內：{scene,local}；主地圖小徑上：{scene:'overview',world}
    const v = visits.get(id), p = v && people.get(v.initiatorId);
    if (!p || !p.pos) return null;
    if (p.frame === 'W') return { scene: 'overview', world: { x: p.pos.x, y: 1.2, z: p.pos.z } };
    return { scene: p.frame === 'B' ? v.tpid : v.pid, local: { x: p.pos.x, z: p.pos.z } };
  }
  function visitLocal(id) { const pl = visitPlace(id); return pl && pl.local ? { ...pl.local } : null; }

  // ---- #17 連線（主地圖）、外牆「互動進行中」、桌上「外出中 → 對象」----
  // 連線：每一對有互動的房子一條，沿著人走的小徑（世界路徑）貼地的一條緞帶，貼圖（實線＋流動光點／虛線）沿路徑流動。
  // 樣式依信心度：確定（certain）＝實線＋光點；推測（inferred，#18）＝虛線。同一對房子多筆互動只畫一條（有任何一筆確定就用實線）。
  // 連線屬於「互動」而不是動畫：互動進行中（含收件人在訪客區的對象不畫線——訪客區沒有房子）或還有回報／回程的 visit 存在就畫；全部結束後移除。
  const connGroup = new THREE.Group(); scene.add(connGroup); // 放在 scene 底下（不在 world），rebuild 不會釋放它；幾何由這裡自己釋放
  const CONN_W = 0.9, CONN_Y = 0.14, CONN_PERIOD = 2.4, CONN_COLOR = '64,160,255';
  function flowTexture(kind) {
    const c = document.createElement('canvas'); c.width = 128; c.height = 32; const x = c.getContext('2d');
    if (kind === 'solid') {
      x.fillStyle = `rgba(${CONN_COLOR},0.62)`; x.fillRect(0, 11, 128, 10);
      const gr = x.createRadialGradient(96, 16, 0, 96, 16, 15); gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.45, 'rgba(200,238,255,0.95)'); gr.addColorStop(1, `rgba(${CONN_COLOR},0)`);
      x.fillStyle = gr; x.fillRect(64, 0, 64, 32);
    } else {
      x.fillStyle = `rgba(${CONN_COLOR},0.95)`;
      for (const x0 of [4, 68]) { x.beginPath(); x.roundRect(x0, 10, 46, 12, 6); x.fill(); }
    }
    const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; return t;
  }
  const connMat = {
    solid: V.mat.textured(flowTexture('solid'), { transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
    dashed: V.mat.textured(flowTexture('dashed'), { transparent: true, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }),
  };
  function ribbonGeo(pts) {
    const n = pts.length, pos = [], uv = [], idx = []; let acc = 0;
    for (let i = 0; i < n; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(n - 1, i + 1)], l = Math.hypot(b.x - a.x, b.z - a.z) || 1, nx = -(b.z - a.z) / l, nz = (b.x - a.x) / l;
      if (i) acc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z);
      pos.push(pts[i].x + (nx * CONN_W) / 2, CONN_Y, pts[i].z + (nz * CONN_W) / 2, pts[i].x - (nx * CONN_W) / 2, CONN_Y, pts[i].z - (nz * CONN_W) / 2);
      uv.push(acc / CONN_PERIOD, 0, acc / CONN_PERIOD, 1);
      if (i) { const k = i * 2; idx.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx); return g;
  }
  const conns = new Map(); // 房子對（排序後的 id 以 | 相接）→ { mesh, from, to, style, ver, pts }
  const exCounts = new Map(); // 房子 id → 與它有關、進行中的跨房互動 id 集合（外牆「互動進行中」）
  let vizSig = '', exSig = '';
  function dropLabel(c) { if (!c.label) return; connGroup.remove(c.label); c.label.material.map?.dispose(); c.label.material.dispose(); c.label = null; } // 虛線上的「推測」字牌（#18）
  function dropConn(k) { const c = conns.get(k); if (!c) return; dropLabel(c); connGroup.remove(c.mesh); c.mesh.geometry.dispose(); conns.delete(k); }
  function updateViz() { // 每幀：由互動清單與 visit 推出「該有哪些連線／外牆標示」，與現況不同才增刪
    const pairs = new Map(), ex = new Map();
    const addEx = (pid, id) => { if (pid && houses.has(pid)) { if (!ex.has(pid)) ex.set(pid, new Set()); ex.get(pid).add(id); } };
    const addPair = (from, to, conf, t) => {
      if (!from || !to || from === to || !houses.has(from) || !houses.has(to)) return;
      const k = [from, to].sort().join('|'), cur = pairs.get(k), certain = conf !== 'inferred';
      if (!cur) pairs.set(k, { from, to, t, certain });
      else { cur.certain = cur.certain || certain; if (t < cur.t) { cur.from = from; cur.to = to; cur.t = t; } }
    };
    const ends = (a, b) => (!a || houses.has(a)) && (!b || houses.has(b)); // 任一端的房子被刪了：連線沒了，另一端外牆的「互動進行中」也一併消失（對方在訪客區＝沒有房子的那端不算）
    for (const i of iaList) if (i.crossHouse && i.endedAt === null && ends(i.projectId, i.targetProjectId)) { addEx(i.projectId, i.id); addEx(i.targetProjectId, i.id); addPair(i.projectId, i.targetProjectId, i.confidence, i.startedAt); }
    for (const v of visits.values()) if (v.cross && !v.noReport && houses.has(v.pid) && houses.has(v.tpid)) { addEx(v.pid, v.id); addEx(v.tpid, v.id); addPair(v.pid, v.tpid, v.conf, v.order); }
    const sig = layoutVer + '#' + [...pairs].map(([k, p]) => `${k}:${p.from}:${p.certain}`).sort().join(';');
    if (sig !== vizSig) {
      vizSig = sig;
      for (const k of [...conns.keys()]) if (!pairs.has(k)) dropConn(k);
      for (const [k, p] of pairs) {
        let c = conns.get(k);
        if (c && (c.from !== p.from || c.ver !== layoutVer)) { dropConn(k); c = null; }
        if (!c) { const pts = worldPathOf(houses.get(p.from), houses.get(p.to)), mesh = new THREE.Mesh(ribbonGeo(pts), connMat.solid); mesh.frustumCulled = false; mesh.renderOrder = 5; connGroup.add(mesh); c = { mesh, from: p.from, to: p.to, ver: layoutVer, pts }; conns.set(k, c); }
        c.style = p.certain ? 'solid' : 'dashed'; c.mesh.material = connMat[c.style];
        if (c.style === 'dashed' && !c.label) { // 推測的連線：發起者房子的小徑中段（門口到廣場外緣的中點，只屬於這條連線）上方掛一塊「推測」字牌
          const q0 = c.pts[0], q1 = c.pts[Math.min(1, c.pts.length - 1)], mid = { x: (q0.x + q1.x) / 2, z: (q0.z + q1.z) / 2 }, sp = labelSprite('推測', { size: 48, color: '#ffffff', bg: 'rgba(64,160,255,0.92)' });
          sp.scale.multiplyScalar(0.9); sp.position.set(mid.x, 1.5, mid.z); sp.renderOrder = 11; connGroup.add(sp); c.label = sp;
        } else if (c.style === 'solid') dropLabel(c);
      }
    }
    const esig = [...ex].map(([k, set]) => `${k}:${set.size}`).sort().join(';');
    if (esig !== exSig) { exSig = esig; exCounts.clear(); for (const [k, set] of ex) exCounts.set(k, set); exteriorUpdate(lastAgents); }
  }
  // 桌上標示「外出中 → 對象」：跨房出差期間（走出門、小徑、對方房子、回來的路上）顯示在發起者的座位（桌子）上方，只在發起者自己房子的室內看得到
  const agentNames = new Map(); // agentId → 目前名稱（update() 維護）
  const awayTags = new Map(); // 發起者 id → { sp, text, pid }
  function dropTag(t) { t.sp.parent?.remove(t.sp); t.sp.material.map?.dispose(); t.sp.material.dispose(); }
  function updateAwayTags() {
    const want = new Map();
    for (const p of people.values()) { const v = p.visitCur; if (v?.cross && VISIT_BUSY.has(v.phase) && p.house && p.goal && houses.has(p.projectId)) { const nm = agentNames.get(v.targetId) || 'agent'; want.set(p.id, { p, pid: p.projectId, text: `外出中 → ${nm.length > 12 ? nm.slice(0, 11) + '…' : nm}` }); } }
    for (const [id, t] of [...awayTags]) if (!want.has(id) || want.get(id).text !== t.text || want.get(id).pid !== t.pid) { dropTag(t); awayTags.delete(id); }
    for (const [id, w] of want) {
      let t = awayTags.get(id), h = houses.get(w.pid);
      if (!t) { const sp = labelSprite(w.text, { size: 40, color: '#4a3a5c', bg: '#ffe9a8ee' }); sp.scale.multiplyScalar(0.55); sp.renderOrder = 11; h.room.add(sp); t = { sp, text: w.text, pid: w.pid }; awayTags.set(id, t); }
      const g = w.p.goal, d = g.deskIndex != null ? h.desks[g.deskIndex] : null;
      t.sp.position.set(d ? d.lx : g.lx, FLOOR_Y + 2.45, (d ? d.lz : g.lz) + 0.3);
    }
  }

  let sig = '';
  function update(projects, agents, dormant = []) {
    // 專案或 agent 數量/角色/名稱變動才重建；單純狀態變化只更新顏色
    const next = JSON.stringify([dormant.map((d) => [d.sessionId, d.projectId, d.recent]), projects.map((p) => [p.id, p.name]), agents.map((a) => [a.id, a.projectId, a.name, a.role, a.kind, a.subagents.map((s) => [s.id, s.type])])]);
    if (next !== sig) { sig = next; rebuild(projects, agents, dormant); }
    for (const a of agents) {
      const pr = people.get(a.id); if (!pr) continue;
      pr.status = a.status; pr.tool = a.tool || '';
      pr.ring.material.color.setHex(STATUS_COLOR[a.status] || 0xb8bfd0);
      pr.bang.visible = a.status === 'waiting';
      setPersonError(pr, errTypeOf(a));
    }
    agentNames.clear(); for (const a of agents) agentNames.set(a.id, a.name); lastAgents = agents;
    retarget(agents);
    syncSoldiers(agents);
    refreshDeskDecor(agents);
    lampsUpdate(agents);
  }

  // ---- 鏡頭與場景切換（見 docs/21-interior-scenes.md）----
  // 主地圖：flyTo／flyHome 的鏡頭飛行。室內：固定鏡頭，不飛行。進出房子用「淡出 → 切換 → 淡入」，期間輸入鎖定，拖曳／再點擊／Esc 可跳過。
  let fly = null;
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  function flyToPose(pos, tgt, ms = 1100) {
    fly = { p0: camera.position.clone(), t0: controls.target.clone(), p1: pos, t1: tgt, start: performance.now(), ms };
  }
  function switchView(id) { // 立刻切換目前渲染的場景（沒有動畫）；房子不存在就退回主地圖
    if (id !== 'overview' && !houses.has(id)) id = 'overview';
    view = id;
    controls.enabled = id === 'overview'; icontrols.enabled = id !== 'overview';
    if (id !== 'overview') { fly = null; resetInterior(); }
  }
  function commit() { // 轉場中間（畫面全黑時）真正切換，並執行排隊的動作（例如切回主地圖後才開始飛行）
    if (target !== 'overview' && !houses.has(target)) target = 'overview'; // 目標房子在轉場途中被刪了
    if (view !== target) switchView(target);
    const f = afterSwitch; afterSwitch = null; f?.();
  }
  function skipTransition() { // 跳過動畫：直接完成切換、遮罩淡掉
    if (transition === 'idle') return;
    clearTimeout(fadeTimer); fadeTimer = null;
    commit(); transition = 'idle'; fadeEl.style.opacity = '0';
  }
  function goto(id, then = null) { // 目標場景：'overview' 或房子 id。連續操作時以最後一次為準，一定會停在最後要求的場景
    if (transition === 'in') skipTransition();
    afterSwitch = then; target = id;
    if (transition === 'out') return; // 淡出途中改目標：切換時直接去新的目標
    if (view === id) { commit(); return; }
    transition = 'out'; fadeEl.style.opacity = '1';
    fadeTimer = setTimeout(() => {
      commit(); transition = 'in'; fadeEl.style.opacity = '0';
      fadeTimer = setTimeout(() => { transition = 'idle'; fadeTimer = null; }, FADE_MS);
    }, FADE_MS);
  }
  function flyTo(projectId) { // 回到主地圖並飛到房子前面（已在、或正要進入那間室內則不動）
    if (!houses.has(projectId) || target === projectId) return;
    goto('overview', () => {
      const h = houses.get(projectId); if (!h) return;
      const tgt = new THREE.Vector3(h.x + h.ux * (HD / 2), 7, h.z + h.uz * (HD / 2)); // 目標高度 7、鏡頭高 14：外牆牌子（高約 11~15）與房名牌才不會落在畫面上緣之外
      flyToPose(new THREE.Vector3(h.x + h.ux * 24, 14, h.z + h.uz * 24).add(new THREE.Vector3(-h.uz * 3, 0, h.ux * 3)), tgt);
    });
  }
  function enterRoom(projectId) { if (houses.has(projectId)) goto(projectId); } // 切換到那間房子的室內場景
  function exitRoom() { goto('overview'); }                                      // 回主地圖（主地圖鏡頭停在離開時的位置）
  function flyHome() { // 全景：在主地圖就飛回全景位置；在室內就切回主地圖並直接擺到全景位置
    const fromRoom = view !== 'overview' || target !== 'overview';
    goto('overview', () => { if (fromRoom) { camera.position.copy(home.pos); controls.target.copy(home.target); } else flyToPose(home.pos.clone(), home.target.clone(), 1300); });
  }
  renderer.domElement.addEventListener('wheel', () => { skipTransition(); fly = null; userCancelFollow(); }, { passive: true });

  // ---- 地點與跟隨（#15；見 docs/27-interactions.md）----
  // 「地點」＝ { scene: 房子 id｜'overview'｜'guest', world?: {x,y,z} }：
  //   房子 id → 那間房的室內場景（室內鏡頭固定，所以只切換場景）；'guest'（或房子不存在）→ 主地圖的訪客區；
  //   'overview' ＋ world → 主地圖上的某個世界座標（#16／#17 的人物在小徑上走動時，由 followTarget 每幀回傳目前座標）。
  // follow(fn)：fn() 每幀被呼叫，回傳目前的地點（或 null＝目標不存在，停止跟隨）；follow(null) 靜默停止。
  // 使用者手動操作鏡頭（拖曳、滾輪、flyTo／enterRoom／exitRoom／flyHome）會取消跟隨並呼叫 onFollowCancel。
  const GUEST_WORLD = { x: 0, y: 1.5, z: 3.4 }, FOLLOW_OFFSET = { x: 0, y: 12, z: 20 }; // 訪客區標示的位置；主地圖跟隨時鏡頭相對目標的偏移
  const resolvePlace = (pl) => {
    if (!pl) return null;
    if (pl.scene !== 'overview' && pl.scene !== 'guest' && houses.has(pl.scene)) return { scene: pl.scene, local: pl.local ?? null };
    return { scene: 'overview', world: pl.world ?? GUEST_WORLD };
  };
  const poseFor = (w) => ({ pos: new THREE.Vector3(w.x + FOLLOW_OFFSET.x, w.y + FOLLOW_OFFSET.y, w.z + FOLLOW_OFFSET.z), tgt: new THREE.Vector3(w.x, w.y, w.z) });
  function focusPlace(raw) { // 單次飛到某個地點（不跟隨）；手動操作：會取消目前的跟隨
    userCancelFollow();
    const pl = resolvePlace(raw); if (!pl) return;
    if (pl.scene !== 'overview') return goto(pl.scene);
    goto('overview', () => { const { pos, tgt } = poseFor(pl.world); flyToPose(pos, tgt); });
  }
  let followRoomT = performance.now();
  function followRoom(loc) { // 室內鏡頭追蹤走位：預設位置加上「目標位置的一半」（夾在 ±3.5 內），每幀逐步靠近；鏡頭與注視點一起平移，視角不變
    const want = { x: Math.max(-3.5, Math.min(3.5, loc.x * 0.5)), z: Math.max(-2.5, Math.min(3.5, loc.z * 0.5)) };
    const now = performance.now(), k = 1 - Math.exp(-Math.min((now - followRoomT) / 1000, 0.25) / 0.25); followRoomT = now; // 依經過時間平滑（與畫面幀率無關），約 0.25 秒趕上
    const dx = (want.x - roomOff.x) * k, dz = (want.z - roomOff.z) * k;
    icam.position.x += dx; icam.position.z += dz; icontrols.target.x += dx; icontrols.target.z += dz; roomOff = { x: roomOff.x + dx, z: roomOff.z + dz };
  }
  let followFn = null, followPhase = 'approach', followFlown = false, followPlace = null;
  function follow(fn) { followFn = fn || null; followPhase = 'approach'; followFlown = false; followPlace = null; followRoomT = performance.now(); }
  function userCancelFollow() { if (!followFn) return; follow(null); onFollowCancel?.(); }
  function tickFollow() { // 每幀：把鏡頭帶到目前的跟隨地點；轉場中不動
    if (!followFn) return;
    let pl;
    try { pl = resolvePlace(followFn()); } catch (e) { console.error('[follow] 跟隨目標函式出錯，已解除跟隨：', e); follow(null); onFollowCancel?.(); return; } // 不能讓例外中斷每幀的 render
    if (!pl) return void follow(null);
    followPlace = pl;
    if (transition !== 'idle') return;
    if (view !== pl.scene) return void goto(pl.scene); // 室內：只切換場景（鏡頭固定）；或從室內回主地圖
    if (pl.scene !== 'overview') { if (pl.local) followRoom(pl.local); return; } // 室內：鏡頭跟著發起者的走位平移
    const { pos, tgt } = poseFor(pl.world);
    if (followPhase === 'approach') { // 先用飛行動畫靠近（目標在動時，終點每幀更新）；到了再改成逐幀平滑追蹤
      if (fly) { fly.p1.copy(pos); fly.t1.copy(tgt); } else if (!followFlown) { flyToPose(pos, tgt); followFlown = true; } else followPhase = 'track';
    } else { camera.position.lerp(pos, 0.15); controls.target.lerp(tgt, 0.15); }
  }

  // ---- 給階段三的人物場景介面：查詢人物在哪個場景、讓人物出現／消失在某個場景（不切換使用者視角）----
  const getPersonScene = (id) => people.get(id)?.scene ?? null; // 'overview'｜房子 id｜null（不在任何場景，或查無此人）
  function placePerson(id, sceneId, at = {}) { // 指定人物出現在某個場景；sceneId=null 讓他消失。at={x,z,yaw}（房子本地座標），預設在門口外側 DOOR_OUT
    const p = people.get(id);
    if (!p || !p.house || (sceneId !== null && sceneId !== 'overview' && !houses.has(sceneId))) return false;
    p.pinned = true; p.route = []; p.moving = false; p.frame = 'home'; p.bh = null; // 指定位置＝結束跨房出差（座標一律是房子本地座標）
    if (sceneId !== null) { p.pos = { x: at.x ?? DOOR_OUT.x, z: at.z ?? DOOR_OUT.z }; p.yaw = at.yaw ?? 0; p.baseY = baseY(p.pos.z); p.group.position.set(p.pos.x, p.baseY, p.pos.z); p.group.rotation.y = p.yaw; }
    personTo(p, sceneId);
    return true;
  }
  function inspectScene(id) { // 測試／除錯用：某個場景裡有哪些東西（室內場景不該含園區與其他房子）
    const root = id === 'overview' ? scene : houses.get(id)?.scene; if (!root) return null;
    const within = (o) => rootOf(o) === root;
    return {
      exteriors: [...houses].filter(([, h]) => within(h.grp)).map(([projectId, h]) => ({ projectId, roofOpaque: h.roof.visible && h.roof.material.opacity === 1 && !h.roof.material.transparent })),
      rooms: [...houses].filter(([, h]) => within(h.room)).map(([projectId]) => projectId),
      monitor: within(monitorG), people: [...people].filter(([, p]) => within(p.group)).map(([pid]) => pid),
    };
  }
  function unpinPerson(id) { // 交還給自動規則：回到自己房子的室內，並依目標走回去
    const p = people.get(id); if (!p) return false;
    p.pinned = false;
    if (p.goal) { personTo(p, autoScene(p, p.goal)); p.route = buildRoute(p.pos, { x: p.goal.lx, z: p.goal.lz }); }
    return true;
  }

  // 點小人 → 切到那個 agent 的終端機
  const ray = new THREE.Raycaster(), mouse = new THREE.Vector2();
  let downAt = null;
  renderer.domElement.addEventListener('pointerdown', (e) => {
    if (transition !== 'idle') { skipTransition(); downAt = null; fly = null; return; } // 轉場中：這次按下只用來跳過動畫，不算點擊
    downAt = [e.clientX, e.clientY]; fly = null;
  });
  renderer.domElement.addEventListener('pointermove', (e) => { // 按著滑鼠拖曳（旋轉／平移）＝手動操作鏡頭：取消跟隨
    if (followFn && downAt && e.buttons !== 0 && Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) userCancelFollow();
  });
  renderer.domElement.addEventListener('pointerup', (e) => {
    if (!downAt || transition !== 'idle' || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return; // 拖曳旋轉不算點擊
    const r = renderer.domElement.getBoundingClientRect();
    mouse.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(mouse, camOf(view));
    const cur = view === 'overview' ? scene : houses.get(view)?.scene; // 只能點到目前場景裡的東西
    const visible = (o) => { if (o.material?.visible === false) return false; for (; o; o = o.parent) if (!o.visible) return false; return true; };
    const hit = ray.intersectObjects(pickables.filter((o) => rootOf(o) === cur), true).find((h) => visible(h.object));
    if (!hit) return;
    // 小人優先；否則看有沒有點到房子（往上找帶有 agentId / projectId 的物件）
    let o = hit.object;
    const u = (x) => x.userData;
    while (o && ['agentId', 'dormantId', 'moreFor', 'emptyDesk', 'projectId'].every((k) => u(o)[k] === undefined)) o = o.parent;
    if (!o) return;
    if (u(o).agentId !== undefined) onPickAgent(u(o).agentId);
    else if (u(o).dormantId !== undefined) onPickDormant(u(o).dormantId);
    else if (u(o).moreFor !== undefined) onPickMore(u(o).moreFor);
    else if (u(o).emptyDesk !== undefined) onPickDesk?.(u(o).emptyDesk.projectId, u(o).emptyDesk.index);
    else if (u(o).projectId !== undefined) onPickProject(u(o).projectId);
  });

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    if (!w || !h) return;
    renderer.setSize(w, h); for (const c of [camera, icam]) { c.aspect = w / h; c.updateProjectionMatrix(); }
  }
  new ResizeObserver(resize).observe(container); resize();

  let lastP = performance.now(), lastM = lastP, lastA = lastP;
  renderer.setAnimationLoop(() => {
    const t = clock.getElapsedTime(), now = performance.now();
    if (view === 'overview') { // 主地圖才有的裝飾動畫（在室內時不更新，省效能）
      clouds.rotation.y = t * 0.012;
      for (const sm of smokes) { const k = (t * 0.35 + sm.ph) % 1; sm.m.position.set(sm.x + k * 0.9, sm.y + k * 2.6, sm.z); sm.m.scale.setScalar(0.5 + k * 0.9); sm.m.material.opacity = 0.8 * (1 - k); }
      ripple.scale.setScalar(1 + ((t * 0.6) % 1) * 1.1); ripple.material.opacity = 0.7 * (1 - ((t * 0.6) % 1));
      connMat.solid.map.offset.x = connMat.dashed.map.offset.x = -((t * 0.5) % 1); // 連線的光點／虛線沿路徑流動（從發起者往對方）
    }
    // 以下是「資料」的更新：不管現在看哪個場景都持續進行（切回去時狀態才是對的）
    stepMonitor(Math.min((now - lastM) / 1000, 0.25)); lastM = now;
    stepVisits(now); updateAwayTags(); updateViz(); stepPeople(Math.min((now - lastP) / 1000, 0.25)); stepSoldiers(Math.min((now - lastP) / 1000, 0.25), t); lastP = now;
    const dtA = Math.min((now - lastA) / 1000, 0.25); lastA = now;
    for (const p of people.values()) {
      if (p.born >= 0) { // 登場：由小放大並微微彈一下
        const k = Math.min((t - p.born) / 0.5, 1), c = 1.70158, e = 1 + (c + 1) * Math.pow(k - 1, 3) + c * Math.pow(k - 1, 2);
        p.group.scale.setScalar(Math.max(e, 0.001)); if (k >= 1) { p.born = -1; p.group.scale.setScalar(1); }
      }
      const walking = !!p.house && (p.moving || p.route.length > 0);
      const talking = !!p.visitAway && !walking; // #16：出差中站著對話——輕輕比手勢（不套用工作／等待的動作）
      const swing = walking ? Math.sin(t * 10) * 0.8 : talking ? Math.sin(t * 3) * 0.35 : p.status === 'working' ? Math.sin(t * 9) * 0.9 : p.status === 'waiting' ? -2.4 : Math.sin(t * 1.4) * 0.08; // 工作中擺動、等你回覆時舉手
      p.arms[0].rotation.x = swing; p.arms[1].rotation.x = walking ? -swing : talking ? -0.9 + Math.sin(t * 3.7) * 0.3 : p.status === 'working' ? -swing : p.status === 'waiting' ? -2.4 : swing;
      const gl = p.goal, seated = !!p.house && !!gl && p.frame === 'home' && !walking && !talking && !p.visitAway && ((gl.zone === 'desk' && gl.action === 'working') || !!gl.sit); // 坐著：桌邊工作、休息區沙發
      p.sitK += ((seated ? 1 : 0) - p.sitK) * (1 - Math.exp(-dtA * 12)); if (Math.abs((seated ? 1 : 0) - p.sitK) < 0.003) p.sitK = seated ? 1 : 0;
      p.rig.position.y = -SIT_DROP * p.sitK; // 坐下：整個身體往下沉到椅面
      p.legs[0].rotation.x = walking ? -swing : -(Math.PI / 2) * p.sitK; p.legs[1].rotation.x = walking ? swing : -(Math.PI / 2) * p.sitK; // 走路：腿與手反向擺動；坐下：大腿水平往前
      p.handsUp = p.status === 'waiting' && !walking && !talking;
      p.anim = resolveAnim(p, performance.now(), walking);
      const toolBob = applyToolAnim(p, t, walking); // 坐著工作時依工具覆寫手臂與道具
      const base = p.house ? p.baseY : (p.group.userData.base ?? (p.group.userData.base = p.group.position.y));
      for (const s of p.subs.values()) s.group.position.y = Math.abs(Math.sin(t * 7 + s.phase)) * 0.18; // subagent 一直在忙
      if (walking) p.group.position.y = base + Math.abs(Math.sin(t * 10)) * 0.1; // 走路：輕輕彈跳
      else if (talking) p.group.position.y = base;
      else if (p.status === 'working') p.group.position.y = base + (p.anim ? toolBob : Math.abs(Math.sin(t * 6)) * 0.25) * (1 - 0.8 * p.sitK); // 工作中：依工具動畫上下跳動（沒有 anim 的情況維持原樣；坐著時幅度縮小）
      else if (p.status === 'waiting') p.group.position.y = base + (Math.sin(t * 10) > 0 ? 0.12 : 0);
      else p.group.position.y = base;
      if (p.errSp) placeErrIcon(p);
      if (p.status === 'starting') p.ring.scale.setScalar(1 + Math.sin(t * 5) * 0.15); else p.ring.scale.setScalar(1);
    }
    updateDeskPlus();
    for (const d of dormants) { d.group.scale.y = 1 + Math.sin(t * 1.2 + d.phase) * 0.025; d.z.position.y = 2.5 + (Math.sin(t * 1.5 + d.phase) + 1) * 0.14; }
    for (const sl of sleepers) { const br = 1 + Math.sin(t * 1.2 + sl.phase) * 0.035; sl.inner.scale.set(SLEEP_SCALE, SLEEP_SCALE * br, SLEEP_SCALE); sl.zz.position.y = sl.zBase + (Math.sin(t * 1.5 + sl.phase) + 1) * 0.12; } // #7：呼吸、Zzz 上下飄
    for (const l of lamps) {
      const on = l.waiting && Math.sin(t * 6) > -0.2;
      l.lamp.material.color.setHex(on ? 0xffc233 : 0x444444);
    }
    tickFollow();
    // 只 render 目前的場景
    const room = view === 'overview' ? null : houses.get(view);
    if (room) { icontrols.update(); renderer.render(room.scene, icam); return; }
    if (fly) {
      const k = Math.min((performance.now() - fly.start) / fly.ms, 1), e = ease(k);
      camera.position.lerpVectors(fly.p0, fly.p1, e); controls.target.lerpVectors(fly.t0, fly.t1, e);
      if (k >= 1) fly = null;
    }
    controls.update(); camera.updateMatrixWorld(); exteriorScale();
    renderer.render(scene, camera);
  });

  // 唯讀快照（給自動化畫面測試用）：回傳的是複本，改它不會影響場景。見 docs/21-interior-scenes.md。
  // 在任何場景下都可讀（背景場景的資料持續更新）。camera.mode／room 與舊版相容；scene＝目前渲染的場景、transition＝idle|out|in。
  // wall 先預留為 null，之後的 ticket 填入。zone／goal／action／deskIndex／target 見 docs/14-agent-placement.md。
  // houses[]：w/d 房子尺寸；onScreen 主地圖鏡頭下整棟是否都在畫面內；desks[]：{ index, x, z, lx, lz（室內座標＝房子本地座標）, ownerId }
  // people[]：scene 所在場景；x/z 是「該場景」的世界座標（室內＝房子本地座標）；insideHouse 是否站在房子範圍內（穿牆檢查用）；
  //   labelVisible 等標籤欄位＝「目前渲染的場景」裡是否畫得出來；nameRect 等螢幕矩形用該場景自己的鏡頭計算
  const rv = new THREE.Vector3(), uv = new THREE.Vector3(), cv = new THREE.Vector3();
  const rectOf = (sp) => { // 名牌（Sprite，永遠面向鏡頭）在畫面上的矩形（CSS 像素）；不在任何場景時 null
    if (!sp) return null;
    const id = sceneIdOf(sp); if (id === null) return null;
    const cam = camOf(id);
    sp.getWorldPosition(cv); rv.setFromMatrixColumn(cam.matrixWorld, 0); uv.setFromMatrixColumn(cam.matrixWorld, 1);
    const sc = new THREE.Vector3(); sp.getWorldScale(sc); const W = renderer.domElement.clientWidth / 2, H = renderer.domElement.clientHeight / 2;
    const xs = [], ys = [];
    for (const a of [-1, 1]) for (const b of [-1, 1]) { const q = cv.clone().addScaledVector(rv, (a * sc.x) / 2).addScaledVector(uv, (b * sc.y) / 2).project(cam); xs.push((q.x + 1) * W); ys.push((1 - q.y) * H); }
    return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  };
  function inHouse(wp, sceneId) { // 世界座標 wp（所在場景 sceneId）是否在某間房子的範圍內；室內場景的世界座標就是房子本地座標
    if (sceneId === null) return false;
    if (sceneId !== 'overview') return Math.abs(wp.x) <= HW / 2 + 0.3 && Math.abs(wp.z) <= HD / 2 + 0.3;
    return [...houses.values()].some((h) => { const l = h.grp.worldToLocal(wp.clone()); return Math.abs(l.x) <= HW / 2 + 0.3 && Math.abs(l.z) <= HD / 2 + 0.3; });
  }
  function snapshot() {
    scene.updateMatrixWorld(true); camera.updateMatrixWorld(true); icam.updateMatrixWorld(true);
    for (const h of houses.values()) h.scene.updateMatrixWorld(true);
    exteriorScale(); scene.updateMatrixWorld(true); // 牌子的放大倍率依目前鏡頭即時計算，rect 才準
    const v = new THREE.Vector3();
    const onScreen = (grp) => [[-1, 0, -1], [1, 0, -1], [-1, 0, 1], [1, 0, 1], [0, 1, 0]].every(([a, b, c]) => {
      v.set(a * (HW / 2 + 0.3), b * 9, c * (HD / 2 + 0.3)); grp.localToWorld(v); v.project(camera);
      return v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1;
    });
    const mp = new THREE.Vector3(0, TANK_Y + TANK_H + 1.5, 0).project(camera);
    const ov = view === 'overview';
    return {
      monitor: { x: monitorG.position.x, z: monitorG.position.z, cpu: mon.data?.cpu ?? null, mem: mon.data?.mem ?? null, memUsedGB: mon.data?.memUsedGB ?? null, memTotalGB: mon.data?.memTotalGB ?? null, waterLevel: mon.level, spin: mon.spin, label: mon.label, visible: mp.z < 1 && Math.abs(mp.x) <= 1 && Math.abs(mp.y) <= 1 },
      follow: { active: !!followFn, place: followPlace ? { scene: followPlace.scene, world: followPlace.world ? { ...followPlace.world } : null, local: followPlace.local ? { ...followPlace.local } : null } : null, phase: followFn ? followPhase : null, roomOffset: { ...roomOff } },
      frames: renderer.info.render.frame, scene: view, transition, targetScene: target, controlsEnabled: controls.enabled, gpu: { geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures, calls: renderer.info.render.calls, triangles: renderer.info.render.triangles },
      camera: { mode: ov ? 'overview' : 'interior', room: ov ? null : view, pos: (ov ? camera : icam).position.toArray(), target: (ov ? controls : icontrols).target.toArray(), flying: !!fly },
      houses: [...houses].map(([projectId, h]) => ({
        projectId, name: h.name, x: h.x, z: h.z, w: HW, d: HD, wall: null,
        onScreen: onScreen(h.grp), hintVisible: h.hint ? !!labelShown(h.hint) : null,
        exterior: { interaction: { count: h.iaN ?? 0, visible: !!labelShown(h.iaSp), text: h.iaText || '', rect: h.iaSp && labelShown(h.iaSp) ? rectOf(h.iaSp) : null }, waiting: h.waiting ?? 0, visible: !!labelShown(h.waitSp), text: h.waitText || '', rect: h.waitSp && labelShown(h.waitSp) ? rectOf(h.waitSp) : null, nameRect: rectOf(h.nameSp),
          errors: h.errSps.map((sp) => ({ type: sp.userData.errType, count: sp.userData.errCount, text: sp.userData.errText, icon: ERR_STYLE[sp.userData.errType].icon, color: ERR_STYLE[sp.userData.errType].color, visible: !!labelShown(sp), rect: labelShown(sp) ? rectOf(sp) : null })) }, // #12 外牆錯誤牌子：每個類型一筆（左到右） // 外牆待決標示（#10）：waiting＝等使用者決定的 agent 數
        desks: h.desks.map((d) => { const w = h.room.localToWorld(new THREE.Vector3(d.lx, 0, d.lz)); const owner = [...(seats.get(projectId) ?? [])].find(([, i]) => i === d.index); return { index: d.index, x: w.x, z: w.z, lx: d.lx, lz: d.lz, ownerId: owner ? owner[0] : null, ...deskSnapshot(d, !owner, projectId) }; }),
      })),
      people: [...people].map(([id, pr]) => {
        const w = pr.group.getWorldPosition(new THREE.Vector3()), g = pr.goal, h = pr.house, sc = pr.scene, fr = pr.group.parent;
        const walking = !!h && (pr.moving || pr.route.length > 0);
        const wy = h && fr ? pr.yaw + fr.rotation.y : pr.group.rotation.y;
        const cam = camOf(sc ?? 'overview'), toCam = Math.atan2(cam.position.x - w.x, cam.position.z - w.z);
        const tw = g && h && fr ? fr.localToWorld(new THREE.Vector3(g.lx, 0, g.lz)) : null;
        return {
          id, scene: sc, status: pr.status ?? null, projectId: pr.projectId ?? null, x: w.x, z: w.z, lx: h && pr.frame !== 'W' ? pr.pos.x : null, lz: h && pr.frame !== 'W' ? pr.pos.z : null, frame: h ? pr.frame : null, insideHouse: inHouse(w, sc),
          zone: !h ? 'plaza' : !g ? null : walking ? 'walking' : g.zone, goal: !h ? 'plaza' : g?.zone ?? null, action: h ? (g?.action ?? null) : null, anim: pr.anim ?? null, deskIndex: g?.deskIndex ?? null,
          target: tw ? { x: tw.x, z: tw.z } : { x: w.x, z: w.z },
          walking, handsUp: !!pr.handsUp, bang: pr.bang.visible, queueLabel: pr.queue.visible, opacity: pr.bodyMat.opacity,
          pose: { legX: pr.legs.map((l) => l.rotation.x), armX: pr.arms.map((a) => a.rotation.x), rigY: pr.rig.position.y, sitK: pr.sitK, headTopY: pr.headTop.getWorldPosition(new THREE.Vector3()).y, nameY: pr.name.getWorldPosition(new THREE.Vector3()).y, bubbleY: pr.bubble ? pr.bubble.sp.getWorldPosition(new THREE.Vector3()).y : null, bangY: pr.bang.getWorldPosition(new THREE.Vector3()).y }, // 方塊人物的肢體角度與標示高度（測試用）
          soldierBadge: pr.badgeText, labelVisible: !!labelShown(pr.name), badgeVisible: pr.badgeSp ? !!labelShown(pr.badgeSp) : false, queueVisible: !!labelShown(pr.queue), nameRect: rectOf(pr.name), badgeRect: rectOf(pr.badgeSp),
          error: pr.errType ? { type: pr.errType } : null, errorVisible: !!labelShown(pr.errSp), errorRect: rectOf(pr.errSp), // #12 室內錯誤圖示（名牌左側）
          awayTag: (() => { const t = awayTags.get(id); return t ? { text: t.text, visible: !!labelShown(t.sp), rect: labelShown(t.sp) ? rectOf(t.sp) : null } : null; })(),
          visit: pr.visitCur ? { id: pr.visitCur.id, cross: pr.visitCur.cross, phase: pr.visitCur.phase, targetId: pr.visitCur.targetId, ended: pr.visitCur.ended, away: !!pr.visitAway, facingTarget: (() => { const t2 = people.get(pr.visitCur.targetId); return !!t2?.pos && Math.abs(wrapPi(Math.atan2(t2.pos.x - pr.pos.x, t2.pos.z - pr.pos.z) - pr.yaw)) < 0.35; })() } : null,
          bubble: pr.bubble ? pr.bubble.kind : null, bubbleVisible: pr.bubble ? !!labelShown(pr.bubble.sp) : false, bubbleRect: rectOf(pr.bubble?.sp), facingFace: pr.facePos ? Math.abs(wrapPi(Math.atan2(pr.facePos.x - pr.pos.x, pr.facePos.z - pr.pos.z) - pr.yaw)) < 0.35 : null,
          facingCamera: Math.abs(wrapPi(toCam - wy)) < 0.4, facingDesk: !!h && Math.abs(wrapPi(pr.yaw - Math.PI)) < 0.35,
        };
      }),
      visits: [...visits.values()].map((v) => ({ id: v.id, initiatorId: v.initiatorId, targetId: v.targetId, projectId: v.pid, phase: v.phase, ended: v.ended, noReport: v.noReport, spot: v.spot ? { ...v.spot } : null, cross: v.cross, targetProjectId: v.tpid, dest: v.dest, lane: v.lane })), // #16 訪談動畫狀態（#17：cross＝跨房、dest＝往對方 B｜回家 A）
      connections: [...conns].map(([key, c]) => ({ key, from: c.from, to: c.to, style: c.style, points: c.pts.map((q) => ({ x: q.x, z: q.z })), visible: view === 'overview' && connGroup.visible, label: c.label ? { text: '推測', visible: !!labelShown(c.label) && connGroup.visible, rect: rectOf(c.label) } : null })), // #17 主地圖連線（points＝沿小徑的世界路徑，從發起者的房子到對方）
      // 士兵：zone＝entering（還沒走到桌旁）｜at-desk（站在指揮官桌旁／附近）｜leaving（收工走向門口）；labelY 名牌高度（並排者錯開）
      soldiers: [...soldiers.values()].map((s) => {
        const w = s.group.getWorldPosition(new THREE.Vector3());
        return {
          id: s.id, parentId: s.parentId, type: s.type, projectId: s.pid, zone: s.leaving ? 'leaving' : s.arrived ? 'at-desk' : 'entering',
          x: w.x, z: w.z, lx: s.pos.x, lz: s.pos.z, insideHouse: inHouse(w, s.pid), walking: s.moving || s.route.length > 0,
          target: s.goal ? (() => { const q = s.group.parent.localToWorld(new THREE.Vector3(s.goal.lx, 0, s.goal.lz)); return { x: q.x, z: q.z }; })() : null, labelY: s.label.position.y, labelRect: rectOf(s.label), labelVisible: !!labelShown(s.label),
        };
      }),
    };
  }

  // #7：在 snapshot() 的結果上加入休眠睡覺者：sleepers[]、houses[].sleepers／moreCount／moreScreen
  function snapshotWithSleepers() {
    const s = snapshot(), rect = renderer.domElement.getBoundingClientRect(), v = new THREE.Vector3();
    const screen = (obj, p) => { v.copy(p); obj.localToWorld(v); v.project(icam); return { x: rect.left + ((v.x + 1) / 2) * rect.width, y: rect.top + ((1 - v.y) / 2) * rect.height }; }; // 睡覺者在室內，用室內鏡頭投影
    s.sleepers = sleepers.map((e) => {
      const w = e.group.getWorldPosition(new THREE.Vector3());
      return {
        id: e.id, projectId: e.projectId ?? null, zone: 'sleep', action: 'sleeping', spot: e.spot.spot,
        x: w.x, z: w.z, lx: e.group.position.x, lz: e.group.position.z, insideHouse: inHouse(w, e.projectId),
        lying: true, blanket: e.blanket.visible, zzz: e.zz.visible, cap: e.cap.visible, recent: e.recent, opacity: e.body.material.opacity,
        screen: screen(e.group, new THREE.Vector3(0, 0.45, 0.41)), labelVisible: !!labelShown(e.name), labelRect: rectOf(e.name),
      };
    });
    for (const h of s.houses) { const i = sleepInfo.get(h.projectId); h.sleepers = i?.shown ?? 0; h.moreCount = i?.more ?? 0; h.moreLabelVisible = i?.moreGroup ? !!labelShown(i.moreGroup.children.find((c) => c.isSprite)) : null; h.moreScreen = i?.moreGroup ? screen(i.moreGroup, new THREE.Vector3(0, 1.0, 0)) : null; }
    return s;
  }

  // 測試用：掃描所有場景（主地圖與每間房子的室內）的材質與貼圖，確認方塊像素風的規則（沒有卡通／發光材質、像素貼圖用最近鄰且無 mipmap、沒有燈光與陰影）
  function audit() {
    const roots = [scene, ...[...houses.values()].map((h) => h.scene)], types = {}, mats = new Set(), texs = new Set(); let meshes = 0, lights = 0, gradientMaps = 0, emissive = 0;
    for (const r of roots) r.traverse((o) => { if (o.isMesh || o.isSprite) meshes++; if (o.isLight) lights++; for (const m of o.material ? [].concat(o.material) : []) mats.add(m); });
    for (const m of mats) {
      types[m.type] = (types[m.type] || 0) + 1; if (m.gradientMap) gradientMaps++; if (m.emissive && m.emissive.getHex() !== 0) emissive++;
      for (const v of Object.values(m)) if (v && v.isTexture) texs.add(v);
    }
    return { materialTypes: types, materials: mats.size, meshes, lights, gradientMaps, emissive, shadowMap: renderer.shadowMap.enabled, pixelRatio: renderer.getPixelRatio(), antialias: !!renderer.getContextAttributes()?.antialias,
      textures: [...texs].map((t) => ({ pixel: !!t.userData.shared, mag: t.magFilter === THREE.NearestFilter ? 'nearest' : 'other', min: t.minFilter === THREE.NearestFilter ? 'nearest' : 'other', mipmaps: !!t.generateMipmaps, srgb: t.colorSpace === THREE.SRGBColorSpace })) };
  }

  return {
    update, snapshot: snapshotWithSleepers, audit, setSysinfo, skipTransition,
    // 手動操作鏡頭的入口：會取消跟隨
    flyTo: (id) => { userCancelFollow(); flyTo(id); }, enterRoom: (id) => { userCancelFollow(); enterRoom(id); }, exitRoom: () => { userCancelFollow(); exitRoom(); }, flyHome: () => { userCancelFollow(); flyHome(); },
    focusPlace, follow, syncVisits, visitLocal, visitPlace,
    getPersonScene, placePerson, unpinPerson, inspectScene,
    setPose: (pos, tgt) => { fly = null; camera.position.set(...pos); controls.target.set(...tgt); },
    setInteriorPose: (pos, tgt) => { icam.position.set(...pos); icontrols.target.set(...tgt); icontrols.update(); }, // 除錯／截圖用：室內鏡頭（下次進房或 resetInterior 會重設）
    debug: () => ({ pos: camera.position.toArray(), target: controls.target.toArray(), flying: !!fly }),
  };
}
