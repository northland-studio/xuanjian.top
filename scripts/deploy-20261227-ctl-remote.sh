#!/bin/bash
# 直播自研播放控件 + 系统通知订阅弹窗（纯前端产物）发布到 HK 主站
set -u
APP=/var/www/xuanjian-guild
TAG=20261227-ctl
STAGE=/root/deploy-$TAG

cd "$APP" || exit 1

echo "=== [1/6] 备份 ==="
[ -d frontend/dist.bak-$TAG ] && rm -rf frontend/dist.bak-$TAG
[ -d frontend/dist-ssr.bak-$TAG ] && rm -rf frontend/dist-ssr.bak-$TAG
cp -a frontend/dist frontend/dist.bak-$TAG || exit 1
cp -a frontend/dist-ssr frontend/dist-ssr.bak-$TAG || exit 1
echo "  backup ok"

echo "=== [2/6] 解包新产物 ==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1

echo "=== [3/6] 重建 SSG ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/live-ctl-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/live-ctl-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [4/6] 重启 ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [5/6] 验证 ==="
for u in / /live /admin; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code} %{size_download}' "https://xuanjian.top$u")"
done
JS=$(curl -s https://xuanjian.top/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.js' | head -1)
echo "  bundle: $JS"
for f in assets/Live-*.js; do
  [ -f "frontend/dist/$f" ] || continue
  echo "  $f -> lp-ctl=$(grep -c 'lp-ctl' "frontend/dist/$f") big-play=$(grep -c 'lp-big-play' "frontend/dist/$f")"
done
for k in notify-prompt xj_notify_prompt_dismissed; do
  echo -n "  bundle has $k: "; curl -s "https://xuanjian.top/$JS" | grep -c "$k"
done

echo "=== [6/6] 日志 ==="
tail -20 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -5
echo "done"
