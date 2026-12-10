$ErrorActionPreference = 'Stop'
$port = 8765
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
# Find the Passport Photo Tool: exact name first, otherwise any "passport" .html in this folder (the Sender page is skipped)
$htmlPath = Join-Path $root 'passport-photo-tool.html'
if ($true) {   # always look for the newest file, so an updated tool is never ignored
  $found = Get-ChildItem -LiteralPath $root -Filter '*.html' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '(?i)passport' -and $_.Name -notmatch '(?i)sender' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($found) { $htmlPath = $found.FullName }
}
# Find WhatsApp Print: exact name first, otherwise any "whatsapp ... print" .html in this folder (the Sender page is skipped).
# Both tools are served from this same address (127.0.0.1) so they share ONE QR key.
$printPath = Join-Path $root 'whatsapp-print.html'
if ($true) {   # always look for the newest file
  $foundPrint = Get-ChildItem -LiteralPath $root -Filter '*.html' -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '(?i)whatsapp.*print' -and $_.Name -notmatch '(?i)sender' } | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if ($foundPrint) { $printPath = $foundPrint.FullName }
}
$qrKeysPath = Join-Path $root 'shop-qr-keys.json'   # shared QR key (both tools, file:// or bridge)
$naps2 = @(
  'C:\Program Files\NAPS2\NAPS2.Console.exe',
  'C:\Program Files (x86)\NAPS2\NAPS2.Console.exe',
  (Join-Path $env:LOCALAPPDATA 'Programs\NAPS2\NAPS2.Console.exe'),
  (Join-Path $root 'NAPS2\App\NAPS2.Console.exe'),
  (Join-Path $root 'NAPS2\NAPS2.Console.exe'),
  (Join-Path $root 'App\NAPS2.Console.exe')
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

$listener = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Loopback, $port)
try {
  $listener.Start()
} catch {
  Write-Host "Could not start the local scanner bridge on port $port. Close any other Passport Photo Tool window and retry." -ForegroundColor Red
  Read-Host 'Press Enter to close'
  exit 1
}

function Send-HttpResponse($stream, [int]$code, [string]$reason, [string]$contentType, [byte[]]$body) {
  $header = "HTTP/1.1 $code $reason`r`nContent-Type: $contentType`r`nContent-Length: $($body.Length)`r`nCache-Control: no-store`r`nAccess-Control-Allow-Origin: *`r`nConnection: close`r`n`r`n"
  $headerBytes = [System.Text.Encoding]::ASCII.GetBytes($header)
  $stream.Write($headerBytes, 0, $headerBytes.Length)
  if ($body.Length -gt 0) { $stream.Write($body, 0, $body.Length) }
  $stream.Flush()
}

