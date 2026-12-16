Write-Host '=== Scanner check ===' -ForegroundColor Cyan
Write-Host ''
Write-Host '1) Is the tools server (port 8765) running?' -ForegroundColor Cyan
$c = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($c) { Write-Host '   YES - it is running' -ForegroundColor Green } else { Write-Host '   NO - start Cafe Studio first' -ForegroundColor Yellow }

Write-Host ''
Write-Host '2) Is NAPS2 installed?' -ForegroundColor Cyan
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$n = @('C:\Program Files\NAPS2\NAPS2.Console.exe','C:\Program Files (x86)\NAPS2\NAPS2.Console.exe',(Join-Path $env:LOCALAPPDATA 'Programs\NAPS2\NAPS2.Console.exe'),(Join-Path $root 'NAPS2\App\NAPS2.Console.exe'),(Join-Path $root 'NAPS2\NAPS2.Console.exe'),(Join-Path $root 'App\NAPS2.Console.exe')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($n) { Write-Host ('   YES: ' + $n) -ForegroundColor Green } else { Write-Host '   NOT found (that is fine, Windows WIA will be used for scanning)' -ForegroundColor Yellow }

Write-Host ''
Write-Host '3) Which scanner/WIA devices can Windows see?' -ForegroundColor Cyan
try {
  $m = New-Object -ComObject WIA.DeviceManager
  $count = $m.DeviceInfos.Count
  if ($count -eq 0) { Write-Host '   No WIA device found.' -ForegroundColor Red }
  for ($i = 1; $i -le $count; $i++) {
    $d = $m.DeviceInfos.Item($i)
    $name = ''
    foreach ($p in $d.Properties) { if ($p.Name -eq 'Name') { $name = $p.Value } }
    $kind = if ($d.Type -eq 1) { 'SCANNER' } else { 'type ' + $d.Type + ' (not a scanner)' }
    Write-Host ('   ' + $i + ') ' + $name + '  ->  ' + $kind)
  }
} catch { Write-Host ('   WIA error: ' + $_.Exception.Message) -ForegroundColor Red }

Write-Host ''
Write-Host '4) Test scan (4x4 cm) - test-scan.png will be saved on the Desktop' -ForegroundColor Cyan
Write-Host '   Place a photo on the scanner glass. Scanning now, please wait up to 30 seconds...'
try {
  $m = New-Object -ComObject WIA.DeviceManager
  $info = $null
  for ($i = 1; $i -le $m.DeviceInfos.Count; $i++) { if ($m.DeviceInfos.Item($i).Type -eq 1) { $info = $m.DeviceInfos.Item($i); break } }
  if (-not $info) { throw 'Windows cannot see any WIA scanner. Add the scanner with its driver / Epson Scan / NAPS2.' }
  $dev = $info.Connect()
  $item = $dev.Items.Item(1)
  $img = $item.Transfer('{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}')
  $out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'test-scan.png'
  if (Test-Path $out) { Remove-Item $out -Force }
  $img.SaveFile($out)
  Write-Host ('   SCAN OK: ' + $out) -ForegroundColor Green
} catch { Write-Host ('   SCAN FAIL: ' + $_.Exception.Message) -ForegroundColor Red }

Write-Host ''
Write-Host 'Send a screenshot of this whole window if you need help.' -ForegroundColor Cyan
