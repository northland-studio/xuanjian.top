# Deploy live player controls + notification prompt (frontend only) to HK main site. ASCII only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20261227-ctl'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path $stage | Out-Null

tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-20261227-ctl-remote.sh (Join-Path $stage 'deploy.sh')

Write-Host "[1/3] upload ..."
ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i '1s/^\xEF\xBB\xBF//; s/\r$//' /root/deploy-$tag/deploy.sh && chmod +x /root/deploy-$tag/deploy.sh"
Write-Host "[2/3] run ..."
ssh HK "bash /root/deploy-$tag/deploy.sh"
Write-Host "[3/3] done. staging: $stage"
