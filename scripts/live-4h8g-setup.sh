#!/bin/bash
# 4H8G 侧一次性配置：SRS 配置 + systemd + nginx live.xuanjian.top 全量配置
# 用法（在 4H8G 上）：bash setup-live-4h8g.sh <hook-secret>
set -u
SECRET="$1"
TRUNK=/usr/local/srs/srs-server-6.0-r4/trunk
mkdir -p /usr/local/srs/conf /usr/local/srs/logs

cp /root/stage-srs.conf /usr/local/srs/conf/xuanjian.conf

cat > /etc/systemd/system/srs.service <<EOF
[Unit]
Description=SRS Live Streaming Server (xuanjian)
After=network.target

[Service]
Type=simple
WorkingDirectory=$TRUNK
ExecStart=$TRUNK/objs/srs -c /usr/local/srs/conf/xuanjian.conf
Restart=always
RestartSec=3
LimitNOFILE=65535

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable srs >/dev/null 2>&1
systemctl restart srs
sleep 2
systemctl is-active srs

# nginx 全量配置（替换密钥占位符）
sed "s/LIVE_HOOK_SECRET_PLACEHOLDER/$SECRET/g" /root/stage-nginx-full.conf > /etc/nginx/sites-available/live.xuanjian.top
nginx -t 2>&1 | tail -2
systemctl reload nginx

echo "--- SRS API ---"
curl -s http://127.0.0.1:1985/api/v1/versions | head -c 200; echo
echo "--- SRS ports ---"
ss -lntp | grep -E '1935|1985|9080' || true
