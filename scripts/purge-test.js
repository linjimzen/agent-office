// 「徹底刪除 agent 與對話紀錄」測試。需先啟動伺服器。會用真實 claude 建立兩個 agent（各送一句極短提問）。
// 用法：node scripts/purge-test.js
const WebSocket = require('ws'); const fs = require('fs'); const path = require('path'); const os = require('os');
const { targets, remove } = require('../server/transcripts');
const { port } = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'runtime', 'server.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };

// ---- A. 安全性：targets() 不能被不合法的 session id 騙去刪別的東西（用假的 ~/.claude，不碰真實資料）----
const fake = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-fake-claude-'));
const SID = '11111111-2222-3333-4444-555555555555', OTHER = '99999999-8888-7777-6666-555555555555';
fs.mkdirSync(path.join(fake, 'projects', 'P1', SID), { recursive: true });
for (const f of [`${SID}.jsonl`, `${OTHER}.jsonl`]) fs.writeFileSync(path.join(fake, 'projects', 'P1', f), 'x');
fs.writeFileSync(path.join(fake, 'projects', 'P1', SID, 'tool.txt'), 'y');
fs.writeFileSync(path.join(fake, 'secret.txt'), 'do-not-delete');
let t = targets(['../secret.txt', '..\\..\\x', '*', SID.toUpperCase().replace(/./, '1') + 'x', ''], fake);
check('不合法的 session id（../、*、亂碼）一律忽略', t.length === 0, `(${t.length})`);
t = targets([SID], fake);
check('合法 id 只找到自己的檔案與資料夾（不含別的對話）', t.length === 2 && t.every((x) => x.path.includes(SID)), `(${t.map((x) => path.basename(x.path))})`);
remove(t, fake);
check('刪除後：自己的檔案消失、別的對話與其他檔案完好', !fs.existsSync(path.join(fake, 'projects', 'P1', `${SID}.jsonl`)) && fs.existsSync(path.join(fake, 'projects', 'P1', `${OTHER}.jsonl`)) && fs.existsSync(path.join(fake, 'secret.txt')));
fs.rmSync(fake, { recursive: true, force: true });

(async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, { headers: { Origin: `http://127.0.0.1:${port}` } });
  let st, purgePrev, purged, err; const created = [];
  ws.on('message', (r) => { const m = JSON.parse(r); if (m.t === 'state') st = m; if (m.t === 'created') created.push(m.id); if (m.t === 'purgePreview') purgePrev = m; if (m.t === 'purged') purged = m; if (m.t === 'error') err = m.message; });
  await new Promise((r) => ws.on('open', r)); await sleep(500);
  const wait = async (fn, ms = 40000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(300); } return false; };
  const get = (id) => st.agents.find((a) => a.id === id);
  const sendMsg = (o) => ws.send(JSON.stringify(o));
  const prompt = async (id) => { sendMsg({ t: 'in', id, data: '只回覆「ok」兩個字，不要使用任何工具' }); await sleep(400); sendMsg({ t: 'in', id, data: '\r' }); await wait(() => get(id)?.status === 'working', 20000); await wait(() => get(id)?.status === 'idle'); };
  const proj = st.projects[0].id;

  // ---- B. 真實流程：兩個 agent，只徹底刪除其中一個 ----
  for (const n of ['刪除測試A', '刪除測試B']) { sendMsg({ t: 'createAgent', projectId: proj, role: '', name: n }); await wait(() => created.length === (n.endsWith('A') ? 1 : 2) && get(created[created.length - 1])?.status === 'idle'); }
  const [A, B] = created;
  await prompt(A); await prompt(B);
  const sidOf = (id) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'agents.json'), 'utf8')).find((x) => x.id === id).sessionIds;
  const sidA = sidOf(A), sidB = sidOf(B);
  const filesA = () => targets(sidA), filesB = () => targets(sidB);
  check('兩個 agent 各有自己的對話檔', filesA().length >= 1 && filesB().length >= 1 && sidA[0] !== sidB[0], `(A:${filesA().length} 個 B:${filesB().length} 個)`);

  sendMsg({ t: 'purgePreview', id: A }); await wait(() => purgePrev);
  check('預覽列出檔案數與大小，且不會刪除任何東西', purgePrev.files === filesA().length && purgePrev.bytes > 0 && filesA().length >= 1, `(${purgePrev.files} 個, ${purgePrev.bytes} bytes)`);

  sendMsg({ t: 'purgeAgent', id: A }); await sleep(1000);
  check('沒帶 confirm 的徹底刪除被拒絕，agent 與檔案都還在', /明確確認/.test(err || '') && !!get(A) && filesA().length >= 1, `(${err})`);

  sendMsg({ t: 'purgeAgent', id: A, confirm: true });
  check('徹底刪除完成並回報', await wait(() => purged, 15000), purged ? `(刪 ${purged.deleted} 個檔案, ${purged.bytes} bytes, 失敗 ${purged.failed.length})` : '');
  await sleep(500);
  check('agent 從清單消失', !get(A));
  check('A 的對話檔全部消失（正在執行中的 agent 也能刪）', filesA().length === 0);
  check('B 的對話檔完全不受影響', filesB().length >= 1);
  check('agents.json 裡 A 的紀錄也消失', !JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'data', 'agents.json'), 'utf8')).some((x) => x.id === A));

  // 一般「只移除」要保留對話檔
  sendMsg({ t: 'removeAgent', id: B }); await sleep(1500);
  check('「只移除 agent」會保留對話紀錄', !get(B) && filesB().length >= 1);
  // 收尾：把測試自己產生的 B 對話也清掉（只刪這個測試的 session id）
  const r = remove(filesB());
  check('清理測試產生的對話檔', r.failed.length === 0 && filesB().length === 0);
  ws.close(); console.log(failed ? `\n${failed} 項失敗` : '\n全部通過'); process.exit(failed ? 1 : 0);
})();
