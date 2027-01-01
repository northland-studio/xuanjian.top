# WebPush admin list deploy to HK (main site). ASCII only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20270101-pushadmin'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage 'backend/routes') -Force | Out-Null
Copy-Item server.js (Join-Path $stage 'backend/server.js') -Force
Copy-Item routes/admin-push.js (Join-Path $stage 'backend/routes/admin-push.js') -Force
tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-pushadmin-20270101-remote.sh (Join-Path $stage 'deploy.sh')

ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp -r "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/backend" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i '1s/^\xEF\xBB\xBF//; s/\r$//' /root/deploy-$tag/deploy.sh && bash /root/deploy-$tag/deploy.sh"
