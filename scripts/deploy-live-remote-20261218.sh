#!/bin/bash
# 玄剑直播间上线（HK 主站侧）：后端路由/弹幕 WS + 权限节点 + 迁移 141 + 前端
set -u
APP=/var/www/xuanjian-guild
TAG=20261218-live
STAGE=/root/deploy-20261218-live
BACKUP=/root/backups/live-$TAG
FILES="server.js lib/realtime.js lib/live.js routes/live.js lib/permissions/registry.js migrations/141_live.js"

cd "$APP" || exit 1
mkdir -p "$BACKUP"

echo "=== [0/8] 迁移 dry-run ==="
node migrations/run.js --dry-run 2>&1 | tail -8 || { echo "!! dry-run failed"; exit 1; }

echo "=== [1/8] 备份 ==="
[ -d backend.bak-$TAG ] && rm -rf backend.bak-$TAG
mkdir -p "$BACKUP"
for f in $FILES; do mkdir -p "$BACKUP/$(dirname $f)"; cp "$f" "$BACKUP/$f" 2>/dev/null || true; done
cp data/guild.db "$BACKUP/guild.db.bak" || exit 1
[ -d frontend/dist ] && cp -a frontend/dist "frontend/dist.bak-$TAG"
[ -d frontend/dist-ssr ] && cp -a frontend/dist-ssr "frontend/dist-ssr.bak-$TAG"
echo "  backup ok"

echo "=== [2/8] 后端文件 ==="
for f in $FILES; do
  mkdir -p "$(dirname $f)"
  cp "$STAGE/backend/$f" "$f" || { echo "!! copy $f failed"; exit 1; }
  if [ "${f##*.}" = "js" ]; then node --check "$f" || { echo "!! syntax $f"; exit 1; }; fi
done
echo "  6 files ok"

echo "=== [3/8] 迁移 ==="
node migrations/run.js 2>&1 | tail -12
echo -n "  live tables: "
sqlite3 data/guild.db "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'live%' ORDER BY name;" | tr '\n' ' '
echo

echo "=== [4/8] 前端产物 ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [5/8] 重建 SSG ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/live-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/live-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [6/8] 重启 ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [7/8] 验证 ==="
for u in / /live /admin /api/live/config; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code}' "https://xuanjian.top$u")"
done
echo -n "  config: "; curl -s "https://xuanjian.top/api/live/config?slug=main" | head -c 400; echo
echo -n "  permissions has live: "; curl -s "https://xuanjian.top/api/permissions" | grep -o 'live\.[a-z.]*' | sort -u | tr '\n' ' '; echo

echo "=== [8/8] 日志 ==="
tail -40 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -8
echo "done"
