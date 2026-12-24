# 织影桥 3210 守护脚本（本机自适应版）
# 作用：确认 3210 是否在监听，未监听则用本机 node 拉起 server.js；可重复执行。
# 只负责 3210（生成/线稿代理）。ERP 取码已内置到插件宿主，分类已内置分割模型，均不再需要 3211/3212/3213。
$ErrorActionPreference = 'Continue'
$Port = 3210
$LogDir = Join-Path $PSScriptRoot 'logs'

function Test-BridgePort {
    param([int]$PortNumber)
    try {
        $client = [System.Net.Sockets.TcpClient]::new()
        $client.Connect('127.0.0.1', $PortNumber)
        $client.Close()
        return $true
    } catch { return $false }
}

function Resolve-BridgeDir {
    $candidates = @(@(
        $env:ZHIYING_BRIDGE_DIR,
        'E:\织影LibTV-安装包\服务\ZhiYingBridge',
        'C:\全自动框架\蒙版PSD生成器-v3\ZhiYingBridge',
        (Join-Path $PSScriptRoot 'ZhiYingBridge')
    ) | Where-Object { $_ -and (Test-Path -LiteralPath (Join-Path $_ 'server.js') -PathType Leaf) })
    if ($candidates.Count -eq 0) { return $null }
    return $candidates[0]
}

function Resolve-Node {
    $candidates = @(@(
        $env:ZHIYING_NODE_EXE,
        'C:\Program Files\nodejs\node.exe',
        (Get-Command node.exe -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source)
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_ -PathType Leaf) })
    if ($candidates.Count -eq 0) { return $null }
    return $candidates[0]
}

New-Item -ItemType Directory -Force -Path $LogDir | Out-Null

# ERP 扫码登录态同步服务（3215）：插件里点「同步登录态」时由它读浏览器缓存并校验令牌
$AgentPort = 3215
$AgentScript = Join-Path $PSScriptRoot 'erp-token-agent.cjs'
if (-not (Test-BridgePort -PortNumber $AgentPort)) {
    $agentNode = Resolve-Node
    if ($agentNode -and (Test-Path -LiteralPath $AgentScript -PathType Leaf)) {
        $agentOut = Join-Path $LogDir 'erp-token-agent.out.log'
        $agentErr = Join-Path $LogDir 'erp-token-agent.err.log'
        Start-Process -FilePath $agentNode -ArgumentList ('"' + $AgentScript + '"') `
            -WindowStyle Hidden -RedirectStandardOutput $agentOut -RedirectStandardError $agentErr
        Start-Sleep -Seconds 1
        if (-not (Test-BridgePort -PortNumber $AgentPort)) {
            "[$(Get-Date -Format 's')] 3215 登录态同步服务未起来，详见 $agentErr" |
                Out-File -FilePath (Join-Path $LogDir 'zhiying-bridge.log') -Append -Encoding utf8
        }
    }
}

if (Test-BridgePort -PortNumber $Port) {
    Write-Output "3210 已在监听，无需拉起"
    exit 0
}

$bridgeDir = Resolve-BridgeDir
if (-not $bridgeDir) {
    "[$(Get-Date -Format 's')] 找不到 ZhiYingBridge 目录：请设置 ZHIYING_BRIDGE_DIR 环境变量或把桥放进 $PSScriptRoot\ZhiYingBridge" |
        Out-File -FilePath (Join-Path $LogDir 'zhiying-bridge.log') -Append -Encoding utf8
    exit 1
}

$node = Resolve-Node
if (-not $node) {
    "[$(Get-Date -Format 's')] 找不到 node.exe：请安装 Node.js 或设置 ZHIYING_NODE_EXE" |
        Out-File -FilePath (Join-Path $LogDir 'zhiying-bridge.log') -Append -Encoding utf8
    exit 1
}

$outLog = Join-Path $LogDir 'zhiying-bridge.out.log'
$errLog = Join-Path $LogDir 'zhiying-bridge.err.log'
Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $bridgeDir `
    -WindowStyle Hidden -RedirectStandardOutput $outLog -RedirectStandardError $errLog
Start-Sleep -Seconds 2

if (Test-BridgePort -PortNumber $Port) {
    "[$(Get-Date -Format 's')] 已拉起织影桥 3210（node: $node，目录: $bridgeDir）" |
        Out-File -FilePath (Join-Path $LogDir 'zhiying-bridge.log') -Append -Encoding utf8
    exit 0
}
"[$(Get-Date -Format 's')] 拉起失败，详见 $errLog" |
    Out-File -FilePath (Join-Path $LogDir 'zhiying-bridge.log') -Append -Encoding utf8
exit 1
