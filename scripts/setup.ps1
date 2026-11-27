param([int]$Port = 8088, [switch]$AddRuntimeCredentials)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$path = Join-Path $root '.env'
function New-Secret {
    $bytes = New-Object byte[] 32
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($bytes) } finally { $rng.Dispose() }
    return ([BitConverter]::ToString($bytes) -replace '-', '').ToLowerInvariant()
}
$runtime = @(
    "APP_DB_PASSWORD=$(New-Secret)"
    "CV_DB_PASSWORD=$(New-Secret)"
)
if ($AddRuntimeCredentials) {
    if (-not [IO.File]::Exists($path)) { throw 'Run setup first.' }
    if ([IO.File]::ReadAllText($path) -match '(?m)^(APP_DB_PASSWORD|CV_DB_PASSWORD)=') {
        throw 'Runtime credentials already exist. Update the two keys explicitly if rotating them.'
    }
    [IO.File]::AppendAllLines($path, [string[]]$runtime)
    Write-Output 'Added two database runtime credentials.'
    exit
}
$lines = @(
    "POSTGRES_PASSWORD=$(New-Secret)"
    "BIOMETRIC_TOKEN=$(New-Secret)"
    'ADMIN_EMAIL=admin@example.test'
    "ADMIN_PASSWORD=$(New-Secret)"
    "APP_ORIGIN=http://localhost:$Port"
    "APP_PORT=$Port"
) + $runtime
$stream = [IO.File]::Open($path, [IO.FileMode]::CreateNew)
try {
    $writer = [IO.StreamWriter]::new($stream)
    $writer.WriteLine(($lines -join [Environment]::NewLine))
    $writer.Dispose()
} finally { $stream.Dispose() }
Write-Output "Created local .env for http://localhost:$Port"
