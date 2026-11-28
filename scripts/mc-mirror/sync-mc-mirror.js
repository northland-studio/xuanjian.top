/**
 * Mojang → 七牛 原版 Minecraft 文件同步
 *
 * 用法：node sync-mc-mirror.js [版本号 ...]
 *   例：node sync-mc-mirror.js 26.3 1.20.1
 *
 * 环境变量（读 /var/www/xuanjian-guild/.env）：
 *   QINIU_ACCESS_KEY / QINIU_SECRET_KEY
 *   MIRROR_BUCKET   默认 xuanjian-mc-mirror
 *   MIRROR_DOMAIN   默认 https://mc-cdn.xuanjian.top
 *   MIRROR_REGION   默认 as0（东南亚）
 *
 * 产物结构（BMCLAPI 兼容）：
 *   mc/game/version_manifest_v2.json
 *   version/<id>/json
 *   version/<id>/client
 *   version/<id>/<logConfigId>
 *   maven/<maven path>
 *   assets/indexes/<assetIndexId>.json
 *   assets/<sha1前2位>/<sha1>
 *
 * 特性：断点续传（已存在且大小一致则跳过）、失败重试、并发上传、manifest 最后上传。
 */
const fs = require('node:fs');
const path = require('node:path');
const https = require('node:https');

const APP = process.env.APP_DIR || '/var/www/xuanjian-guild';
// 依赖目录：默认跟随 APP_DIR，可用 MIRROR_NODE_MODULES 单独指定（GUI 部署时用）
const NODE_MODULES = process.env.MIRROR_NODE_MODULES || path.join(APP, 'node_modules');
require(path.join(NODE_MODULES, 'dotenv')).config({ path: path.join(APP, '.env'), quiet: true });
const qiniu = require(path.join(NODE_MODULES, 'qiniu'));

const BUCKET = process.env.MIRROR_BUCKET || 'xuanjian-mc-mirror';
const DOMAIN = (process.env.MIRROR_DOMAIN || 'https://mc-cdn.xuanjian.top').replace(/\/+$/, '');
const ZONE = (process.env.MIRROR_REGION || 'as0').toLowerCase();
const CACHE = process.env.MIRROR_CACHE || '/root/mc-mirror-cache';
const CONCURRENCY = Number(process.env.MIRROR_CONCURRENCY || 10);

const mac = new qiniu.auth.digest.Mac(process.env.QINIU_ACCESS_KEY, process.env.QINIU_SECRET_KEY);
const cfg = new qiniu.conf.Config();
cfg.zone = qiniu.zone['Zone_' + ZONE] || qiniu.zone.Zone_as0;
const putPolicy = new qiniu.rs.PutPolicy({ scope: BUCKET });
const formUploader = new qiniu.form_up.FormUploader(cfg);
const bucketManager = new qiniu.rs.BucketManager(mac, cfg);
const putExtra = new qiniu.form_up.PutExtra();

fs.mkdirSync(CACHE, { recursive: true });

/* ---------- 基础工具 ---------- */
function httpGet(url, { redirect = 0 } = {}) {
    return new Promise((resolve, reject) => {
        https.get(url, { headers: { 'User-Agent': 'xuanjian-mirror/1.0' }, timeout: 60000 }, (res) => {
            if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirect < 5) {
                res.resume();
                return resolve(httpGet(res.headers.location, { redirect: redirect + 1 }));
            }
            if (res.statusCode !== 200) {
                res.resume();
                return reject(new Error('HTTP ' + res.statusCode + ' ' + url));
            }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks)));
        }).on('timeout', function () { this.destroy(new Error('timeout ' + url)); }).on('error', reject);
    });
}

async function fetchJson(url) {
    return JSON.parse((await httpGet(url)).toString('utf8'));
}

function objExists(key, size) {
    return new Promise((resolve) => {
        bucketManager.stat(BUCKET, key, (err, body, info) => {
            if (err || info.statusCode !== 200) return resolve(false);
            resolve(Number(body.fsize) === Number(size));
        });
    });
}

const UPLOAD_HOST = (process.env.MIRROR_UPLOAD_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '');

/** 版本清单写两份：根路径给自定义启动器，mc/game 给标准客户端布局 */
const MF_KEYS = ['version_manifest.json', 'mc/game/version_manifest_v2.json'];

/** 列出 bucket 指定前缀下全部 key（分页） */
function listAllKeys(prefix) {
    return new Promise((resolve) => {
        let marker = '';
        const items = [];
        const step = () => {
            bucketManager.listPrefix(BUCKET, { prefix, marker, limit: 1000 }, (err, body) => {
                if (err) return resolve(items);
                (body.items || []).forEach((it) => items.push(it.key));
                if (!body.isEOF && body.marker) { marker = body.marker; step(); }
                else resolve(items);
            });
        };
        step();
    });
}

