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
    Write-Host ('参数示例：install-engine.cmd -Source "D:\typelift-2.0.1"') -ForegroundColor Yellow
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

# 先停掉正在跑的助手，避免复制到被占用的 python 目录
& powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $here 'stop-helper.ps1') | Out-Null

New-Item -ItemType Directory -Force -Path $target | Out-Null

# 统计总量，用于整体进度
$plan = @()
$totalFiles = 0
$totalBytes = 0
foreach ($part in $parts) {
    $files = Get-ChildItem -LiteralPath (Join-Path $Source $part) -Recurse -File -Force
    $bytes = ($files | Measure-Object -Property Length -Sum).Sum
    if (-not $bytes) { $bytes = 0 }
    $plan += [pscustomobject]@{ Name = $part; Files = $files; Count = $files.Count; Bytes = $bytes }
    $totalFiles += $files.Count
    $totalBytes += $bytes
}
Write-Host ('共 {0} 个文件、约 {1:N0} MB。复制期间请不要关闭此窗口。' -f $totalFiles, ($totalBytes / 1MB))
Write-Host ''

$done = 0
$copiedBytes = 0
foreach ($item in $plan) {
    Write-Host ('→ 正在复制 {0}（{1} 个文件，{2:N1} MB）' -f $item.Name, $item.Count, ($item.Bytes / 1MB))
    $root = Join-Path $Source $item.Name
    foreach ($file in $item.Files) {
        $relative = $file.FullName.Substring($root.Length).TrimStart('\')
        $dest = Join-Path (Join-Path $target $item.Name) $relative
        $destDir = Split-Path -Parent $dest
        if (-not (Test-Path -LiteralPath $destDir)) { New-Item -ItemType Directory -Force -Path $destDir | Out-Null }
        Copy-Item -LiteralPath $file.FullName -Destination $dest -Force
        $done++
        $copiedBytes += $file.Length
        $percent = if ($totalFiles -gt 0) { [int](100 * $done / $totalFiles) } else { 0 }
        Write-Progress -Activity '正在安装图层文本识别引擎' -Status ('{0} · {1}/{2} 个文件 · {3:N0}/{4:N0} MB' -f $item.Name, $done, $totalFiles, ($copiedBytes / 1MB), ($totalBytes / 1MB)) -PercentComplete $percent
    }
}
Write-Progress -Activity '正在安装图层文本识别引擎' -Completed

# 校验关键文件
$need = @(
    (Join-Path $target 'python\pythonw.exe'),
    (Join-Path $target 'LaMa14\engine.py'),
    (Join-Path $target 'TypeLift-1.9')
)
$bad = $need | Where-Object { -not (Test-Path -LiteralPath $_) }
if ($bad) {
    Write-Host ('安装不完整，缺少：{0}' -f ($bad -join '、')) -ForegroundColor Red
    exit 3
}

Write-Host ''
Write-Host '引擎已就位，正在启动后台助手…'
& (Join-Path $here 'start-helper.cmd') | Out-Null
Start-Sleep -Seconds 2
Write-Host '完成。回到 Photoshop 的「提效工具 · 文本识别」面板，点「一键还原」即可。' -ForegroundColor Green
Write-Host '此窗口可以关闭。'
