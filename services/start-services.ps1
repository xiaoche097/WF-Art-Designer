# 本机服务守护：织影中转 (8791) + ERP 登录态同步 (3215)
# 由安装包放到 %LOCALAPPDATA%\WF美工助手\services，可重复执行，只补齐没在监听的那个。
$ErrorActionPreference = 'Continue'
$Root = $PSScriptRoot
$LogDir = Join-Path $Root 'logs'
$PidDir = Join-Path $Root 'pids'
New-Item -ItemType Directory -Force -Path $LogDir, $PidDir | Out-Null

function Test-Port {
    param([int]$Port)
    try {
        $client = [System.Net.Sockets.TcpClient]::new()
        $client.Connect('127.0.0.1', $Port)
        $client.Close()
        return $true
    } catch { return $false }
}

function Resolve-Node {
    $local = Join-Path $Root 'node\node.exe'
    if (Test-Path -LiteralPath $local) { return $local }
    foreach ($candidate in @('C:\Program Files\nodejs\node.exe', (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source))) {
        if ($candidate -and (Test-Path -LiteralPath $candidate)) { return $candidate }
    }
    return $null
}

function Write-Log {
    param([string]$Message)
    $line = "[$(Get-Date -Format 's')] $Message"
    Add-Content -LiteralPath (Join-Path $LogDir 'services.log') -Value $line -Encoding utf8
}

function Start-Service-Node {
    param([string]$Name, [int]$Port, [string]$WorkDir, [string[]]$Arguments)
    if (-not (Test-Path -LiteralPath (Join-Path $WorkDir $Arguments[0]) -PathType Leaf)) {
        Write-Log "$Name 未安装，跳过启动 (:$Port)"
        return
    }
    if (Test-Port -Port $Port) { Write-Log "$Name :$Port 已在监听，跳过"; return }
    $node = Resolve-Node
    if (-not $node) { Write-Log "$Name 启动失败：找不到 node.exe"; return }
    $out = Join-Path $LogDir "$Name.out.log"
    $err = Join-Path $LogDir "$Name.err.log"
    $argLine = ($Arguments | ForEach-Object { '"' + $_ + '"' }) -join ' '
    $proc = Start-Process -FilePath $node -ArgumentList $argLine -WorkingDirectory $WorkDir `
        -WindowStyle Hidden -PassThru -RedirectStandardOutput $out -RedirectStandardError $err
    Set-Content -LiteralPath (Join-Path $PidDir "$Name.pid") -Value $proc.Id -Encoding ascii
    Start-Sleep -Seconds 2
    if (Test-Port -Port $Port) { Write-Log "$Name 已启动 (:$Port, pid=$($proc.Id))" }
    else { Write-Log "$Name 未监听 :$Port，详见 $err" }
}

# 织影中转：首次运行生成 config.json（不含账号，账号在插件里填）
$RelayDir = Join-Path $Root 'zhiying-relay'
$Config = Join-Path $RelayDir 'config.json'
if (-not (Test-Path -LiteralPath $Config)) {
    Copy-Item -LiteralPath (Join-Path $RelayDir 'config.example.json') -Destination $Config -Force
    Write-Log '已生成 zhiying-relay\config.json（账号请在插件 设置 → 本地服务 里填写）'
}
Start-Service-Node -Name 'zhiying-relay' -Port 8791 -WorkDir $RelayDir -Arguments @('server.mjs')

# ERP 扫码登录态同步：只读本机浏览器缓存里的 ERP token，只监听 127.0.0.1
Start-Service-Node -Name 'erp-agent' -Port 3215 -WorkDir (Join-Path $Root 'erp-agent') -Arguments @('erp-token-agent.cjs')

# 本机剪贴板图片读取（3216）：UXP 面板拿不到系统剪贴板图片时由它代读
Start-Service-Node -Name 'clipboard-agent' -Port 3216 -WorkDir (Join-Path $Root 'clipboard-agent') -Arguments @('clipboard-agent.cjs')

# 共享盘更新（3217）：UXP 读不了 UNC 网络盘，由本机 node 扫描共享盘并带进度复制安装包
Start-Service-Node -Name 'share-update' -Port 3217 -WorkDir (Join-Path $Root 'share-update') -Arguments @('share-update.cjs')

# 织影桥（尺码表生成用的本机代理 3210）：config.json 缺了就用 example 生成，只绑 127.0.0.1
$BridgeDir = Join-Path $Root 'zhiying-bridge'
$BridgeConfig = Join-Path $BridgeDir 'config.json'
if ((Test-Path -LiteralPath (Join-Path $BridgeDir 'server.js')) -and -not (Test-Path -LiteralPath $BridgeConfig)) {
    Copy-Item -LiteralPath (Join-Path $BridgeDir 'config.example.json') -Destination $BridgeConfig -Force
    Write-Log '已生成 zhiying-bridge\config.json（默认上游 172.21.13.26）'
}
if (Test-Path -LiteralPath (Join-Path $BridgeDir 'server.js')) {
    Start-Service-Node -Name 'zhiying-bridge' -Port 3210 -WorkDir $BridgeDir -Arguments @('server.js')
}
