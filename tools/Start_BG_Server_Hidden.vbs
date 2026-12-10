' Starts the BG server (and the offline-mode server inside it) hidden, from the folder THIS file is in.
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName)
b = d & "\Start_BG_Server.bat"
If fso.FileExists(b) Then
  sh.CurrentDirectory = d
  sh.Run """" & b & """", 0, False
End If
