# Genere l'icone de l'application Windows (desktop/app.ico) a partir de public/icons/icon-512.png.
# Format ICO avec images PNG (16, 24, 32, 48, 64, 128, 256 px).
Add-Type -AssemblyName System.Drawing
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'public\icons\icon-512.png'
$out = Join-Path $root 'desktop\app.ico'
if (-not (Test-Path $src)) { throw "Image source introuvable : $src" }

$sizes = @(16, 24, 32, 48, 64, 128, 256)
$frames = New-Object System.Collections.ArrayList
$source = [System.Drawing.Image]::FromFile($src)
try {
  foreach ($s in $sizes) {
    $bmp = New-Object System.Drawing.Bitmap $s, $s
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g.DrawImage($source, 0, 0, $s, $s)
    $g.Dispose()
    $ms = New-Object System.IO.MemoryStream
    $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
    $bmp.Dispose()
    [void]$frames.Add(@{ Size = $s; Data = $ms.ToArray() })
    $ms.Dispose()
  }
} finally { $source.Dispose() }

$dir = Split-Path -Parent $out
if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
$fs = [System.IO.File]::Create($out)
$bw = New-Object System.IO.BinaryWriter $fs
try {
  $bw.Write([UInt16]0)            # reserved
  $bw.Write([UInt16]1)            # type : icone
  $bw.Write([UInt16]$frames.Count)
  $offset = 6 + 16 * $frames.Count
  foreach ($f in $frames) {
    $b = [byte]($f.Size % 256)    # 256 -> 0
    $bw.Write($b)                 # largeur
    $bw.Write($b)                 # hauteur
    $bw.Write([byte]0)            # couleurs palette
    $bw.Write([byte]0)            # reserve
    $bw.Write([UInt16]1)          # plans
    $bw.Write([UInt16]32)         # bits par pixel
    $bw.Write([UInt32]$f.Data.Length)
    $bw.Write([UInt32]$offset)
    $offset += $f.Data.Length
  }
  foreach ($f in $frames) { $bw.Write([byte[]]$f.Data) }
} finally { $bw.Dispose(); $fs.Dispose() }
Write-Host "Icone application creee : $out ($((Get-Item $out).Length) octets)"
