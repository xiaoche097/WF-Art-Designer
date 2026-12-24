# 注册「织影桥 3210」守护计划任务（换机器后用一次即可）
# 用法：右键“以管理员身份运行 PowerShell”，执行本脚本；或直接运行 .cmd 包装脚本。
$ErrorActionPreference = 'Stop'

$taskName = 'WF-ZhiYing-Bridge'
$ensure = Join-Path $PSScriptRoot 'ensure-bridge.ps1'
if (-not (Test-Path -LiteralPath $ensure)) { throw "找不到 ensure-bridge.ps1：$ensure" }

# 计划任务必须用系统自带的 PowerShell，不能用临时/沙箱运行时
$hostExe = @(
    'C:\Program Files\PowerShell\7\pwsh.exe',
    'C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe'
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $hostExe) { throw '找不到系统 PowerShell，无法注册计划任务' }

$action = '"' + $hostExe + '" -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + $ensure + '"'

schtasks /create /f /tn $taskName /tr $action /sc minute /mo 5 /rl LIMITED | Out-Null
schtasks /run /tn $taskName | Out-Null
Start-Sleep -Seconds 3

$query = schtasks /query /tn $taskName /fo LIST /v
$lastResult = ($query | Select-String 'Last Result') -replace '\s+', ' '
Write-Output "已注册计划任务 $taskName（每 5 分钟巡检一次，登录后自动恢复 3210）"
Write-Output $lastResult
Write-Output "日志：$(Join-Path $PSScriptRoot 'logs\zhiying-bridge.log')"
