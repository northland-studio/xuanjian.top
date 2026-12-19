#!/bin/bash
# 瀛ｈ妭涓婚 + 鐩存挱闂村悗鍙版牱寮忥紙绾墠绔骇鐗╋級鍙戝竷鍒?HK 涓荤珯
set -u
APP=/var/www/xuanjian-guild
TAG=20261219-nationalday
STAGE=/root/deploy-$TAG

cd "$APP" || exit 1

echo "=== [1/6] 澶囦唤 ==="
[ -d frontend/dist.bak-$TAG ] && rm -rf frontend/dist.bak-$TAG
[ -d frontend/dist-ssr.bak-$TAG ] && rm -rf frontend/dist-ssr.bak-$TAG
cp -a frontend/dist frontend/dist.bak-$TAG || exit 1
cp -a frontend/dist-ssr frontend/dist-ssr.bak-$TAG || exit 1
echo "  backup ok"

echo "=== [2/6] 瑙ｅ寘鏂颁骇鐗?==="
rm -rf frontend/dist.new && mkdir -p frontend/dist.new
tar -xzf "$STAGE/dist.tgz" -C frontend/dist.new || exit 1
[ -f frontend/dist.new/index.html ] || { echo "!! no index.html"; exit 1; }
[ -f frontend/dist.new/themes/mao/mao-portrait.png ] || echo "  (!) no mao portrait in dist"
[ -f frontend/dist.new/themes/anniversary/emblem.png ] || echo "  (!) no emblem in dist"
rm -rf frontend/dist && mv frontend/dist.new frontend/dist
rm -rf frontend/dist-ssr && mkdir -p frontend/dist-ssr
tar -xzf "$STAGE/dist-ssr.tgz" -C frontend/dist-ssr || exit 1
[ -f frontend/dist-ssr/entry-server.js ] || { echo "!! no entry-server.js"; exit 1; }
echo -n "  entry: "; grep -o 'assets/index-[A-Za-z0-9_-]*\.js' frontend/dist/index.html | head -1
echo -n "  data-season in css: "; grep -l 'data-season' frontend/dist/assets/*.css | wc -l
echo -n "  season rule count: "; grep -o 'data-season' frontend/dist/assets/index-*.css | wc -l

echo "=== [3/6] 閲嶅缓 SSG ==="
rm -rf frontend/prerender
node scripts/prerender.js --clean >/tmp/themes-prerender.log 2>&1 || { echo "  (!) prerender failed"; tail -3 /tmp/themes-prerender.log; }
echo "  SSG: $(ls frontend/prerender 2>/dev/null | wc -l)"

echo "=== [4/6] 閲嶅惎 ==="
pm2 restart xuanjian-guild --update-env >/dev/null 2>&1 || exit 1
sleep 7
pm2 describe xuanjian-guild | grep -E "status|restarts" | head -2

echo "=== [5/6] 楠岃瘉 ==="
for u in / /live /admin /themes/mao/mao-portrait.png /themes/anniversary/emblem.png; do
  echo "  $u -> $(curl -s -o /dev/null -w '%{http_code} %{size_download}' "https://xuanjian.top$u")"
done
echo -n "  index has data-season: "; curl -s https://xuanjian.top/ | grep -c 'data-season'
echo -n "  index inline cny: "; curl -s https://xuanjian.top/ | grep -o 'var cny' | head -1
echo -n "  css has season-banner: "; curl -s "https://xuanjian.top/$(curl -s https://xuanjian.top/ | grep -o 'assets/index-[A-Za-z0-9_-]*\.css' | head -1)" | grep -c 'season-banner'

echo "=== [6/6] 鏃ュ織 ==="
tail -20 /root/.pm2/logs/xuanjian-guild-error.log 2>/dev/null | tail -5
echo "done"
