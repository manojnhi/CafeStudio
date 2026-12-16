# scan-once.ps1 - used by the Shop PC desktop app (one scan per run).
# Same scanning logic as scan-bridge.ps1 (NAPS2 first, then Windows WIA), result = 4 x 4 cm PNG at $Out.
# Exit codes: 0 = scan saved, 3 = cancelled / nothing scanned, 1 = error (message on stderr)
param([Parameter(Mandatory=$true)][string]$Out, [string]$Root = $PSScriptRoot, [switch]$NoCrop)
$ErrorActionPreference = 'Stop'
$scanPath = $Out
$wiaPath = $Out + '.wia.png'
$naps2 = @(
  'C:\Program Files\NAPS2\NAPS2.Console.exe',
  'C:\Program Files (x86)\NAPS2\NAPS2.Console.exe',
  (Join-Path $env:LOCALAPPDATA 'Programs\NAPS2\NAPS2.Console.exe'),
  (Join-Path $Root 'NAPS2\App\NAPS2.Console.exe'),
  (Join-Path $Root 'NAPS2\NAPS2.Console.exe'),
  (Join-Path $Root 'App\NAPS2.Console.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1

# Name of the NAPS2 profile to scan with (the 4 x 4 cm profile). Leave empty to use
# the default profile of NAPS2.
$naps2Profile = ''

# If no profile name is set above, look through your NAPS2 profiles and use the one named like
# "4x4" / "4 x 4" / "4cm" (your 4 x 4 cm profile). Otherwise NAPS2's default profile is used,
# which may be a low-resolution one.
if (-not $naps2Profile) {
  try {
    $profilesFile = Join-Path $env:APPDATA 'NAPS2\profiles.xml'
    if (Test-Path -LiteralPath $profilesFile) {
      $names = [regex]::Matches([System.IO.File]::ReadAllText($profilesFile), '<DisplayName>(.*?)</DisplayName>') | ForEach-Object { [System.Net.WebUtility]::HtmlDecode($_.Groups[1].Value) }
      Write-Host ('NAPS2 profiles found: ' + ($names -join ' | ')) -ForegroundColor Cyan
      $match = $names | Where-Object { $_ -match '(?i)4\s*[x×]\s*4|4\s*cm' } | Select-Object -First 1
      if ($match) { $naps2Profile = $match; Write-Host ('Using NAPS2 profile: ' + $naps2Profile) -ForegroundColor Green }
    }
  } catch { }
}

# Every scan is 4 x 4 cm at 600 DPI (about 945 x 945 pixels), saved lossless (PNG).
$scanDpi = 600 
$scanCm = 4

function Set-WiaProperty($item, [int]$propertyId, [int]$value) {
  foreach ($property in $item.Properties) {
    if ($property.PropertyID -eq $propertyId) {
      try {
        $property.Value = $value
      } catch {
        Write-Host ('Could not set scanner property ' + $propertyId + ' to ' + $value + ': ' + $_.Exception.Message) -ForegroundColor Yellow
      }
      return
    }
  }
}

# Safety net: whatever the scanner or NAPS2 delivers (even a full A4 page), keep only the
# top-left 4 x 4 cm of the glass, so the result is always a 4 x 4 cm scan.
function Limit-ScanTo4Cm([string]$path) {
  Add-Type -AssemblyName System.Drawing
  $img = [System.Drawing.Image]::FromFile($path)
  $bmp = $null
  $tmp = $path + '.crop.png'
  try {
    $dpi = [double]$img.HorizontalResolution
    $ratio = $img.Width / $img.Height
    if ($ratio -gt 0.66 -and $ratio -lt 0.78) { $dpi = $img.Width / 8.27 }  # full A4 page
    if ($dpi -lt 50 -or $dpi -gt 1200) { $dpi = 600 }
    $side = [int][math]::Round($dpi * $scanCm / 2.54)
    if ($ratio -gt 0.9 -and $ratio -lt 1.1) { $side = [math]::Max($img.Width, $img.Height) }  # already a square (4 x 4 cm) scan: keep every pixel
    Write-Host ('Scan received: ' + $img.Width + ' x ' + $img.Height + ' px, about ' + [int]$dpi + ' DPI') -ForegroundColor Cyan
    $w = [math]::Min($side, $img.Width)
    $h = [math]::Min($side, $img.Height)
    $bmp = New-Object System.Drawing.Bitmap $w, $h
    $bmp.SetResolution([single]$dpi, [single]$dpi)
    $g = [System.Drawing.Graphics]::FromImage($bmp)
    $rect = New-Object System.Drawing.Rectangle 0, 0, $w, $h
    $g.DrawImage($img, $rect, $rect, [System.Drawing.GraphicsUnit]::Pixel)
    $g.Dispose()
    $bmp.Save($tmp, [System.Drawing.Imaging.ImageFormat]::Png)   # lossless, no JPEG quality loss
    Write-Host ('Final scan: ' + $w + ' x ' + $h + ' px (4 x 4 cm), saved as PNG') -ForegroundColor Green
  } finally {
    if ($bmp) { $bmp.Dispose() }
    $img.Dispose()
  }
  if (Test-Path -LiteralPath $tmp) { Move-Item -LiteralPath $tmp -Destination $path -Force }
}

# Shortest side (in pixels) of a scan file - used to notice a low-resolution scan.
function Get-ScanSide([string]$path) {
  Add-Type -AssemblyName System.Drawing
  $img = [System.Drawing.Image]::FromFile($path)
  try { return [math]::Min($img.Width, $img.Height) } finally { $img.Dispose() }
}

function Invoke-WiaScan([string]$outputPath) {
  $manager = $null
  $device = $null
  $image = $null
  $scanItem = $null
  try {
    # Rediscover the scanner for every scan so power cycles and changed device
    # IDs do not leave the bridge using an outdated profile.
    $manager = New-Object -ComObject WIA.DeviceManager
    $scannerInfo = $null
    for ($i = 1; $i -le $manager.DeviceInfos.Count; $i++) {
      $candidate = $manager.DeviceInfos.Item($i)
      if ($candidate.Type -eq 1) {
        $scannerInfo = $candidate
        break
      }
    }
    if (-not $scannerInfo) { throw 'Windows did not report an installed WIA scanner.' }
    $device = $scannerInfo.Connect()
    if ($device.Items.Count -lt 1) { throw 'The scanner did not provide a scan surface.' }
    $scanItem = $device.Items.Item(1)
    $scanPixels = [int][math]::Round($scanDpi * $scanCm / 2.54)
    Set-WiaProperty $scanItem 6146 1            # current intent = colour picture (set first, it can reset other values)
    Set-WiaProperty $scanItem 4103 3            # data type = colour
    Set-WiaProperty $scanItem 4104 24           # 24 bits per pixel
    Set-WiaProperty $scanItem 6154 0            # brightness: neutral
    Set-WiaProperty $scanItem 6155 0            # contrast: neutral
    Set-WiaProperty $scanItem 6147 $scanDpi     # horizontal resolution
    Set-WiaProperty $scanItem 6148 $scanDpi     # vertical resolution
    Set-WiaProperty $scanItem 6149 0            # horizontal start (left edge)
    Set-WiaProperty $scanItem 6150 0            # vertical start (top edge)
    Set-WiaProperty $scanItem 6151 $scanPixels  # horizontal extent = 4 cm
    Set-WiaProperty $scanItem 6152 $scanPixels  # vertical extent = 4 cm
    # Ask the scanner for a lossless PNG (falls back to BMP, also lossless) instead of JPEG.
    try { $image = $scanItem.Transfer('{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}') }
    catch { $image = $scanItem.Transfer('{B96B3CAB-0728-11D3-9D7B-0000F81EF32E}') }
    $wiaFile = [System.IO.Path]::ChangeExtension($outputPath, '.' + $image.FileExtension.TrimStart('.'))
    $image.SaveFile($wiaFile)
    if ($wiaFile -ne $outputPath) { Move-Item -LiteralPath $wiaFile -Destination $outputPath -Force }
  } finally {
    foreach ($comObject in @($image, $scanItem, $device, $manager)) {
      if ($null -ne $comObject -and [Runtime.InteropServices.Marshal]::IsComObject($comObject)) {
        [void][Runtime.InteropServices.Marshal]::FinalReleaseComObject($comObject)
      }
    }
  }
}

try {
$process = $null
  $wiaPath = Join-Path ([System.IO.Path]::GetTempPath()) ('passport-scan-' + [guid]::NewGuid().ToString('N') + '-wia.png')
  $needSide = [int][math]::Round($scanDpi * $scanCm / 2.54 * 0.85)   # smallest acceptable scan (about 800 px)
  if ($naps2) {
    # NAPS2 is used first so your NAPS2 profile (4 x 4 cm) decides the scan size.
    # First try with full colour + the DPI forced; if this NAPS2 version rejects an option, retry with fewer options.
    $naps2ArgSets = @(
      ('-o "' + $scanPath + '" --dpi ' + $scanDpi + ' --bitdepth color --progress --force'),
      ('-o "' + $scanPath + '" --dpi ' + $scanDpi + ' --progress --force')
    )
    foreach ($naps2Base in $naps2ArgSets) {
      $naps2Args = $naps2Base
      if ($naps2Profile) { $naps2Args += ' --profile "' + $naps2Profile + '"' }
      $process = Start-Process -FilePath $naps2 -ArgumentList $naps2Args -Wait -PassThru
      Write-Host ('NAPS2 exit code: ' + $process.ExitCode + ' | arguments: ' + $naps2Args) -ForegroundColor DarkGray
      if ((Test-Path -LiteralPath $scanPath) -and (Get-Item -LiteralPath $scanPath).Length -gt 0) { break }
      if ($process.ExitCode -eq 0) { break }   # cancelled / nothing scanned: never scan twice
    }
    # NAPS2 returned no file (like an instant cancel) -> scan directly with Windows WIA
    if (-not ((Test-Path -LiteralPath $scanPath) -and (Get-Item -LiteralPath $scanPath).Length -gt 0)) {
      Write-Host 'NAPS2 returned no scan - scanning directly with the Windows WIA scanner...' -ForegroundColor Yellow
      Invoke-WiaScan $scanPath
    }
    # Safety net: if NAPS2 still delivered a low-resolution picture, scan again directly from the scanner (WIA) at full DPI and keep the sharper one.
    if ((Test-Path -LiteralPath $scanPath) -and (Get-Item -LiteralPath $scanPath).Length -gt 0) {
      try {
        $gotSide = Get-ScanSide $scanPath
        if ($gotSide -lt $needSide) {
          Write-Host ('NAPS2 scan is only ' + $gotSide + ' px wide - scanning again directly at ' + $scanDpi + ' DPI for a sharper picture...') -ForegroundColor Yellow
          Invoke-WiaScan $wiaPath
          if ((Test-Path -LiteralPath $wiaPath) -and ((Get-ScanSide $wiaPath) -gt $gotSide)) { Move-Item -LiteralPath $wiaPath -Destination $scanPath -Force }
        }
      } catch { Write-Host ('Direct high-resolution rescan skipped: ' + $_.Exception.Message) -ForegroundColor Yellow }
    }
  } else {
    Invoke-WiaScan $scanPath
  }
  if ((Test-Path -LiteralPath $scanPath) -and (Get-Item -LiteralPath $scanPath).Length -gt 0) {
    if (-not $NoCrop) { try { Limit-ScanTo4Cm $scanPath } catch { Write-Host ('Could not crop the scan to 4 x 4 cm: ' + $_.Exception.Message) } }
    exit 0
  }
  if ($null -ne $process -and $process.ExitCode -eq 0) { exit 3 }
  [Console]::Error.WriteLine('NAPS2 could not complete the scan. Check the scanner and try again.')
  exit 1
} catch {
  [Console]::Error.WriteLine('Scanner failed: ' + $_.Exception.Message)
  exit 1
} finally {
  if ($wiaPath -and (Test-Path -LiteralPath $wiaPath)) { Remove-Item -LiteralPath $wiaPath -Force -ErrorAction SilentlyContinue }
}
