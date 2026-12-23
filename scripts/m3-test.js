// M3 單元測試：禁止清單與角色編輯（全部用暫存資料夾，不碰真實設定與 ~/.claude）
const fs = require('fs'), os = require('os'), path = require('path');
const denylist = require('../server/denylist'), roles = require('../server/roles');
let fail = 0; const check = (n, c, x = '') => { console.log(`${c ? '通過' : '失敗'}  ${n} ${x}`); if (!c) fail++; };
const throws = (fn) => { try { fn(); return ''; } catch (e) { return e.message; } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ao-m3-'));

// ---- 禁止清單 ----
const f = path.join(tmp, 'deny.json');
fs.writeFileSync(f, JSON.stringify({ _說明: 'x', rules: [{ rule: 'Bash(*5432*)', locked: true, why: '正式資料庫' }, { rule: 'Bash(rm -rf*)', locked: false, why: '' }] }));
check('列出規則，含 locked 標記', denylist.list(f).length === 2 && denylist.list(f)[0].locked === true);
check('🔒 規則伺服器端拒絕刪除', /硬性限制/.test(throws(() => denylist.remove('Bash(*5432*)', f))) && denylist.list(f).length === 2);
denylist.remove('Bash(rm -rf*)', f); check('一般規則可以刪除', denylist.list(f).length === 1);
denylist.add('Bash(curl*)', '不准外連', f); const added = denylist.list(f).find((r) => r.rule === 'Bash(curl*)');
check('新增規則一律不是 locked', added && added.locked === false && added.why === '不准外連');
check('重複的規則被拒絕', /已經存在/.test(throws(() => denylist.add('Bash(curl*)', '', f))));
for (const bad of ['', 'rm -rf', 'Bash(', '(x)', 'Bash(a)\nBash(b)', 'x'.repeat(400)]) check(`不合法格式被拒絕：${JSON.stringify(bad).slice(0, 24)}`, !!throws(() => denylist.add(bad, '', f)));
check('不能透過新增偽造 locked', denylist.list(f).every((r) => r.rule === 'Bash(*5432*)' ? r.locked : !r.locked));
check('保留檔案的 _說明 欄位', JSON.parse(fs.readFileSync(f, 'utf8'))._說明 === 'x');
check('真實的 global-deny.json 仍可解析且 🔒 條目都在', denylist.list().filter((r) => r.locked).length >= 20);

// ---- 角色編輯（project 範圍，暫存專案）----
const proj = path.join(tmp, 'proj'); fs.mkdirSync(path.join(proj, '.claude', 'agents'), { recursive: true });
const bk = path.join(tmp, 'bk');
const rf = path.join(proj, '.claude', 'agents', 'coder.md');
fs.writeFileSync(rf, '---\nname: coder\ndescription: 寫程式\ntools: Read, Edit\nmodel: inherit\nisolation: worktree\nskills:\n  - a:tdd\n  - b:debug\n---\n你是 coder。\n第二行。\n');
let r = roles.read('project', proj, 'coder');
check('讀取角色欄位與本文', r.description === '寫程式' && r.tools === 'Read, Edit' && r.body.startsWith('你是 coder。'), JSON.stringify(r.otherFields));
check('辨識出不認得的欄位（isolation、skills）', r.otherFields.join() === 'isolation,skills');
roles.save('project', proj, 'coder', { description: '新的描述', tools: 'Read', model: '', permissionMode: 'plan', body: '新本文\n' }, { backupDir: bk });
const after = fs.readFileSync(rf, 'utf8');
check('儲存後：已知欄位更新', /description: 新的描述/.test(after) && /tools: Read\n/.test(after) && /permissionMode: plan/.test(after) && after.endsWith('新本文\n'));
check('不認得的欄位（isolation、多行 skills）原樣保留', /isolation: worktree/.test(after) && /skills:\n  - a:tdd\n  - b:debug/.test(after));
check('清空的欄位（model）不再輸出', !/^model:/m.test(after));
check('覆蓋前有備份，且內容是舊版', fs.readdirSync(bk).length === 1 && /寫程式/.test(fs.readFileSync(path.join(bk, fs.readdirSync(bk)[0]), 'utf8')));
roles.save('project', proj, 'newbie', { description: '新角色', tools: '', model: '', permissionMode: '', body: 'hi' }, { create: true, backupDir: bk });
check('新增角色', fs.existsSync(path.join(proj, '.claude', 'agents', 'newbie.md')) && roles.listScope('project', proj).length === 2);
check('同名新增被拒絕', /同名/.test(throws(() => roles.save('project', proj, 'newbie', { description: 'x' }, { create: true }))));
check('描述不能留空', /描述/.test(throws(() => roles.save('project', proj, 'coder', { description: ' ' }))));
check('bypassPermissions 不被接受', /權限模式/.test(throws(() => roles.save('project', proj, 'coder', { description: 'x', permissionMode: 'bypassPermissions' }))));
for (const bad of ['../evil', '..\\evil', 'a/b', 'a.b', '', '.hidden', 'x'.repeat(60)]) check(`不合法角色名稱被拒絕：${JSON.stringify(bad)}`, !!throws(() => roles.read('project', proj, bad)));
check('專案範圍沒給路徑會被拒絕', !!throws(() => roles.read('project', '', 'coder')));
roles.remove('project', proj, 'newbie', { backupDir: bk });
check('刪除角色（先備份）', !fs.existsSync(path.join(proj, '.claude', 'agents', 'newbie.md')) && fs.readdirSync(bk).some((x) => /deleted/.test(x)));
check('寫入後的角色仍能被 Claude 的格式解析（list 看得到描述）', roles.list(proj).some((x) => x.name === 'coder' && x.description === '新的描述'));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(fail ? `\n${fail} 項失敗` : '\n全部通過'); process.exit(fail ? 1 : 0);
