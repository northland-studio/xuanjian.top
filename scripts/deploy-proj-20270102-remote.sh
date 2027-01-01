#!/bin/bash
# Projection warehouse upgrade (HK main site): backend + migration 144 + frontend
set -u
APP=/var/www/xuanjian-guild
TAG=20270102-proj
STAGE=/root/deploy-20270102-proj
BACKUP=/root/backups/proj-$TAG
FILES="routes/projections.js routes/notifications.js lib/prefetch/content-list.js migrations/144_projection_warehouse.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [0/8] migration dry-run ==="
node migrations/run.js --dry-run 2>&1 | tail -8 || { echo "!! dry-run failed"; exit 1; }

echo "=== [1/8] deps ==="
node -e "require('pinyin-pro')" || { echo "!! pinyin-pro missing"; exit 1; }
echo "  pinyin-pro ok"

echo "=== [2/8] backup ==="
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
sqlite3 data/guild.db ".backup '$BACKUP/guild.db.bak'" || cp data/guild.db "$BACKUP/guild.db.bak" || exit 1
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
[ -d frontend/prerender ] && cp -a frontend/prerender "frontend/prerender.bak-$TAG"
echo "  backup ok: $BACKUP"

echo "=== [3/8] backend files ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  cp "$STAGE/backend/$f" "$f" || { echo "!! copy $f failed"; exit 1; }
  if [ "${f##*.}" = "js" ]; then node --check "$f" || { echo "!! syntax $f"; exit 1; }; fi
done
echo "  files ok"

echo "=== [4/8] migrate ==="
node migrations/run.js 2>&1 | tail -6
echo -n "  projections="; sqlite3 data/guild.db "SELECT COUNT(*) FROM projections;"
echo -n "  with_slug="; sqlite3 data/guild.db "SELECT COUNT(*) FROM projections WHERE slug IS NOT NULL AND slug<>'';"
echo -n "  distinct_slug="; sqlite3 data/guild.db "SELECT COUNT(DISTINCT slug) FROM projections;"
echo -n "  versions="; sqlite3 data/guild.db "SELECT COUNT(*) FROM projection_versions;"
echo -n "  categories="; sqlite3 data/guild.db "SELECT COUNT(*) FROM projection_categories;"
echo -n "  missing_cover="; sqlite3 data/guild.db "SELECT COUNT(*) FROM projections WHERE cover_url IS NULL OR cover_url='';"
echo -n "  notif_url_col="; sqlite3 data/guild.db "SELECT COUNT(*) FROM pragma_table_info('notifications') WHERE name='url';"

echo "=== [5/8] frontend ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [6/8] prerender ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/proj-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/proj-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [7/8] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [8/8] verify ==="
for u in / /projections /admin /api/projections /api/projections/categories /api/projections/1; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  admin/stats(no token): "; curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top/api/projections/admin/stats"; echo
echo -n "  list sample: "; curl -s "https://xuanjian.top/api/projections?limit=2" | head -c 320; echo
echo "--- error log ---"
tail -12 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -6
echo "done"
