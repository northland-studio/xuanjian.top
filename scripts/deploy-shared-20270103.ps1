# Shared accounts deploy to HK (main site). ASCII only file content.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20270103-shared'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
$backend = Join-Path $stage 'backend'
New-Item -ItemType Directory -Path $backend | Out-Null

$files = @(
  'lib/shared-accounts.js',
  'routes/shared.js',
  'lib/permissions/registry.js',
  'server.js',
  'migrations/145_shared_accounts.js',
  'package.json',
  'package-lock.json'
)
foreach ($f in $files) {
  $dst = Join-Path $backend $f
  New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
  Copy-Item $f $dst -Force
}
# seed helper (no secrets inside; secrets come from seed.json built from desktop txt)
$dst = Join-Path $backend 'scripts/rag/shared-seed.js'
New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
Copy-Item 'scripts/rag/shared-seed.js' $dst -Force

# build seed.json from any desktop txt containing "email password" lines (never committed)
$seed = @()
$desktop = Join-Path $env:USERPROFILE 'Desktop'
foreach ($file in (Get-ChildItem $desktop -Filter *.txt -File)) {
  $lines = [System.IO.File]::ReadAllLines($file.FullName, [System.Text.Encoding]::UTF8)
  $cand = @()
  foreach ($line in $lines) {
    $t = $line.Trim()
    if (-not $t) { continue }
    $parts = $t -split '\s+'
    if ($parts.Count -lt 2) { continue }
    $email = $parts[0]; $pass = $parts[1]
    if ($email -notmatch '@') { continue }
    $cand += [pscustomobject]@{
      name  = ($email -split '@')[0]
      email = $email
      pass  = $pass
      note  = 'shared guild account (IMAP for MS login codes)'
    }
  }
  if ($cand.Count -ge 3) { $seed = $cand; Write-Host ("seed source: " + $file.Name); break }
}
if ($seed.Count -eq 0) { throw 'no seed accounts parsed from desktop txt' }
$seedJson = ($seed | ConvertTo-Json -Depth 4)
[System.IO.File]::WriteAllText((Join-Path $stage 'seed.json'), $seedJson, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ("seed accounts: " + (($seed | ForEach-Object { $_.email }) -join ', '))

tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-shared-20270103-remote.sh (Join-Path $stage 'deploy.sh')

Write-Host "[1/3] upload ..."
ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp -r "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/seed.json" "$stage/backend" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i '1s/^\xEF\xBB\xBF//; s/\r$//' /root/deploy-$tag/deploy.sh && chmod +x /root/deploy-$tag/deploy.sh"
Write-Host "[2/3] run ..."
ssh HK "bash /root/deploy-$tag/deploy.sh"
Write-Host "[3/3] done. staging: $stage"
