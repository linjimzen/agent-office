// 本機系統資訊取樣：只用 Node 內建 os 模組，不執行外部指令。
// 只產出數字（CPU %、記憶體 %、已用／總量 GB），不含主機名稱、IP、使用者、行程等識別資訊。
const os = require('os');

const GB = 1024 ** 3;
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round1 = (v) => Math.round(v * 10) / 10;

// 一個核心的 times 加總：回傳 { busy, total }
function tally(c) {
  const t = (c && c.times) || {};
  const idle = t.idle || 0;
  const busy = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.irq || 0);
  return { busy, total: busy + idle };
}

// CPU 使用率（%）：前後兩次 os.cpus() 的 times 差值。所有核心加總後 忙碌增量 / 總增量。
function cpuPercent(prev, curr) {
  if (!Array.isArray(prev) || !Array.isArray(curr)) return 0;
  const n = Math.min(prev.length, curr.length);
  let busy = 0, total = 0;
  for (let i = 0; i < n; i++) {
    const a = tally(prev[i]), b = tally(curr[i]);
    busy += b.busy - a.busy; total += b.total - a.total;
  }
  if (!(total > 0)) return 0;
  return round1(clamp((busy / total) * 100, 0, 100));
}

// 記憶體：bytes → { mem（%）, memUsedGB, memTotalGB }
function memUsage(totalBytes, freeBytes) {
  const total = Math.max(0, Number(totalBytes) || 0);
  const used = clamp(total - (Number(freeBytes) || 0), 0, total);
  return { mem: total > 0 ? round1((used / total) * 100) : 0, memUsedGB: round1(used / GB), memTotalGB: round1(total / GB) };
}

// 廣播用的訊息：只有 t、ts、cpu、mem、memUsedGB、memTotalGB
function buildSample(prevCpus, currCpus, totalBytes, freeBytes, ts) {
  const m = memUsage(totalBytes, freeBytes);
  return { t: 'sysinfo', ts, cpu: cpuPercent(prevCpus, currCpus), mem: m.mem, memUsedGB: m.memUsedGB, memTotalGB: m.memTotalGB };
}

// 取樣器：建立時記下基準；每次 sample() 與上一次比較。來源可注入（測試用假資料）。
function createSampler(src = {}) {
  const cpus = src.cpus || os.cpus, totalmem = src.totalmem || os.totalmem, freemem = src.freemem || os.freemem, now = src.now || Date.now;
  let prev = cpus(), last = null;
  return {
    sample() {
      const cur = cpus();
      last = buildSample(prev, cur, totalmem(), freemem(), now());
      prev = cur;
      return last;
    },
    last: () => last,
  };
}

module.exports = { cpuPercent, memUsage, buildSample, createSampler };
