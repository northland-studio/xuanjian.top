#!/bin/bash
# 多路直播上线（HK 主站侧）：lib/live.js、routes/live.js、迁移 142 + 前端
set -u
APP=/var/www/xuanjian-guild
TAG=20261227-livemulti
STAGE=/root/deploy-20261227-livemulti
BACKUP=/root/backups/live-$TAG
FILES="lib/live.js routes/live.js migrations/142_live_multi.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [0/8] migration dry-run ==="
node migrations/run.js --dry-run 2>&1 | tail -6 || { echo "!! dry-run failed"; exit 1; }

echo "=== [1/8] backup ==="
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
cp data/guild.db "$BACKUP/guild.db.bak" || exit 1
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
echo "  backup ok"

echo "=== [2/8] backend files ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  cp "$STAGE/backend/$f" "$f" || { echo "!! copy $f failed"; exit 1; }
  if [ "${f##*.}" = "js" ]; then node --check "$f" || { echo "!! syntax $f"; exit 1; }; fi
done
echo "  files ok"

echo "=== [3/8] migrate ==="
node migrations/run.js 2>&1 | tail -8
echo -n "  live tables: "
sqlite3 data/guild.db "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'live%' ORDER BY name;" | tr '\n' ' '
echo
sqlite3 data/guild.db "SELECT COUNT(*) FROM live_events;" | sed 's/^/  live_events rows: /'

echo "=== [4/8] frontend ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [5/8] prerender ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/live-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/live-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [6/8] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [7/8] verify ==="
for u in / /live /admin "/api/live/config?slug=main" /api/live/events /api/live/stream/main; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  events: "; curl -s "https://xuanjian.top/api/live/events" | head -c 300; echo
echo -n "  admin overview (no token): "; curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top/api/live/admin/overview"; echo

echo "=== [8/8] error log ==="
tail -20 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -6
echo "done"
