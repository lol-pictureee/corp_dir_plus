$ErrorActionPreference = 'Stop'
$file = Join-Path (Split-Path -Parent $PSScriptRoot) '.env.calls'
$existing = Test-Path -LiteralPath $file
$current = if ($existing) { [System.IO.File]::ReadAllText($file) } else { '' }

$rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $lines = @(foreach ($name in 'CALLS_JWT_SECRET', 'CALLS_ATTENDANCE_SECRET', 'CALLS_JICOFO_PASSWORD', 'CALLS_JVB_PASSWORD', 'CALLS_TURN_SECRET', 'CALLS_JIBRI_PASSWORD', 'CALLS_RECORDER_PASSWORD', 'CALLS_IMPORT_SECRET') {
        if ($current -match "(?m)^${name}=") { continue }
        $bytes = New-Object byte[] 32
        $rng.GetBytes($bytes)
        $hex = [BitConverter]::ToString($bytes).Replace('-', '').ToLowerInvariant()
        "$name=$hex"
    })
    if ($existing) {
        if ($lines.Count -gt 0) {
            [System.IO.File]::AppendAllText($file, [Environment]::NewLine + ($lines -join [Environment]::NewLine) + [Environment]::NewLine)
        }
        Write-Output 'Kept existing settings; added only missing credentials.'
        return
    }
    $lines += 'CALLS_JITSI_ORIGIN=http://127.0.0.1:8000'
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
