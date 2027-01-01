#!/bin/bash
# WebPush 订阅后台查看：部署 routes/admin-push.js + server.js + 前端
set -u
APP=/var/www/xuanjian-guild
STAGE=/root/deploy-20270101-pushadmin
BACKUP=/root/backups/pushadmin-$(date +%Y%m%d-%H%M%S)

cd "$APP" || exit 1
mkdir -p "$BACKUP"
cp server.js "$BACKUP/server.js" || exit 1
[ -f routes/admin-push.js ] && cp routes/admin-push.js "$BACKUP/admin-push.js"
[ -d frontend/dist ] && cp -a frontend/dist "$BACKUP/dist"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "$BACKUP/dist-ssr"

cp "$STAGE/backend/server.js" server.js || exit 1
cp "$STAGE/backend/routes/admin-push.js" routes/admin-push.js || exit 1
node --check server.js || exit 1
node --check routes/admin-push.js || exit 1

echo "--- push_subscriptions on prod"
sqlite3 data/guild.db ".schema push_subscriptions" | head -8
sqlite3 data/guild.db "SELECT COUNT(*) AS devices, COUNT(DISTINCT user_id) AS users FROM push_subscriptions;"

rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }

rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/pushadmin-prerender.log 2>&1 || { echo "(!) prerender failed"; tail -3 /tmp/pushadmin-prerender.log; }
echo "SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

pm2 restart xuanjian-guild --update-env >/dev/null 2>&1
sleep 7
echo "--- status"
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2
for u in / /admin /api/admin/push/subscriptions; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
tail -6 /root/.pm2/logs/xuanjian-guild-out.log
