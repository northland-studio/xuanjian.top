#!/bin/bash
# Shared accounts system deploy (HK main site): deps + backend + migration 145 + frontend + seed accounts
set -u
APP=/var/www/xuanjian-guild
TAG=20270103-shared
STAGE=/root/deploy-20270103-shared
BACKUP=/root/backups/shared-$TAG
FILES="lib/shared-accounts.js routes/shared.js lib/permissions/registry.js server.js migrations/145_shared_accounts.js package.json package-lock.json scripts/rag/shared-seed.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [0/9] migration dry-run ==="
node migrations/run.js --dry-run 2>&1 | tail -8 || { echo "!! dry-run failed"; exit 1; }

echo "=== [1/9] npm deps (imapflow / mailparser) ==="
if node -e "require('imapflow'); require('mailparser')" 2>/dev/null; then
  echo "  deps already present"
else
  npm install imapflow@2.16.0 mailparser@3.15.17 --save --no-audit --no-fund 2>&1 | tail -6 || { echo "!! npm install failed"; exit 1; }
  node -e "require('imapflow'); require('mailparser')" || { echo "!! deps still missing"; exit 1; }
  echo "  deps installed"
fi

echo "=== [2/9] backup ==="
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
sqlite3 data/guild.db ".backup '$BACKUP/guild.db.bak'" || cp data/guild.db "$BACKUP/guild.db.bak" || exit 1
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
[ -d frontend/prerender ] && cp -a frontend/prerender "frontend/prerender.bak-$TAG"
echo "  backup ok: $BACKUP"

echo "=== [3/9] backend files ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  [ -f "$STAGE/backend/$f" ] || { echo "!! missing in stage: $f"; continue; }
  cp "$STAGE/backend/$f" "$f" || { echo "!! copy $f failed"; exit 1; }
  if [ "${f##*.}" = "js" ]; then node --check "$f" || { echo "!! syntax $f"; exit 1; }; fi
done
echo "  files ok"

echo "=== [4/9] migrate ==="
node migrations/run.js 2>&1 | tail -6
echo -n "  shared_accounts="; sqlite3 data/guild.db "SELECT COUNT(*) FROM shared_accounts;"
echo -n "  shared_settings="; sqlite3 data/guild.db "SELECT COUNT(*) FROM shared_settings;"
echo -n "  shared_tables="; sqlite3 data/guild.db "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name LIKE 'shared_%';"
echo -n "  shared_perm_nodes="; sqlite3 data/guild.db "SELECT COUNT(*) FROM permission_definitions WHERE key LIKE 'shared.%';"
echo -n "  notif_type_sql="; sqlite3 data/guild.db "SELECT sql FROM sqlite_master WHERE type='table' AND name='notifications';" | tr '\n' ' ' | head -c 600; echo
echo "  role perms:"
sqlite3 data/guild.db "SELECT r.key, COUNT(*) FROM permission_roles r LEFT JOIN permission_role_permissions rp ON rp.role_id = r.id WHERE r.status='ACTIVE' GROUP BY r.key;"

echo "=== [5/9] frontend ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [6/9] prerender ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/shared-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/shared-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [7/9] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 8
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [8/9] verify ==="
for u in / /shared-accounts /admin /api/shared/overview /api/shared/agreement; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  shared overview(no token): "; curl -s "https://xuanjian.top/api/shared/overview" | head -c 200; echo
echo -n "  registry sample: "; curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top/api/permissions/registry"; echo

echo "=== [9/9] seed shared accounts (IMAP) ==="
if [ -f "$STAGE/seed.json" ]; then
  cp "$STAGE/seed.json" /root/seed-shared.json
  node scripts/rag/shared-seed.js /root/seed-shared.json 2>&1 | tail -20
  rm -f /root/seed-shared.json
else
  echo "  (!) no seed.json in stage"
fi

echo "--- error log ---"
tail -12 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -6
echo "done"
