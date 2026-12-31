# 把公版发布包同步到美工一组共享盘（与 GitHub Release 并行）
# 用法：powershell -NoProfile -ExecutionPolicy Bypass -File scripts/release-installer/sync-share.ps1 [-Version 2.4.68]
param(
    [string]$Version = "",
    [string]$ShareDir = $(if ($env:WF_SHARE_DIR) { $env:WF_SHARE_DIR } else { '\\172.21.11.221\后期部\美工一组\美工助手' })
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)

if (-not $Version) {
    $manifest = Join-Path $root 'dist\manifest.json'
    if (-not (Test-Path -LiteralPath $manifest)) { throw '找不到 dist\manifest.json，先执行 npm run build:prod' }
    $Version = (Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json).version
}
if (-not $Version) { throw '版本号为空' }

$releaseRoot = Join-Path (Split-Path -Parent $root) 'WF美工助手公版'
$source = Join-Path $releaseRoot $Version
if (-not (Test-Path -LiteralPath $source)) { throw "本地没有 $Version 发布包：先执行 node scripts/release-installer/build-public-release.cjs" }

if (-not (Test-Path -LiteralPath $ShareDir)) { throw "共享盘不可达：$ShareDir" }

# 校验文件（GitHub 与共享盘用同一份哈希）
Get-ChildItem -LiteralPath $source -Recurse -File | Where-Object { $_.Extension -in @('.exe', '.zip', '.ccx') } | ForEach-Object {
    $hash = (Get-FileHash -Algorithm SHA256 -LiteralPath $_.FullName).Hash.ToLower()
    $line = $hash + '  ' + $_.Name
    Set-Content -LiteralPath ($_.FullName + '.sha256') -Value $line -Encoding ascii -NoNewline
}

$target = Join-Path $ShareDir $Version
Get-ChildItem -LiteralPath $source -Recurse -Directory | ForEach-Object {
    $rel = $_.FullName.Substring($source.Length + 1)
    New-Item -ItemType Directory -Force -Path (Join-Path $target $rel) | Out-Null
}
New-Item -ItemType Directory -Force -Path $target | Out-Null
Get-ChildItem -LiteralPath $source -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($source.Length + 1)
    Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $target $rel) -Force
}

$installer = Join-Path $target 'exe'
$sha = (Get-FileHash -Algorithm SHA256 -LiteralPath (Join-Path $installer "WfArtAssistant-$Version-Installer.exe")).Hash.ToLower()
$note = @"
WF美工助手 $Version（最新）
同步时间：$(Get-Date -Format 'yyyy-MM-dd HH:mm')
GitHub：https://github.com/xiaoche097/WF-Art-Designer/releases/tag/v$Version

目录
- exe\WfArtAssistant-$Version-Installer.exe  一键安装（推荐）
- zip\WfArtAssistant-$Version.zip            解压复制到 Photoshop\Plug-ins
- ccx\WfArtAssistant-$Version.ccx            用 Creative Cloud 安装
- 每个包同目录的 .sha256 为校验文件

本机服务（织影中转 8791 / ERP 登录态同步 3215 / 织影桥 3210）随 Installer 装到 C:\ProgramData\WF美工助手\services，自带 node.exe，开机自启；
账号密码在插件 设置 → 本地服务 里填，保存时会当场登录校验。zip / ccx 不含本机服务。

安装包 SHA256：$sha
"@
# 版本目录里若有「更新说明.txt」，一并追加到最新版说明，避免每次改脚本
$extra = Join-Path $source '更新说明.txt'
if (Test-Path -LiteralPath $extra) {
    $note = $note.TrimEnd() + "`r`n`r`n" + (Get-Content -LiteralPath $extra -Raw).Trim()
}
Set-Content -LiteralPath (Join-Path $ShareDir "最新版-$Version.txt") -Value $note -Encoding utf8

"已同步到：$target"
"安装包 SHA256：$sha"
