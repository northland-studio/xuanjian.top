# Live streaming deploy to HK (main site). ASCII only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20261218-live'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
$backend = Join-Path $stage 'backend'
New-Item -ItemType Directory -Path $backend | Out-Null

$files = @(
  'server.js', 'lib/realtime.js', 'lib/live.js', 'routes/live.js',
  'lib/permissions/registry.js', 'migrations/141_live.js'
)
foreach ($f in $files) {
  $dst = Join-Path $backend $f
  New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
  Copy-Item $f $dst -Force
}
tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-live-remote-20261218.sh (Join-Path $stage 'deploy.sh')

Write-Host "[1/3] upload ..."
ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp -r "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/backend" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i 's/\r$//' /root/deploy-$tag/deploy.sh && chmod +x /root/deploy-$tag/deploy.sh"
Write-Host "[2/3] run ..."
ssh HK "bash /root/deploy-$tag/deploy.sh"
Write-Host "[3/3] done. staging: $stage"
