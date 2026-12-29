# Installe ngrok.exe dans tools\ngrok (telechargement officiel ngrok).
# Windows Defender bloque parfois ngrok comme faux positif : ajoute une exclusion
# (processus ngrok.exe + dossier tools\ngrok). A executer en administrateur
# (RouteSync le lance avec une demande d'autorisation Windows).
$ErrorActionPreference = 'Stop'
$dir = Join-Path $PSScriptRoot 'ngrok'
$exe = Join-Path $dir 'ngrok.exe'
if (Test-Path -LiteralPath $exe) { exit 0 }

try { Add-MpPreference -ExclusionProcess 'ngrok.exe' -ErrorAction SilentlyContinue } catch { }
try { Add-MpPreference -ExclusionPath $dir -ErrorAction SilentlyContinue } catch { }

if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Force -Path $dir | Out-Null }
$zip = Join-Path $dir 'ngrok.zip'
$tmp = Join-Path $dir '_extract'
try {
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  Invoke-WebRequest -Uri 'https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-windows-amd64.zip' -OutFile $zip -UseBasicParsing -TimeoutSec 240
  if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Recurse -Force }
  Expand-Archive -LiteralPath $zip -DestinationPath $tmp -Force
  $found = Get-ChildItem -LiteralPath $tmp -Recurse -Filter 'ngrok.exe' | Select-Object -First 1
  if (-not $found) { throw 'ngrok.exe absent de l archive' }
  Copy-Item -LiteralPath $found.FullName -Destination $exe -Force
} finally {
  Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $zip -Force -ErrorAction SilentlyContinue
}
if (-not (Test-Path -LiteralPath $exe)) { throw 'Installation de ngrok impossible' }
