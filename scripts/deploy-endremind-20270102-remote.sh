#!/bin/bash
# Shared accounts: booking start reminder (migration 146)
set -u
APP=/var/www/xuanjian-guild
TAG=20270102-endremind
STAGE=/root/deploy-$TAG
BACKUP=/root/backups/remind-$TAG
FILES="lib/shared-accounts.js migrations/147_shared_end_reminder.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [1/7] backup ==="
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
cp data/guild.db "$BACKUP/guild.db" 2>/dev/null || true
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
echo "  backup ok: $BACKUP"

echo "=== [2/7] backend files ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  [ -f "$STAGE/backend/$f" ] || { echo "!! missing in stage: $f"; exit 1; }
  cp "$STAGE/backend/$f" "$f" || exit 1
  node --check "$f" || { echo "!! syntax $f"; exit 1; }
done
echo "  files ok"

echo "=== [3/7] migration ==="
node migrations/run.js --dry-run 2>&1 | tail -3
node migrations/run.js 2>&1 | tail -4
node -e "const db=require('./database');db.all('PRAGMA table_info(shared_bookings)').then(r=>{console.log('  end_reminded_at col:',r.some(c=>c.name==='end_reminded_at')?'yes':'NO');process.exit(0)})"

echo "=== [4/7] frontend ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [5/7] prerender ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/remind-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/remind-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [6/7] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 8
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [7/7] verify ==="
for u in /shared-accounts /admin; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  overview api: "; curl -s "https://xuanjian.top/api/shared/overview" | head -c 120; echo
echo "--- error log ---"
tail -8 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -5
echo "done"
