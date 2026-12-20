param(
    [switch]$PackageOnly
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$RootDir = Split-Path -Parent $PSScriptRoot
Set-Location $RootDir

if (-not $PackageOnly) {
    $DefaultKeyPath = Join-Path $env:USERPROFILE ".tauri\twikhub.key"
    if (-not $env:TAURI_SIGNING_PRIVATE_KEY -and (Test-Path $DefaultKeyPath)) {
        $env:TAURI_SIGNING_PRIVATE_KEY = Get-Content $DefaultKeyPath -Raw
    }
    Write-Host "Compilando TwikHub (frontend + Rust + instaladores MSI/NSIS)..." -ForegroundColor Cyan
    npm run tauri build
    if ($LASTEXITCODE -ne 0) {
        throw "Error en 'npm run tauri build' (codigo $LASTEXITCODE)."
    }
}

$Pkg = Get-Content (Join-Path $RootDir "package.json") -Raw | ConvertFrom-Json
$Version = $Pkg.version

$TargetRelease = Join-Path $RootDir "src-tauri\target\release"
$ExePath = Join-Path $TargetRelease "twikhub.exe"
$MsiPath = Join-Path $TargetRelease "bundle\msi\TwikHub_${Version}_x64_en-US.msi"
$NsisPath = Join-Path $TargetRelease "bundle\nsis\TwikHub_${Version}_x64-setup.exe"

if (-not (Test-Path $ExePath)) {
    throw "No se encontro el ejecutable en $ExePath"
}

$OutDir = Join-Path $RootDir "release"
$PortableDir = Join-Path $OutDir "TwikHub_Portable"
$PortableZip = Join-Path $OutDir "TwikHub_${Version}_Portable.zip"

if (Test-Path $PortableDir) {
    Remove-Item $PortableDir -Recurse -Force
}
New-Item -ItemType Directory -Path $PortableDir -Force | Out-Null

# Copiar ejecutable portable y recursos necesarios (binarios FFmpeg/yt-dlp, fuentes y scripts)
Copy-Item $ExePath (Join-Path $PortableDir "TwikHub.exe") -Force
if (Test-Path (Join-Path $RootDir "resources")) {
    Copy-Item (Join-Path $RootDir "resources") (Join-Path $PortableDir "resources") -Recurse -Force
}
if (Test-Path (Join-Path $RootDir "scripts")) {
    New-Item -ItemType Directory -Path (Join-Path $PortableDir "scripts") -Force | Out-Null
    Get-ChildItem (Join-Path $RootDir "scripts") -Filter "*.py" | ForEach-Object {
        Copy-Item $_.FullName (Join-Path $PortableDir "scripts\$($_.Name)") -Force
    }
}

if (Test-Path $PortableZip) {
    Remove-Item $PortableZip -Force
}
Compress-Archive -Path "$PortableDir\*" -DestinationPath $PortableZip -CompressionLevel Optimal

# Copiar instaladores a release/
if (Test-Path $NsisPath) {
    Copy-Item $NsisPath (Join-Path $OutDir (Split-Path $NsisPath -Leaf)) -Force
}
if (Test-Path $MsiPath) {
    Copy-Item $MsiPath (Join-Path $OutDir (Split-Path $MsiPath -Leaf)) -Force
}

Write-Host ""
Write-Host "Paquetes generados en: $OutDir" -ForegroundColor Green
Get-ChildItem $OutDir | Select-Object Name, Length | Format-Table -AutoSize
