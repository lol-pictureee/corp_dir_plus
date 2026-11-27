$ErrorActionPreference = 'Stop'
Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    $fixture = Get-Content -Raw -LiteralPath './deploy/biometric-fixture.sql'
    $fixture | docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -v cleanup=false -U directory -d directory
    if ($LASTEXITCODE -ne 0) { throw 'Could not set up synthetic database fixtures.' }
    try {
        docker compose exec -T -e TEST_BIOMETRIC_STORE=1 biometric-service python -m unittest -v test_store
        if ($LASTEXITCODE -ne 0) { throw 'Biometric store test failed.' }
    } finally {
        $fixture | docker compose exec -T db psql -X -v ON_ERROR_STOP=1 -v cleanup=true -U directory -d directory
        if ($LASTEXITCODE -ne 0) { throw 'Could not clean up synthetic database fixtures.' }
    }
} finally { Pop-Location }
