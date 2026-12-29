param(
  [string]$AppDir = '',
  [switch]$OpenBrowser,
  [switch]$OpenApp,
  [switch]$RunSetup
)
# RouteSync - redemarre le serveur compagnon (utilise par l'installateur apres une installation ou une mise a jour).
$ErrorActionPreference = 'SilentlyContinue'
if (-not $AppDir) { $AppDir = Split-Path -Parent $PSScriptRoot }
$port = 2000

# 1) Arreter l'ancien serveur compagnon (processus node qui ecoute sur le port 2000).
$conns = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
foreach ($c in $conns) {
  $p = Get-CimInstance Win32_Process -Filter "ProcessId=$($c.OwningProcess)"
  if ($p -and $p.Name -eq 'node.exe') {
    Stop-Process -Id $c.OwningProcess -Force -ErrorAction SilentlyContinue
  }
}
Start-Sleep -Milliseconds 800

# 2) Demarrer le serveur depuis le dossier de l'application (Node inclus, sinon Node du systeme).
$node = Join-Path $AppDir 'runtime\node.exe'
if (-not (Test-Path $node)) { $node = 'node.exe' }
Start-Process -FilePath $node -ArgumentList 'server.js' -WorkingDirectory $AppDir -WindowStyle Hidden

# 3) Attendre que le serveur reponde (max 12 s).
$ok = $false
for ($i = 0; $i -lt 48; $i++) {
  Start-Sleep -Milliseconds 250
  try {
    $r = Invoke-WebRequest -Uri "http://127.0.0.1:$port/api/ping" -UseBasicParsing -TimeoutSec 2
    if ($r.StatusCode -eq 200) { $ok = $true; break }
  } catch { }
}

# 4) Installation automatique complete (jeu, plugin, serveur de telemetrie) si demande par l'installateur.
if ($ok -and $RunSetup) {
  try {
    Invoke-RestMethod -Method Post -Uri "http://127.0.0.1:$port/api/setup" -ContentType 'application/json' -Body '{}' -TimeoutSec 240 | Out-Null
  } catch { }
}

if ($OpenApp) {
  # Ouvre l'application de bureau (interface GPS integree + gestion serveur / telemetrie).
  $appExe = Join-Path $AppDir 'RouteSync.exe'
  if (Test-Path $appExe) { Start-Process -FilePath $appExe -WorkingDirectory $AppDir }
  else { Start-Process "http://localhost:$port" }
} elseif ($OpenBrowser) {
  Start-Process "http://localhost:$port"
}
if ($ok) { exit 0 } else { exit 1 }
