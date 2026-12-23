// 指令互動（#18）測試。用法：npm run test:command（埠預設 4741，可用 COMMAND_TEST_PORT 換）
// 自己啟動伺服器（專屬埠、暫存資料／runtime／HOME），不碰 4317、不碰真實 ~/.claude、不寫專案的 data／runtime，不真的開 claude。
// 三部分：
//   1. 真正的 scripts/hook.js：stdin 餵假 payload，用臨時 http 接收器收它「實際送出的 body」。涵蓋路徑比對（命中／不命中／前綴相似／大小寫／斜線／Git Bash／巢狀／相對路徑）、
//      隱私（body 不含指令或路徑文字）、fail-open（沒有清單、清單壞掉、伺服器沒開、不回應）。
//   2. 伺服器：POST /hook 假事件 → 確定（路徑比對）與推測（時間）互動的建立、結束條件、自碰不算、逾時、目標被刪、隱私；另有一筆用真的 hook.js 端到端。
//   3. 畫面（Edge＋puppeteer）：window.__ia／window.__scene 快照驗證確定＝實線、推測＝虛線＋「推測」字樣。
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const { spawn, spawnSync } = require('child_process');
const WebSocket = require('ws');
const ROOT = path.resolve(__dirname, '..');
const HOOK = path.join(ROOT, 'scripts', 'hook.js');
const PORT = Number(process.env.COMMAND_TEST_PORT) || 4741;
const MIN_MS = 600, TIMEOUT_MS = 3000, INFER_MS = 1500; // 伺服器以環境變數覆寫（正式預設 4 秒、60 秒、10 秒）
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-cmd-'));
let failed = 0, total = 0;
const check = (n, ok, x = '') => { total++; console.log(`${ok ? '通過' : '失敗'}  ${n} ${ok ? '' : x}`); if (!ok) failed++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 5000) { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(30); } }
const SECRETS = ['SECRET-CMD-TEXT', 'SECRET-PROMPT', 'SECRET-FILE-NAME'];

// ======================= 第一部分：真正的 hook.js =======================
const hookData = path.join(tmp, 'hook-data');
fs.mkdirSync(hookData, { recursive: true });
const HP = [ // 假的專案清單（路徑不需要真的存在，hook 只做字串比對）
  { id: 'id-foo', path: 'D:\\proj\\foo' }, { id: 'id-foobar', path: 'D:\\proj\\foo-bar' }, { id: 'id-motion', path: 'D:\\Proj\\Claude-Motion' },
  { id: 'id-inner', path: 'D:\\proj\\foo\\inner' }, { id: 'id-space', path: 'D:\\my proj\\space dir' }, { id: 'id-trail', path: 'E:\\work\\trail\\' }, { id: 'id-cn', path: 'D:\\專案\\中文' },
];
const writeProjects = (dir, list) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'projects.json'), typeof list === 'string' ? list : JSON.stringify(list)); };
writeProjects(hookData, HP);

