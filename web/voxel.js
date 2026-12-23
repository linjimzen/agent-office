// 方塊像素風：貼圖產生器、材質庫、方塊幾何建構器（見 docs/30-voxel-style.md）。
// 規則：
//  - 所有貼圖都在 Canvas 用程式畫出（固定種子的偽隨機，每次載入長一樣），不使用任何外部圖檔。
//  - 場景裡所有材質都從這裡建立（其他程式不直接 new 材質）；共用的材質／幾何／貼圖標記 userData.shared，disposeTree 不會釋放它們。
//  - 光影：不用燈光。每個面的亮度（頂面亮、側面中、底面暗）在建立幾何時寫進頂點色，材質是不吃光的 MeshBasicMaterial。
import * as THREE from 'three';

// ------------------------------------------------------------ 偽隨機
export function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const strSeed = (s) => { let h = 2166136261; for (const c of s) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };

// ------------------------------------------------------------ 顏色小工具（'#rrggbb' 字串）
const hex2 = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
const toHex = (r, g, b) => '#' + [r, g, b].map((v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
const adj = (h, f) => { const [r, g, b] = hex2(h); return toHex(r * f, g * f, b * f); };
const mixc = (a, b, t) => { const x = hex2(a), y = hex2(b); return toHex(x[0] + (y[0] - x[0]) * t, x[1] + (y[1] - x[1]) * t, x[2] + (y[2] - x[2]) * t); };

// ------------------------------------------------------------ 圖集（16×16 的格子 × 8 欄；底下另有兩張 64×64 的人物貼圖）
export const TILE = 16, COLS = 8, ATLAS_W = 128, ATLAS_H = 192;
export const SHEETS = { civil: { x: 0, y: 128 }, soldier: { x: 64, y: 128 } };

// 每個畫家拿到 P：px/rect/fill（座標是格子內的像素）、noise（整格加雜訊）、rnd（這一格自己的固定種子）
const grass = (base, extra) => (P) => {
  P.noise(base, 0.2);
  for (let i = 0; i < 9; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, adj(base, 0.72));
  for (let i = 0; i < 6; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, adj(base, 1.28));
  if (extra) extra(P);
};
const slab = (base, gap, size = 8) => (P) => { // 鋪石：size 的方塊，縫隙深色，每塊顏色略不同
  P.fill(gap);
  for (let y = 0; y < 16; y += size) for (let x = 0; x < 16; x += size) {
    const c = adj(base, 0.9 + P.rnd() * 0.2);
    P.rect(x + 1, y + 1, size - 1, size - 1, c);
    for (let k = 0; k < 4; k++) P.px(x + 1 + ((P.rnd() * (size - 1)) | 0), y + 1 + ((P.rnd() * (size - 1)) | 0), adj(c, 0.85));
  }
};
const boards = (base, rows, seam, offsetEvery = true) => (P) => { // 木板：橫向長條，每條有接縫與木紋
  P.fill(seam);
  const h = 16 / rows;
  for (let r = 0; r < rows; r++) {
    const c = adj(base, 0.92 + P.rnd() * 0.16), y0 = r * h, cut = ((r * 7 + 3) % 12) + 2;
    P.rect(0, y0, 16, h - 1, c);
    for (let k = 0; k < 7; k++) P.px((P.rnd() * 16) | 0, y0 + ((P.rnd() * (h - 1)) | 0), adj(c, 0.84));
    if (offsetEvery) P.rect(cut, y0, 1, h - 1, seam);
  }
};
const painting = (bg, fg, fn) => (P) => { P.fill('#5a3b22'); P.rect(1, 1, 14, 14, bg); fn(P, fg); };

const PAINT = {
  grass_a: grass('#5cab3e'), grass_b: grass('#66b546'), grass_c: grass('#53a038', (P) => { for (let i = 0; i < 3; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#f4e36a'); }),
  path: (P) => { P.noise('#c9b48a', 0.18); for (let i = 0; i < 14; i++) { const x = (P.rnd() * 14) | 0, y = (P.rnd() * 14) | 0; P.rect(x, y, 2, 1, adj('#c9b48a', 0.74)); P.px(x + 1, y + 1, adj('#c9b48a', 1.2)); } },
  paving_a: slab('#d8cdb4', '#a99b7e'), paving_b: slab('#cbbfa4', '#a09274'),
  cobble: (P) => { P.fill('#5f626b'); for (let r = 0; r < 4; r++) { let x = r % 2 ? -3 : 0; while (x < 16) { const w = 5 + ((P.rnd() * 3) | 0), c = adj('#9a9da6', 0.82 + P.rnd() * 0.32); P.rect(x + 1, r * 4, w - 1, 3, c); P.px(x + 1, r * 4, adj(c, 1.2)); x += w; } } },
  stone: (P) => { P.noise('#8f939c', 0.16); for (let i = 0; i < 5; i++) { let x = (P.rnd() * 14) | 0, y = (P.rnd() * 14) | 0; for (let k = 0; k < 4; k++) { P.px(x, y, '#6a6e77'); x += P.rnd() < 0.5 ? 1 : 0; y += P.rnd() < 0.6 ? 1 : 0; } } },
  plaster: (P) => { P.noise('#f6f6f6', 0.06); for (let y = 3; y < 16; y += 4) P.rect(0, y, 16, 1, '#e0e0e0'); for (let i = 0; i < 6; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#d2d2d2'); },
  plank: boards('#dcb982', 4, '#8f6a3e'), plank_dark: boards('#a8794a', 4, '#6b4627'),
  floor_a: boards('#d9b077', 2, '#9b7344', false), floor_b: boards('#cfa56c', 2, '#8c653a', false),
  log: (P) => { P.fill('#6f4a2b'); for (let x = 0; x < 16; x += 2) P.rect(x, 0, 1, 16, adj('#6f4a2b', x % 4 ? 0.82 : 1.15)); for (let i = 0; i < 6; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#4e331c'); },
  log_top: (P) => { P.fill('#8a5f37'); P.rect(2, 2, 12, 12, '#c9a06a'); P.rect(4, 4, 8, 8, '#b48650'); P.rect(6, 6, 4, 4, '#c9a06a'); P.rect(7, 7, 2, 2, '#8a5f37'); },
  wool: (P) => { P.noise('#f2f2f2', 0.07); for (let y = 0; y < 16; y += 4) for (let x = 0; x < 16; x++) if ((x + y) % 4 === 0) P.px(x, y, '#dcdcdc'); },
  fabric: (P) => { P.noise('#ececec', 0.06); for (let i = 0; i < 16; i += 5) { P.rect(i, 0, 1, 16, '#d4d4d4'); P.rect(0, i, 16, 1, '#d4d4d4'); } },
  brick: (P) => { P.fill('#d9d4cc'); for (let r = 0; r < 4; r++) for (let x = (r % 2) * -4; x < 16; x += 8) { const c = adj('#c8745e', 0.88 + P.rnd() * 0.24); P.rect(Math.max(x, 0), r * 4, Math.min(x + 7, 15) - Math.max(x, 0) + 1, 3, c); } },
  shingle: (P) => { P.noise('#e6e6e6', 0.05); for (let r = 0; r < 4; r++) { P.rect(0, r * 4 + 3, 16, 1, '#8c8c8c'); for (let x = (r % 2) * 4; x < 16; x += 8) P.rect(x, r * 4, 1, 3, '#b8b8b8'); } },
  leaf: (P) => { P.noise('#5fae4a', 0.22); for (let i = 0; i < 12; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#3e8a32'); for (let i = 0; i < 8; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#8bd070'); },
  leaf_dark: (P) => { P.noise('#3f8f55', 0.22); for (let i = 0; i < 12; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#2a6a3c'); for (let i = 0; i < 6; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#62b078'); },
  petal: (P) => { P.noise('#f4f4f4', 0.05); P.rect(6, 6, 4, 4, '#ffe27a'); },
  glass: (P) => { P.noise('#cfe9ff', 0.04); P.rect(0, 0, 16, 1, '#ffffff'); P.rect(0, 0, 1, 16, '#ffffff'); for (let i = 0; i < 6; i++) { P.px(3 + i, 12 - i, '#ffffff'); P.px(4 + i, 12 - i, '#e8f5ff'); } P.rect(7, 0, 2, 16, '#9cb9d4'); P.rect(0, 7, 16, 2, '#9cb9d4'); },
  door: (P) => { P.fill('#6b4423'); P.rect(1, 1, 14, 14, '#a8743f'); for (const [x, y] of [[2, 2], [9, 2], [2, 9], [9, 9]]) { P.rect(x, y, 5, 5, '#8c5c2e'); P.rect(x, y, 5, 1, '#c28a52'); } P.rect(12, 8, 2, 2, '#ffd75e'); },
  screen: (P) => { P.fill('#232a3b'); P.rect(1, 1, 14, 14, '#16202e'); const cols = ['#7be0a2', '#79b8ff', '#f2c35a', '#ff8fb1']; for (let y = 3; y < 14; y += 3) { let x = 2 + ((y * 5) % 3); for (let k = 0; k < 3; k++) { const w = 2 + ((P.rnd() * 5) | 0); P.rect(x, y, w, 1, cols[(P.rnd() * 4) | 0]); x += w + 1; } } },
  keyboard: (P) => { P.fill('#c9ced9'); for (let y = 2; y < 14; y += 3) for (let x = 1; x < 15; x += 2) P.rect(x, y, 1, 2, '#5a6074'); },
  books: (P) => { P.fill('#7a5230'); for (const y of [0, 8]) { P.rect(0, y + 7, 16, 1, '#4e331c'); let x = 0; const cols = ['#d95d5d', '#e8b84a', '#5fa8e8', '#6cc070', '#b07ad9', '#ef8f4a']; while (x < 15) { const w = 2 + ((P.rnd() * 2) | 0), h = 4 + ((P.rnd() * 3) | 0); P.rect(x, y + 7 - h, w, h, cols[(P.rnd() * 6) | 0]); x += w; } } },
  paint_a: painting('#8fd0ff', '#ffd75e', (P) => { P.rect(9, 3, 3, 3, '#ffd75e'); P.rect(1, 10, 14, 5, '#5cab3e'); P.rect(4, 8, 4, 2, '#5cab3e'); }),
  paint_b: painting('#ffd0dc', '#e34d6f', (P) => { for (const [x, y] of [[4, 4], [5, 3], [6, 3], [7, 4], [8, 3], [9, 3], [10, 4], [10, 5], [9, 6], [8, 7], [7, 8], [6, 7], [5, 6], [4, 5]]) P.px(x, y + 1, '#e34d6f'); P.rect(6, 5, 4, 2, '#e34d6f'); }),
  paint_c: painting('#c7b6f5', '#ffffff', (P) => { P.rect(1, 9, 14, 6, '#6e5bb0'); for (let i = 0; i < 7; i++) P.rect(2 + i * 2, 9 - ((i % 3) + 1), 2, (i % 3) + 1, '#6e5bb0'); P.rect(11, 3, 2, 2, '#ffffff'); }),
  metal: (P) => { P.noise('#e6edf4', 0.06); P.rect(0, 0, 16, 1, '#ffffff'); P.rect(0, 15, 16, 1, '#b8c4d2'); P.rect(6, 6, 4, 3, '#7fb9e8'); },
  water: (P) => { P.noise('#4a9ce8', 0.1); for (let i = 0; i < 6; i++) { const x = (P.rnd() * 12) | 0, y = (P.rnd() * 16) | 0; P.rect(x, y, 3, 1, '#a8d6ff'); } },
  cloud: (P) => { P.noise('#ffffff', 0.04); for (let i = 0; i < 10; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#e6eef8'); },
  lamp: (P) => { P.fill('#f2a93b'); P.rect(2, 2, 12, 12, '#fff0a6'); P.rect(5, 5, 6, 6, '#fffbe0'); },
  plate: (P) => { P.fill('#c9a46a'); P.rect(1, 1, 14, 14, '#fff3d6'); P.rect(3, 6, 10, 1, '#b4906a'); P.rect(3, 9, 7, 1, '#b4906a'); },
  mat_quilt: (P) => { P.noise('#f0f0f0', 0.04); for (let i = 0; i < 16; i += 4) { P.rect(i, 0, 1, 16, '#cfcfcf'); P.rect(0, i, 16, 1, '#cfcfcf'); } },
  blanket: (P) => { P.noise('#f4f4f4', 0.04); for (let y = 0; y < 16; y += 6) P.rect(0, y, 16, 2, '#cfcfcf'); },
  pillow: (P) => { P.noise('#fafafa', 0.04); P.rect(0, 0, 16, 1, '#e0e0e0'); P.rect(0, 15, 16, 1, '#e0e0e0'); P.rect(0, 0, 1, 16, '#e0e0e0'); P.rect(15, 0, 1, 16, '#e0e0e0'); },
  doormat: (P) => { P.fill('#ececec'); for (let x = 0; x < 16; x += 4) P.rect(x, 0, 2, 16, '#c4c4c4'); P.rect(0, 0, 16, 1, '#a8a8a8'); P.rect(0, 15, 16, 1, '#a8a8a8'); },
  soil: (P) => { P.noise('#7a5538', 0.2); for (let i = 0; i < 6; i++) P.px((P.rnd() * 16) | 0, (P.rnd() * 16) | 0, '#4e3422'); },
  white: (P) => { P.noise('#ffffff', 0.03); },
};
const TILE_NAMES = Object.keys(PAINT);
if (TILE_NAMES.length > COLS * 8) throw new Error('voxel: 圖集格子不夠');

// ------------------------------------------------------------ 人物貼圖（自訂 UV 佈局，1 像素＝人物的 1 個方塊像素）
// 佈局（64×64，每個方盒 w×h×d 依「上 下 / 左 前 右 後」排）：頭 (0,0) 8×8×8；腿 (0,16) 4×12×4；身體 (16,16) 8×12×4；
// 袖子 (40,16) 4×8×4；手 (40,32) 4×4×4；頭髮（整面一張雜訊）(32,0,16,16)；睡覺的臉 (48,0,8,8)。顏色中性的區域（衣服、頭髮）靠頂點色染色。
const SKIN = '#f2c9a5', SKIN_D = '#dba982';
function paintSheet(ctx, ox, oy, kind) {
  const rnd = mulberry32(strSeed('sheet-' + kind));
  const px = (x, y, c) => { ctx.fillStyle = c; ctx.fillRect(ox + x, oy + y, 1, 1); };
  const rect = (x, y, w, h, c) => { ctx.fillStyle = c; ctx.fillRect(ox + x, oy + y, w, h); };
  const noise = (x, y, w, h, base, amp) => { for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) px(x + i, y + j, adj(base, 1 + (rnd() - 0.5) * amp)); };
  const faces = (x, y, w, h, d) => ({ top: [x + d, y, w, d], bottom: [x + d + w, y, w, d], left: [x, y + d, d, h], front: [x + d, y + d, w, h], right: [x + d + w, y + d, d, h], back: [x + 2 * d + w, y + d, w, h] });
  const soldier = kind === 'soldier';
  // 頭：全膚色，臉在前面
  const hd = faces(0, 0, 8, 8, 8);
  for (const k of Object.keys(hd)) noise(...hd[k], k === 'bottom' || k === 'back' ? SKIN_D : SKIN, 0.05);
  const [fx, fy] = hd.front;
  rect(fx + 1, fy + 3, 2, 2, '#ffffff'); rect(fx + 5, fy + 3, 2, 2, '#ffffff'); // 眼白
  rect(fx + 2, fy + 3, 1, 2, '#2b2236'); rect(fx + 5, fy + 3, 1, 2, '#2b2236'); // 眼珠（各一格寬，往中間看）
  px(fx + 1, fy + 5, '#f29aa8'); px(fx + 6, fy + 5, '#f29aa8'); // 腮紅
  rect(fx + 3, fy + 6, 2, 1, '#b5524a'); // 嘴
  const [sx, sy] = [48, 0]; noise(sx, sy, 8, 8, SKIN, 0.05); rect(sx + 1, sy + 3, 2, 1, '#2b2236'); rect(sx + 5, sy + 3, 2, 1, '#2b2236'); rect(sx + 3, sy + 6, 2, 1, '#b5524a'); // 睡覺的臉（閉眼）
  noise(32, 0, 16, 16, soldier ? '#c9ced6' : '#e0e0e0', 0.14); // 頭髮／頭盔
  if (soldier) { rect(32, 7, 16, 1, '#8c929c'); for (const x of [34, 44]) px(x, 3, '#8c929c'); }
  // 腿：褲子＋鞋
  const lg = faces(0, 16, 4, 12, 4);
  for (const k of ['left', 'front', 'right', 'back']) { const [x, y, w, h] = lg[k]; noise(x, y, w, 9, soldier ? '#5b6270' : '#3d4f86', 0.12); noise(x, y + 9, w, 3, soldier ? '#2f343d' : '#3a2f2b', 0.1); }
  noise(...lg.top, soldier ? '#5b6270' : '#3d4f86', 0.1); noise(...lg.bottom, '#2c2522', 0.08);
  // 身體：中性（靠頂點色上色），前面有衣領與口袋、腰帶
  const bd = faces(16, 16, 8, 12, 4);
  for (const k of Object.keys(bd)) { const [x, y, w, h] = bd[k]; noise(x, y, w, h, soldier ? '#d3d8e0' : '#ececec', 0.1); if (k !== 'top' && k !== 'bottom') rect(x, y + h - 2, w, 1, '#a8a8a8'); }
  { const [x, y] = bd.front; rect(x + 3, y, 2, 2, SKIN); rect(x + 2, y, 1, 1, '#ffffff'); rect(x + 5, y, 1, 1, '#ffffff'); if (!soldier) rect(x + 5, y + 5, 2, 2, '#cfcfcf'); else { rect(x + 2, y + 3, 4, 1, '#9aa1ad'); px(x + 1, y + 6, '#9aa1ad'); px(x + 6, y + 6, '#9aa1ad'); } }
  // 袖子與手
  const sl = faces(40, 16, 4, 8, 4);
  for (const k of Object.keys(sl)) noise(...sl[k], soldier ? '#d3d8e0' : '#ececec', 0.1);
  const hn = faces(40, 32, 4, 4, 4);
  for (const k of Object.keys(hn)) noise(...hn[k], SKIN, 0.05);
}

export const FACES = (x, y, w, h, d) => ({ top: [x + d, y, w, d], bottom: [x + d + w, y, w, d], left: [x, y + d, d, h], front: [x + d, y + d, w, h], right: [x + d + w, y + d, d, h], back: [x + 2 * d + w, y + d, w, h] });

// ------------------------------------------------------------ 圖集與材質庫
const shared = (o) => { if (o.userData) o.userData.shared = true; return o; };
let atlasTex = null;
export function atlas() {
  if (atlasTex) return atlasTex;
  const c = document.createElement('canvas'); c.width = ATLAS_W; c.height = ATLAS_H;
  const ctx = c.getContext('2d', { willReadFrequently: false }); ctx.imageSmoothingEnabled = false;
  TILE_NAMES.forEach((name, i) => {
    const ox = (i % COLS) * TILE, oy = Math.floor(i / COLS) * TILE, rnd = mulberry32(strSeed(name));
    const P = {
      rnd,
      px: (x, y, col) => { if (x < 0 || y < 0 || x > 15 || y > 15) return; ctx.fillStyle = col; ctx.fillRect(ox + x, oy + y, 1, 1); },
      rect: (x, y, w, h, col) => { const x0 = Math.max(0, x), y0 = Math.max(0, y), x1 = Math.min(16, x + w), y1 = Math.min(16, y + h); if (x1 > x0 && y1 > y0) { ctx.fillStyle = col; ctx.fillRect(ox + x0, oy + y0, x1 - x0, y1 - y0); } },
      fill: (col) => P.rect(0, 0, 16, 16, col),
      noise: (base, amp) => { for (let y = 0; y < 16; y++) for (let x = 0; x < 16; x++) P.px(x, y, adj(base, 1 + (rnd() - 0.5) * amp)); },
    };
    PAINT[name](P);
  });
  paintSheet(ctx, SHEETS.civil.x, SHEETS.civil.y, 'civil'); paintSheet(ctx, SHEETS.soldier.x, SHEETS.soldier.y, 'soldier');
  const t = new THREE.CanvasTexture(c);
  t.magFilter = t.minFilter = THREE.NearestFilter; t.generateMipmaps = false; t.colorSpace = THREE.SRGBColorSpace; t.userData.canvas = c;
  atlasTex = shared(t); return t;
}
export const tileRect = (name) => { const i = TILE_NAMES.indexOf(name); if (i < 0) throw new Error('voxel: 沒有這個貼圖格 ' + name); return [(i % COLS) * TILE, Math.floor(i / COLS) * TILE, TILE, TILE]; };
export const tileNames = () => [...TILE_NAMES];

const matCache = new Map();
const baseOpts = (o = {}) => ({ map: atlas(), vertexColors: true, ...o });
export const mat = {
  world() { if (!matCache.has('world')) matCache.set('world', shared(new THREE.MeshBasicMaterial(baseOpts()))); return matCache.get('world'); }, // 共用：不透明、頂點色上色
  ghost(opacity) { const k = 'ghost' + opacity; if (!matCache.has(k)) matCache.set(k, shared(new THREE.MeshBasicMaterial(baseOpts({ transparent: true, opacity })))); return matCache.get(k); }, // 共用：半透明（外部／已停止的人物）
  unique(o = {}) { return new THREE.MeshBasicMaterial(baseOpts(o)); },           // 各自一份、可改顏色／透明度（窗戶、煙、水位、旋翼…）；用完由 disposeTree 釋放（圖集不會被釋放）
  plain(color, o = {}) { return new THREE.MeshBasicMaterial({ color, ...o }); },     // 純色（光環、燈、鏡片…）
  sprite(map, o = {}) { return new THREE.SpriteMaterial({ map, transparent: true, depthTest: false, ...o }); }, // 文字牌（名牌、泡泡…）：不用 NearestFilter，字才清楚
  textured(map, o = {}) { return new THREE.MeshBasicMaterial({ map, ...o }); },   // 文字貼圖的平面（水塔看板）與連線緞帶
};
export function cache(key, make) { // 共用幾何：只建一次、標記 shared
  const k = 'g:' + key; if (!matCache.has(k)) matCache.set(k, shared(make())); return matCache.get(k);
}

// ------------------------------------------------------------ 方塊幾何建構器
const FACE_DEFS = [ // 每個面：法線、四個角（bl, br, tr, tl，以「從外面看」的左下、右下、右上、左上；值是 -1／+1 乘以半尺寸）
  { k: '+x', n: [1, 0, 0], c: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]], t: 'right' },
  { k: '-x', n: [-1, 0, 0], c: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]], t: 'left' },
  { k: '+y', n: [0, 1, 0], c: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]], t: 'top' },
  { k: '-y', n: [0, -1, 0], c: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]], t: 'bottom' },
  { k: '+z', n: [0, 0, 1], c: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]], t: 'front' },
  { k: '-z', n: [0, 0, -1], c: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]], t: 'back' },
];
const LIGHT_H = [0.55, 0.84]; // 水平光源方向（x, z）
// 面的亮度：頂面 1.0、底面 0.5、側面 0.62~0.86（依「世界」法線，所以房子轉了角度，亮的那面還是同一邊）
export function faceShade(nx, ny, nz, yaw = 0) {
  if (ny > 0.5) return 1.0; if (ny < -0.5) return 0.5;
  const c = Math.cos(yaw), s = Math.sin(yaw), wx = nx * c + nz * s, wz = -nx * s + nz * c;
  return 0.74 + 0.14 * (wx * LIGHT_H[0] + wz * LIGHT_H[1]);
}
const lin = (v) => Math.pow(v, 2.2); // 亮度是「看起來」的值；頂點色是線性空間
const _c = new THREE.Color();

export class Builder {
  constructor({ yaw = 0, bottom = false } = {}) { this.yaw = yaw; this.bottom = bottom; this.pos = []; this.uv = []; this.col = []; this.idx = []; this.nrm = []; }
  // box(cx,cy,cz, w,h,d, tex, tint, opts)：tex＝格子名 | { top, bottom, side, '+x'…, front… }（值是格子名或圖集像素矩形 [x,y,w,h]）
  box(cx, cy, cz, w, h, d, tex, tint = 0xffffff, opts = {}) {
    _c.set(tint); const tr = _c.r, tg = _c.g, tb = _c.b;
    const half = [w / 2, h / 2, d / 2], skip = opts.skip || '', uvIn = opts.inset ?? 0.5;
    for (const f of FACE_DEFS) {
      if (skip.includes(f.k) || (f.k === '-y' && !this.bottom && !opts.bottom)) continue;
      const spec = typeof tex === 'string' ? tex : (tex[f.k] ?? tex[f.t] ?? (f.k === '+y' ? tex.top : f.k === '-y' ? (tex.bottom ?? tex.side) : tex.side) ?? tex.all ?? tex.top);
      const rect = typeof spec === 'string' ? tileRect(spec) : spec;
      if (!rect) throw new Error('voxel: 缺少貼圖 ' + f.k);
      const sh = lin(faceShade(f.n[0], f.n[1], f.n[2], this.yaw) * (opts.shade ?? 1));
      const base = this.pos.length / 3;
      const u0 = (rect[0] + uvIn) / ATLAS_W, u1 = (rect[0] + rect[2] - uvIn) / ATLAS_W, vTop = 1 - (rect[1] + uvIn) / ATLAS_H, vBot = 1 - (rect[1] + rect[3] - uvIn) / ATLAS_H;
      const uvs = [[u0, vBot], [u1, vBot], [u1, vTop], [u0, vTop]];
      f.c.forEach((c, i) => { this.pos.push(cx + c[0] * half[0], cy + c[1] * half[1], cz + c[2] * half[2]); this.nrm.push(f.n[0], f.n[1], f.n[2]); this.uv.push(uvs[i][0], uvs[i][1]); this.col.push(tr * sh, tg * sh, tb * sh); });
      this.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    return this;
  }
  // 只有頂面的格子（地面）：cx,cz 為中心，w×d
  top(cx, y, cz, w, d, tile, tint = 0xffffff) { return this.box(cx, y - 0.0005, cz, w, 0.001, d, { top: tile }, tint, { skip: '+x-x+z-z' }); }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nrm, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setIndex(this.idx); g.computeBoundingSphere(); g.computeBoundingBox(); return g;
  }
  mesh(material = mat.world()) { const m = new THREE.Mesh(this.build(), material); return m; }
}

// ------------------------------------------------------------ 方塊人物
// 比例（skinview 的概念）：頭 8×8×8、身 8×12×4、手腳 4×12×4；1 像素 = PX 世界單位（人物約 2.24 高，和舊版的 Q 版小人一樣高）。
export const PX = 0.07;
export const BODY = { legH: 12 * PX, torsoH: 12 * PX, headS: 8 * PX, shoulderY: 12 * PX + 12 * PX - 1 * PX, armX: 6 * PX, hipX: 2 * PX, hipY: 12 * PX };
const HAIR_PAL = [0x3a2a1c, 0x161412, 0xc9a24a, 0x9a4a24, 0x8d8d92, 0x5a3d2a, 0x2d3a5c, 0xe0c98a];
const SHIRT_PAL = (h) => { const c = new THREE.Color(); c.setHSL((Math.round(h / 30) % 12) / 12, 0.55, 0.62); return c.getHex(); };
export const hairColor = (seed) => HAIR_PAL[seed % HAIR_PAL.length];
export const shirtColor = (hue) => SHIRT_PAL(hue);
function personBuilder(sheet) { return { b: new Builder({ bottom: true }), ox: sheet.x, oy: sheet.y }; }
const sh = (o, r) => [o.ox + r[0], o.oy + r[1], r[2], r[3]];
const faceSet = (o, x, y, w, h, d) => { const f = FACES(x, y, w, h, d); return { top: sh(o, f.top), bottom: sh(o, f.bottom), left: sh(o, f.left), right: sh(o, f.right), front: sh(o, f.front), back: sh(o, f.back) }; };
/* 一個人物用的幾何（共用，依顏色快取）：
   body＝頭＋頭髮＋身體（不動的部分，原點在腳底中心）；arm＝袖子＋手（原點在肩膀、往下長，左右手共用）；leg＝腿（原點在髖關節、往下長）。 */
export function personParts({ kind = 'civil', shirt = 0xa9c4ee, hair = 0x3a2a1c, asleep = false }) {
  return cache(`person:${kind}:${shirt}:${hair}:${asleep ? 1 : 0}`, () => {
    const o = personBuilder(SHEETS[kind]), b = o.b, S = BODY;
    const parts = {};
    // 身體部分
    b.box(0, S.legH + S.torsoH / 2, 0, 8 * PX, 12 * PX, 4 * PX, faceSet(o, 16, 16, 8, 12, 4), shirt);
    const hf = faceSet(o, 0, 0, 8, 8, 8); if (asleep) hf.front = sh(o, [48, 0, 8, 8]); // 睡覺：換成閉眼的臉
    b.box(0, S.legH + S.torsoH + S.headS / 2, 0, 8 * PX, 8 * PX, 8 * PX, hf);
    const hr = sh(o, [32, 0, 16, 16]), hy = S.legH + S.torsoH;
    if (kind === 'soldier') { // 頭盔：整個蓋住頭頂與四周，前面留出臉
      b.box(0, hy + 7.4 * PX, 0, 9 * PX, 2.6 * PX, 9 * PX, { all: hr }, hair);
      b.box(0, hy + 4.6 * PX, -4.1 * PX, 9 * PX, 5 * PX, 1 * PX, { all: hr }, hair);
      for (const sx of [-1, 1]) b.box(sx * 4.1 * PX, hy + 4.6 * PX, -0.2 * PX, 1 * PX, 5 * PX, 7.6 * PX, { all: hr }, hair);
    } else { // 頭髮：頭頂＋後腦＋瀏海＋兩側鬢角
      b.box(0, hy + 7.6 * PX, 0, 8.8 * PX, 1.6 * PX, 8.8 * PX, { all: hr }, hair);
      b.box(0, hy + 4.4 * PX, -4.2 * PX, 8.8 * PX, 6 * PX, 0.8 * PX, { all: hr }, hair);
      b.box(0, hy + 6.4 * PX, 4.2 * PX, 8.8 * PX, 1.6 * PX, 0.8 * PX, { all: hr }, hair);
      for (const sx of [-1, 1]) b.box(sx * 4.2 * PX, hy + 5.2 * PX, 0, 0.8 * PX, 4 * PX, 8.8 * PX, { all: hr }, hair);
    }
    parts.body = b.build();
    // 手：袖子（上 8 格）＋手（下 4 格），原點在肩
    const a = personBuilder(SHEETS[kind]);
    a.b.box(0, -4 * PX + PX, 0, 4 * PX, 8 * PX, 4 * PX, faceSet(a, 40, 16, 4, 8, 4), shirt);
    a.b.box(0, -10 * PX + PX, 0, 4 * PX, 4 * PX, 4 * PX, faceSet(a, 40, 32, 4, 4, 4));
    parts.arm = a.b.build();
    const l = personBuilder(SHEETS[kind]);
    l.b.box(0, -6 * PX, 0, 4 * PX, 12 * PX, 4 * PX, faceSet(l, 0, 16, 4, 12, 4));
    parts.leg = l.b.build();
    for (const g of Object.values(parts)) shared(g);
    return parts;
  });
}
