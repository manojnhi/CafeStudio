Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName)
b = d & "\scan_bridge.bat"
If Not fso.FileExists(b) Then b = d & "\scan_bridge.bat"
If Not fso.FileExists(b) Then
  MsgBox "scan_bridge.bat was not found in this folder: " & d, 48, "Scan Bridge"
Else
  sh.Run "cmd.exe /c """"" & b & """""", 0, False
End If
