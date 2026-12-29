# Installe et configure le serveur de telemetrie officiel TruckSim GPS (GPL-3.0).
# A executer en administrateur (une seule fois) : clic droit > Executer avec PowerShell,
# ou :  powershell -ExecutionPolicy Bypass -File install-server.ps1
$ErrorActionPreference = 'Stop'

$setupUrl = 'https://github.com/Jonesyj83/trucksim-gps-server/releases/download/v1.2.0/TruckSimGPS_Server_Setup_1.2.0.exe'
$setup  = Join-Path $PSScriptRoot 'TruckSimGPS_Server_Setup_1.2.0.exe'
$appDir = Join-Path $env:ProgramFiles 'TruckSim GPS Telemetry Server'
$exe    = Join-Path $appDir 'TruckSimGPS_Server.exe'

if (-not (Test-Path $exe)) {
    if (-not (Test-Path $setup)) {
        Write-Host "Telechargement de l'installeur officiel TruckSim GPS..."
        Invoke-WebRequest -Uri $setupUrl -OutFile $setup -UseBasicParsing
    }
    Write-Host "Installation silencieuse du serveur TruckSim GPS..."
    Start-Process -FilePath $setup -ArgumentList '/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/SP-' -Wait
}
if (-not (Test-Path $exe)) { throw "Le serveur n'a pas ete installe : $exe" }

# Reserve d'URL HTTP pour l'ecoute sur le reseau local (http://+:31377/).
# Le nom du groupe "Tout le monde" depend de la langue de Windows : on part du SID S-1-1-0.
$everyone = (New-Object System.Security.Principal.SecurityIdentifier('S-1-1-0')).Translate(
    [System.Security.Principal.NTAccount]).Value
$acl = (netsh http show urlacl url=http://+:31377/ 2>$null | Out-String)
if ($acl -notmatch '31377') {
    Write-Host "Ajout de la reserve d'URL (urlacl) pour le port 31377..."
    netsh http add urlacl url=http://+:31377/ "user=\$everyone" | Out-Null
}

# Regle pare-feu (deja posee par l'installeur, on la remet par securite).
netsh advfirewall firewall add rule name="TRUCKSIM GPS TELEMETRY SERVER (PORT 31377)" dir=in action=allow protocol=TCP localport=31377 remoteip=localsubnet | Out-Null

# Regle pare-feu du serveur compagnon (port 2000) : acces du telephone sur le reseau local.
netsh advfirewall firewall add rule name="ETS2 GPS COMPANION SERVER (PORT 2000)" dir=in action=allow protocol=TCP localport=2000 remoteip=localsubnet | Out-Null

# Le serveur journalise dans son dossier d'installation : donner l'ecriture aux utilisateurs.
$logs = Join-Path $appDir 'logs'
if (Test-Path $logs) { icacls $logs /grant "*S-1-5-32-545:(OI)(CI)M" /Q | Out-Null }

if (-not (Get-Process TruckSimGPS_Server -ErrorAction SilentlyContinue)) {
    Write-Host "Demarrage du serveur TruckSim GPS (reduit dans la barre systeme)..."
    Start-Process -FilePath $exe -ArgumentList '-minimized'
}
Write-Host "OK : serveur installe et demarre sur le port 31377."
