# 停止 agent-office 伺服器（連同它啟動的所有 agent）。只會結束 runtime\server.pid 記錄的、確認是本專案的 node 程序。
$root = Split-Path -Parent $PSScriptRoot
$pidFile = Join-Path $root 'runtime\server.pid'
if (-not (Test-Path $pidFile)) { Write-Host 'agent-office 沒有在執行。'; exit 0 }

$id = [int](Get-Content $pidFile -Raw)
$p = Get-CimInstance Win32_Process -Filter "ProcessId=$id" -ErrorAction SilentlyContinue
if ($p -and $p.Name -eq 'node.exe' -and $p.CommandLine -like '*server*index.js*') {
  $parent = Get-CimInstance Win32_Process -Filter "ProcessId=$($p.ParentProcessId)" -ErrorAction SilentlyContinue
  taskkill /F /T /PID $id | Out-Null
  # 一併關掉 start-office.bat 開出來的外殼視窗
  if ($parent -and $parent.Name -eq 'cmd.exe' -and $parent.CommandLine -like '*server*index.js*') { taskkill /F /PID $parent.ProcessId | Out-Null }
  Remove-Item $pidFile, (Join-Path $root 'runtime\server.json') -ErrorAction SilentlyContinue
  Write-Host 'agent-office 已停止。'
} else {
  Remove-Item $pidFile -ErrorAction SilentlyContinue
  Write-Host 'agent-office 沒有在執行（已清除過期的 pid 檔）。'
}
