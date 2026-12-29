' RouteSync — demarre le serveur compagnon sans fenetre (double-clic).
' Equivalent de "npm start" / "node server.js" dans le dossier du projet.
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
projectDir = fso.GetParentFolderName(fso.GetParentFolderName(WScript.ScriptFullName))
sh.CurrentDirectory = projectDir
sh.Run "node server.js", 0, False