function runHook(stdinText, env) { // 回傳 { code, ms, bodies[] }：臨時接收器收到的 body
  return new Promise((resolve) => {
    const bodies = [];
    const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push({ body: b, token: req.headers['x-office-token'], url: req.url }); res.writeHead(204).end(); }); });
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port, t0 = Date.now();
      const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(port), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_DATA_DIR: hookData, AGENT_OFFICE_ID: 'ui-agent-1', ...env }, stdio: ['pipe', 'ignore', 'ignore'] });
      c.on('exit', (code) => { const ms = Date.now() - t0; srv.close(); resolve({ code, ms, bodies }); });
      c.stdin.end(stdinText);
    });
  });
}
// 改動前 hook.js 的 body 組法：沒有碰到專案的事件，新版送出的 body 必須與它完全相同
const oldBody = (e) => JSON.stringify({ id: 'ui-agent-1', session_id: e.session_id, cwd: e.cwd, event: e.hook_event_name, tool: e.tool_name, notification_type: e.notification_type, agent_id: e.agent_id, agent_type: e.agent_type, error: undefined, error_type: undefined, payload_keys: undefined });
const pre = (tool, tool_input, cwd = 'D:\\elsewhere') => JSON.stringify({ session_id: 's-h', cwd, hook_event_name: 'PreToolUse', tool_name: tool, tool_input });
async function touched(tool, tool_input, cwd, env) { const r = await runHook(pre(tool, tool_input, cwd), env); const j = r.bodies[0] ? JSON.parse(r.bodies[0].body) : null; return { r, ids: j ? j.touched_projects || [] : null, j }; }
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function hookTests() {
  // [名稱, 工具, tool_input, cwd, 預期的專案 id（依出現順序）]
  const cases = [
    ['Bash：cd 到專案（反斜線）→ 命中', 'Bash', { command: 'cd D:\\proj\\foo && ls' }, undefined, ['id-foo']],
    ['Bash：正斜線 → 命中', 'Bash', { command: 'cd D:/proj/foo && ls' }, undefined, ['id-foo']],
    ['Bash：反斜線與正斜線混用 → 命中', 'Bash', { command: 'cat D:\\proj/foo\\sub/a.txt' }, undefined, ['id-foo']],
    ['Bash：連續斜線／雙反斜線（JSON 跳脫過的寫法）→ 命中', 'Bash', { command: 'cd D:\\\\proj\\\\foo\\\\sub' }, undefined, ['id-foo']],
    ['Bash：大小寫不同 → 命中', 'Bash', { command: 'cd d:\\PROJ\\FOO' }, undefined, ['id-foo']],
    ['Bash：登錄的是 D:\\Proj\\Claude-Motion，指令寫小寫 → 命中', 'Bash', { command: 'cd d:/proj/claude-motion' }, undefined, ['id-motion']],
    ['Bash：Git Bash 寫法 /d/proj/foo → 命中', 'Bash', { command: 'cd /d/proj/foo && claude -p x' }, undefined, ['id-foo']],
    ['Bash：Git Bash 大寫磁碟 /D/Proj/Foo → 命中', 'Bash', { command: 'cd /D/Proj/Foo' }, undefined, ['id-foo']],
    ['Bash：WSL 寫法 /mnt/d/proj/foo → 命中', 'Bash', { command: 'ls /mnt/d/proj/foo' }, undefined, ['id-foo']],
    ['Bash：Cygwin 寫法 /cygdrive/d/proj/foo → 命中', 'Bash', { command: 'ls /cygdrive/d/proj/foo/x' }, undefined, ['id-foo']],
    ['Bash：路徑結尾有分隔符（反斜線）→ 命中', 'Bash', { command: 'cd D:\\proj\\foo\\' }, undefined, ['id-foo']],
    ['Bash：路徑結尾有分隔符（正斜線）且在引號裡 → 命中', 'Bash', { command: 'cd "D:/proj/foo/"' }, undefined, ['id-foo']],
    ['Bash：登錄路徑本身結尾有分隔符（E:\\work\\trail\\）→ 命中', 'Bash', { command: 'type E:/work/trail/readme.md' }, undefined, ['id-trail']],
    ['Bash：路徑剛好在指令結尾 → 命中', 'Bash', { command: 'cd D:\\proj\\foo' }, undefined, ['id-foo']],
    ['Bash：路徑含空白、有引號 → 命中', 'Bash', { command: 'cd "D:\\my proj\\space dir" && dir' }, undefined, ['id-space']],
    ['Bash：中文資料夾 → 命中', 'Bash', { command: 'cd D:\\專案\\中文 && ls' }, undefined, ['id-cn']],
    ['Bash：--cwd= 參數 → 命中', 'Bash', { command: 'claude --cwd=D:\\Proj\\Claude-Motion -p hi' }, undefined, ['id-motion']],
    ['Bash：--cwd 空白參數 → 命中', 'Bash', { command: 'claude --cwd D:\\Proj\\Claude-Motion -p hi' }, undefined, ['id-motion']],
    ['Bash：/make-video 情境（cd 到 claude-motion 再開背景 claude）→ 命中', 'Bash', { command: 'cd "D:/Proj/Claude-Motion" && nohup claude -p "/make-video 範例" > out.log 2>&1 &' }, 'D:\\proj\\foo', ['id-motion']],
    ['Bash：相對路徑 cd claude-motion（依 cwd 解析）→ 命中', 'Bash', { command: 'cd claude-motion && claude -p x' }, 'D:\\Proj', ['id-motion']],
    ['Bash：相對路徑 cd ../claude-motion（依 cwd 解析）→ 命中', 'Bash', { command: 'cd ../claude-motion && claude -p x' }, 'D:\\proj\\foo', ['id-motion']],
    ['Bash：相對路徑 cd ..\\foo-bar → 命中 foo-bar', 'Bash', { command: 'cd ..\\foo-bar' }, 'D:\\proj\\foo', ['id-foobar']],
    ['Bash：同一個指令碰到兩個專案 → 兩個都回報（依出現順序）', 'Bash', { command: 'cp D:\\proj\\foo\\a.txt D:\\Proj\\Claude-Motion\\b.txt' }, undefined, ['id-foo', 'id-motion']],
    ['Bash：同一個專案出現兩次 → 只回報一次', 'Bash', { command: 'cp D:/proj/foo/a D:/proj/foo/b' }, undefined, ['id-foo']],
    ['提到：echo 的引數裡有路徑 → 不命中', 'Bash', { command: 'echo D:\\proj\\foo' }, undefined, []],
    ['提到：printf 的引數裡有路徑 → 不命中', 'Bash', { command: 'printf "%s\\n" "D:/proj/foo"' }, undefined, []],
    ['提到：echo 之後的 && 後面真的 cd → 仍命中', 'Bash', { command: 'echo start && cd D:\\proj\\foo' }, undefined, ['id-foo']],
    ['提到：echo 重新導向寫進專案檔案（> 路徑）→ 命中', 'Bash', { command: 'echo hi > D:/proj/foo/x.txt' }, undefined, ['id-foo']],
    ['提到：git commit -m "…路徑…" → 不命中', 'Bash', { command: 'git commit -m "fix D:\\proj\\foo bug"' }, undefined, []],
    ['提到：--message= 引號內路徑 → 不命中', 'Bash', { command: "git commit --message='see D:/proj/foo'" }, undefined, []],
    ['提到：gh pr create --title/--body 引號內路徑 → 不命中', 'Bash', { command: 'gh pr create --title "x D:/proj/foo" --body "D:/Proj/Claude-Motion"' }, undefined, []],
    ['提到：-m 引號內有路徑，但指令前面真的 cd 到專案 → 仍命中（只命中 cd 的那個）', 'Bash', { command: 'cd D:/proj/foo && git commit -m "touch D:/Proj/Claude-Motion"' }, undefined, ['id-foo']],
    ['絕對路徑含 ..：D:/proj/foo/../other 不命中 foo', 'Bash', { command: 'cd D:/proj/foo/../other' }, undefined, []],
    ['絕對路徑含 ..：D:/proj/other/../foo/a 命中 foo', 'Bash', { command: 'cat D:/proj/other/../foo/a' }, undefined, ['id-foo']],
    ['絕對路徑含 ..：D:/proj/foo-bar/../foo 命中 foo（不是 foo-bar）', 'Bash', { command: 'cd D:\\proj\\foo-bar\\..\\foo' }, undefined, ['id-foo']],
    ['絕對路徑含 ..：D:/proj/foo/inner/.. 回到 foo → 只命中 foo', 'Bash', { command: 'cd D:/proj/foo/inner/..' }, undefined, ['id-foo']],
    ['絕對路徑含 ..（檔案工具）：file_path 跳出專案 → 不命中', 'Read', { file_path: 'D:\\proj\\foo\\..\\x.txt' }, undefined, []],
    // 不命中
    ['前綴相似：D:\\proj\\foo-bar 只命中 foo-bar，不誤判 foo', 'Bash', { command: 'cd D:\\proj\\foo-bar\\src' }, undefined, ['id-foobar']],
    ['前綴相似：D:\\proj\\foobar（沒登錄）不命中 foo', 'Bash', { command: 'cd D:\\proj\\foobar' }, undefined, []],
    ['前綴相似：D:\\proj\\foo.bak 不命中', 'Bash', { command: 'cd D:\\proj\\foo.bak' }, undefined, []],
    ['前綴相似：D:\\proj\\foo2 不命中', 'Bash', { command: 'cd D:\\proj\\foo2\\x' }, undefined, []],
    ['前綴相似：D:\\proj\\fo（比登錄路徑短）不命中', 'Bash', { command: 'cd D:\\proj\\fo' }, undefined, []],
    ['前綴相似：前面還有名稱字元（xD:\\proj\\foo、E:\\D:\\proj\\foo）不命中', 'Bash', { command: 'cd xd:\\proj\\foo' }, undefined, []],
    ['前綴相似：Git Bash 的 /d/proj/foo-x 不命中 foo', 'Bash', { command: 'cd /d/proj/foo-x' }, undefined, []],
    ['別的磁碟（E:\\proj\\foo）不命中', 'Bash', { command: 'cd E:\\proj\\foo' }, undefined, []],
    ['上層資料夾（D:\\proj）不命中', 'Bash', { command: 'cd D:\\proj && ls' }, undefined, []],
    ['純文字提到專案名稱（沒有路徑）不命中', 'Bash', { command: 'echo foo claude-motion' }, undefined, []],
    ['沒有任何路徑的指令不命中', 'Bash', { command: 'ls -la' }, 'D:\\elsewhere', []],
    ['相對路徑 cd 不存在的名稱 → 不命中', 'Bash', { command: 'cd nothing-here' }, 'D:\\Proj', []],
    ['cd $VAR 或 cd ~ 不解析 → 不命中', 'Bash', { command: 'cd $HOME/foo && cd ~/x' }, 'D:\\Proj', []],
    // 巢狀
    ['巢狀專案：路徑在內層專案（D:\\proj\\foo\\inner）→ 只回報內層', 'Bash', { command: 'cat D:/proj/foo/inner/a.txt' }, undefined, ['id-inner']],
    ['巢狀專案：路徑在外層專案但不在內層 → 只回報外層', 'Bash', { command: 'cat D:/proj/foo/other/a.txt' }, undefined, ['id-foo']],
    // 檔案工具
    ['Read：file_path 在專案裡 → 命中', 'Read', { file_path: 'D:\\proj\\foo\\a.txt' }, undefined, ['id-foo']],
    ['Edit：file_path 在專案裡 → 命中', 'Edit', { file_path: 'D:/Proj/Claude-Motion/src/x.js', old_string: SECRETS[0], new_string: SECRETS[1] }, undefined, ['id-motion']],
    ['Write：file_path 在專案裡 → 命中', 'Write', { file_path: 'D:\\proj\\foo-bar\\n.txt', content: SECRETS[0] }, undefined, ['id-foobar']],
    ['MultiEdit：file_path → 命中', 'MultiEdit', { file_path: 'D:\\proj\\foo\\a.txt', edits: [] }, undefined, ['id-foo']],
    ['NotebookEdit：notebook_path → 命中', 'NotebookEdit', { notebook_path: 'D:\\proj\\foo\\a.ipynb' }, undefined, ['id-foo']],
    ['Grep／Glob：path → 命中', 'Grep', { pattern: SECRETS[0], path: 'D:\\proj\\foo' }, undefined, ['id-foo']],
    ['Read：相對的 file_path 依 cwd 解析 → 命中', 'Read', { file_path: 'inner\\a.txt' }, 'D:\\proj\\foo', ['id-inner']],
    ['Read：Git Bash 寫法的 file_path → 命中', 'Read', { file_path: '/d/proj/foo/a.txt' }, undefined, ['id-foo']],
    ['Read：前綴相似的 file_path（foo-x）→ 不命中', 'Read', { file_path: 'D:\\proj\\foo-x\\a.txt' }, undefined, []],
    ['其他工具（WebFetch）就算內容像路徑也不看', 'WebFetch', { url: 'D:\\proj\\foo' }, undefined, []],
    ['Bash 以外的欄位（description）不看', 'Bash', { description: 'D:\\proj\\foo', command: 'ls' }, undefined, []],
  ];
  for (const [name, tool, ti, cwd, want] of cases) {
    const { r, ids } = await touched(tool, ti, cwd);
    check(`hook：${name}`, r.code === 0 && r.bodies.length === 1 && same(ids, want), `期望 ${JSON.stringify(want)}，實際 ${JSON.stringify(ids)}`);
  }

  // 事件種類：只有 PreToolUse 比對
  for (const evn of ['PostToolUse', 'UserPromptSubmit', 'SessionStart', 'Stop', 'Notification']) {
    const r = await runHook(JSON.stringify({ session_id: 's-h', cwd: 'D:\\proj\\foo', hook_event_name: evn, tool_name: 'Bash', tool_input: { command: 'cd D:\\proj\\foo' }, prompt: 'cd D:\\proj\\foo' }), {});
    check(`hook：${evn} 事件不比對（body 沒有 touched_projects）`, r.bodies.length === 1 && !('touched_projects' in JSON.parse(r.bodies[0].body)), r.bodies[0] && r.bodies[0].body);
  }

  // 上限
  const many = Array.from({ length: 9 }, (_, i) => ({ id: `id-m${i}`, path: `D:\\many\\p${i}` }));
  const dMany = path.join(tmp, 'hook-many'); writeProjects(dMany, many);
  let x = await touched('Bash', { command: many.map((p) => `ls ${p.path}`).join('; ') }, undefined, { AGENT_OFFICE_DATA_DIR: dMany });
  check('hook：一次碰到 9 個專案 → 最多回報 5 個（依出現順序）', same(x.ids, ['id-m0', 'id-m1', 'id-m2', 'id-m3', 'id-m4']), JSON.stringify(x.ids));
  const dLong = path.join(tmp, 'hook-long'); writeProjects(dLong, [{ id: 'x'.repeat(200), path: 'D:\\long' }, { id: 'ok-id', path: 'D:\\long2' }]);
  x = await touched('Bash', { command: 'ls D:\\long D:\\long2' }, undefined, { AGENT_OFFICE_DATA_DIR: dLong });
  check('hook：id 超過 80 字的專案不比對（長度上限）', same(x.ids, ['ok-id']), JSON.stringify(x.ids));

  const dRoot = path.join(tmp, 'hook-root'); writeProjects(dRoot, [{ id: 'id-root', path: 'D:\\' }, { id: 'id-root2', path: 'D:' }, { id: 'id-slash', path: '/' }, { id: 'id-x', path: 'D:\\x' }]);
  x = await touched('Bash', { command: 'ls D:/anything/at/all; ls D:/x/a; ls /etc' }, undefined, { AGENT_OFFICE_DATA_DIR: dRoot });
  check('hook：專案登錄在磁碟機根目錄（D:\\、D:、/）→ 不比對該專案（只命中 D:\\x）', same(x.ids, ['id-x']), JSON.stringify(x.ids));
  // 比對函式丟例外／回傳非陣列：照常送出、body 沒有 touched_projects
  for (const [name, code] of [['丟例外', 'exports.touchedProjects = () => { throw new Error("boom"); };'], ['回傳字串', 'exports.touchedProjects = () => "id-foo";'], ['回傳物件', 'exports.touchedProjects = () => ({ length: 1, 0: "id-foo" });']]) {
    const dd = path.join(tmp, 'hook-stub-' + name.length + name.charCodeAt(0), 'scripts'); fs.mkdirSync(dd, { recursive: true });
    fs.copyFileSync(HOOK, path.join(dd, 'hook.js')); fs.writeFileSync(path.join(dd, 'hook-paths.js'), code);
    const ee = { session_id: 's1', cwd: 'D:\\x', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd D:\\proj\\foo' } };
    const rr = await new Promise((resolve) => {
      const bodies = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push(b); res.writeHead(204).end(); }); });
      srv.listen(0, '127.0.0.1', () => { const c = spawn(process.execPath, [path.join(dd, 'hook.js')], { env: { ...process.env, AGENT_OFFICE_PORT: String(srv.address().port), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_ID: 'ui-agent-1' }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', (code3) => { srv.close(); resolve({ code: code3, bodies }); }); c.stdin.end(JSON.stringify(ee)); });
    });
    check(`hook：touchedProjects ${name} → 結束碼 0、照常送出、body 沒有 touched_projects`, rr.code === 0 && rr.bodies.length === 1 && rr.bodies[0] === oldBody(ee), JSON.stringify(rr));
  }
  // 隱私：實際送出的 body
  const cmd = `cd D:\\proj\\foo && echo ${SECRETS[0]} && claude -p "${SECRETS[1]}"`;
  const r = await runHook(JSON.stringify({ session_id: 's-h', cwd: 'D:\\proj\\foo', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: cmd, description: SECRETS[2] }, prompt: SECRETS[1] }), {});
  const body = r.bodies[0] && r.bodies[0].body, j = body ? JSON.parse(body) : {};
  console.log('    [樣例] 指令：' + cmd + '\n    [樣例] hook 實際送出的 body：' + body);
  check('hook：命中時 body 多了 touched_projects（只有專案 id）', same(j.touched_projects, ['id-foo']), body);
  check('hook：命中時 body 的欄位＝基本欄位＋ touched_projects，沒有別的', same(Object.keys(j).sort(), ['cwd', 'event', 'id', 'session_id', 'tool', 'touched_projects']), Object.keys(j).join());
  check('hook：實際送出的 body 完全不含指令文字、路徑文字、提示詞（含 JSON 跳脫形式）', !!body && SECRETS.every((s) => !body.includes(s)) && !body.includes('echo') && !body.includes('claude -p') && !body.includes('D:\\\\proj\\\\foo\\\\') && !body.includes('command') && !body.includes('tool_input'), body);
  for (const tool of ['Read', 'Edit', 'Write']) {
    const rr = await runHook(JSON.stringify({ session_id: 's-h', cwd: 'D:\\elsewhere', hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { file_path: `D:\\proj\\foo\\${SECRETS[2]}.txt`, content: SECRETS[0], new_string: SECRETS[1] } }), {});
    const b2 = rr.bodies[0] && rr.bodies[0].body;
    check(`hook：${tool} 命中時 body 不含檔案路徑與內容`, !!b2 && same(JSON.parse(b2).touched_projects, ['id-foo']) && SECRETS.every((s) => !b2.includes(s)) && !b2.includes('proj\\\\') && !b2.includes('.txt') && !b2.includes('file_path'), b2);
  }

  // 沒有命中：body 與改動前逐字相同
  for (const o of [
    { session_id: 's1', cwd: 'D:\\x', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls D:\\nowhere' } },
    { session_id: 's1', cwd: 'D:\\x', hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: 'D:\\nowhere\\a' } },
    { session_id: 's1', cwd: 'D:\\x', hook_event_name: 'Stop' },
  ]) {
    const rr = await runHook(JSON.stringify(o), {});
    check(`hook：沒碰到專案的事件（${o.hook_event_name}／${o.tool_name || '-'}）送出的 body 與改動前逐字相同`, rr.bodies.length === 1 && rr.bodies[0].body === oldBody(o), rr.bodies[0] && `${rr.bodies[0].body}\n  舊版：${oldBody(o)}`);
  }

  // fail-open：讀不到清單、清單壞掉、格式不對
  const bad = [['沒有 projects.json', path.join(tmp, 'hook-none')], ['projects.json 不是 JSON', path.join(tmp, 'hook-bad1')], ['projects.json 不是陣列', path.join(tmp, 'hook-bad2')], ['projects.json 的項目格式錯誤', path.join(tmp, 'hook-bad3')], ['projects.json 是空陣列', path.join(tmp, 'hook-bad4')]];
  fs.mkdirSync(bad[0][1], { recursive: true }); writeProjects(bad[1][1], '{{{ not json'); writeProjects(bad[2][1], '{"a":1}'); writeProjects(bad[3][1], [null, 5, 'x', { id: 1, path: 2 }, { id: 'a' }]); writeProjects(bad[4][1], []);
  const e1 = { session_id: 's1', cwd: 'D:\\x', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd D:\\proj\\foo' } };
  for (const [name, dir] of bad) {
    const rr = await runHook(JSON.stringify(e1), { AGENT_OFFICE_DATA_DIR: dir });
    check(`hook fail-open：${name} → 結束碼 0、照常送出事件、沒有 touched_projects`, rr.code === 0 && rr.bodies.length === 1 && rr.bodies[0].body === oldBody(e1), rr.bodies[0] && rr.bodies[0].body);
  }
  const weird = [
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: null }),
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 123 } }),
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: ['D:\\proj\\foo'] }),
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { file_path: { a: 1 } }, cwd: 5 }),
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'cd ..' }, cwd: 'relative/cwd' }),
    'not json', '',
  ];
  for (const w of weird) { const rr = await runHook(w, {}); check(`hook fail-open：怪異輸入（${w.slice(0, 50)}）→ 結束碼 0`, rr.code === 0, String(rr.code)); }
  // 速度：500 個專案＋2 萬字指令
  const big = Array.from({ length: 500 }, (_, i) => ({ id: `id-b${i}`, path: `D:\\big\\project-number-${i}` })); const dBig = path.join(tmp, 'hook-big'); writeProjects(dBig, big);
  const longCmd = ('echo ' + 'x'.repeat(95) + ' ; ').repeat(200) + 'cd D:\\big\\project-number-499';
  x = await touched('Bash', { command: longCmd }, undefined, { AGENT_OFFICE_DATA_DIR: dBig });
  check('hook：500 個專案＋約 2 萬字指令 → 1 秒內結束、結束碼 0（超過 2 萬字的尾端不掃，所以不會命中）', x.r.code === 0 && x.r.ms < 1000 && x.ids.length === 0, `${x.r.ms}ms ${JSON.stringify(x.ids)}`);
  x = await touched('Bash', { command: 'ls D:\\big\\project-number-499' }, undefined, { AGENT_OFFICE_DATA_DIR: dBig });
  check('hook：500 個專案、短指令 → 命中第 499 個，且 1 秒內結束', same(x.ids, ['id-b499']) && x.r.ms < 1000, `${x.r.ms}ms ${JSON.stringify(x.ids)}`);
  // 伺服器沒開／不回應
  const dead = await new Promise((res) => { const s = http.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });
  const t0 = Date.now();
  const code = await new Promise((res) => { const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(dead), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_DATA_DIR: hookData }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', res); c.stdin.end(JSON.stringify(e1)); });
  check('hook fail-open：伺服器沒開 → 2 秒內結束、結束碼 0', code === 0 && Date.now() - t0 < 2000, `${code} ${Date.now() - t0}ms`);
  const hang = http.createServer(() => {}); await new Promise((r) => hang.listen(0, '127.0.0.1', r));
  const t1 = Date.now();
  const code2 = await new Promise((res) => { const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(hang.address().port), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_DATA_DIR: hookData }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', res); c.stdin.end(JSON.stringify(e1)); });
  hang.closeAllConnections?.(); hang.close();
  check('hook fail-open：伺服器不回應 → 約 1.5 秒內放棄、結束碼 0', code2 === 0 && Date.now() - t1 < 2600, `${code2} ${Date.now() - t1}ms`);
  // 比對模組不見了（模擬載入失敗）：用一份缺少 hook-paths.js 的 hook.js 副本
  const dCopy = path.join(tmp, 'hook-copy', 'scripts'); fs.mkdirSync(dCopy, { recursive: true }); fs.copyFileSync(HOOK, path.join(dCopy, 'hook.js'));
  const rr = await new Promise((resolve) => {
    const bodies = []; const srv = http.createServer((req, res) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { bodies.push(b); res.writeHead(204).end(); }); });
    srv.listen(0, '127.0.0.1', () => { const c = spawn(process.execPath, [path.join(dCopy, 'hook.js')], { env: { ...process.env, AGENT_OFFICE_PORT: String(srv.address().port), AGENT_OFFICE_TOKEN: 'tok', AGENT_OFFICE_ID: 'ui-agent-1' }, stdio: ['pipe', 'ignore', 'ignore'] }); c.on('exit', (code3) => { srv.close(); resolve({ code: code3, bodies }); }); c.stdin.end(JSON.stringify(e1)); });
  });
  check('hook fail-open：比對模組（hook-paths.js）載入失敗 → 結束碼 0、照常送出事件', rr.code === 0 && rr.bodies.length === 1 && rr.bodies[0] === oldBody(e1), JSON.stringify(rr));
}

