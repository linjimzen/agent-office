// 系統資訊取樣測試：全部用假資料，不讀真實 CPU／記憶體（除了最後一項對 os 的煙霧測試）。用法：npm run test:sysinfo
const os = require('os');
const { cpuPercent, memUsage, buildSample, createSampler } = require('../server/sysinfo');
let failed = 0;
const check = (name, ok, extra = '') => { console.log(`${ok ? '通過' : '失敗'}  ${name} ${extra}`); if (!ok) failed++; };
const core = (user, sys, idle, nice = 0, irq = 0) => ({ model: 'x', speed: 1, times: { user, nice, sys, idle, irq } });
const near = (a, b, e = 0.05) => Math.abs(a - b) <= e;
const GB = 1024 ** 3;

// CPU：以前後兩次 os.cpus() 的 times 差值計算
check('CPU 全閒（只有 idle 增加）→ 0%', cpuPercent([core(100, 50, 1000)], [core(100, 50, 2000)]) === 0);
check('CPU 全忙（idle 沒增加）→ 100%', cpuPercent([core(100, 50, 1000)], [core(600, 550, 1000)]) === 100);
check('CPU 一半忙：忙 500、閒 500 → 50%', near(cpuPercent([core(0, 0, 0)], [core(300, 200, 500)]), 50));
check('CPU 差值計算：只看兩次之間的增量，不是累計值（累計大半是閒，但這段全忙 → 100%）', cpuPercent([core(10, 10, 100000)], [core(1010, 10, 100000)]) === 100);
check('CPU 多核心加總：核心 A 全忙、核心 B 全閒 → 50%', near(cpuPercent([core(0, 0, 0), core(0, 0, 0)], [core(1000, 0, 0), core(0, 0, 1000)]), 50));
check('CPU nice、irq 算忙碌', near(cpuPercent([core(0, 0, 0)], [core(0, 0, 100, 100, 100)]), 66.7, 0.1));
check('CPU 兩次完全相同（差值 0）→ 0%，不是 NaN', cpuPercent([core(5, 5, 5)], [core(5, 5, 5)]) === 0);
check('CPU 核心數不同／空陣列 → 0%，不丟例外', cpuPercent([], []) === 0 && cpuPercent([core(1, 1, 1)], []) === 0);
check('CPU 計數器倒退（異常）→ 夾在 0~100', (() => { const v = cpuPercent([core(900, 900, 900)], [core(10, 10, 10)]); return v >= 0 && v <= 100; })());

// 記憶體換算
const m1 = memUsage(16 * GB, 6.2 * GB);
check('記憶體：總 16 GB、剩 6.2 GB → 已用 9.8 GB、61.3%', m1.memTotalGB === 16 && m1.memUsedGB === 9.8 && near(m1.mem, 61.3, 0.1), JSON.stringify(m1));
check('記憶體邊界：全空 → 0%；全滿 → 100%', memUsage(8 * GB, 8 * GB).mem === 0 && memUsage(8 * GB, 0).mem === 100 && memUsage(8 * GB, 0).memUsedGB === 8);
check('記憶體：總量 0 或剩餘大於總量（異常）→ 0~100、不是 NaN', memUsage(0, 0).mem === 0 && memUsage(8 * GB, 9 * GB).mem === 0);

// 訊息：只有 t、ts、cpu、mem、memUsedGB、memTotalGB
const s = buildSample([core(0, 0, 0)], [core(300, 200, 500)], 16 * GB, 8 * GB, 1234);
check('buildSample：欄位只有 t、ts、cpu、mem、memUsedGB、memTotalGB（沒有主機名稱、IP 等識別資訊）', JSON.stringify(Object.keys(s).sort()) === JSON.stringify(['cpu', 'mem', 'memTotalGB', 'memUsedGB', 't', 'ts']) && s.t === 'sysinfo' && s.ts === 1234 && near(s.cpu, 50) && s.mem === 50 && s.memUsedGB === 8 && s.memTotalGB === 16, JSON.stringify(s));

// 取樣器：用假的 os 來源，注入時間
{
  let cpus = [core(0, 0, 0)], t = 1000;
  const sm = createSampler({ cpus: () => cpus, totalmem: () => 16 * GB, freemem: () => 4 * GB, now: () => t });
  check('取樣器：還沒取樣前 last() 是 null', sm.last() === null);
  cpus = [core(100, 0, 100)]; t = 3000;
  const a = sm.sample();
  check('取樣器：第一次取樣以建立取樣器時的基準計算（忙 100／閒 100 → 50%）、記憶體 75%', near(a.cpu, 50) && a.mem === 75 && a.ts === 3000 && sm.last() === a, JSON.stringify(a));
  cpus = [core(100, 0, 300)]; t = 5000;
  const b = sm.sample();
  check('取樣器：第二次只看兩次取樣之間的增量（這段全閒 → 0%）', b.cpu === 0 && sm.last() === b, JSON.stringify(b));
}
// 對真實 os 的煙霧測試：數值在範圍內
{
  const sm = createSampler(); const x = sm.sample();
  check('真實 os：數值在合理範圍', x.cpu >= 0 && x.cpu <= 100 && x.mem > 0 && x.mem <= 100 && x.memTotalGB > 0 && x.memTotalGB === Math.round(os.totalmem() / GB * 10) / 10, JSON.stringify(x));
}
console.log(failed ? `\n${failed} 項失敗` : '\n全部通過');
process.exit(failed ? 1 : 0);
