# Genere les icones PWA (public/icons/icon-192.png et icon-512.png) sans dependance externe.
Add-Type -AssemblyName System.Drawing

function New-Icon([int]$size, [string]$outFile) {
    $bmp = New-Object System.Drawing.Bitmap $size, $size
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
    $g.Clear([System.Drawing.Color]::FromArgb(11, 14, 17))

    # Cercle ambre
    $pad = [single]($size * 0.14)
    $d = [single]($size - 2 * $pad)
    $amber = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 177, 0))
    $g.FillEllipse($amber, [single]$pad, [single]$pad, $d, $d)

    # Fleche de navigation sombre (pointe en haut)
    $cx = [single]($size / 2)
    $top = [single]($size * 0.26)
    $bottom = [single]($size * 0.74)
    $halfW = [single]($size * 0.20)
    $notch = [single]($size * 0.63)
    $dark = New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(21, 16, 2))
    $pts = @(
        (New-Object System.Drawing.PointF $cx, $top),
        (New-Object System.Drawing.PointF ($cx + $halfW), $bottom),
        (New-Object System.Drawing.PointF $cx, $notch),
        (New-Object System.Drawing.PointF ($cx - $halfW), $bottom)
    )
    $g.FillPolygon($dark, $pts)

    $dir = Split-Path -Parent $outFile
    if (-not (Test-Path $dir)) { New-Item -ItemType Directory -Path $dir | Out-Null }
    $bmp.Save($outFile, [System.Drawing.Imaging.ImageFormat]::Png)
    $g.Dispose(); $bmp.Dispose(); $amber.Dispose(); $dark.Dispose()
    Write-Host "Icone creee : $outFile"
}

$root = Split-Path -Parent $PSScriptRoot
New-Icon 192 (Join-Path $root 'public\icons\icon-192.png')
New-Icon 512 (Join-Path $root 'public\icons\icon-512.png')
