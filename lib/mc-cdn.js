/**
 * mc-cdn 辅助：把「启动器整合包清单」发布到 mc-cdn 的七牛桶并刷新缓存
 *
 * 与主站桶分开：主站桶存图片/投影（QINIU_BUCKET），mc-cdn 桶存镜像与整合包。
 * 这里只做两件事：
 *  1) 服务端直接上传一个小 JSON（index.json）到 mc-cdn 桶
 *  2) 调七牛 CDN 刷新该 URL（mc-cdn 的 cache-control 是 1 年，不刷就永远读旧清单）
 *
 * 失败一律抛出带可读原因的异常，由路由转成 500 + 明确提示；
 * 绝不静默失败——清单没发出去而界面显示成功是最坏的结果。
 */
const qiniuSdk = require('qiniu');

const BUCKET = process.env.MC_CDN_BUCKET || 'xuanjian-mc-mirror';
const DOMAIN = (process.env.MC_CDN_DOMAIN || 'https://mc-cdn.xuanjian.top').replace(/\/+$/, '');

function mac() {
    const ak = process.env.QINIU_ACCESS_KEY || '';
    const sk = process.env.QINIU_SECRET_KEY || '';
    if (!ak || !sk) throw new Error('七牛凭证缺失（QINIU_ACCESS_KEY / QINIU_SECRET_KEY）');
    return new qiniuSdk.auth.digest.Mac(ak, sk);
}

function config() {
    const cfg = new qiniuSdk.conf.Config();
    cfg.zone = qiniuSdk.zone.Zone_as0;
    cfg.useHttpsDomain = true;
    cfg.useCdnDomain = false;
    return cfg;
}

/** 上传一个 Buffer 到 mc-cdn 桶 */
function uploadBuffer(key, buffer, contentType) {
    const m = mac();
    const cfg = config();
    const putPolicy = new qiniuSdk.rs.PutPolicy({
        scope: `${BUCKET}:${key}`,
        expires: 3600,
        insertOnly: 0
    });
    const uploadToken = putPolicy.uploadToken(m);
    const uploader = new qiniuSdk.form_up.FormUploader(cfg);
    const putExtra = new qiniuSdk.form_up.PutExtra();
    putExtra.mimeType = contentType || 'application/json';

    return new Promise((resolve, reject) => {
        // 七牛 SDK 的 putStream 只接受可读流（内部会调 stream.once），Buffer 直接传会抛
        // "stream.once is not a function"，所以先包一层 Readable。
        const stream = require('stream');
        const body = stream.Readable.from([buffer]);
        uploader.putStream(uploadToken, key, body, putExtra, (err, respBody, info) => {
            if (err) return reject(new Error(`上传到 mc-cdn 失败：${err.message || err}`));
            if (!info || info.statusCode !== 200) {
                return reject(new Error(`上传到 mc-cdn 失败：HTTP ${info && info.statusCode}`));
            }
            resolve({ key, url: `${DOMAIN}/${key}`, etag: respBody && respBody.hash });
        });
    });
}

/** 刷新 mc-cdn 的 URL 缓存 */
function refreshUrls(urls) {
    const m = mac();
    const manager = new qiniuSdk.cdn.CdnManager(m);
    return new Promise((resolve, reject) => {
        manager.refreshUrls(urls, (err, body, info) => {
            if (err) return reject(new Error(`刷新 CDN 缓存失败：${err.message || err}`));
            if (!info || info.statusCode !== 200) {
                return reject(new Error(`刷新 CDN 缓存失败：HTTP ${info && info.statusCode}`));
            }
            resolve(body);
        });
    });
}

/**
 * 发布启动器清单到 mods/packs/index.json
 * @param {object} manifest PCL 可解析的清单（{ packs: [...] }）
 */
async function publishPackIndex(manifest) {
    const key = 'mods/packs/index.json';
    const json = JSON.stringify(manifest, null, 2);
    const buf = Buffer.from(json, 'utf8');
    const up = await uploadBuffer(key, buf, 'application/json');
    const url = `${DOMAIN}/${key}`;
    // 刷新失败要向上报，否则运营会以为已生效
    const refresh = await refreshUrls([url]);
    return { ...up, url, bytes: buf.length, refresh };
}

module.exports = {
    BUCKET,
    DOMAIN,
    uploadBuffer,
    refreshUrls,
    publishPackIndex
};
