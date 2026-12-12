/**
 * 生成七牛上传 token（用官方 SDK 生成，避免手工 base64url 细节出错）
 * 用法: node scripts/gis-atlas-token.js <key>
 */
const fs = require('fs');
const path = require('path');
const qiniu = require('qiniu');

const root = path.join(__dirname, '..');
const env = {};
for (const line of fs.readFileSync(path.join(root, '.env'), 'utf8').split(/\r?\n/)) {
  const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
  if (m) env[m[1]] = m[2].trim().replace(/^["']|["']$/g, '');
}

const ak = env.QINIU_ACCESS_KEY;
const sk = env.QINIU_SECRET_KEY;
const bucket = env.QINIU_BUCKET;
if (!ak || !sk || !bucket) {
  console.error('缺少 QINIU_ACCESS_KEY / QINIU_SECRET_KEY / QINIU_BUCKET');
  process.exit(1);
}

const key = process.argv[2] || 'gis/blocks-atlas.png';
const mac = new qiniu.auth.digest.Mac(ak, sk);
const putPolicy = new qiniu.rs.PutPolicy({ scope: `${bucket}:${key}`, expires: 259200 });
const token = putPolicy.uploadToken(mac);

console.log(JSON.stringify({
  key,
  bucket,
  domain: env.QINIU_DOMAIN,
  uploadUrl: env.QINIU_UPLOAD_URL || 'https://up-as0.qiniup.com',
  token,
}));
