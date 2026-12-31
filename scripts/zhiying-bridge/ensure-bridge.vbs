' Silent wrapper for the ZhiYing bridge watchdog.
' Why: Task Scheduler launching powershell.exe directly gets hijacked by the
' default terminal (Windows Terminal), which flashes a visible window every run.
' Launching it from wscript with window style 0 keeps the console hidden.
' Registered task action: wscript.exe //B "<this file>"
Dim fso, sh, dir, ps1, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = dir & "\ensure-bridge.ps1"
If Not fso.FileExists(ps1) Then WScript.Quit 2
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """"
sh.Run cmd, 0, False
