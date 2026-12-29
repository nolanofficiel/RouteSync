# Installe et configure le serveur de telemetrie TruckSim GPS a partir des fichiers
# fournis avec RouteSync (dossier tools\trucksim\server). Aucun telechargement.
# Lance en administrateur par l'application (bouton Installation automatique) ou
# par l'installateur Windows ; peut aussi etre execute a la main en administrateur :
#   powershell -ExecutionPolicy Bypass -File install-server.ps1
param(
  [string]$TargetDir = ''
)
$ErrorActionPreference = 'Stop'
if (-not $TargetDir) { $TargetDir = Join-Path $env:ProgramFiles 'TruckSim GPS Telemetry Server' }
$srcDir = Join-Path $PSScriptRoot 'server'
$exe    = Join-Path $TargetDir 'TruckSimGPS_Server.exe'

if (-not (Test-Path (Join-Path $srcDir 'TruckSimGPS_Server.exe'))) {
    throw "Fichiers du serveur de telemetrie introuvables dans $srcDir"
}

# 1) Copier le serveur fourni avec l'application (sans toucher aux journaux).
#    Le serveur est arrete juste avant chaque essai : le serveur compagnon peut le
#    relancer automatiquement, d'ou plusieurs tentatives si le fichier est verrouille.
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
$copied = $false
for ($attempt = 1; $attempt -le 6 -and -not $copied; $attempt++) {
    Get-Process TruckSimGPS_Server -ErrorAction SilentlyContinue | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 400
    try {
        foreach ($item in @('TruckSimGPS_Server.exe', 'TruckSimGPS_Server.exe.config', 'dependencies', 'TruckSimGPSPlugins')) {
            $src = Join-Path $srcDir $item
            if (Test-Path $src) { Copy-Item -Path $src -Destination $TargetDir -Recurse -Force -ErrorAction Stop }
        }
        $copied = $true
    } catch {
        Start-Sleep -Milliseconds 700
    }
}
if (-not $copied) { throw "Impossible de copier le serveur (fichier en cours d'utilisation) : $TargetDir" }
if (-not (Test-Path $exe)) { throw "Le serveur n'a pas ete installe : $exe" }
$logs = Join-Path $TargetDir 'logs'
if (-not (Test-Path $logs)) { New-Item -ItemType Directory -Force -Path $logs | Out-Null }

# 3) Demarrage automatique avec Windows (meme cle que l'installeur officiel).
Set-ItemProperty -Path 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' -Name 'TruckSimGPS' -Value ('"' + $exe + '" -minimized')

# 4) Reserve d'URL HTTP pour l'ecoute sur le reseau local (http://+:31377/).
# Le nom du groupe "Tout le monde" depend de la langue de Windows : on part du SID S-1-1-0.
$everyone = (New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')).Translate([System.Security.Principal.NTAccount]).Value
$acl = (netsh http show urlacl url=http://+:31377/ 2>$null | Out-String)
if ($acl -notmatch '31377') {
    netsh http add urlacl url=http://+:31377/ "user=$everyone" | Out-Null
}

# 5) Regles pare-feu (reseau local seulement).
netsh advfirewall firewall delete rule name="TRUCKSIM GPS TELEMETRY SERVER (PORT 31377)" >$null 2>&1
netsh advfirewall firewall add rule name="TRUCKSIM GPS TELEMETRY SERVER (PORT 31377)" dir=in action=allow protocol=TCP localport=31377 remoteip=localsubnet | Out-Null
netsh advfirewall firewall delete rule name="RouteSync COMPANION SERVER (PORT 2000)" >$null 2>&1
netsh advfirewall firewall add rule name="RouteSync COMPANION SERVER (PORT 2000)" dir=in action=allow protocol=TCP localport=2000 remoteip=any profile=any | Out-Null

# 6) Le serveur journalise dans son dossier d'installation : donner l'ecriture aux utilisateurs.
icacls $logs /grant "*S-1-5-32-545:(OI)(CI)M" /Q | Out-Null

# 7) Demarrer le serveur (reduit dans la barre systeme).
if (-not (Get-Process TruckSimGPS_Server -ErrorAction SilentlyContinue)) {
    Start-Process -FilePath $exe -ArgumentList '-minimized'
}
Write-Host "OK : serveur de telemetrie installe dans $TargetDir et demarre sur le port 31377."
