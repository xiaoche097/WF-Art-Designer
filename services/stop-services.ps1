# 停止本机服务：按 pids 里记录的进程号结束织影中转、ERP 同步服务与织影桥
$ErrorActionPreference = 'Continue'
$Root = $PSScriptRoot
$PidDir = Join-Path $Root 'pids'
$LogDir = Join-Path $Root 'logs'
New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

foreach ($name in @('zhiying-relay', 'erp-agent', 'zhiying-bridge', 'clipboard-agent')) {
    $file = Join-Path $PidDir "$name.pid"
    if (-not (Test-Path -LiteralPath $file)) { continue }
    $pidText = (Get-Content -LiteralPath $file -Raw).Trim()
    if ($pidText -match '^\d+$') {
        try {
            Stop-Process -Id ([int]$pidText) -Force -ErrorAction Stop
            "[$(Get-Date -Format 's')] $name 已停止 (pid=$pidText)" |
                Add-Content -LiteralPath (Join-Path $LogDir 'services.log') -Encoding utf8
        } catch {
            "[$(Get-Date -Format 's')] $name 停止失败：$($_.Exception.Message)" |
                Add-Content -LiteralPath (Join-Path $LogDir 'services.log') -Encoding utf8
        }
    }
    Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}