// ======================= 第二部分：伺服器 =======================
function startServer(name, extraEnv = {}) {
  const dirs = { data: path.join(tmp, name, 'data'), runtime: path.join(tmp, name, 'runtime'), home: path.join(tmp, name, 'home') };
  for (const d of Object.values(dirs)) fs.mkdirSync(d, { recursive: true });
  const ctx = { dirs, logAll: '', rawAll: '', state: { projects: [], agents: [], interactions: [] }, token: null, ws: null, child: null };
  ctx.child = spawn(process.execPath, [path.join(ROOT, 'server', 'index.js')], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_DATA_DIR: dirs.data, AGENT_OFFICE_RUNTIME_DIR: dirs.runtime, USERPROFILE: dirs.home, HOME: dirs.home, AGENT_OFFICE_MSG_MIN_MS: String(MIN_MS), AGENT_OFFICE_CMD_MIN_MS: String(MIN_MS), AGENT_OFFICE_CMD_TIMEOUT_MS: String(TIMEOUT_MS), AGENT_OFFICE_CMD_INFER_MS: String(INFER_MS), ...extraEnv },
  });
  ctx.child.stdout.on('data', (d) => (ctx.logAll += d)); ctx.child.stderr.on('data', (d) => (ctx.logAll += d));
  return ctx;
}
async function connect(ctx) {
  const info = await until(() => { try { return JSON.parse(fs.readFileSync(path.join(ctx.dirs.runtime, 'server.json'), 'utf8')); } catch { return null; } }, 10000);
  if (!info || info.port !== PORT) return false;
  ctx.token = info.token;
  ctx.ws = new WebSocket(`ws://127.0.0.1:${PORT}`, { headers: { Origin: `http://127.0.0.1:${PORT}` } });
  ctx.ws.on('message', (raw) => { ctx.rawAll += String(raw); const m = JSON.parse(raw); if (m.t === 'state') ctx.state = m; });
  await new Promise((r) => ctx.ws.on('open', r));
  return until(() => (ctx.state.interactions ? true : null));
}
const post = (ctx, body) => new Promise((res, rej) => {
  const req = http.request({ host: '127.0.0.1', port: PORT, path: '/hook', method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Office-Token': ctx.token } }, (r) => { r.resume(); r.on('end', () => res(r.statusCode)); });
  req.on('error', rej); req.end(JSON.stringify(body));
});
async function stopServer(ctx) { try { ctx.ws && ctx.ws.close(); } catch {} if (ctx.child && ctx.child.exitCode === null) { const pid = ctx.child.pid; ctx.child.kill(); await sleep(300); if (ctx.child.exitCode === null) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' }); } }
const sub = (base, n) => { const d = path.join(base, n); fs.mkdirSync(d, { recursive: true }); return d; };
// 建立測試用的專案資料夾並登錄
async function addProjects(ctx, names) {
  const out = {};
  for (const n of names) { out[n] = { dir: sub(path.join(tmp, 'work'), n) }; ctx.ws.send(JSON.stringify({ t: 'addProject', path: out[n].dir, name: n })); }
  await until(() => (names.every((n) => ctx.state.projects.some((p) => p.name === n)) ? true : null), 15000);
  for (const n of names) out[n].p = ctx.state.projects.find((p) => p.name === n);
  return out;
}

async function serverTests() {
  const ctx = startServer('s1');
  if (!(await connect(ctx))) { check('伺服器啟動', false, ctx.logAll); await stopServer(ctx); return; }
  console.log('伺服器：' + `http://127.0.0.1:${PORT}` + '（本測試自己啟動）');
  const PJ = await addProjects(ctx, ['projA', 'projB', 'claude-motion', 'projC', 'projD']);
  const PA = PJ.projA.p, PB = PJ.projB.p, PM = PJ['claude-motion'].p, PC = PJ.projC.p, PD = PJ.projD.p;
  const guestDir = sub(path.join(tmp, 'work'), 'guest');
  const ev = (sid, cwd, event, extra = {}) => post(ctx, { session_id: sid, cwd, event, ...extra });
  const bash = (sid, cwd, touchedIds, extra = {}) => ev(sid, cwd, 'PreToolUse', { tool: 'Bash', touched_projects: touchedIds, ...extra });
  const cmds = () => (ctx.state.interactions || []).filter((i) => i.type === 'command');
  const act = () => cmds().filter((i) => i.endedAt === null);
  const of = (sid, tpid) => cmds().filter((i) => i.initiatorId === 'ext:' + sid && i.targetProjectId === tpid);
  const quiet = async (ms = 8000) => { const ok = await until(() => (act().length === 0 ? true : null), ms); return !!ok; }; // 等到沒有進行中的指令互動
  const ag = { alice: sub(PJ.projA.dir, 'alice'), bob: sub(PJ.projA.dir, 'bob'), carol: sub(PJ.projA.dir, 'carol'), dave: sub(PJ.projB.dir, 'dave'), guestg: sub(guestDir, 'gus') };
  for (const [k, d] of Object.entries(ag)) await ev('c-' + k, d, 'SessionStart');
  await until(() => (ctx.state.agents.length >= 5 ? true : null));
  await quiet();

  // ---- 路徑比對（確定）----
  await bash('c-alice', ag.alice, [PM.id], { command: SECRETS[0], prompt: SECRETS[1], tool_input: { command: SECRETS[0] } });
  await until(() => (of('c-alice', PM.id).length ? true : null));
  const m1 = of('c-alice', PM.id)[0];
  check('確定：Bash 碰到別專案（touched_projects）→ 建立一筆 type=command、source=hook-bash-path、confidence=certain', !!m1 && m1.type === 'command' && m1.source === 'hook-bash-path' && m1.confidence === 'certain', JSON.stringify(m1));
  check('確定：發起者＝alice、對象 kind=project 且 label＝claude-motion、projectId＝projA、targetProjectId＝claude-motion、crossHouse=true、進行中', !!m1 && m1.initiatorId === 'ext:c-alice' && m1.target.kind === 'project' && m1.target.label === 'claude-motion' && m1.projectId === PA.id && m1.targetProjectId === PM.id && m1.crossHouse === true && m1.endedAt === null && Number.isFinite(m1.startedAt), JSON.stringify(m1));
  check('確定：紀錄欄位固定（沒有指令、路徑、提示詞）', !!m1 && same(Object.keys(m1).sort(), ['confidence', 'crossHouse', 'endedAt', 'id', 'initiatorId', 'projectId', 'source', 'sourceRef', 'startedAt', 'target', 'targetProjectId', 'type']) && same(Object.keys(m1.target).sort(), ['kind', 'label']), JSON.stringify(m1 && Object.keys(m1)));
  await sleep(100); await bash('c-alice', ag.alice, [PM.id]); await sleep(100);
  check('確定：同一發起者對同一專案再碰一次 → 不多一筆（延長同一筆）', of('c-alice', PM.id).filter((i) => i.endedAt === null).length === 1 && act().length === 1, JSON.stringify(act()));

  // 結束：Stop，但至少維持最短時間
  await ev('c-alice', ag.alice, 'Stop');
  await until(() => (of('c-alice', PM.id).every((i) => i.endedAt !== null) ? true : null), 6000);
  const e1 = of('c-alice', PM.id)[0];
  check('結束：發起者 Stop → 互動結束（進入「剛結束」）', !!e1 && e1.endedAt !== null, JSON.stringify(e1));
  check(`結束：維持至少最短時間（${MIN_MS}ms）才結束`, !!e1 && e1.endedAt - e1.startedAt >= MIN_MS - 60, e1 && String(e1.endedAt - e1.startedAt));
  for (const endEv of ['UserPromptSubmit', 'SessionStart', 'StopFailure']) {
    await bash('c-alice', ag.alice, [PM.id]);
    await until(() => (act().length === 1 ? true : null));
    await ev('c-alice', ag.alice, endEv, endEv === 'StopFailure' ? { error: 'rate_limit' } : {});
    const ended = await until(() => (act().length === 0 ? true : null), 6000);
    check(`結束：發起者 ${endEv} → 互動結束`, !!ended, JSON.stringify(act()));
  }
  await bash('c-alice', ag.alice, [PM.id]);
  await until(() => (act().length === 1 ? true : null));
  await post(ctx, { session_id: 'c-alice', cwd: ag.alice, event: 'Stop', agent_id: 'sub-1', agent_type: 'Explore' });
  await sleep(MIN_MS + 400);
  check('結束：subagent 自己的 Stop 不會結束發起者的互動', act().length === 1, JSON.stringify(act()));
  await ev('c-alice', ag.alice, 'Stop'); await quiet();

  // ---- 自碰自己的專案不算；無效 id 忽略 ----
  await bash('c-bob', ag.bob, [PA.id]); await sleep(250);
  check('自碰：發起者碰到自己所在的專案 → 不建立互動', cmds().filter((i) => i.initiatorId === 'ext:c-bob').length === 0, JSON.stringify(cmds()));
  await bash('c-carol', ag.carol, [PA.id, PM.id, PA.id]);
  await until(() => (of('c-carol', PM.id).length ? true : null));
  check('自碰：同時碰到自己與別人的專案 → 只有別人的那一筆', cmds().filter((i) => i.initiatorId === 'ext:c-carol').length === 1 && of('c-carol', PM.id).length === 1);
  await ev('c-carol', ag.carol, 'Stop'); await quiet();
  const garbage = ['x', 123, null, { a: 1 }, [123, null, {}, '../etc', 'no-such-project', 'x'.repeat(5000)], [PM.id, PM.id, PM.id], [PB.id, PC.id, PD.id, PM.id, 'a', 'b', 'c', PB.id]];
  for (const g of garbage) { await bash('c-bob', ag.bob, g); await sleep(60); }
  await sleep(200);
  const bobIas = cmds().filter((i) => i.initiatorId === 'ext:c-bob');
  check('無效輸入：非陣列、非字串、不存在的 id、超長字串都被忽略；重複 id 不重複建立；伺服器仍在執行', ctx.child.exitCode === null && bobIas.every((i) => [PM.id, PB.id, PC.id, PD.id].includes(i.targetProjectId)) && new Set(bobIas.filter((i) => i.endedAt === null).map((i) => i.targetProjectId)).size === bobIas.filter((i) => i.endedAt === null).length, JSON.stringify(bobIas.map((i) => i.targetProjectId)));
  check('無效輸入：同一事件重複列出同一個 id、或多次回報 → 對 claude-motion 只有一筆進行中', bobIas.filter((i) => i.targetProjectId === PM.id && i.endedAt === null).length === 1, JSON.stringify(bobIas.map((i) => i.targetProjectId)));
  await ev('c-bob', ag.bob, 'Stop'); await quiet();
  const st = await post(ctx, { id: 'no-such-agent', session_id: 'zzz', cwd: PJ.projA.dir, event: 'PreToolUse', tool: 'Bash', touched_projects: [PM.id] });
  await sleep(150);
  check('發起者不存在（未知的 UI agent id）→ 回 204、不建立互動、伺服器仍在執行', st === 204 && ctx.child.exitCode === null && cmds().filter((i) => i.initiatorId === 'no-such-agent').length === 0);
  await bash('c-guestg', ag.guestg, [PM.id]);
  await until(() => (of('c-guestg', PM.id).length ? true : null));
  const gi = of('c-guestg', PM.id)[0];
  check('訪客區的發起者碰到專案 → 建立（projectId=null、crossHouse=true）', !!gi && gi.projectId === null && gi.crossHouse === true && gi.confidence === 'certain', JSON.stringify(gi));
  await ev('c-guestg', ag.guestg, 'Stop'); await quiet();

  // ---- 逾時與延長 ----
  await bash('c-bob', ag.bob, [PM.id]);
  await until(() => (of('c-bob', PM.id).some((i) => i.endedAt === null) ? true : null));
  const tStart = Date.now();
  await sleep(TIMEOUT_MS - 1200); await bash('c-bob', ag.bob, [PM.id]); // 快逾時前再碰一次：重設逾時
  await sleep(TIMEOUT_MS - 600); // 距第一次已超過 TIMEOUT，距最後一次不到
  check('逾時：再碰一次會重設逾時（距第一次已超過逾時、距最後一次未到 → 仍在進行）', of('c-bob', PM.id).some((i) => i.endedAt === null), `${Date.now() - tStart}ms ${JSON.stringify(of('c-bob', PM.id).map((i) => i.endedAt))}`);
  const tEnd = await until(() => (act().length === 0 ? Date.now() : null), TIMEOUT_MS + 3000);
  check('逾時：沒有任何結束事件 → 最後一次碰到之後約逾時時間自動結束', !!tEnd && tEnd - tStart >= TIMEOUT_MS * 1.3 && tEnd - tStart < TIMEOUT_MS * 3, `${tEnd && tEnd - tStart}ms`);
  await ev('c-bob', ag.bob, 'Stop');

  // ---- 目標被刪除 ----
  await bash('c-alice', ag.alice, [PD.id]);
  await until(() => (of('c-alice', PD.id).length ? true : null));
  ctx.ws.send(JSON.stringify({ t: 'removeProject', id: PD.id }));
  const tDel = Date.now();
  const gone = await until(() => (of('c-alice', PD.id).every((i) => i.endedAt !== null) && !ctx.state.projects.some((p) => p.id === PD.id) ? true : null), 5000);
  check(`目標被刪除：目標專案被移除 → 互動立即結束（不是等逾時 ${TIMEOUT_MS}ms，也不是等最短時間後的 Stop）`, !!gone && Date.now() - tDel < 1200 && of('c-alice', PD.id).every((i) => i.endedAt - tDel < 1200), `${Date.now() - tDel}ms ${JSON.stringify(of('c-alice', PD.id))}`);
  await bash('c-alice', ag.alice, [PD.id]); await sleep(200);
  check('目標被刪除：已不存在的專案 id 之後再被回報 → 忽略', of('c-alice', PD.id).every((i) => i.endedAt !== null));
  await ev('c-alice', ag.alice, 'Stop'); await quiet();

  // ---- 時間推測（inferred）----
  await sleep(INFER_MS + 300); // 讓前面的 Bash 都過了推測窗
  const newSess = async (sid, dir, extra = {}) => { await ev(sid, dir, 'SessionStart', extra); await sleep(120); };
  const dirIn = (P, n) => sub(P.dir, n);
  // a) 窗內
  await bash('c-dave', ag.dave, []); await sleep(100);
  await newSess('c-erin', dirIn(PJ.projC, 'erin'));
  await until(() => (of('c-dave', PC.id).length ? true : null), 3000);
  const i1 = of('c-dave', PC.id)[0];
  check('推測：發起者剛跑 Bash，另一間房子在窗內出現新 session → 建立一筆 inferred（source=hook-bash-time）', !!i1 && i1.type === 'command' && i1.confidence === 'inferred' && i1.source === 'hook-bash-time', JSON.stringify(of('c-dave', PC.id)));
  check('推測：發起者＝dave、projectId＝projB、targetProjectId＝projC、對象 label＝projC、crossHouse=true、欄位固定', !!i1 && i1.initiatorId === 'ext:c-dave' && i1.projectId === PB.id && i1.targetProjectId === PC.id && i1.target.kind === 'project' && i1.target.label === 'projC' && i1.crossHouse === true && same(Object.keys(i1).sort(), ['confidence', 'crossHouse', 'endedAt', 'id', 'initiatorId', 'projectId', 'source', 'sourceRef', 'startedAt', 'target', 'targetProjectId', 'type']), JSON.stringify(i1));
  check('推測：新 session 自己沒有成為發起者（只有 dave 一筆）', cmds().filter((i) => i.endedAt === null).length === 1, JSON.stringify(act()));
  // i) 升級：同一對再被路徑比對碰到 → 同一筆升為 certain
  await bash('c-dave', ag.dave, [PC.id]); await sleep(150);
  check('推測可被升級：之後同一對被路徑比對碰到 → 同一筆變 certain（source=hook-bash-path）、仍只有一筆', of('c-dave', PC.id).length === 1 && of('c-dave', PC.id)[0].confidence === 'certain' && of('c-dave', PC.id)[0].source === 'hook-bash-path', JSON.stringify(of('c-dave', PC.id)));
  await newSess('c-erin2', dirIn(PJ.projC, 'erin2')); await bash('c-dave', ag.dave, []); await newSess('c-erin3', dirIn(PJ.projC, 'erin3'));
  check('確定不會被推測降級：已是 certain 的又遇到推測 → 仍是 certain、仍只有一筆', of('c-dave', PC.id).length === 1 && of('c-dave', PC.id)[0].confidence === 'certain', JSON.stringify(of('c-dave', PC.id)));
  await ev('c-dave', ag.dave, 'Stop'); await quiet();

  // b) 窗外
  await bash('c-dave', ag.dave, []); await sleep(INFER_MS + 400);
  await newSess('c-frank', dirIn(PJ.projC, 'frank')); await sleep(200);
  check(`推測：新 session 出現在窗外（Bash 之後超過 ${INFER_MS}ms）→ 不成立`, act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // c) 同一間房子
  await bash('c-dave', ag.dave, []); await newSess('c-gus2', dirIn(PJ.projB, 'gus2')); await sleep(150);
  check('推測：新 session 出現在發起者自己的房子 → 不算（自碰自己）', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // d) 發起者的 Bash 之後已經 Stop
  await bash('c-dave', ag.dave, []); await ev('c-dave', ag.dave, 'Stop'); await newSess('c-hank', dirIn(PJ.projC, 'hank')); await sleep(150);
  check('推測：發起者在新 session 出現前已經 Stop（不再「正在跑 Bash」）→ 不成立', act().length === 0, JSON.stringify(act()));
  // e) 不是 Bash
  await ev('c-dave', ag.dave, 'PreToolUse', { tool: 'Read' }); await newSess('c-ida', dirIn(PJ.projC, 'ida')); await sleep(150);
  check('推測：發起者跑的是別的工具（Read）→ 不成立', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // f) 已知 session 的 SessionStart（resume／clear）不是「新 session」
  await bash('c-dave', ag.dave, []); await newSess('c-erin', dirIn(PJ.projC, 'erin')); await sleep(150);
  check('推測：別間房子「已存在的 session」又送 SessionStart（resume／clear）→ 不算新 session', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // g) 新 session 在訪客區
  await bash('c-dave', ag.dave, []); await newSess('c-visitor', sub(guestDir, 'newv')); await sleep(150);
  check('推測：新 session 在訪客區（不屬於任何房子）→ 不成立', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // h) subagent 事件不算新 session
  await bash('c-dave', ag.dave, []); await post(ctx, { session_id: 'c-erin9', cwd: dirIn(PJ.projC, 'erin9'), event: 'SessionStart', agent_id: 'sub-9', agent_type: 'Explore' }); await sleep(150);
  check('推測：subagent 帶 agent_id 的 SessionStart → 不算新 session', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop');
  // j) 兩位候選發起者：證據不足，不推測（N 對 1）；一位時仍推測（上面 a）
  await bash('c-dave', ag.dave, []); await bash('c-alice', ag.alice, []); await newSess('c-kim', dirIn(PJ.projC, 'kim')); await sleep(400);
  check('推測 N 對 1：兩位發起者（不同房子）窗內都跑過 Bash、新 session 只有一個 → 不畫推測（證據不足）', act().length === 0, JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop'); await ev('c-alice', ag.alice, 'Stop'); await quiet();
  await bash('c-dave', ag.dave, []); await bash('c-alice', ag.alice, []); await sleep(INFER_MS + 300); await bash('c-dave', ag.dave, []); await newSess('c-kim2', dirIn(PJ.projC, 'kim2'));
  await until(() => (act().length === 1 ? true : null), 3000);
  check('推測 N 對 1：另一位的 Bash 已過窗、窗內只剩一位候選 → 仍推測（那一位）', act().length === 1 && act()[0].initiatorId === 'ext:c-dave' && act()[0].confidence === 'inferred', JSON.stringify(act()));
  await ev('c-dave', ag.dave, 'Stop'); await ev('c-alice', ag.alice, 'Stop');
  // k) 結束條件
  const e3 = await until(() => (act().length === 0 ? true : null), 6000);
  check('推測的結束：發起者 Stop 後結束', !!e3, JSON.stringify(act()));
  await bash('c-dave', ag.dave, []); await newSess('c-lee', dirIn(PJ.projC, 'lee'));
  await until(() => (act().length === 1 ? true : null), 3000);
  const t3 = Date.now(); const e4 = await until(() => (act().length === 0 ? Date.now() : null), TIMEOUT_MS + 3000);
  check('推測的結束：沒有任何結束事件 → 約逾時時間自動結束', !!e4 && e4 - t3 < TIMEOUT_MS + 1500, `${e4 && e4 - t3}ms`);
  await ev('c-dave', ag.dave, 'Stop');
  // l) 發起者被刪除（外部 session 結束）→ 紀錄消失
  await bash('c-dave', ag.dave, [PC.id]);
  await until(() => (of('c-dave', PC.id).some((i) => i.endedAt === null) ? true : null));
  await ev('c-dave', ag.dave, 'SessionEnd'); await sleep(250);
  check('發起者結束（SessionEnd，從清單消失）→ 它的互動紀錄一併消失', of('c-dave', PC.id).length === 0, JSON.stringify(of('c-dave', PC.id)));
  await ev('c-dave', ag.dave, 'SessionStart');

  // ---- 端到端：真的 hook.js → 伺服器（/make-video 情境）----
  await sleep(INFER_MS + 300);
  const bodies = [];
  const make = `cd "${PM.path}" && nohup claude -p "/make-video ${SECRETS[0]}" > out.log 2>&1 &`;
  const hr = await new Promise((resolve) => {
    const c = spawn(process.execPath, [HOOK], { env: { ...process.env, AGENT_OFFICE_PORT: String(PORT), AGENT_OFFICE_TOKEN: ctx.token, AGENT_OFFICE_DATA_DIR: ctx.dirs.data, AGENT_OFFICE_ID: '' }, stdio: ['pipe', 'ignore', 'ignore'] });
    c.on('exit', resolve); c.stdin.end(JSON.stringify({ session_id: 'c-alice', cwd: ag.alice, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: make } }));
  });
  const got = await until(() => (of('c-alice', PM.id).some((i) => i.endedAt === null) ? true : null), 4000);
  check('端到端：/make-video 類指令（cd 到 claude-motion 資料夾再開背景 claude）經過真的 hook.js → 對應到 claude-motion 的房子（certain）', hr === 0 && !!got && of('c-alice', PM.id)[0].confidence === 'certain', `${hr} ${JSON.stringify(of('c-alice', PM.id))}`);
  await ev('c-alice', ag.alice, 'Stop'); await quiet(); void bodies;

  // ---- 隱私：廣播與資料目錄 ----
  const allFiles = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? allFiles(path.join(d, e.name)) : [path.join(d, e.name)]));
  const leaked = [...allFiles(ctx.dirs.data), ...allFiles(ctx.dirs.runtime).filter((f) => !f.endsWith('server.json'))].filter((f) => SECRETS.some((s) => fs.readFileSync(f, 'utf8').includes(s)));
  check('隱私：所有廣播（state 等）不含指令文字、提示詞', SECRETS.every((s) => !ctx.rawAll.includes(s)) && !ctx.rawAll.includes('/make-video'));
  check('隱私：伺服器日誌與資料目錄不含指令文字、提示詞', SECRETS.every((s) => !ctx.logAll.includes(s)) && leaked.length === 0 && !ctx.logAll.includes('/make-video'), leaked.join());
  check('不持久化：資料目錄沒有互動紀錄檔', !fs.readdirSync(ctx.dirs.data).some((f) => /interaction|command/i.test(f)), fs.readdirSync(ctx.dirs.data).join());
  check('伺服器全程沒有當掉', ctx.child.exitCode === null);
  await stopServer(ctx);
}

// 長逾時的伺服器：Stop 與逾時要能區分、目標被刪要立即結束
async function server2Tests() {
  const ctx = startServer('s3', { AGENT_OFFICE_CMD_TIMEOUT_MS: '60000', AGENT_OFFICE_CMD_MIN_MS: String(MIN_MS) });
  try {
    if (!(await connect(ctx))) { check('伺服器（長逾時）啟動', false, ctx.logAll); return; }
    const PJ = await addProjects(ctx, ['lA', 'lB', 'lC']);
    const ev = (sid, cwd, event, extra = {}) => post(ctx, { session_id: sid, cwd, event, ...extra });
    const cmds = () => (ctx.state.interactions || []).filter((i) => i.type === 'command');
    const dA = sub(PJ.lA.dir, 'a'), dB = sub(PJ.lB.dir, 'b');
    await ev('l-a', dA, 'SessionStart'); await ev('l-b', dB, 'SessionStart');
    await ev('l-a', dA, 'PreToolUse', { tool: 'Bash', touched_projects: [PJ.lB.p.id] });
    await until(() => (cmds().length === 1 ? true : null));
    const t0 = Date.now();
    await ev('l-a', dA, 'Stop');
    const ended = await until(() => (cmds().every((i) => i.endedAt !== null) ? Date.now() : null), 6000);
    check(`Stop 與逾時可區分：逾時設 60 秒，發起者 Stop 後須在最短時間（${MIN_MS}ms）加餘裕內結束`, !!ended && ended - t0 < MIN_MS + 1800, `${ended && ended - t0}ms`);
    await ev('l-a', dA, 'PreToolUse', { tool: 'Bash', touched_projects: [PJ.lB.p.id] });
    await until(() => (cmds().some((i) => i.endedAt === null) ? true : null));
    const t1 = Date.now();
    await sleep(MIN_MS + 1800);
    check('長逾時下：沒有結束事件、也沒有目標被刪 → 互動仍在進行（排除「偷偷靠逾時結束」）', cmds().some((i) => i.endedAt === null), JSON.stringify(cmds()));
    await ev('l-b', dB, 'SessionEnd'); await sleep(300); // 專案裡還有 agent 時不能移除
    const t2 = Date.now();
    ctx.ws.send(JSON.stringify({ t: 'removeProject', id: PJ.lB.p.id }));
    const gone = await until(() => (cmds().every((i) => i.endedAt !== null) ? Date.now() : null), 6000);
    check('長逾時下：目標專案被刪 → 互動立即結束（1.2 秒內；逾時是 60 秒）', !!gone && gone - t2 < 1200 && t2 - t1 > 0, `${gone && gone - t2}ms`);
  } finally { await stopServer(ctx); }
}

// ======================= 第三部分：畫面 =======================
function findEdge() {
  const list = [process.env.EDGE_PATH, 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe', 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'].filter(Boolean);
  return list.find((p) => fs.existsSync(p));
}
async function uiTests() {
  const edge = findEdge();
  if (!edge) { check('畫面：找不到 Edge（可用環境變數 EDGE_PATH 指定）', false); return; }
  if (!fs.existsSync(path.join(ROOT, 'dist', 'index.html'))) { check('畫面：dist 不存在，請先 build', false); return; }
  const puppeteer = require('puppeteer-core');
  const ctx = startServer('s2', { AGENT_OFFICE_CMD_TIMEOUT_MS: '120000', AGENT_OFFICE_CMD_MIN_MS: '600' });
  let browser;
  try {
    if (!(await connect(ctx))) { check('畫面：伺服器啟動', false, ctx.logAll); return; }
    const PJ = await addProjects(ctx, ['uiA', 'uiB', 'ui-motion', 'uiC']);
    const ev = (sid, cwd, event, extra = {}) => post(ctx, { session_id: sid, cwd, event, ...extra });
    await ev('u-alice', sub(PJ.uiA.dir, 'alice'), 'SessionStart'); await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'SessionStart');
    browser = await puppeteer.launch({ executablePath: edge, headless: 'new', args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'], defaultViewport: { width: 1500, height: 850 } });
    const page = await browser.newPage();
    const errs = []; page.on('pageerror', (e) => errs.push(e.message));
    await page.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => window.__scene?.snapshot && window.__scene.snapshot().houses.length >= 4, { timeout: 20000 }).catch(() => {});
    const snap = () => page.evaluate(() => window.__scene.snapshot());
    const ia = () => page.evaluate(() => window.__ia.snapshot());
    const wait = async (fn, ms = 8000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v) return v; if (Date.now() - t0 > ms) return null; await sleep(150); } };
    const s0 = await snap();
    check('畫面：四間房子都出現、一開始沒有連線', s0.houses.length >= 4 && s0.connections.length === 0, `${s0.houses.length} ${s0.connections.length}`);

    // 確定：alice（uiA）碰到 ui-motion
    await ev('u-alice', sub(PJ.uiA.dir, 'alice'), 'PreToolUse', { tool: 'Bash', touched_projects: [PJ['ui-motion'].p.id] });
    const sc = await wait(async () => { const s = await snap(); return s.connections.length === 1 ? s : null; });
    const hA = sc && sc.houses.find((h) => h.projectId === PJ.uiA.p.id), hM = sc && sc.houses.find((h) => h.projectId === PJ['ui-motion'].p.id);
    check('畫面：確定的指令互動 → 兩房之間出現連線，樣式是實線（solid）、沒有「推測」字牌', !!sc && sc.connections[0].style === 'solid' && sc.connections[0].label === null && sc.connections[0].visible === true, JSON.stringify(sc && sc.connections.map((c) => ({ ...c, points: undefined }))));
    const set = new Set(sc ? [sc.connections[0].from, sc.connections[0].to] : []);
    check('畫面：連線兩端正是發起者的房子與 claude-motion 的房子', set.has(PJ.uiA.p.id) && set.has(PJ['ui-motion'].p.id), [...set].join());
    check('畫面：兩端外牆都有「互動進行中」', !!hA && !!hM && hA.exterior.interaction.count === 1 && hM.exterior.interaction.count === 1 && hA.exterior.interaction.visible && hM.exterior.interaction.visible, JSON.stringify([hA && hA.exterior.interaction, hM && hM.exterior.interaction]));
    const i1 = await wait(async () => { const x = await ia(); return x.items.length === 1 ? x : null; });
    check('畫面：「互動中」清單：確定的這筆沒有「推測」字樣，有「→ 他房：ui-motion」', !!i1 && i1.items[0].type === 'command' && i1.items[0].confidence === 'certain' && i1.items[0].inferText === null && i1.items[0].crossText === '→ 他房：ui-motion' && /➜ ui-motion$/.test(i1.items[0].text), JSON.stringify(i1 && i1.items));
    // 推測：dave（uiB）跑 Bash，uiC 出現新 session
    await sleep(INFER_MS + 400); // alice 的 Bash 已過推測窗，才不會也被當成 uiC 新 session 的發起者
    await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'PreToolUse', { tool: 'Bash' }); await sleep(80);
    await ev('u-erin', sub(PJ.uiC.dir, 'erin'), 'SessionStart');
    const sd = await wait(async () => { const s = await snap(); return s.connections.length === 2 ? s : null; });
    const dashed = sd && sd.connections.find((c) => c.style === 'dashed'), solid = sd && sd.connections.find((c) => c.style === 'solid');
    check('畫面：推測的指令互動 → 另一條連線是虛線（dashed），原本確定的那條仍是實線', !!dashed && !!solid && new Set([dashed.from, dashed.to]).has(PJ.uiB.p.id) && new Set([dashed.from, dashed.to]).has(PJ.uiC.p.id), JSON.stringify(sd && sd.connections.map((c) => ({ ...c, points: undefined }))));
    check('畫面：虛線連線附近有「推測」字牌（看得到、在畫面內）', !!dashed && !!dashed.label && dashed.label.text === '推測' && dashed.label.visible === true && !!dashed.label.rect && dashed.label.rect.x0 >= 0 && dashed.label.rect.x1 <= 1500 && dashed.label.rect.y0 >= 0 && dashed.label.rect.y1 <= 850, JSON.stringify(dashed && dashed.label));
    check('畫面：實線連線沒有「推測」字牌', !!solid && solid.label === null);
    const i2 = await wait(async () => { const x = await ia(); return x.items.length === 2 ? x : null; });
    const inf = i2 && i2.items.find((i) => i.confidence === 'inferred'), cer = i2 && i2.items.find((i) => i.confidence === 'certain');
    check('畫面：「互動中」清單：推測的這筆顯示「推測」字樣、確定的沒有', !!inf && inf.inferText === '推測' && !!cer && cer.inferText === null, JSON.stringify(i2 && i2.items));
    const shot = path.join(process.env.COMMAND_TEST_SHOT_DIR || tmp, 'command-ui.png');
    await page.screenshot({ path: shot });
    console.log('    [截圖] ' + shot + '（全景：一條實線＋一條帶「推測」字牌的虛線）');
    // 升級：路徑比對碰到 → 虛線變實線、字牌消失
    await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'PreToolUse', { tool: 'Bash', touched_projects: [PJ.uiC.p.id] });
    const su = await wait(async () => { const s = await snap(); return s.connections.length === 2 && s.connections.every((c) => c.style === 'solid') ? s : null; });
    check('畫面：推測被路徑比對升級為確定 → 虛線變實線、「推測」字牌消失', !!su && su.connections.every((c) => c.label === null), JSON.stringify(su && su.connections.map((c) => ({ style: c.style, label: c.label }))));
    // 結束：Stop 後連線與清單都消失
    await ev('u-alice', sub(PJ.uiA.dir, 'alice'), 'Stop'); await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'Stop');
    const se = await wait(async () => { const s = await snap(), x = await ia(); return s.connections.length === 0 && x.items.length === 0 ? s : null; }, 8000);
    check('畫面：發起者 Stop 後 → 連線與清單項目都消失', !!se);
    // 資源：推測 → 升級為確定 → 結束，反覆多輪，字牌貼圖／連線幾何要釋放、DOM 不成長
    const dom = () => page.evaluate(() => document.querySelectorAll('*').length);
    const round = async (r) => {
      const sid = 'u-r' + r, dir = sub(PJ.uiC.dir, 'r' + r);
      await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'PreToolUse', { tool: 'Bash' }); await sleep(60);
      await ev(sid, dir, 'SessionStart');
      const d1 = await wait(async () => { const x = await snap(); return x.connections.length === 1 && x.connections[0].style === 'dashed' && x.connections[0].label ? x : null; });
      await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'PreToolUse', { tool: 'Bash', touched_projects: [PJ.uiC.p.id] });
      const d2 = await wait(async () => { const x = await snap(); return x.connections.length === 1 && x.connections[0].style === 'solid' && x.connections[0].label === null ? x : null; });
      await ev('u-dave', sub(PJ.uiB.dir, 'dave'), 'Stop');
      const d3 = await wait(async () => { const x = await snap(); return x.connections.length === 0 ? x : null; });
      await ev(sid, dir, 'SessionEnd');
      return !!d1 && !!d2 && !!d3;
    };
    let okRounds = 0;
    for (let r = 0; r < 2; r++) if (await round(r)) okRounds++; // 暖機
    const g0 = (await snap()).gpu, n0 = await dom();
    for (let r = 2; r < 22; r++) if (await round(r)) okRounds++;
    await sleep(400);
    const g1 = (await snap()).gpu, n1 = await dom();
    check('資源：推測→確定→結束 反覆 22 輪，每輪都出現虛線＋字牌、變實線、結束後移除', okRounds === 22, String(okRounds));
    check('資源：反覆 20 輪後 GPU 幾何體／貼圖數與 DOM 節點數都沒有成長（字牌貼圖、連線幾何有釋放）', g1.geometries <= g0.geometries + 1 && g1.textures <= g0.textures + 1 && n1 <= n0, JSON.stringify({ g0, g1, n0, n1 }));
    check('畫面：全程沒有 JS 錯誤', errs.length === 0, errs.join(' | '));
  } finally { try { if (browser) await browser.close(); } catch {} await stopServer(ctx); }
}

(async () => {
  const only = process.env.COMMAND_TEST_ONLY || 'hook,server,ui';
  try { if (only.includes('hook')) await hookTests(); if (only.includes('server')) { await serverTests(); await server2Tests(); } if (only.includes('ui')) await uiTests(); }
  catch (e) { check('測試執行不應丟例外', false, e.stack); }
  finally {
    await sleep(200);
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    console.log(failed ? `\n${failed} 項失敗（共 ${total} 項）` : `\n全部通過（共 ${total} 項）`);
    process.exit(failed ? 1 : 0);
  }
})();
