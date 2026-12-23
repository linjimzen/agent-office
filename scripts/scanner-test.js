// 對話掃描器測試：用假的 ~/.claude 資料夾，不碰真實資料。用法：node scripts/scanner-test.js
const fs = require('fs'); const os = require('os'); const path = require('path');
const { scan, listDir } = require('../server/scanner');
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

const fake = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'ao-scan-'))); // 要用真實路徑（暫存資料夾可能是 8.3 短檔名）
const U = (n) => `${String(n).repeat(8)}-1111-2222-3333-${String(n).repeat(12)}`;
const line = (o) => JSON.stringify(o) + '\n';
function conv(dirName, sid, lines, soldierTypes = []) {
  const d = path.join(fake, 'projects', dirName); fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, `${sid}.jsonl`), lines.map(line).join(''));
  soldierTypes.forEach((t, i) => { const sd = path.join(d, sid, 'subagents'); fs.mkdirSync(sd, { recursive: true }); fs.writeFileSync(path.join(sd, `agent-${i}.jsonl`), 'x'); fs.writeFileSync(path.join(sd, `agent-${i}.meta.json`), JSON.stringify({ agentType: t })); });
}
const sys = (cwd) => ({ type: 'system', cwd, timestamp: '2026-12-01T00:00:00Z' });
const user = (text) => ({ type: 'user', message: { role: 'user', content: text }, timestamp: '2026-12-01T00:00:01Z' });

// 專案 A：對話開頭的 cwd 是別的資料夾（對話中途換過資料夾），仍應歸在 A（依資料夾名稱編碼驗證）
conv('D--proj-A', U(1), [sys('D:\\other\\place'), user('<command-name>/clear</command-name>'), user('Caveat: ignore'), user('第一句真正的提問')], ['coder', 'coder', 'tester']);
conv('D--proj-A', U(2), [sys('D:\\proj\\A'), user([{ type: 'text', text: '陣列格式的提問' }])]);
// 路徑邊界：D:\proj 與 D:\proj2 是不同資料夾
conv('D--proj2-B', U(3), [sys('D:\\proj2\\B'), user('B 的提問')]);
// 讀不到 cwd 的對話
conv('X--unknown', U(4), [{ type: 'mode' }, user('沒有 cwd')]);
// 非 UUID 檔名不算對話
fs.writeFileSync(path.join(fake, 'projects', 'D--proj-A', 'notes.jsonl'), 'x');

// 反推：對話開頭的 cwd 與資料夾無關，但資料夾名稱對應一個真實存在的路徑 → 要靠走訪磁碟找回
const realProj = path.join(fake, 'real_dir', 'my-project'); fs.mkdirSync(realProj, { recursive: true });
const enc = (p) => p.replace(/[^a-zA-Z0-9]/g, '-');
conv(enc(realProj), U(5), [sys('D:\\somewhere\\else'), user('靠走訪反推路徑')]);
// 推測：資料夾已不存在，只能取最常出現的 cwd，且不能併入別的專案
conv('D--deleted-folder', U(6), [sys('D:\\proj\\A'), user('資料夾已被刪除')]);

let g = scan('', fake);
const walked = g.find((x) => x.cwd === realProj);
check('編碼對不上時，沿著磁碟走訪反推出真實路徑', walked && !walked.approx && walked.conversations.length === 1, `(${walked?.cwd})`);
const guess = g.find((x) => x.approx);
check('資料夾不存在時標示為「推測」，且不併入同路徑的其他專案', guess && guess.cwd === 'D:\\proj\\A' && g.find((x) => x.cwd === 'D:\\proj\\A' && !x.approx)?.conversations.length === 2, `(${guess?.cwd} approx=${guess?.approx})`);
const A = g.find((x) => x.cwd === 'D:\\proj\\A' && !x.approx);
check('開頭 cwd 與資料夾不同的對話，仍歸在正確的專案', A && A.conversations.length === 2, `(${g.map((x) => x.cwd || '?' + x.unknownDir)})`);
check('非 UUID 檔名不算對話', g.flatMap((x) => x.conversations).length === 6);
const c1 = A.conversations.find((c) => c.sessionId === U(1));
check('略過指令與系統提醒，取第一句真正的提問', c1.title === '第一句真正的提問', `(${c1.title})`);
check('支援陣列格式的提問內容', A.conversations.find((c) => c.sessionId === U(2)).title === '陣列格式的提問');
check('統計士兵（subagent）數量與種類', c1.soldiers === 3 && c1.soldierTypes.coder === 2 && c1.soldierTypes.tester === 1, JSON.stringify(c1.soldierTypes));
check('大小包含 subagent 資料夾', c1.bytes > fs.statSync(path.join(fake, 'projects', 'D--proj-A', `${U(1)}.jsonl`)).size);
check('讀不到資料夾的對話放在「路徑未知」群組', g.some((x) => !x.cwd && x.unknownDir === 'X--unknown'));
g = scan('D:\\proj', fake);
check('指定資料夾：D:\\proj 只含 A（含一組推測），不含 D:\\proj2（路徑邊界）', g.length === 2 && g.every((x) => x.cwd === 'D:\\proj\\A') && g.some((x) => x.approx), `(${g.map((x) => x.cwd + (x.approx ? '?' : ''))})`);
check('指定資料夾（大小寫、結尾反斜線不同）也能比對', scan('d:\\PROJ\\', fake).length === 2);
check('指定資料夾時，路徑未知的對話不會被帶進來', !scan('D:\\proj', fake).some((x) => !x.cwd));
check('資料夾已不存在的專案標示 exists=false；存在的標示 true', scan('', fake).filter((x) => /^D:/.test(x.cwd)).every((x) => x.exists === false) && scan('', fake).find((x) => x.cwd === realProj).exists === true);

const lst = listDir(path.join(fake, 'projects'));
check('資料夾瀏覽：列出子資料夾與上一層', lst.dirs.includes('D--proj-A') && lst.parent === fake);
check('資料夾瀏覽：不給路徑時列出磁碟機', listDir('').drives && listDir('').dirs.length >= 1);
let threw = false; try { listDir(path.join(fake, 'projects', 'D--proj-A', `${U(2)}.jsonl`)); } catch { threw = true; }
check('資料夾瀏覽：對檔案或不存在的路徑會報錯', threw);
fs.rmSync(fake, { recursive: true, force: true });
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過'); process.exit(failed ? 1 : 0);
