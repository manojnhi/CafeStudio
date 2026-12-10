Write-Host '=== Scanner check ===' -ForegroundColor Cyan
Write-Host ''
Write-Host '1) Bridge (port 8765) chal raha hai?' -ForegroundColor Cyan
$c = Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue
if ($c) { Write-Host '   HAAN - bridge chal raha hai' -ForegroundColor Green } else { Write-Host '   NAHI - pehle start_scan_bridge.vbs chalayein' -ForegroundColor Yellow }

Write-Host ''
Write-Host '2) NAPS2 install hai?' -ForegroundColor Cyan
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$n = @('C:\Program Files\NAPS2\NAPS2.Console.exe','C:\Program Files (x86)\NAPS2\NAPS2.Console.exe',(Join-Path $env:LOCALAPPDATA 'Programs\NAPS2\NAPS2.Console.exe'),(Join-Path $root 'NAPS2\App\NAPS2.Console.exe'),(Join-Path $root 'NAPS2\NAPS2.Console.exe'),(Join-Path $root 'App\NAPS2.Console.exe')) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if ($n) { Write-Host ('   HAAN: ' + $n) -ForegroundColor Green } else { Write-Host '   NAHI mila (theek hai, tab Windows WIA se scan hoga)' -ForegroundColor Yellow }

Write-Host ''
Write-Host '3) Windows ko kaun si scanner/WIA devices dikh rahi hain?' -ForegroundColor Cyan
try {
  $m = New-Object -ComObject WIA.DeviceManager
  $count = $m.DeviceInfos.Count
  if ($count -eq 0) { Write-Host '   Koi WIA device nahi mila.' -ForegroundColor Red }
  for ($i = 1; $i -le $count; $i++) {
    $d = $m.DeviceInfos.Item($i)
    $name = ''
    foreach ($p in $d.Properties) { if ($p.Name -eq 'Name') { $name = $p.Value } }
    $kind = if ($d.Type -eq 1) { 'SCANNER' } else { 'type ' + $d.Type + ' (scanner nahi)' }
    Write-Host ('   ' + $i + ') ' + $name + '  ->  ' + $kind)
  }
} catch { Write-Host ('   WIA error: ' + $_.Exception.Message) -ForegroundColor Red }

Write-Host ''
Write-Host '4) Test scan (4x4 cm) - Desktop par test-scan.png banega' -ForegroundColor Cyan
Write-Host '   Scanner glass par photo rakhein. Scan chalu ho raha hai, 30 second tak ruken...'
try {
  $m = New-Object -ComObject WIA.DeviceManager
  $info = $null
  for ($i = 1; $i -le $m.DeviceInfos.Count; $i++) { if ($m.DeviceInfos.Item($i).Type -eq 1) { $info = $m.DeviceInfos.Item($i); break } }
  if (-not $info) { throw 'Windows ko koi WIA scanner nahi dikha. Scanner driver / Epson Scan / NAPS2 se scanner add karna padega.' }
  $dev = $info.Connect()
  $item = $dev.Items.Item(1)
  $img = $item.Transfer('{B96B3CAF-0728-11D3-9D7B-0000F81EF32E}')
  $out = Join-Path ([Environment]::GetFolderPath('Desktop')) 'test-scan.png'
  if (Test-Path $out) { Remove-Item $out -Force }
  $img.SaveFile($out)
  Write-Host ('   SCAN THEEK HUA: ' + $out) -ForegroundColor Green
} catch { Write-Host ('   SCAN FAIL: ' + $_.Exception.Message) -ForegroundColor Red }

Write-Host ''
Write-Host 'Is poori window ka screenshot Claude ko bhej dein.' -ForegroundColor Cyan
