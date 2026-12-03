# First run: makes the secrets and config, starts the four containers and
# creates the accounts alice and bob. Safe to run again.
#   pwsh dev/calls/setup.ps1
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$data = Join-Path $PSScriptRoot ".data"
$syn = Join-Path $data "synapse"
New-Item -ItemType Directory -Force $syn | Out-Null

function New-Secret { -join ((1..32) | ForEach-Object { "{0:x2}" -f (Get-Random -Maximum 256) }) }

# Secrets are made once and kept.
$secretsFile = Join-Path $data "secrets.json"
if (-not (Test-Path $secretsFile)) {
  @{ livekit = New-Secret; as_token = New-Secret; hs_token = New-Secret; alice = New-Secret; bob = New-Secret } |
    ConvertTo-Json | Set-Content $secretsFile
}
$s = Get-Content $secretsFile | ConvertFrom-Json

function Write-Template($name, $dest) {
  (Get-Content (Join-Path "templates" $name) -Raw).
    Replace("__LIVEKIT_SECRET__", $s.livekit).
    Replace("__AS_TOKEN__", $s.as_token).
    Replace("__HS_TOKEN__", $s.hs_token) | Set-Content -NoNewline $dest
}
Write-Template "livekit.yaml" (Join-Path $data "livekit.yaml")
Write-Template "registration.yaml" (Join-Path $syn "registration.yaml")
Copy-Item "templates/element-config.json" (Join-Path $data "element-config.json") -Force
"LIVEKIT_SECRET=$($s.livekit)" | Set-Content (Join-Path $data "lk-jwt.env")

# Synapse's own config, generated once, then ours added.
if (-not (Test-Path (Join-Path $syn "homeserver.yaml"))) {
  docker run --rm -v "${syn}:/data" -e SYNAPSE_SERVER_NAME=localhost -e SYNAPSE_REPORT_STATS=no `
    matrixdotorg/synapse:latest generate
  if ($LASTEXITCODE -ne 0) { throw "Synapse could not generate its config" }
  Add-Content (Join-Path $syn "homeserver.yaml") (Get-Content "templates/synapse-extra.yaml" -Raw)
}

docker compose up -d
if ($LASTEXITCODE -ne 0) { throw "docker compose failed" }

Write-Host "Waiting for Synapse..."
for ($i = 0; $i -lt 60; $i++) {
  try { Invoke-RestMethod http://localhost:8008/health -TimeoutSec 2 | Out-Null; break } catch { Start-Sleep 2 }
}

# Accounts: the passwords are in .data/secrets.json (alice and bob fields).
foreach ($u in "alice", "bob") {
  docker compose exec -T synapse register_new_matrix_user -u $u -p $s.$u -c /data/homeserver.yaml --no-admin http://localhost:8008 2>&1 |
    ForEach-Object { if ($_ -match "User ID already taken") { Write-Host "$u exists" } else { $_ } }
}
Write-Host ""
Write-Host "Ready. Homeserver http://localhost:8008, Element Web http://localhost:8081"
Write-Host "Accounts alice and bob: passwords are in dev/calls/.data/secrets.json"
