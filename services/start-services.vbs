' Hidden launcher for WF local services (relay 8791 + ERP agent 3215).
' wscript //B keeps the console invisible when started from Startup or the plugin.
Dim fso, sh, dir, ps1, cmd
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = dir & "\start-services.ps1"
If Not fso.FileExists(ps1) Then WScript.Quit 2
cmd = "powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File """ & ps1 & """"
sh.Run cmd, 0, False
