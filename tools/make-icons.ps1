# Genere les icones PWA (public/icons/icon-192.png et icon-512.png) a partir du logo
# public/icons/logo.png (logo officiel RouteSync). Sans dependance externe.
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'

function New-Icon([int]$size, [string]$srcFile, [string]$outFile) {
    $source = [System.Drawing.Image]::FromFile($srcFile)
    try {
        $bmp = New-Object System.Drawing.Bitmap $size, $size
        $g = [System.Drawing.Graphics]::FromImage($bmp)
        $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
        $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
        $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
        $g.Clear([System.Drawing.Color]::Transparent)
        $g.DrawImage($source, 0, 0, $size, $size)
        $g.Dispose()
        $dir = Split-Path -Parent $outFile
        if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
        $bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
        $bmp.Dispose()
    } finally { $source.Dispose() }
    Write-Host "Icone creee : $outFile"
}

$root = Split-Path -Parent $PSScriptRoot
$logo = Join-Path $root 'public\icons\logo.png'
if (-not (Test-Path $logo)) { throw "Logo introuvable : $logo" }
New-Icon 192 $logo (Join-Path $root 'public\icons\icon-192.png')
New-Icon 512 $logo (Join-Path $root 'public\icons\icon-512.png')