/** 合并「bucket 已有版本 + 本次同步版本」生成本地清单 */
async function buildManifest(mirroredList, officialManifest) {
    const off = new Map((officialManifest.versions || []).map((v) => [v.id, v]));
    const keys = await listAllKeys('version/');
    const ids = new Set(keys.map((k) => k.split('/')[1]).filter(Boolean));
    mirroredList.forEach((m) => ids.add(m.id));

    const entries = new Map();
    for (const m of mirroredList) {
        const o = off.get(m.id) || {};
        entries.set(m.id, {
            id: m.id,
            type: m.type || o.type || 'release',
            releaseTime: m.releaseTime || o.releaseTime || ''
        });
    }
    for (const id of ids) {
        if (entries.has(id)) continue;
        let meta = off.get(id);
        if (!meta) {
            try {
                const vj = await fetchJson(`${DOMAIN}/version/${id}/json`);
                meta = { id, type: vj.type || 'release', releaseTime: vj.releaseTime || '' };
            } catch {
                meta = { id, type: 'release', releaseTime: '' };
            }
        }
        entries.set(id, { id, type: meta.type || 'release', releaseTime: meta.releaseTime || '' });
    }

    const versions = [...entries.values()]
        .map((e) => ({ id: e.id, type: e.type, releaseTime: e.releaseTime, url: `${DOMAIN}/version/${e.id}/json` }))
        .sort((a, b) => String(b.releaseTime).localeCompare(String(a.releaseTime)));
    const releases = versions.filter((v) => v.type === 'release');
    const snaps = versions.filter((v) => v.type === 'snapshot');
    return {
        latest: {
            release: (releases[0] || versions[0]).id,
            snapshot: (snaps[0] || releases[0] || versions[0]).id
        },
        versions
    };
}

/** 直传加速域名（fetch multipart），未配置则回退到 SDK */
async function uploadViaHost(key, buf, mime) {
    const token = new qiniu.rs.PutPolicy({ scope: `${BUCKET}:${key}` }).uploadToken(mac);
    const fd = new FormData();
    fd.append('token', token);
    fd.append('key', key);
    fd.append('file', new Blob([buf], { type: mime || 'application/octet-stream' }), 'blob.bin');
    const res = await fetch('https://' + UPLOAD_HOST + '/', { method: 'POST', body: fd });
    if (res.status !== 200) throw new Error('upload ' + res.status + ' ' + (await res.text()).slice(0, 150));
    return true;
}

function uploadBuffer(key, buf, mime) {
    if (UPLOAD_HOST) return uploadViaHost(key, buf, mime);
    return new Promise((resolve, reject) => {
        const token = new qiniu.rs.PutPolicy({ scope: `${BUCKET}:${key}` }).uploadToken(mac);
        const extra = new qiniu.form_up.PutExtra();
        if (mime) extra.mimeType = mime;
        formUploader.put(token, key, buf, extra, (err, body, info) => {
            if (err) return reject(err);
            if (info.statusCode === 200) return resolve(body);
            reject(new Error('upload ' + info.statusCode + ' ' + JSON.stringify(body).slice(0, 200)));
        });
    });
}

let stats = { skip: 0, upload: 0, fail: 0, bytes: 0 };
const failed = [];

/* ---------- 结构化进度行（GUI 解析用；前缀 \x01P，人类可读日志不受影响） ---------- */
const PROGRESS = process.env.MIRROR_PROGRESS === '1';
const stage = { version: '', name: '', total: 0, done: 0, bytes: 0, startedAt: 0 };

function emit(ev) {
    if (!PROGRESS) return;
    try { process.stdout.write('\x01P' + JSON.stringify(ev) + '\n'); } catch { /* 忽略管道关闭 */ }
}
function snap() {
    return { upload: stats.upload, skip: stats.skip, fail: stats.fail, bytes: stats.bytes };
}
function beginStage(version, name, total) {
    stage.version = version; stage.name = name; stage.total = total; stage.done = 0;
    stage.bytes = 0; stage.startedAt = Date.now();
    emit({ ev: 'stage', version, name, total, stats: snap() });
}
function tick(result, key, bytes, error) {
    stage.done++;
    stage.bytes += bytes || 0;
    emit({
        ev: 'file', version: stage.version, stage: stage.name, key, result,
        bytes: bytes || 0, error: error || null,
        done: stage.done, total: stage.total, stats: snap()
    });
}

