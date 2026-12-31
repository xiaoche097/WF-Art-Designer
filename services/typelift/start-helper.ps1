$tlhome = Join-Path $env:ProgramData 'WF美工助手\typelift'
$pythonw = Join-Path $tlhome 'python\pythonw.exe'
$bridge = Join-Path $PSScriptRoot 'bridge.py'
if (-not (Test-Path -LiteralPath $pythonw)) { exit 2 }
$env:WFA_TYPELIFT_HOME = $tlhome
# Start-Process 不与调用方共享控制台/管道句柄，助手才能脱离本窗口常驻
Start-Process -FilePath $pythonw -ArgumentList @('-B', $bridge) -WindowStyle Hidden | Out-Null
