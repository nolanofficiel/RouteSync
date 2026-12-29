param(
  [switch]$SkipInstaller
)
# RouteSync - construit les fichiers d'une version :
#   dist\ets2-gps-app.zip (+ .sha256)  -> archive applicative telechargee par la mise a jour automatique (nom fixe obligatoire)
#   dist\RouteSync-Setup-<version>.exe -> installateur Windows (Inno Setup) avec Node.js inclus
# Usage : npm run build   (ou powershell -File tools\build-release.ps1)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$pkg = Get-Content (Join-Path $root 'package.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$ver = $pkg.version
if (-not $ver) { throw 'Version introuvable dans package.json' }
Write-Host "RouteSync - construction de la version $ver"

$dist = Join-Path $root 'dist'
$relDir = Join-Path $root '.cache\release'
$appDir = Join-Path $relDir 'app'
$runtimeDir = Join-Path $relDir 'runtime'
if (Test-Path $appDir) { Remove-Item $appDir -Recurse -Force }
New-Item -ItemType Directory -Force -Path $appDir, $runtimeDir, $dist | Out-Null

function Copy-AppItem([string]$relative) {
  $src = Join-Path $root $relative
  if (-not (Test-Path $src)) { throw "Fichier manquant : $relative" }
  $dst = Join-Path $appDir $relative
  $parent = Split-Path -Parent $dst
  if (-not (Test-Path $parent)) { New-Item -ItemType Directory -Force -Path $parent | Out-Null }
  Copy-Item $src $dst -Recurse -Force
}

# Fichiers de l'application (ce que la mise a jour automatique remplace).
foreach ($item in @('server.js', 'roads.js', 'package.json', 'README.md', 'public', 'data', 'tools\update-apply.js', 'tools\restart-server.ps1', 'tools\stop-server.ps1', 'tools\trucksim')) {
  Copy-AppItem $item
}

# Archive ZIP de l'application (chemins avec « / », format standard).
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $dist 'ets2-gps-app.zip'
if (Test-Path $zip) { Remove-Item $zip -Force }
$archive = [System.IO.Compression.ZipFile]::Open($zip, [System.IO.Compression.ZipArchiveMode]::Create)
try {
  $appFull = (Resolve-Path $appDir).Path.TrimEnd('\') + '\'
  Get-ChildItem -Path $appDir -Recurse -File | ForEach-Object {
    $rel = $_.FullName.Substring($appFull.Length).Replace('\', '/')
    [System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $_.FullName, $rel, [System.IO.Compression.CompressionLevel]::Optimal) | Out-Null
  }
} finally { $archive.Dispose() }
$hash = (Get-FileHash $zip -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -Path "$zip.sha256" -Value "$hash  ets2-gps-app.zip" -Encoding ASCII
$zipInfo = Get-Item $zip
Write-Host ("Archive application : {0} ({1:N0} octets, sha256 {2}...)" -f $zipInfo.Name, $zipInfo.Length, $hash.Substring(0, 12))

if ($SkipInstaller) { Write-Host 'Installateur ignore (-SkipInstaller)'; return }

# Node.js portable pour l'installateur : runtime\node.exe (telecharge une fois, mis en cache).
$nodeExe = Join-Path $runtimeDir 'node.exe'
if (-not (Test-Path $nodeExe)) {
  Write-Host 'Telechargement de Node.js LTS...'
  $index = Invoke-RestMethod -Uri 'https://nodejs.org/dist/index.json' -TimeoutSec 30
  $lts = $index | Where-Object { $_.lts } | Select-Object -First 1
  $nodeVer = $lts.version
  $nodeZipName = "node-$nodeVer-win-x64.zip"
  $cacheNode = Join-Path $root '.cache\node'
  New-Item -ItemType Directory -Force -Path $cacheNode | Out-Null
  $nodeZip = Join-Path $cacheNode $nodeZipName
  $nodeFolder = Join-Path $cacheNode "node-$nodeVer-win-x64"
  if (-not (Test-Path $nodeZip)) {
    Invoke-WebRequest -Uri "https://nodejs.org/dist/$nodeVer/$nodeZipName" -OutFile $nodeZip -UseBasicParsing -TimeoutSec 300
  }
  if (-not (Test-Path (Join-Path $nodeFolder 'node.exe'))) {
    if (Test-Path $nodeFolder) { Remove-Item $nodeFolder -Recurse -Force }
    Expand-Archive -Path $nodeZip -DestinationPath $cacheNode -Force
  }
  Copy-Item (Join-Path $nodeFolder 'node.exe') $nodeExe -Force
  Write-Host "Node.js $nodeVer pret (runtime\node.exe)"
}

# Installateur Inno Setup (ISCC.exe).
$isccCandidates = @(
  (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
  (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 7\ISCC.exe'),
  'C:\Program Files (x86)\Inno Setup 6\ISCC.exe',
  'C:\Program Files\Inno Setup 6\ISCC.exe',
  'C:\Program Files (x86)\Inno Setup 7\ISCC.exe',
  'C:\Program Files\Inno Setup 7\ISCC.exe'
)
$iscc = $isccCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $iscc) { throw 'Inno Setup introuvable (ISCC.exe). Installez-le depuis https://jrsoftware.org/isdl.php' }
& $iscc "/DMyAppVersion=$ver" (Join-Path $root 'installer\ets2-gps.iss') | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Echec de la compilation Inno Setup (code $LASTEXITCODE)" }
$setup = Join-Path $dist "RouteSync-Setup-$ver.exe"
if (-not (Test-Path $setup)) { throw 'Installateur non trouve apres compilation' }
$setupInfo = Get-Item $setup
Write-Host ("Installateur : {0} ({1:N1} Mo)" -f $setupInfo.Name, ($setupInfo.Length / 1MB))
