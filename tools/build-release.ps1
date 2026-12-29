param(
  [switch]$SkipInstaller
)
# RouteSync - construit les fichiers d'une version :
#   dist\routesync-app.zip (+ .sha256)  -> archive applicative telechargee par la mise a jour automatique (nom fixe obligatoire)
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
foreach ($item in @('server.js', 'roads.js', 'package.json', 'README.md', 'public', 'data', 'tools\update-apply.js', 'tools\restart-server.ps1', 'tools\stop-server.ps1', 'tools\install-ngrok.ps1', 'tools\trucksim\plugins', 'tools\telemetry-reader\RouteSyncTelemetry.exe', 'tools\telemetry-reader\Newtonsoft.Json.dll', 'tools\telemetry-reader\README.md', 'tools\telemetry-reader\LICENSE-GPL-3.0.txt')) {
  Copy-AppItem $item
}

# Application de bureau RouteSync.exe (WinForms + WebView2, compilee avec csc.exe).
# WebView2 (Microsoft.Web.WebView2.Core.dll, .WinForms.dll, WebView2Loader.dll) : telecharge une fois, mis en cache.
$wvDir = Join-Path $root '.cache\webview2\files'
$wvCore = Join-Path $wvDir 'Microsoft.Web.WebView2.Core.dll'
if (-not (Test-Path $wvCore)) {
  Write-Host 'Telechargement de WebView2 (Microsoft.Web.WebView2)...'
  $wvTmp = Join-Path $root '.cache\webview2\pkg'
  if (Test-Path $wvTmp) { Remove-Item $wvTmp -Recurse -Force }
  New-Item -ItemType Directory -Force -Path $wvTmp, $wvDir | Out-Null
  $wvIndex = Invoke-RestMethod -Uri 'https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/index.json' -TimeoutSec 30
  $wvVer = ($wvIndex.versions | Where-Object { $_ -notmatch '-' } | Select-Object -Last 1)
  $wvUrl = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$wvVer/microsoft.web.webview2.$wvVer.nupkg"
  $wvPkg = Join-Path $wvTmp 'pkg.zip'
  Invoke-WebRequest -Uri $wvUrl -OutFile $wvPkg -UseBasicParsing -TimeoutSec 300
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  $wvZip = [System.IO.Compression.ZipFile]::OpenRead($wvPkg)
  try {
    $wvFiles = @(@('lib/net462/Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.Core.dll'), @('lib/net462/Microsoft.Web.WebView2.WinForms.dll', 'Microsoft.Web.WebView2.WinForms.dll'), @('runtimes/win-x64/native/WebView2Loader.dll', 'WebView2Loader.dll'))
    foreach ($pair in $wvFiles) {
      $entry = $wvZip.GetEntry($pair[0])
      if (-not $entry) { throw "Fichier WebView2 introuvable dans le paquet : $($pair[0])" }
      $outPath = Join-Path $wvDir $pair[1]
      if (Test-Path $outPath) { Remove-Item $outPath -Force }
      [System.IO.Compression.ZipFileExtensions]::ExtractToFile($entry, $outPath, $true)
    }
  } finally { $wvZip.Dispose() }
  Write-Host "WebView2 $wvVer pret."
}
foreach ($dll in @('Microsoft.Web.WebView2.Core.dll', 'Microsoft.Web.WebView2.WinForms.dll', 'WebView2Loader.dll')) {
  Copy-Item (Join-Path $wvDir $dll) (Join-Path $appDir $dll) -Force
}
$iconIco = Join-Path $root 'desktop\app.ico'
if (-not (Test-Path $iconIco)) { & powershell.exe -NoProfile -ExecutionPolicy Bypass -File (Join-Path $root 'tools\make-app-icon.ps1') | Out-Host }
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
if (-not (Test-Path $csc)) { throw 'Compilateur csc.exe (.NET Framework 4.x) introuvable' }
$desktopExe = Join-Path $appDir 'RouteSync.exe'
$cscArgs = @(
  '/nologo', '/target:winexe', '/platform:x64', '/optimize+',
  ('/r:' + (Join-Path $appDir 'Microsoft.Web.WebView2.Core.dll')),
  ('/r:' + (Join-Path $appDir 'Microsoft.Web.WebView2.WinForms.dll')),
  ('/win32icon:' + $iconIco),
  ('/out:' + $desktopExe),
  (Join-Path $root 'desktop\RouteSync.cs')
)
& $csc @cscArgs | Out-Host
if ($LASTEXITCODE -ne 0 -or -not (Test-Path $desktopExe)) { throw "Echec de la compilation de l'application de bureau (code $LASTEXITCODE)" }
Write-Host ("Application de bureau : {0} ({1:N0} octets)" -f (Split-Path -Leaf $desktopExe), (Get-Item $desktopExe).Length)

# Archive ZIP de l'application (chemins avec « / », format standard).
Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = Join-Path $dist 'routesync-app.zip'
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
Set-Content -Path "$zip.sha256" -Value "$hash  routesync-app.zip" -Encoding ASCII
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
& $iscc "/DMyAppVersion=$ver" (Join-Path $root 'installer\routesync.iss') | Out-Host
if ($LASTEXITCODE -ne 0) { throw "Echec de la compilation Inno Setup (code $LASTEXITCODE)" }
$setup = Join-Path $dist "RouteSync-Setup-$ver.exe"
if (-not (Test-Path $setup)) { throw 'Installateur non trouve apres compilation' }
$setupInfo = Get-Item $setup
Write-Host ("Installateur : {0} ({1:N1} Mo)" -f $setupInfo.Name, ($setupInfo.Length / 1MB))