function Send-Text($stream, [int]$code, [string]$reason, [string]$message) {
  $body = [System.Text.Encoding]::UTF8.GetBytes($message)
  Send-HttpResponse $stream $code $reason 'text/plain; charset=utf-8' $body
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

Write-Host "Passport Photo Tool is ready at http://127.0.0.1:$port/" -ForegroundColor Green
Write-Host "WhatsApp Print is ready at http://127.0.0.1:$port/print" -ForegroundColor Green
Write-Host 'Shared QR key file: shop-qr-keys.json (keep it private, never upload it).' -ForegroundColor Cyan
Write-Host 'Keep this window open while using Scan from printer. Close it to stop the local bridge.'
Start-Process "http://127.0.0.1:$port/"
if (Test-Path -LiteralPath $printPath) { Start-Process "http://127.0.0.1:$port/print" }

try {
  while ($listener.Server.IsBound) {
    $client = $listener.AcceptTcpClient()
    try {
      $stream = $client.GetStream()
      $reader = [System.IO.StreamReader]::new($stream, [System.Text.Encoding]::ASCII, $false, 1024, $true)
      $requestLine = $reader.ReadLine()
      $origin = $null
      while ($null -ne ($line = $reader.ReadLine()) -and $line -ne '') { if ($line -match '(?i)^origin:\s*(.*)$') { $origin = $Matches[1].Trim() } }
      $parts = $requestLine -split ' '
      $method = if ($parts.Length -gt 0) { $parts[0] } else { '' }
      $target = if ($parts.Length -gt 1) { $parts[1] } else { '' }
      $path = $target.Split('?')[0]
      $query = if ($target.Contains('?')) { $target.Substring($target.IndexOf('?') + 1) } else { '' }

      if ($method -ne 'GET') {
        Send-Text $stream 405 'Method Not Allowed' 'Only GET requests are supported.'
      } elseif ($path -ieq '/api/qrkeys' -or $path -ieq '/api/qrkeys/set') {
        # Shared QR key store: lets file:// pages and the bridge pages use the SAME QR. Only local pages may use it.
        $okOrigin = (-not $origin) -or ($origin -eq 'null') -or ($origin -match '^https?://(127\.0\.0\.1|localhost)(:\d+)?$')
        if (-not $okOrigin) {
          Send-Text $stream 403 'Forbidden' 'Not allowed.'
        } elseif ($path -ieq '/api/qrkeys') {
          if (Test-Path -LiteralPath $qrKeysPath) {
            Send-HttpResponse $stream 200 'OK' 'application/json; charset=utf-8' ([System.IO.File]::ReadAllBytes($qrKeysPath))
          } else {
            Send-HttpResponse $stream 204 'No Content' 'text/plain' ([byte[]]@())
          }
        } else {
          $d = ''
          foreach ($kv in ($query -split '&')) { if ($kv -like 'd=*') { $d = [System.Uri]::UnescapeDataString($kv.Substring(2)) } }
          try {
            $o = $d | ConvertFrom-Json
            if ($o.priv -and $o.pub -and $o.topic) {
              [System.IO.File]::WriteAllText($qrKeysPath, $d, (New-Object System.Text.UTF8Encoding($false)))
              Send-Text $stream 200 'OK' 'saved'
            } else { Send-Text $stream 400 'Bad Request' 'Invalid key data.' }
          } catch { Send-Text $stream 400 'Bad Request' 'Invalid key data.' }
        }
      } elseif ($path -eq '/api/scan') {
        $scanPath = Join-Path ([System.IO.Path]::GetTempPath()) ('passport-scan-' + [guid]::NewGuid().ToString('N') + '.png')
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
            # NAPS2 ne koi file nahi di (turant 'cancel' jaisa) -> seedha Windows WIA se scan karo
            if (-not ((Test-Path -LiteralPath $scanPath) -and (Get-Item -LiteralPath $scanPath).Length -gt 0)) {
              Write-Host 'NAPS2 ne scan nahi diya - ab seedha Windows WIA scanner se scan kar raha hu...' -ForegroundColor Yellow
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
            try { Limit-ScanTo4Cm $scanPath } catch { Write-Host ('Could not crop the scan to 4 x 4 cm: ' + $_.Exception.Message) -ForegroundColor Yellow }
            $bytes = [System.IO.File]::ReadAllBytes($scanPath)
            $mime = if ($bytes.Length -gt 3 -and $bytes[0] -eq 0x89 -and $bytes[1] -eq 0x50) { 'image/png' } else { 'image/jpeg' }
            Send-HttpResponse $stream 200 'OK' $mime $bytes
          } elseif ($null -ne $process -and $process.ExitCode -eq 0) {
            Send-HttpResponse $stream 204 'No Content' 'text/plain' ([byte[]]@())
          } else {
            Send-Text $stream 500 'Scanner Error' 'NAPS2 could not complete the scan. Check the scanner and try again.'
          }
        } catch {
          Send-Text $stream 500 'Scanner Error' ('Scanner failed: ' + $_.Exception.Message)
        } finally {
          if (Test-Path -LiteralPath $scanPath) { Remove-Item -LiteralPath $scanPath -Force }
          if ($wiaPath -and (Test-Path -LiteralPath $wiaPath)) { Remove-Item -LiteralPath $wiaPath -Force }
        }
      } elseif ($path -eq '/' -or $path -ieq '/passport-photo-tool.html') {
        if (-not (Test-Path -LiteralPath $htmlPath)) {
          Send-Text $stream 404 'Not Found' 'Passport Photo Maker file is missing beside the scanner bridge.'
        } else {
          $bytes = [System.IO.File]::ReadAllBytes($htmlPath)
          Send-HttpResponse $stream 200 'OK' 'text/html; charset=utf-8' $bytes
        }
      } elseif ($path -ieq '/print' -or $path -ieq '/whatsapp-print.html') {
        if (-not (Test-Path -LiteralPath $printPath)) {
          Send-Text $stream 404 'Not Found' 'WhatsApp Print file is missing beside the scanner bridge.'
        } else {
          $bytes = [System.IO.File]::ReadAllBytes($printPath)
          Send-HttpResponse $stream 200 'OK' 'text/html; charset=utf-8' $bytes
        }
      } elseif ($path -match '^/(home|photo-document-resize|pdf-image-editor|application-letter-generator|ai-class-teacher|index)(\.html)?$') {
        # Home page + the other tools (fixed list of names only, nothing else in the folder is served)
        $pageFile = Join-Path $root (($Matches[1]).ToLower() + '.html')
        if (-not (Test-Path -LiteralPath $pageFile)) {
          Send-Text $stream 404 'Not Found' (($Matches[1]).ToLower() + '.html is missing beside the scanner bridge.')
        } else {
          $bytes = [System.IO.File]::ReadAllBytes($pageFile)
          Send-HttpResponse $stream 200 'OK' 'text/html; charset=utf-8' $bytes
        }
      } else {
        Send-Text $stream 404 'Not Found' 'Not found.'
      }
    } catch {
      try { Send-Text $stream 500 'Server Error' $_.Exception.Message } catch { }
    } finally {
      if ($reader) { $reader.Dispose() }
      if ($stream) { $stream.Dispose() }
      $client.Close()
    }
  }
} finally {
  $listener.Stop()
}
