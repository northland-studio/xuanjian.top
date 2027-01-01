#!/bin/bash
# Shared accounts follow-up: agreement editor, hero banner, wiki link
set -u
APP=/var/www/xuanjian-guild
TAG=20270102-shared2
STAGE=/root/deploy-$TAG
BACKUP=/root/backups/shared2-$TAG
FILES="lib/shared-accounts.js routes/shared.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [1/6] backup ==="
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
echo "  backup ok: $BACKUP"

echo "=== [2/6] backend files ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  [ -f "$STAGE/backend/$f" ] || { echo "!! missing in stage: $f"; exit 1; }
  cp "$STAGE/backend/$f" "$f" || exit 1
  node --check "$f" || { echo "!! syntax $f"; exit 1; }
done
echo "  files ok"

echo "=== [3/6] frontend ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1
ls frontend/dist/images/ 2>/dev/null

echo "=== [4/6] prerender ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/shared2-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/shared2-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [5/6] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 8
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [6/6] verify ==="
for u in /shared-accounts /wiki/shared-accounts-guide /admin; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  agreement api: "; curl -s "https://xuanjian.top/api/shared/overview" | head -c 160; echo
echo -n "  hero image: "; curl -s -o /dev/null -w '%{http_code} %{size_download}\n' "https://xuanjian.top/images/shared-hero.jpg"
echo "--- error log ---"
tail -8 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -5
echo "done"
