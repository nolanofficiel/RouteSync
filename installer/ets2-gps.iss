; RouteSync - script d'installation Inno Setup (https://jrsoftware.org/)
; Compile par tools/build-release.ps1 :
;   ISCC.exe /DMyAppVersion=1.0.0 installer\ets2-gps.iss
; Produit dist\RouteSync-Setup-<version>.exe (installation par utilisateur, sans droits admin).
; Note : AppId, dossier d'installation et nom du fichier de demarrage automatique restent
; inchanges (identifiants internes) pour que les mises a jour des anciennes versions marchent.

#ifndef MyAppVersion
  #define MyAppVersion "0.0.0"
#endif
#define MyAppName "RouteSync"
#define MyAppPublisher "nolan"
#define MyAppURL "https://github.com/nolanofficiel/gps_eurotruck"
#define MyAppLauncher "RouteSync.exe"

[Setup]
AppId={{7C4E2B1A-5D3F-4F0E-9B6A-3E2D1C0B9A87}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppVerName={#MyAppName} v{#MyAppVersion}
AppPublisher={#MyAppPublisher}
AppPublisherURL={#MyAppURL}
AppSupportURL={#MyAppURL}
AppUpdatesURL={#MyAppURL}/releases
VersionInfoVersion={#MyAppVersion}.0
VersionInfoDescription={#MyAppName} - GPS compagnon pour Euro Truck Simulator 2
DefaultDirName={localappdata}\Programs\ETS2 GPS
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
OutputDir=..\dist
OutputBaseFilename=RouteSync-Setup-{#MyAppVersion}
Compression=lzma2/normal
SolidCompression=yes
WizardStyle=modern
CloseApplications=no
SetupLogging=yes
UninstallDisplayName={#MyAppName}

[Languages]
Name: "french"; MessagesFile: "compiler:Languages\French.isl"

[Tasks]
Name: "desktopicon"; Description: "Creer un raccourci sur le Bureau"; GroupDescription: "Raccourcis :"; Flags: checkedonce
Name: "telemetry"; Description: "Installer le serveur de telemetrie sur le PC (copie dans Program Files, demande l'accord administrateur)"; GroupDescription: "Composants (fichiers inclus dans l'installateur) :"; Flags: checkedonce
Name: "firewall"; Description: "Autoriser l'acces depuis le telephone (regle du Pare-feu Windows, demande l'accord administrateur)"; GroupDescription: "Composants (fichiers inclus dans l'installateur) :"; Flags: checkedonce
Name: "startafterinstall"; Description: "Demarrer RouteSync, installer le plugin dans le jeu et ouvrir l'application"; GroupDescription: "Fin de l'installation :"; Flags: checkedonce

[Files]
Source: "..\.cache\release\app\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "..\.cache\release\runtime\node.exe"; DestDir: "{app}\runtime"; Flags: ignoreversion
Source: "launch.vbs"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppLauncher}"; WorkingDir: "{app}"; Comment: "Lancer RouteSync (application : carte GPS, serveur, telemetrie)"
Name: "{group}\Desinstaller {#MyAppName}"; Filename: "{uninstallexe}"
Name: "{userdesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppLauncher}"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "powershell.exe"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File ""{app}\tools\restart-server.ps1"" -AppDir ""{app}"" -RunSetup -OpenApp"; Flags: runhidden waituntilterminated; Tasks: startafterinstall; StatusMsg: "Demarrage de RouteSync..."

[UninstallDelete]
Type: filesandordirs; Name: "{app}\.cache"

[Code]
// Avant toute suppression : arreter le serveur compagnon de ce dossier
// (sinon runtime\node.exe est verrouille et la desinstallation reste bloquee).
function InitializeUninstall(): Boolean;
var
  ResultCode: Integer;
begin
  Exec('powershell.exe',
    '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ExpandConstant('{app}\tools\stop-server.ps1') + '" -AppDir "' + ExpandConstant('{app}') + '"',
    '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Result := True;
end;

procedure CurStepChanged(CurStep: TSetupStep);
var
  ResultCode: Integer;
begin
  // Serveur de telemetrie : copie depuis les fichiers inclus dans l'installateur (aucun telechargement).
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('telemetry') then
    ShellExec('runas', ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe'),
      '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "' + ExpandConstant('{app}\tools\trucksim\install-server.ps1') + '"',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  if (CurStep = ssPostInstall) and WizardIsTaskSelected('firewall') then
  begin
    ShellExec('runas', ExpandConstant('{sys}\cmd.exe'),
      '/c netsh advfirewall firewall delete rule name="ETS2 GPS COMPANION SERVER (PORT 2000)" >nul 2>&1 & netsh advfirewall firewall add rule name="ETS2 GPS COMPANION SERVER (PORT 2000)" dir=in action=allow protocol=TCP localport=2000 remoteip=any profile=any >nul',
      '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;
