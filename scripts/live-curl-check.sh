#!/bin/bash
# 校验 live.xuanjian.top 的 m3u8 响应头与 CORS
set -u
TOK=$(curl -s -X POST -H 'Content-Type: application/json' -d '{"slug":"main"}' https://xuanjian.top/api/live/play-token)
HLS=$(printf '%s' "$TOK" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const j=JSON.parse(s);console.log(j.urls?j.urls.hls:'')})")
echo "HLS=$HLS"
echo "--- with token + Origin ---"
curl -s -D - -o /dev/null -H 'Origin: https://xuanjian.top' "$HLS" | head -20
echo "--- with token, no Origin ---"
curl -s -D - -o /dev/null "$HLS" | head -12
echo "--- m3u8 body ---"
curl -s -H 'Origin: https://xuanjian.top' "$HLS" | head -8
