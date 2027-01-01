#!/bin/bash
# GIS 图层修复 + Wiki slug 关联 + 地点短代码前端：部署后端 4 文件 + 前端
set -u
APP=/var/www/xuanjian-guild
STAGE=/root/deploy-20270102-giswiki
BACKUP=/root/backups/giswiki-$(date +%Y%m%d-%H%M%S)

cd "$APP" || exit 1
mkdir -p "$BACKUP"
cp lib/gis/objects.js "$BACKUP/objects.js" || exit 1
cp lib/gis/terrain.js "$BACKUP/terrain.js" || exit 1
cp routes/gis.js "$BACKUP/gis.js" || exit 1
cp routes/wiki.js "$BACKUP/wiki.js" || exit 1
[ -d frontend/dist ] && cp -a frontend/dist "$BACKUP/dist"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "$BACKUP/dist-ssr"

cp "$STAGE/backend/lib/gis/objects.js" lib/gis/objects.js || exit 1
cp "$STAGE/backend/lib/gis/terrain.js" lib/gis/terrain.js || exit 1
cp "$STAGE/backend/routes/gis.js" routes/gis.js || exit 1
cp "$STAGE/backend/routes/wiki.js" routes/wiki.js || exit 1
for f in lib/gis/objects.js lib/gis/terrain.js routes/gis.js routes/wiki.js; do node --check "$f" || { echo "!! syntax $f"; exit 1; }; done

rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }

rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/giswiki-prerender.log 2>&1 || { echo "(!) prerender failed"; tail -3 /tmp/giswiki-prerender.log; }
echo "SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

pm2 restart xuanjian-guild --update-env >/dev/null 2>&1
sleep 7
echo "--- status"
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2
for u in / /gis/ /wiki/ /api/gis/map/palette /api/wiki/resolve?ref=test; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
tail -6 /root/.pm2/logs/xuanjian-guild-out.log
