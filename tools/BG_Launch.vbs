' Starts Start_BG_Server.bat minimized (used by the bgserver:// link in the tool)
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
d = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = d
sh.Run """" & d & "\Start_BG_Server.bat""", 7, False