/** 下载 + 上传单文件（带重试与跳过） */
async function syncFile(key, url, { mime, size } = {}) {
    for (let attempt = 1; attempt <= 5; attempt++) {
        try {
            if (size && (await objExists(key, size))) { stats.skip++; tick('skip', key, 0); return; }
            const buf = await httpGet(url);
            await uploadBuffer(key, buf, mime);
            stats.upload++;
            stats.bytes += buf.length;
            tick('upload', key, buf.length);
            if (stats.upload % 20 === 0) console.log('  … 已上传 ' + stats.upload + '，跳过 ' + stats.skip + '，失败 ' + stats.fail);
            return;
        } catch (e) {
            if (attempt === 5) {
                stats.fail++; failed.push({ key, url, error: e.message });
                tick('fail', key, 0, e.message);
                console.error('  ✗ ' + key + ' : ' + e.message);
            } else await new Promise((r) => setTimeout(r, 500 * attempt));
        }
    }
}

/** 并发池 */
async function runPool(tasks, concurrency = CONCURRENCY) {
    let i = 0;
    const workers = Array.from({ length: concurrency }, async () => {
        while (i < tasks.length) {
            const t = tasks[i++];
            await t();
        }
    });
    await Promise.all(workers);
}

/* ---------- 主流程 ---------- */
async function syncVersion(id) {
    console.log('\n===== 版本 ' + id + ' =====');
    const manifest = JSON.parse((await httpGet('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json')).toString('utf8'));
    const entry = manifest.versions.find((v) => v.id === id);
    if (!entry) throw new Error('Mojang 清单中找不到版本 ' + id);
    console.log('  version json: ' + entry.url);

    const vj = await fetchJson(entry.url);
    const tasks = [];

    // 1. client jar
    if (vj.downloads && vj.downloads.client) {
        const c = vj.downloads.client;
        vj.downloads.client.url = `${DOMAIN}/version/${id}/client`;
        tasks.push(() => syncFile(`version/${id}/client`, c.url_original || c.url.replace(DOMAIN, 'https://piston-data.mojang.com'), { size: c.size, mime: 'application/java-archive' }));
    }
    // 注意：上面先把 url 改写了，取原地址要提前保存
    return { vj, entry, tasks };
}

