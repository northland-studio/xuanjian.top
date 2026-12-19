#!/bin/bash
# 在主站 HK (64.90.13.2) 上装一个 TCP 中转：1935 -> 4H8G SRS 143.20.156.16:1935
set -e
mkdir -p /etc/nginx/stream.d
cat > /etc/nginx/stream.d/rtmp-relay.conf <<'EOF'
# RTMP 中转：玩家/主播 → 本机(0%丢包线路) → SRS(同机房 1.3ms)
server {
    listen 1935;
    proxy_pass 143.20.156.16:1935;
    proxy_connect_timeout 5s;
    proxy_timeout 60s;
    # 长连接不缓冲
    proxy_socket_keepalive on;
}
EOF
if ! grep -q 'stream.d' /etc/nginx/nginx.conf; then
cat >> /etc/nginx/nginx.conf <<'EOF'

stream {
    include /etc/nginx/stream.d/*.conf;
}
EOF
fi
nginx -t
ufw allow 1935/tcp >/dev/null 2>&1 || true
systemctl reload nginx
echo "OK: 1935 listening:"
ss -ltnp | grep ':1935' | head -3
