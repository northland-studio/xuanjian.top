/**
 * 直接上传 GIS 图集到七牛（官方 SDK，form_up）
 * 用法: node scripts/gis-upload-atlas.js <本地文件> <远端 key>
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

const local = process.argv[2];
const key = process.argv[3];
if (!local || !key) {
  console.error('用法: node scripts/gis-upload-atlas.js <本地文件> <远端 key>');
  process.exit(1);
}
if (!fs.existsSync(local)) {
  console.error('文件不存在:', local);
  process.exit(1);
}

const mac = new qiniu.auth.digest.Mac(env.QINIU_ACCESS_KEY, env.QINIU_SECRET_KEY);
const putPolicy = new qiniu.rs.PutPolicy({ scope: `${env.QINIU_BUCKET}:${key}`, expires: 259200 });
const token = putPolicy.uploadToken(mac);

const config = new qiniu.conf.Config();
// 区域：先用自动查询，失败再回落到 as0
config.zone = qiniu.zone.Zone_as0;
const formUploader = new qiniu.form_up.FormUploader(config);
const putExtra = new qiniu.form_up.PutExtra();

formUploader.putFile(token, key, local, putExtra, (err, body, info) => {
  if (err) {
    console.error('上传失败:', err.message || err);
    process.exit(2);
  }
  console.log('status:', info.statusCode);
  console.log('body:', JSON.stringify(body));
  if (info.statusCode === 200 && body && body.key) {
    console.log('URL:', `${env.QINIU_DOMAIN}/${body.key}`);
  }
});
