#!/usr/bin/env node
/**
 * 刷新 mc-cdn 上被覆盖过的对象缓存（例如 mods/packs/index.json）。
 * 版本化文件名（...-<sha1>.mrpack）不需要刷新；同名覆盖的文件必须刷新。
 *
 * 用法：
 *   node purge-cdn.js https://mc-cdn.xuanjian.top/mods/packs/index.json
 *   node purge-cdn.js --dir https://mc-cdn.xuanjian.top/mods/packs/
 */
const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '../..');
function loadEnv() {
  const p = path.join(REPO, '.env');
  if (!fs.existsSync(p)) return;
  for (const line of fs.readFileSync(p, 'utf8').split(/\r?\n/)) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
  }
}
loadEnv();

const qiniu = require(path.join(REPO, 'node_modules/qiniu'));
const mac = new qiniu.auth.digest.Mac(process.env.QINIU_ACCESS_KEY, process.env.QINIU_SECRET_KEY);
const mgr = new qiniu.cdn.CdnManager(mac);

const args = process.argv.slice(2);
const urls = args.filter((a) => /^https?:\/\//.test(a));
const dirs = args.filter((a) => a.startsWith('--dir')).map((_, i) => args[args.indexOf('--dir') + 1 + i]).slice(0, 1);
const refreshDirs = args.reduce((acc, a, i) => (a === '--dir' && args[i + 1] ? acc.concat(args[i + 1]) : acc), []);

(async () => {
  if (!urls.length && !refreshDirs.length) {
    console.error('用法：node purge-cdn.js <url...> [--dir <url前缀>]');
    process.exit(2);
  }
  const run = (fn, list, label) => new Promise((resolve) => {
    if (!list.length) return resolve();
    fn(list, (err, body) => {
      if (err) { console.error(`[${label}] 失败：${err.message || err}`); return resolve(); }
      console.log(`[${label}]`, JSON.stringify(body));
      resolve();
    });
  });
  await run(mgr.refreshUrls.bind(mgr), urls, 'refreshUrls');
  await run(mgr.refreshDirs.bind(mgr), refreshDirs, 'refreshDirs');
  console.log('提示：刷新通常 1 分钟内全网生效；可在七牛控制台「CDN → 刷新预热」查看进度。');
})();
