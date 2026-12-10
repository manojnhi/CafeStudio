# Downloads the helper libraries ONCE (internet needed) into the "vendor" folder next to this file.
# After that PDF files, HEIC photos, OCR, QR detection and encrypted offline transfer work with NO internet.
$ErrorActionPreference = 'Continue'
try { [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12 } catch {}
$dir = Join-Path $PSScriptRoot 'vendor'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $dir 'tessdata') | Out-Null
$files = @(
  @('pdf.min.js',        'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js'),
  @('pdf.worker.min.js', 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'),
  @('jsQR.js',           'https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js'),
  @('heic2any.min.js',   'https://cdn.jsdelivr.net/npm/heic2any@0.0.4/dist/heic2any.min.js'),
  @('nacl-fast.min.js',  'https://cdn.jsdelivr.net/npm/tweetnacl@1.0.3/nacl-fast.min.js', '3ec535c004aeeb225785d8e93fb33bf99f52e399bd7dfc01969b5629baea5131'),
  @('TWEETNACL-LICENSE.txt','https://cdn.jsdelivr.net/npm/tweetnacl@1.0.3/LICENSE'),
  @('tesseract.min.js','https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js'),
  @('worker.min.js','https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/worker.min.js'),
  @('tesseract-core.wasm.js','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core.wasm.js'),
  @('tesseract-core.wasm','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core.wasm'),
  @('tesseract-core-simd.wasm.js','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd.wasm.js'),
  @('tesseract-core-simd.wasm','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd.wasm'),
  @('tesseract-core-lstm.wasm.js','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-lstm.wasm.js'),
  @('tesseract-core-lstm.wasm','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-lstm.wasm'),
  @('tesseract-core-simd-lstm.wasm.js','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm.js'),
  @('tesseract-core-simd-lstm.wasm','https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1/tesseract-core-simd-lstm.wasm'),
  @('tessdata\eng.traineddata.gz','https://tessdata.projectnaptha.com/4.0.0_fast/eng.traineddata.gz'),
  @('TESSERACT-APACHE-LICENSE.txt','https://www.apache.org/licenses/LICENSE-2.0.txt')
)
$bad = 0
foreach ($f in $files) {
  $out = Join-Path $dir $f[0]
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $out) | Out-Null
  Write-Host ("Downloading " + $f[0] + " ...") -NoNewline
  try {
    Invoke-WebRequest -Uri $f[1] -OutFile $out -UseBasicParsing -TimeoutSec 120
    if ((Get-Item $out).Length -lt 5000 -and $f[0] -notin @('TWEETNACL-LICENSE.txt')) { throw 'file too small' }
    if ($f.Count -ge 3) { $actual=(Get-FileHash -LiteralPath $out -Algorithm SHA256).Hash.ToLowerInvariant(); if ($actual -ne $f[2]) { throw 'SHA256 mismatch' } }
    Write-Host ' OK' -ForegroundColor Green
  } catch {
    Write-Host ' FAILED' -ForegroundColor Red
    Remove-Item -LiteralPath $out -ErrorAction SilentlyContinue
    $bad++
  }
}
Write-Host ''
if ($bad -eq 0) { Write-Host 'All done. Restart Scan Bridge once. PDF / HEIC / offline OCR / QR / encrypted phone transfer now work without internet.' -ForegroundColor Green }
else { Write-Host ($bad.ToString() + ' file(s) failed. Check the internet connection and run this file again.') -ForegroundColor Yellow }
