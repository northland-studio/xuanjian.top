# Shared accounts: booking start reminder (migration 146 + remind_minutes setting + admin field)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20270102-remind'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null
$backend = Join-Path $stage 'backend'
New-Item -ItemType Directory -Path $backend | Out-Null

$files = @(
  'lib/shared-accounts.js',
  'migrations/146_shared_reminder.js'
)
foreach ($f in $files) {
  $dst = Join-Path $backend $f
  New-Item -ItemType Directory -Path (Split-Path -Parent $dst) -Force | Out-Null
  Copy-Item $f $dst -Force
}

tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-remind-20270102-remote.sh (Join-Path $stage 'deploy.sh')

Write-Host "[1/3] upload ..."
ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp -r "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/backend" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i '1s/^\xEF\xBB\xBF//; s/\r$//' /root/deploy-$tag/deploy.sh && chmod +x /root/deploy-$tag/deploy.sh"
Write-Host "[2/3] run ..."
ssh HK "bash /root/deploy-$tag/deploy.sh"
Write-Host "[3/3] done. staging: $stage"
