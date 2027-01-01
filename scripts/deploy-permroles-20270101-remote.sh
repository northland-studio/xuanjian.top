#!/bin/bash
# 权限单角色模型上线（HK 主站侧）：后端权限/成员/贡献点调整 + 迁移 143 + 前端
set -u
APP=/var/www/xuanjian-guild
TAG=20270101-permroles
STAGE=/root/deploy-20270101-permroles
BACKUP=/root/backups/permroles-$TAG
FILES="lib/member.js lib/wiki.js lib/rag/config.js lib/permissions/middleware.js lib/permissions/registry.js lib/permissions/resolver.js lib/permissions/roles.js lib/permissions/schema.js routes/admin.js routes/cdn.js routes/contributions.js routes/launcher-api.js routes/oauth.js routes/permissions.js migrations/143_permissions_role_unify.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [0/8] migration dry-run ==="
node migrations/run.js --dry-run 2>&1 | tail -8 || { echo "!! dry-run failed"; exit 1; }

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
node migrations/run.js 2>&1 | tail -12
echo -n "  active roles: "
sqlite3 data/guild.db "SELECT r.key||':'||COUNT(p.permission_key) FROM permission_roles r LEFT JOIN permission_role_permissions p ON p.role_id=r.id WHERE r.status='ACTIVE' GROUP BY r.id;" | tr '\n' ' '
echo
echo -n "  role members: "
sqlite3 data/guild.db "SELECT r.key||':'||COUNT(*) FROM permission_role_members m JOIN permission_roles r ON r.id=m.role_id GROUP BY r.id;" | tr '\n' ' '
echo
echo -n "  dup user roles: "
sqlite3 data/guild.db "SELECT COUNT(*) FROM (SELECT user_id FROM permission_role_members GROUP BY user_id HAVING COUNT(*)>1);"
echo -n "  user levels: "
sqlite3 data/guild.db "SELECT level||':'||COUNT(*) FROM users GROUP BY level;" | tr '\n' ' '
echo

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
node scripts/prerender.js --clean >/tmp/permroles-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/permroles-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [6/8] restart ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [7/8] verify ==="
for u in / /gis /wiki /admin /api/auth/me; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  registry(no token): "; curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top/api/permissions/registry"; echo
echo -n "  admin users(no token): "; curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top/api/admin/users"; echo

echo "=== [8/8] error log ==="
tail -20 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -8
echo "done"
