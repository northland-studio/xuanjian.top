# GIS layers + wiki slug link + wiki place shortcode deploy to HK. ASCII only.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
Set-Location $root

$tag = '20270102-giswiki'
$stage = Join-Path $root "_deploy_$tag"
if (Test-Path $stage) { Remove-Item $stage -Recurse -Force }
New-Item -ItemType Directory -Path (Join-Path $stage 'backend/lib/gis') -Force | Out-Null
New-Item -ItemType Directory -Path (Join-Path $stage 'backend/routes') -Force | Out-Null
Copy-Item lib/gis/objects.js (Join-Path $stage 'backend/lib/gis/objects.js') -Force
Copy-Item lib/gis/terrain.js (Join-Path $stage 'backend/lib/gis/terrain.js') -Force
Copy-Item routes/gis.js (Join-Path $stage 'backend/routes/gis.js') -Force
Copy-Item routes/wiki.js (Join-Path $stage 'backend/routes/wiki.js') -Force
tar -czf (Join-Path $stage 'dist.tgz') -C frontend/dist .
tar -czf (Join-Path $stage 'dist-ssr.tgz') -C frontend/dist-ssr .
Copy-Item scripts/deploy-giswiki-20270102-remote.sh (Join-Path $stage 'deploy.sh')

ssh HK "rm -rf /root/deploy-$tag && mkdir -p /root/deploy-$tag"
scp -r "$stage/dist.tgz" "$stage/dist-ssr.tgz" "$stage/backend" "$stage/deploy.sh" "HK:/root/deploy-$tag/"
ssh HK "sed -i '1s/^\xEF\xBB\xBF//; s/\r$//' /root/deploy-$tag/deploy.sh && bash /root/deploy-$tag/deploy.sh"
