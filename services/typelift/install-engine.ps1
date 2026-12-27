param(
    [string]$Source = '\\172.21.11.221\后期部\美工一组\美工助手\识别引擎\typelift-2.0.1'
)

$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$target = Join-Path $env:ProgramData 'WF美工助手\typelift'
$parts = @('python', 'LaMa14', 'TypeLift-1.8', 'TypeLift-1.9', 'TypeLift-2.0.0')

Write-Host '=============================================='
Write-Host ' WF美工助手 · 图层文本识别 · 安装本地识别引擎'
Write-Host '=============================================='
Write-Host ("来源：{0}" -f $Source)
Write-Host ("目标：{0}" -f $target)
Write-Host ''

if (-not (Test-Path -LiteralPath $Source)) {
    Write-Host '找不到识别引擎目录。请确认能打开共享盘，或把 typelift-2.0.1 文件夹拷到本机后用参数指定路径。' -ForegroundColor Red
    Write-Host '参数示例：install-engine.cmd -Source "D:\typelift-2.0.1"' -ForegroundColor Yellow
    exit 1
}

$missing = @()
foreach ($part in $parts) {
    if (-not (Test-Path -LiteralPath (Join-Path $Source $part))) { $missing += $part }
}
if ($missing.Count -gt 0) {
    Write-Host ('来源目录缺少：{0}' -f ($missing -join '、')) -ForegroundColor Red
    exit 2
}

# 先停掉正在跑的助手，避免覆盖被占用的 python 目录
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'stop-helper.ps1') | Out-Null

New-Item -ItemType Directory -Force -Path $target | Out-Null
Write-Host '全部约 600MB，下面按组件逐个复制，滚动的文件列表就是实时进度。'
Write-Host ''

foreach ($part in $parts) {
    Write-Host ('→ {0}' -f $part) -ForegroundColor Cyan
    $from = Join-Path $Source $part
    $to = Join-Path $target $part
    # 多线程复制，局域网比逐个文件快一个数量级；输出保留 robocopy 的文件进度
    & robocopy $from $to /E /MT:8 /R:1 /W:1 /NJH /NJS | Out-Host
    if ($LASTEXITCODE -ge 8) {
        Write-Host ('复制 {0} 失败（robocopy 退出码 {1}）' -f $part, $LASTEXITCODE) -ForegroundColor Red
        exit 3
    }
}

# 校验关键文件
$need = @(
    (Join-Path $target 'python\pythonw.exe'),
    (Join-Path $target 'LaMa14\engine.py'),
    (Join-Path $target 'TypeLift-1.9\script19.py')
)
$bad = $need | Where-Object { -not (Test-Path -LiteralPath $_) }
if ($bad) {
    Write-Host ('安装不完整，缺少：{0}' -f ($bad -join '、')) -ForegroundColor Red
    exit 4
}

Write-Host ''
Write-Host '引擎已就位，正在启动后台助手…'
& (Join-Path $here 'start-helper.cmd') | Out-Null
Start-Sleep -Seconds 3
Write-Host '完成。回到 Photoshop 的「提效工具 · 文本识别」面板点「刷新状态」，看到「引擎就绪」就能一键还原文字了。' -ForegroundColor Green
Write-Host '此窗口可以关闭。'
