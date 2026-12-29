' RouteSync - lance l'application de bureau (interface GPS + serveur + telemetrie).
' Si l'application de bureau est absente : lance le serveur puis ouvre l'interface dans le navigateur.
' Raccourci « RouteSync » (compatible avec les anciens raccourcis).
Option Explicit
Dim fso, sh, appDir, nodeExe, running, http, port, appExe
Set fso = CreateObject("Scripting.FileSystemObject")
Set sh = CreateObject("WScript.Shell")
appDir = fso.GetParentFolderName(WScript.ScriptFullName)
sh.CurrentDirectory = appDir
port = 2000

appExe = appDir & "\RouteSync.exe"
If fso.FileExists(appExe) Then
  sh.Run """" & appExe & """", 1, False
  WScript.Quit 0
End If

nodeExe = appDir & "\runtime\node.exe"
If Not fso.FileExists(nodeExe) Then nodeExe = "node.exe"

' Le serveur repond deja ? (200 = OK, 401 = jeton demande : dans les deux cas il tourne)
running = False
On Error Resume Next
Set http = CreateObject("MSXML2.XMLHTTP")
http.Open "GET", "http://127.0.0.1:" & port & "/api/ping", False
http.Send
If Err.Number = 0 And http.Status > 0 Then running = True
On Error GoTo 0

If Not running Then
  sh.Run """" & nodeExe & """ server.js", 0, False
  WScript.Sleep 1500
End If

sh.Run "http://localhost:" & port, 1, False
