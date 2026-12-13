# Renders the "Free, no limits" images with headless Microsoft Edge:
#   store-free.html -> docs/screenshots/free.png (the store's fifth screenshot, 1280x800)
#   og-free.html    -> site/og.jpg (the website's share preview, 1200x630)
# Run from anywhere: pwsh docs/design/free-v1/render.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$here = $PSScriptRoot
$root = (Resolve-Path "$here/../../..").Path
$edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"
if (-not (Test-Path $edge)) { throw "Microsoft Edge not found at $edge" }
$tmp = Join-Path ([IO.Path]::GetTempPath()) "pc-free-render"
New-Item -ItemType Directory -Force $tmp | Out-Null

function Render-Page($page, $width, $height, $out, $format) {
  $raw = Join-Path $tmp "$([IO.Path]::GetFileNameWithoutExtension($page)).png"
  if (Test-Path $raw) { Remove-Item $raw }
  $url = ([Uri](Join-Path $here $page)).AbsoluteUri
  & $edge --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=1 `
    --user-data-dir="$tmp\profile" --virtual-time-budget=3000 `
    --window-size="$width,$height" --screenshot="$raw" $url 2>&1 | Out-Null
  if (-not (Test-Path $raw)) { throw "Edge did not render $page" }
  # Re-encode without transparency, at exactly the size asked for.
  $src = [Drawing.Image]::FromFile($raw)
  try {
    if ($src.Width -ne $width -or $src.Height -ne $height) { throw "$page rendered at $($src.Width)x$($src.Height), not ${width}x${height}" }
    $bmp = New-Object Drawing.Bitmap $width, $height, ([Drawing.Imaging.PixelFormat]::Format24bppRgb)
    $g = [Drawing.Graphics]::FromImage($bmp); $g.DrawImage($src, 0, 0, $width, $height); $g.Dispose()
    if ($format -eq 'jpg') {
      $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg'
      $params = New-Object Drawing.Imaging.EncoderParameters 1
      $params.Param[0] = New-Object Drawing.Imaging.EncoderParameter ([Drawing.Imaging.Encoder]::Quality), 90L
      $bmp.Save($out, $codec, $params)
    } else { $bmp.Save($out, [Drawing.Imaging.ImageFormat]::Png) }
    $bmp.Dispose()
  } finally { $src.Dispose() }
  Write-Output "Wrote $out"
}

Render-Page 'store-free.html' 1280 800 (Join-Path $root 'docs/screenshots/free.png') 'png'
Render-Page 'og-free.html' 1200 630 (Join-Path $root 'site/og.jpg') 'jpg'
