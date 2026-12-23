// 共用設定與路徑
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

// 禁止清單：config/global-deny.json 是「本機真實規則」（被 git 忽略）。
// 第一次啟動找不到時，從通用範本 global-deny.example.json 複製一份；已存在就絕不覆蓋。
const DENY_FILE = path.join(ROOT, 'config', 'global-deny.json');
const DENY_EXAMPLE = path.join(ROOT, 'config', 'global-deny.example.json');
if (!fs.existsSync(DENY_FILE) && fs.existsSync(DENY_EXAMPLE)) {
  fs.copyFileSync(DENY_EXAMPLE, DENY_FILE, fs.constants.COPYFILE_EXCL);
}

module.exports = {
  ROOT,
  HOST: '127.0.0.1', // 硬性規定：只聽本機，不得對外開放
  PORT: Number(process.env.AGENT_OFFICE_PORT) || 4317,
  DIST_DIR: path.join(ROOT, 'dist'),
  // 資料／執行時目錄預設在專案內；測試可用環境變數改到暫存資料夾（預設行為不變）
  RUNTIME_DIR: process.env.AGENT_OFFICE_RUNTIME_DIR ? path.resolve(process.env.AGENT_OFFICE_RUNTIME_DIR) : path.join(ROOT, 'runtime'),
  DATA_DIR: process.env.AGENT_OFFICE_DATA_DIR ? path.resolve(process.env.AGENT_OFFICE_DATA_DIR) : path.join(ROOT, 'data'),
  DENY_FILE,
  HOOK_SCRIPT: path.join(ROOT, 'scripts', 'hook.js'),
};
