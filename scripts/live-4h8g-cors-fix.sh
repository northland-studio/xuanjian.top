#!/bin/bash
# 隐藏 SRS 自带的 Access-Control-* 头，避免与 nginx 的 add_header 重复导致浏览器 CORS 拒绝
set -e
F=/etc/nginx/sites-available/live.xuanjian.top
if grep -q 'proxy_hide_header Access-Control-Allow-Origin' "$F"; then
  echo "already patched"
else
  sed -i '/proxy_pass http:\/\/127.0.0.1:9080;/a \
        proxy_hide_header Access-Control-Allow-Origin;\
        proxy_hide_header Access-Control-Allow-Headers;\
        proxy_hide_header Access-Control-Allow-Methods;\
        proxy_hide_header Access-Control-Expose-Headers;\
        proxy_hide_header Access-Control-Allow-Credentials;\
        proxy_hide_header Access-Control-Request-Private-Network;' "$F"
fi
grep -n 'proxy_hide_header' "$F"
nginx -t 2>&1 | tail -1
systemctl reload nginx
echo RELOADED