async function main() {
    const versions = process.argv.slice(2);
    if (!versions.length) {
        console.error('用法：node sync-mc-mirror.js <版本号> [版本号...]');
        process.exit(2);
    }
    console.log('bucket=' + BUCKET + '  domain=' + DOMAIN + '  concurrency=' + CONCURRENCY);
    emit({ ev: 'start', versions, bucket: BUCKET, domain: DOMAIN, concurrency: CONCURRENCY, uploadHost: UPLOAD_HOST || null, at: Date.now() });

    const manifest = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    const mirrored = [];

    for (const id of versions) {
        const entry = manifest.versions.find((v) => v.id === id);
        if (!entry) throw new Error('找不到版本 ' + id);
        console.log('\n===== ' + id + ' =====');
        emit({ ev: 'version', version: id, type: entry.type, releaseTime: entry.releaseTime });
        const vj = await fetchJson(entry.url);

        const tasks = [];

        // client jar
        if (vj.downloads && vj.downloads.client) {
            const src = vj.downloads.client.url;
            const size = vj.downloads.client.size;
            tasks.push(() => syncFile(`version/${id}/client`, src, { size, mime: 'application/java-archive' }));
            vj.downloads.client.url = `${DOMAIN}/version/${id}/client`;
        }
        // server jar（可选，有就同步）
        if (vj.downloads && vj.downloads.server) {
            const src = vj.downloads.server.url;
            const size = vj.downloads.server.size;
            tasks.push(() => syncFile(`version/${id}/server`, src, { size, mime: 'application/java-archive' }));
            vj.downloads.server.url = `${DOMAIN}/version/${id}/server`;
        }

        // libraries
        for (const lib of vj.libraries || []) {
            const d = lib.downloads || {};
            const items = [];
            if (d.artifact && d.artifact.path && d.artifact.url) items.push(d.artifact);
            for (const c of Object.values(d.classifiers || {})) if (c.path && c.url) items.push(c);
            for (const it of items) {
                const src = it.url;
                const size = it.size;
                const key = `maven/${it.path}`;
                tasks.push(() => syncFile(key, src, { size, mime: 'application/java-archive' }));
                it.url = `${DOMAIN}/${key}`;
            }
        }

        // asset index
        const ai = vj.assetIndex;
        let assetIndexJson = null;
        if (ai && ai.url) {
            assetIndexJson = await fetchJson(ai.url);
            const idxKey = `assets/indexes/${ai.id}.json`;
            const idxBuf = Buffer.from(JSON.stringify(assetIndexJson));
            tasks.push(async () => {
                try { await uploadBuffer(idxKey, idxBuf, 'application/json'); stats.upload++; stats.bytes += idxBuf.length; tick('upload', idxKey, idxBuf.length); }
                catch (e) { stats.fail++; failed.push({ key: idxKey, error: e.message }); tick('fail', idxKey, 0, e.message); }
            });
            ai.url = `${DOMAIN}/${idxKey}`;
        }

        // logging config
        const logFile = vj.logging && vj.logging.client && vj.logging.client.file;
        if (logFile && logFile.url) {
            const src = logFile.url;
            const key = `version/${id}/${logFile.id}`;
            tasks.push(() => syncFile(key, src, { size: logFile.size }));
            logFile.url = `${DOMAIN}/${key}`;
        }

        // 预估本版本总文件数（GUI 需要固定分母，否则进度百分比会回退）
        const assetHashes = assetIndexJson && assetIndexJson.objects
            ? [...new Set(Object.values(assetIndexJson.objects).map((o) => o.hash))]
            : [];
        emit({
            ev: 'plan', version: id,
            resources: tasks.length, assets: assetHashes.length,
            total: tasks.length + 1 + assetHashes.length
        });

        // 先传本版本资源
        beginStage(id, 'resources', tasks.length);
        await runPool(tasks);
        console.log('  资源: 上传 ' + stats.upload + ' / 跳过 ' + stats.skip + ' / 失败 ' + stats.fail);

        // 版本 json（改写后）
        const vjKey = `version/${id}/json`;
        const vjBuf = Buffer.from(JSON.stringify(vj, null, 2));
        beginStage(id, 'version-json', 1);
        await uploadBuffer(vjKey, vjBuf, 'application/json');
        tick('upload', vjKey, vjBuf.length);
        console.log('  ✓ ' + vjKey);

        // assets 对象
        if (assetHashes.length) {
            const hashes = assetHashes;
            console.log('  assets 对象: ' + hashes.length + ' 个（开始并发上传）');
            beginStage(id, 'assets', hashes.length);
            const assetTasks = hashes.map((h) => async () => {
                const key = `assets/${h.slice(0, 2)}/${h}`;
                const url = `https://resources.download.minecraft.net/${h.slice(0, 2)}/${h}`;
                await syncFile(key, url, {});
            });
            await runPool(assetTasks);
            console.log('  资源+assets: 上传 ' + stats.upload + ' / 跳过 ' + stats.skip + ' / 失败 ' + stats.fail);
        }

        emit({ ev: 'version-done', version: id, stats: snap() });

        mirrored.push({
            id,
            type: entry.type,
            releaseTime: entry.releaseTime,
            url: `${DOMAIN}/version/${id}/json`
        });
    }

    // 自建版本清单：合并 bucket 里已镜像的全部版本，避免单版本同步把清单截断
    const outManifest = await buildManifest(mirrored, manifest);
    const mfBuf = Buffer.from(JSON.stringify(outManifest, null, 2));
    beginStage('*', 'manifest', 2);
    for (const mfKey of MF_KEYS) {
        await uploadBuffer(mfKey, mfBuf, 'application/json');
        tick('upload', mfKey, mfBuf.length);
        console.log('\n✓ ' + mfKey + '（' + outManifest.versions.length + ' 个版本，latest=' + outManifest.latest.release + '）');
    }

    console.log('\n===== 完成 =====');
    console.log('  上传 ' + stats.upload + ' 个文件，跳过 ' + stats.skip + ' 个，失败 ' + stats.fail + ' 个');
    console.log('  总流量 ' + (stats.bytes / 1024 / 1024).toFixed(1) + ' MB');
    if (failed.length) {
        fs.writeFileSync('/root/mc-mirror-failed.json', JSON.stringify(failed, null, 2));
        console.log('  失败清单已写入 /root/mc-mirror-failed.json（重跑即可续传）');
    }
    emit({ ev: 'done', code: stats.fail ? 1 : 0, stats: snap(), failed: failed.slice(0, 500), versions: mirrored.map((m) => m.id) });
    process.exit(stats.fail ? 1 : 0);
}

main().catch((e) => {
    console.error('同步失败：' + (e && e.stack ? e.stack : e));
    emit({ ev: 'error', message: String(e && e.message ? e.message : e), stats: snap() });
    process.exit(1);
});
