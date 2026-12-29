param(
  [string]$AppDir = ''
)
# ETS2 GPS - appele par desinstallateur : arrete le serveur compagnon de ce dossier
# et retire le demarrage automatique Windows s'il pointe vers ce dossier.
$ErrorActionPreference = 'SilentlyContinue'
if (-not $AppDir) { $AppDir = Split-Path -Parent $PSScriptRoot }

Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
  $_.CommandLine -and $_.CommandLine.ToLower().Contains($AppDir.ToLower())
} | ForEach-Object {
  Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue
}

$startup = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup\ETS2-GPS-Server.vbs'
if (Test-Path $startup) {
  $content = Get-Content -Path $startup -Raw
  if ($content -and $content.ToLower().Contains($AppDir.ToLower())) {
    Remove-Item -Path $startup -Force -ErrorAction SilentlyContinue
  }
}
exit 0
