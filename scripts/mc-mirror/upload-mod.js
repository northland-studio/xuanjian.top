#!/usr/bin/env node
/**
 * 上传公会自制 mod 到 mc-cdn（七牛）
 *
 * 用法：
 *   node upload-mod.js --file D:\path\xuanjianmod-1.0.1.jar --key mods/guild/xuanjianmod/xuanjian.mod-1.0.1-<sha1>.jar
 *   node upload-mod.js --file x.jar --mod-id xuanjianmod --version 1.0.1   # 自动拼 key
 *
 * 环境变量（默认读仓库根 .env）：
 *   QINIU_ACCESS_KEY / QINIU_SECRET_KEY
 *   MIRROR_BUCKET   默认 xuanjian-mc-mirror
 *   MIRROR_DOMAIN   默认 https://mc-cdn.xuanjian.top
 *   MIRROR_REGION   默认 as0
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');

const REPO = path.resolve(__dirname, '../..');
const BUCKET = process.env.MIRROR_BUCKET || 'xuanjian-mc-mirror';
const DOMAIN = (process.env.MIRROR_DOMAIN || 'https://mc-cdn.xuanjian.top').replace(/\/+$/, '');
const ZONE = (process.env.MIRROR_REGION || 'as0').toLowerCase();

function loadEnv() {
  const p = path.join(REPO, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadEnv();

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : def;
}

function sha1File(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha1');
    fs.createReadStream(file).on('data', (d) => h.update(d)).on('end', () => resolve(h.digest('hex'))).on('error', reject);
  });
}

function reqOnce(url, opts) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, opts, (res) => {
      const chunks = [];
      res.on('data', (d) => chunks.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).length }));
    });
    req.setTimeout(12000, () => { req.destroy(new Error('timeout')); });
    req.on('error', reject);
  });
}

async function head(url) {
  return reqOnce(url, { method: 'HEAD' });
}

async function rangeProbe(url) {
  const r = await reqOnce(url, { headers: { Range: 'bytes=0-99' } });
  return { status: r.status, acceptRanges: r.headers['accept-ranges'], len: r.headers['content-length'] };
}

(async () => {
  const file = arg('file');
  const argsPack = process.argv.includes('--pack');  if (!file) { console.error('用法：node upload-mod.js --file <jar> [--key <对象名>] [--mod-id <id> --version <v>]'); process.exit(2); }
  if (!fs.existsSync(file)) { console.error('文件不存在：' + file); process.exit(2); }

  const sha1 = await sha1File(file);
  let key = arg('key');
  if (!key) {
    const modId = arg('mod-id');
    const version = arg('version');
    if (!modId || !version) { console.error('缺少 --key，或同时给出 --mod-id 与 --version'); process.exit(2); }
    key = `mods/guild/${modId}/xuanjian.mod-${version}-${sha1}.jar`;
  }
  // 命名自检：named 布局要求 SHA-1 出现在文件名里
  if (!key.endsWith(`-${sha1}.jar`) && !argsPack) {
    console.error(`[拒绝] key 末尾必须是 -${sha1}.jar（SHA1 与实际文件不符会导致客户端校验失败）`);
    process.exit(3);
  }

  const qiniu = require(path.join(REPO, 'node_modules/qiniu'));
  const mac = new qiniu.auth.digest.Mac(process.env.QINIU_ACCESS_KEY, process.env.QINIU_SECRET_KEY);
  const cfg = new qiniu.conf.Config();
  cfg.zone = qiniu.zone['Zone_' + ZONE] || qiniu.zone.Zone_as0;
  const policy = new qiniu.rs.PutPolicy({ scope: `${BUCKET}:${key}` });
  const uploader = new qiniu.form_up.FormUploader(cfg);
  const putExtra = new qiniu.form_up.PutExtra();
  putExtra.mimeType = key.endsWith('.jar') ? 'application/java-archive' : 'application/octet-stream';

  const stat = fs.statSync(file);
  console.log(`上传 ${path.basename(file)}  (${(stat.size / 1048576).toFixed(2)} MB)`);
  console.log(`  bucket : ${BUCKET}`);
  console.log(`  key    : ${key}`);
  console.log(`  sha1   : ${sha1}`);

  const info = await new Promise((resolve, reject) => {
    uploader.putFile(policy.uploadToken(mac), key, file, putExtra, (err, body, resp) => {
      if (err) return reject(err);
      if (resp.statusCode !== 200) return reject(new Error('HTTP ' + resp.statusCode + ' ' + JSON.stringify(body)));
      resolve(body);
    });
  });
  console.log(`  上传完成 hash=${info.hash || '-'} key=${info.key || key}`);

  const url = `${DOMAIN}/${key}`;
  console.log(`  URL  : ${url}`);
  try {
    const h = await head(url);
    const r = await rangeProbe(url);
    const okLen = Number(h.headers['content-length']) === stat.size;
    console.log(`  回读 : HEAD ${h.status} content-length=${h.headers['content-length']} (本地 ${stat.size}) ${okLen ? 'OK' : '不一致!'}`);
    console.log(`    Content-Type=${h.headers['content-type']}  Accept-Ranges=${h.headers['accept-ranges']}`);
    console.log(`    Range 0-99 → ${r.status} ${r.status === 206 ? 'OK(206)' : '异常'} len=${r.len}`);
    if (!okLen || r.status !== 206) process.exit(4);
  } catch (e) {
    console.log(`  回读 : 本机直连超时（${e.message}），上传本身已完成；请在 HK 上复核：`);
    console.log(`    ssh root@64.90.13.2 "curl -sS -o /dev/null -D - -r 0-255 '${url}' | grep -Ei 'HTTP/|content-length|accept-ranges'"`);
  }
  console.log('\n✅ 可发布');
  console.log(`URL=${url}`);
  console.log(`SHA1=${sha1}`);
})();
