$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path -Parent $PSScriptRoot) '.env.calls'
if (Test-Path -LiteralPath $file) {
    Write-Output 'Existing .env.calls left unchanged.'
    return
}

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $lines = foreach ($name in 'CALLS_JWT_SECRET', 'CALLS_ATTENDANCE_SECRET', 'CALLS_JICOFO_PASSWORD', 'CALLS_JVB_PASSWORD') {
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        $hex = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        "$name=$hex"
    }
    $lines += 'CALLS_JITSI_ORIGIN=http://localhost:8000'
    $lines += 'CALLS_JVB_ADVERTISE_IPS=127.0.0.1'
    $stream = [System.IO.File]::Open($file, 'CreateNew', 'Write', 'None')
    try {
        $writer = [System.IO.StreamWriter]::new($stream)
        try { $writer.WriteLine(($lines -join [Environment]::NewLine)) } finally { $writer.Dispose() }
    } finally { $stream.Dispose() }
    Write-Output 'Created .env.calls without printing credentials.'
} finally {
    $rng.Dispose()
}
