# Downloads the 3D furniture models into code/assets/models/.
# The models are not in git (*.glb and *.gltf are ignored), so a fresh clone needs this.
# Run from anywhere:  powershell -ExecutionPolicy Bypass -File scripts\get-3d-models.ps1

$ErrorActionPreference = 'Stop'
$url  = 'https://github.com/cepdnaclk/e21-3yp-Smart-Laser-Distance-Meter/releases/download/assets-3d-models-v1/3d-models.zip'
$dest = Join-Path $PSScriptRoot '..\code\assets\models'
$zip  = Join-Path $env:TEMP '3d-models.zip'

New-Item -ItemType Directory -Force $dest | Out-Null
Write-Host "Downloading 3D models (about 275 MB)..."
# curl.exe ships with Windows 10+ and handles large downloads better than Invoke-WebRequest
# On an unstable connection it keeps resuming from where it stopped.
for ($try = 1; $try -le 30; $try++) {
    curl.exe -L --fail --retry 5 --retry-all-errors --retry-delay 3 -C - -o $zip $url
    if ($LASTEXITCODE -eq 0) { break }
    Write-Host "Connection dropped, resuming (attempt $try of 30)..."
    Start-Sleep -Seconds 3
}
if ($LASTEXITCODE -ne 0) { throw "Download did not finish. Run the script again: it resumes where it stopped." }
Expand-Archive -Path $zip -DestinationPath $dest -Force
Remove-Item $zip
Write-Host "Done: $((Get-ChildItem $dest -File).Count) files in $((Resolve-Path $dest).Path)"
