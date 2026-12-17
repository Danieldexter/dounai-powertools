' Doubao Powertools launcher: 启动悬浮面板；若面板已在后台常驻，则通知它重新显示（不再弹浏览器看板）
Option Explicit
Dim fso, sh, dir, pyw, pidFile, shouldStart, pidStr, pf
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
dir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = dir

pyw = sh.ExpandEnvironmentStrings("%LOCALAPPDATA%") & "\Programs\Python\Python312\pythonw.exe"
If Not fso.FileExists(pyw) Then pyw = "pythonw.exe"

' --- 1) 检查常驻面板是否仍在运行 ---
shouldStart = True
pidFile = dir & "\panel.pid"
If fso.FileExists(pidFile) Then
  On Error Resume Next
  Set pf = fso.OpenTextFile(pidFile, 1)
  pidStr = Trim(pf.ReadAll)
  pf.Close
  If Len(pidStr) > 0 And IsNumeric(pidStr) Then
    Dim wmi, procs
    Set wmi = GetObject("winmgmts:\\.\root\cimv2")
    Set procs = wmi.ExecQuery("SELECT ProcessId FROM Win32_Process WHERE ProcessId=" & CStr(CLng(pidStr)))
    If procs.Count > 0 Then shouldStart = False
  End If
  On Error GoTo 0
End If

If shouldStart Then
  ' 进程不在（首次启动 / 托盘里已退出）：启动新的面板实例
  sh.Run """" & pyw & """ """ & dir & "\panel.py""", 0, False
Else
  ' 进程仍在后台：写唤起标记，面板轮询到后显示并展开信息面板
  On Error Resume Next
  Dim f
  Set f = fso.CreateTextFile(dir & "\panel_show.flag", True)
  f.Write "show"
  f.Close
  On Error GoTo 0
End If