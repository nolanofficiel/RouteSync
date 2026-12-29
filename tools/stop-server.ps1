param(
  [string]$AppDir = ''
)
# RouteSync - appele par desinstallateur : arrete l'application de bureau et le serveur
# compagnon de ce dossier, et retire le demarrage automatique Windows s'il pointe vers ce dossier.
$ErrorActionPreference = 'SilentlyContinue'
if (-not $AppDir) { $AppDir = Split-Path -Parent $PSScriptRoot }

# Application de bureau (interface GPS) : fermer avant de desinstaller (RouteSync.exe verrouille).
Get-CimInstance Win32_Process -Filter "Name='RouteSync.exe'" | Where-Object {
  $_.ExecutablePath -and $_.ExecutablePath.ToLower().StartsWith($AppDir.ToLower())
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -and $_.CommandLine.ToLower().Contains($AppDir.ToLower())
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\RouteSync-Server.vbs'
if (Test-Path $startup) {
  $content = Get-Content -Path $startup -Raw
  if ($content -and $content.ToLower().Contains($AppDir.ToLower())) {
    Remove-Item -Path $startup -Force -ErrorAction SilentlyContinue
  }
}
$rsStartup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\RouteSync.lnk'
if (Test-Path $rsStartup) {
  try {
    $target = (New-Object -ComObject WScript.Shell).CreateShortcut($rsStartup).TargetPath
    if ($target -and $target.ToLower().StartsWith($AppDir.ToLower())) {
      Remove-Item -Path $rsStartup -Force -ErrorAction SilentlyContinue
    }
  } catch { }
}
exit 0
