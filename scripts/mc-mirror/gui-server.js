/**
 * 本地 Web GUI：原版 Minecraft 镜像同步进度面板（部署版：带访问 token 拦截）
 *
 * 用法：
 *   node gui-server.js                       → http://0.0.0.0:8790/?token=<TOKEN>
 *   MC_GUI_HOST=127.0.0.1 MC_GUI_PORT=8790 node gui-server.js
 *
 * 环境变量：
 *   MC_GUI_TOKEN        访问 token（必填，否则拒绝启动）；也可用 MC_GUI_TOKEN_FILE 指定文件
 *   MC_GUI_HOST         监听地址，默认 127.0.0.1（由 nginx 反代）
 *   MC_GUI_PORT         监听端口，默认 8790
 *   MC_GUI_BASE         URL 前缀，默认 /mc-mirror-sync（nginx 里用 location /mc-mirror-sync/）
 *   MC_GUI_HTTPS        =1 时 cookie 带 Secure
 *   MC_GUI_TRUST_PROXY  =1 时信任 X-Forwarded-For（nginx 反代时日志里记真实 IP）
 *   MC_GUI_MAX_FAIL     同一 IP 连续输错次数上限（默认 8）
 *   MC_GUI_FAIL_WINDOW   失败计数窗口秒数（默认 900）
 *   MIRROR_NODE_MODULES  qiniu/dotenv 所在 node_modules（默认 <本目录>/node_modules）
 *   APP_DIR              .env 所在目录（默认 /opt/mc-mirror-sync）
 *   QINIU_ACCESS_KEY / QINIU_SECRET_KEY / MIRROR_BUCKET / MIRROR_DOMAIN / MIRROR_REGION / MIRROR_UPLOAD_HOST
 *
 * 鉴权模型：
 *   1) 打开 BASE/?token=xxx（或直接访问 BASE/ 后在页面登录框输入 token，或 HTTP Basic）
 *   2) 校验通过后下发 HttpOnly cookie（HMAC 签名，SECRET 由 token 派生），有效期 12 小时
 *   3) 除 /api/login、/api/ping 外，所有 /api/* 都必须带有效 cookie；未登录访问页面返回登录页
 *   4) 同一 IP 连续失败过多会被临时封禁
 */
const http = require('node:http');
const https = require('node:https');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.MC_GUI_PORT || 8790);
const HOST = process.env.MC_GUI_HOST || '127.0.0.1';
const BASE = ('/' + (process.env.MC_GUI_BASE || '/mc-mirror-sync').replace(/^\/+|\/+$/g, '')).replace(/^\/$/, '');
const HTTPS_ON = process.env.MC_GUI_HTTPS === '1';
const TRUST_PROXY = process.env.MC_GUI_TRUST_PROXY === '1';
const SYNC = process.env.MIRROR_SYNC_SCRIPT || path.join(__dirname, 'sync-mc-mirror.js');
const PRESET = [
    '26.3', '26.2', '26.1.2', '1.21.11', '1.21.10', '1.21.1',
    '1.20.4', '1.20.1', '1.18.2', '1.16.5', '1.12.2', '1.9', '1.8.9', '1.7.10'
];

/* ---------- .env 加载（服务器部署时把七牛密钥放在同目录 .env） ---------- */
(function loadDotEnv() {
    const candidates = [
        process.env.MC_GUI_ENV_FILE,
        path.join(__dirname, '.env'),
        process.env.APP_DIR ? path.join(process.env.APP_DIR, '.env') : null,
        '/var/www/xuanjian-guild/.env'
    ].filter(Boolean);
    for (const file of candidates) {
        let text;
        try { text = fs.readFileSync(file, 'utf8'); } catch { continue; }
        for (const raw of text.split('\n')) {
            const line = raw.trim();
            if (!line || line.startsWith('#')) continue;
            const i = line.indexOf('=');
            if (i <= 0) continue;
            const k = line.slice(0, i).trim();
            let v = line.slice(i + 1).trim();
            if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
            if (process.env[k] === undefined) process.env[k] = v;
        }
        break;
    }
})();

/* ---------- token ---------- */
function readToken() {
    let t = process.env.MC_GUI_TOKEN || '';
    if (!t && process.env.MC_GUI_TOKEN_FILE) {
        try { t = fs.readFileSync(process.env.MC_GUI_TOKEN_FILE, 'utf8').trim(); } catch { /* 忽略 */ }
    }
    return t.trim();
}
const TOKEN = readToken();
if (TOKEN.length < 8) {
    console.error('未配置访问 token：请设置 MC_GUI_TOKEN（至少 8 位）或 MC_GUI_TOKEN_FILE。');
    process.exit(1);
}
const SECRET = crypto.createHash('sha256').update('mc-gui|' + TOKEN).digest();
const COOKIE_NAME = 'mc_gui';
const SESSION_TTL = 12 * 3600 * 1000;
const MAX_FAIL = Number(process.env.MC_GUI_MAX_FAIL || 8);
const FAIL_WINDOW = Number(process.env.MC_GUI_FAIL_WINDOW || 900) * 1000;

function safeEqual(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    if (ba.length !== bb.length) return false;
    return crypto.timingSafeEqual(ba, bb);
}
function sign(payload) {
    return crypto.createHmac('sha256', SECRET).update(payload).digest('base64url');
}
function issueSession(ip) {
    const payload = Buffer.from(JSON.stringify({ ip, exp: Date.now() + SESSION_TTL })).toString('base64url');
    return payload + '.' + sign(payload);
}
function verifySession(cookie) {
    if (!cookie || typeof cookie !== 'string') return null;
    const i = cookie.lastIndexOf('.');
    if (i <= 0) return null;
    const payload = cookie.slice(0, i);
    const sig = cookie.slice(i + 1);
    if (!safeEqual(sig, sign(payload))) return null;
    let data;
    try { data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
    if (!data || !data.exp || data.exp < Date.now()) return null;
    return data;
}

/* ---------- 登录失败限速 ---------- */
const fails = new Map(); // ip -> {n, first}
function failCount(ip) {
    const f = fails.get(ip);
    if (!f) return 0;
    if (Date.now() - f.first > FAIL_WINDOW) { fails.delete(ip); return 0; }
    return f.n;
}
function addFail(ip) {
    const f = fails.get(ip);
    if (!f || Date.now() - f.first > FAIL_WINDOW) fails.set(ip, { n: 1, first: Date.now() });
    else f.n++;
}

/* ---------- 工具 ---------- */
function clientIp(req) {
    if (TRUST_PROXY) {
        const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
        if (xff) return xff;
        const xr = req.headers['x-real-ip'];
        if (xr) return String(xr).trim();
    }
    return req.socket.remoteAddress || 'unknown';
}
function parseCookies(req) {
    const out = {};
    const raw = req.headers.cookie;
    if (!raw) return out;
    for (const part of String(raw).split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    }
    return out;
}
function cookieAttrs(req) {
    // 公网走 HTTPS 时由 nginx 传 X-Forwarded-Proto=https；本地/HTTP 直连则不带 Secure，
    // 避免浏览器在非安全上下文下丢弃 cookie
    const proto = TRUST_PROXY ? String((req && req.headers['x-forwarded-proto']) || '').toLowerCase() : '';
    const secure = proto === 'https,https' || proto.split(',')[0].trim() === 'https';
    const useSecure = HTTPS_ON && secure !== false && (TRUST_PROXY ? secure : true);
    return 'Path=' + BASE + '/; HttpOnly; SameSite=Lax' + (useSecure ? '; Secure' : '');
}
function sendJson(res, obj, code = 200) {
    const body = JSON.stringify(obj);
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Length': Buffer.byteLength(body) });
    res.end(body);
}
function sendText(res, code, text, headers = {}) {
    res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
    res.end(text);
}
function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function readBody(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (c) => {
            body += c;
            if (body.length > 1e6) req.destroy();
        });
        req.on('end', () => {
            try { resolve(JSON.parse(body || '{}')); } catch { resolve({}); }
        });
    });
}
function basicAuth(req) {
    const h = String(req.headers.authorization || '');
    if (!/^basic\s+/i.test(h)) return null;
    try {
        const dec = Buffer.from(h.replace(/^basic\s+/i, ''), 'base64').toString('utf8');
        const i = dec.indexOf(':');
        return i < 0 ? null : dec.slice(i + 1);
    } catch { return null; }
}

/* ---------- 状态 ---------- */
function baseState() {
    return {
        running: false,
        phase: 'idle',              // idle | running | done | error | stopped
        versions: [],               // [{id,status,stageName,stageDone,stageTotal,totalFiles,done,upload,skip,fail}]
        current: '',
        stageName: '',
        stageDone: 0,
        stageTotal: 0,
        upload: 0,
        skip: 0,
        fail: 0,
        bytes: 0,
        done: 0,
        total: 0,
        startedAt: 0,
        finishedAt: 0,
        filesPerSec: 0,
        bytesPerSec: 0,
        etaSec: null,
        concurrency: 24,
        pid: null,
        bucket: process.env.MIRROR_BUCKET || 'xuanjian-mc-mirror',
        domain: (process.env.MIRROR_DOMAIN || 'https://mc-cdn.xuanjian.top').replace(/\/+$/, ''),
        uploadHost: (process.env.MIRROR_UPLOAD_HOST || '').replace(/^https?:\/\//, '').replace(/\/+$/, '') || null,
        keyReady: Boolean(process.env.QINIU_ACCESS_KEY && process.env.QINIU_SECRET_KEY),
        syncScript: SYNC,
        lastError: null
    };
}

let state = baseState();
let child = null;
const logs = [];
const failedFiles = [];
const clients = new Set();   // {res}
const samples = [];

function log(line) {
    const item = { t: Date.now(), line };
    logs.push(item);
    if (logs.length > 4000) logs.shift();
    broadcast({ type: 'log', t: item.t, line });
}
function broadcast(payload) {
    const data = 'data: ' + JSON.stringify(payload) + '\n\n';
    for (const c of clients) {
        try { c.res.write(data); } catch { clients.delete(c); }
    }
}
function pushState() { broadcast({ type: 'state', state }); }

function versionRec(id) {
    let rec = state.versions.find((v) => v.id === id);
    if (!rec) {
        rec = blankRec(id);
        state.versions.push(rec);
    }
    return rec;
}
function blankRec(id) {
    return { id, status: 'pending', stageName: '', stageDone: 0, stageTotal: 0, totalFiles: 0, done: 0, upload: 0, skip: 0, fail: 0 };
}
function blankVersions(list) { return list.map(blankRec); }

function rateTick() {
    samples.push({ t: Date.now(), done: state.done, bytes: state.bytes });
    const cutoff = Date.now() - 10000;
    while (samples.length > 2 && samples[0].t < cutoff) samples.shift();
    if (samples.length >= 2) {
        const a = samples[0];
        const b = samples[samples.length - 1];
        const dt = (b.t - a.t) / 1000;
        if (dt > 0.5) {
            state.filesPerSec = Math.max(0, (b.done - a.done) / dt);
            state.bytesPerSec = Math.max(0, (b.bytes - a.bytes) / dt);
        }
    }
    const left = Math.max(0, state.total - state.done);
    state.etaSec = state.filesPerSec > 0.05 ? Math.round(left / state.filesPerSec) : null;
}

/** 解析 sync-mc-mirror.js 的结构化事件（\x01P + json） */
function handleEvent(ev) {
    switch (ev.ev) {
        case 'start': {
            state.versions = blankVersions(ev.versions || []);
            state.concurrency = ev.concurrency || state.concurrency;
            state.bucket = ev.bucket || state.bucket;
            state.domain = ev.domain || state.domain;
            state.uploadHost = ev.uploadHost || state.uploadHost;
            state.phase = 'running';
            pushState();
            break;
        }
        case 'plan': {
            const rec = versionRec(ev.version);
            if (!rec.totalFiles) {
                rec.totalFiles = ev.total || 0;
                state.total += rec.totalFiles;
            }
            pushState();
            break;
        }
        case 'stage': {
            state.current = ev.version;
            state.stageName = ev.name;
            state.stageDone = 0;
            state.stageTotal = ev.total || 0;
            const rec = versionRec(ev.version);
            rec.status = 'running';
            rec.stageName = ev.name;
            rec.stageDone = 0;
            rec.stageTotal = ev.total || 0;
            pushState();
            break;
        }
        case 'file': {
            state.done++;
            if (ev.stats) {
                state.upload = ev.stats.upload || 0;
                state.skip = ev.stats.skip || 0;
                state.fail = ev.stats.fail || 0;
                state.bytes = ev.stats.bytes || 0;
            }
            state.current = ev.version;
            state.stageName = ev.stage;
            state.stageDone = ev.done;
            state.stageTotal = ev.total;
            const rec = versionRec(ev.version);
            rec.status = 'running';
            rec.stageName = ev.stage;
            rec.stageDone = ev.done;
            rec.stageTotal = ev.total;
            rec.done = (rec.done || 0) + 1;
            if (ev.result === 'fail') {
                rec.fail++;
                failedFiles.push({ t: Date.now(), version: ev.version, key: ev.key, error: ev.error || '' });
                if (failedFiles.length > 500) failedFiles.shift();
                broadcast({ type: 'fail', key: ev.key, error: ev.error || '' });
            }
            rateTick();
            pushState();
            break;
        }
        case 'version-done':
            versionRec(ev.version).status = 'done';
            pushState();
            break;
        case 'done':
            state.phase = ev.code ? 'error' : 'done';
            state.finishedAt = Date.now();
            rateTick();
            pushState();
            break;
        case 'error':
            state.phase = 'error';
            state.lastError = ev.message || '未知错误';
            pushState();
            break;
    }
}

/** 纯文本日志兜底解析 */
function parseLegacy(line) {
    let m;
    if ((m = line.match(/^===== (.+) =====$/))) {
        if (m[1] === '完成') { state.phase = 'done'; state.finishedAt = Date.now(); }
        else { state.current = m[1]; versionRec(m[1]).status = 'running'; }
        pushState();
    } else if ((m = line.match(/assets 对象: (\d+) 个/))) {
        state.stageName = 'assets';
        state.stageDone = 0;
        state.stageTotal = +m[1];
        pushState();
    } else if ((m = line.match(/上传 (\d+) 个文件，跳过 (\d+) 个，失败 (\d+) 个/))) {
        state.upload = +m[1];
        state.skip = +m[2];
        state.fail = +m[3];
        state.phase = state.fail ? 'error' : 'done';
        state.finishedAt = Date.now();
        pushState();
    }
}

function onLine(raw) {
    const line = raw.replace(/\r$/, '');
    if (!line) return;
    if (line.charCodeAt(0) === 1 && line[1] === 'P') {
        let ev;
        try { ev = JSON.parse(line.slice(2)); } catch { return; }
        handleEvent(ev);
        return;
    }
    log(line);
    parseLegacy(line);
}

/* ---------- 启动 / 停止 ---------- */
function start(versions, concurrency) {
    if (state.running) return { error: '已有任务在跑' };
    const list = (versions || []).filter(Boolean);
    if (!list.length) return { error: '至少选一个版本' };
    if (!state.keyReady) return { error: '缺少 QINIU_ACCESS_KEY / QINIU_SECRET_KEY（检查 .env 或 systemd 环境变量）' };

    state = Object.assign(baseState(), {
        running: true,
        phase: 'running',
        versions: blankVersions(list),
        startedAt: Date.now(),
        concurrency: Number(concurrency) || 24
    });
    samples.length = 0;
    failedFiles.length = 0;
    pushState();

    const env = {
        ...process.env,
        MIRROR_PROGRESS: '1',
        MIRROR_CONCURRENCY: String(state.concurrency),
        MIRROR_CACHE: process.env.MIRROR_CACHE || path.join(process.env.TEMP || '/tmp', 'mc-mirror-cache')
    };
    if (!env.MIRROR_NODE_MODULES && process.env.MIRROR_NODE_MODULES === undefined) {
        env.MIRROR_NODE_MODULES = path.join(__dirname, 'node_modules');
    }
    try { fs.mkdirSync(env.MIRROR_CACHE, { recursive: true }); } catch { /* 忽略 */ }

    child = spawn(process.execPath, [SYNC, ...list], { env, cwd: path.dirname(SYNC) });
    state.pid = child.pid;

    const onData = (buf) => String(buf).split(/\r?\n/).forEach(onLine);
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => {
        state.running = false;
        state.phase = 'error';
        state.lastError = e.message;
        state.finishedAt = Date.now();
        log('启动子进程失败：' + e.message);
        pushState();
        child = null;
    });
    child.on('exit', (code, signal) => {
        const wasStopped = state.phase === 'stopped';
        state.running = false;
        state.finishedAt = Date.now();
        if (!wasStopped) state.phase = code === 0 ? 'done' : 'error';
        if (code !== 0 && !wasStopped) state.lastError = '同步进程退出 code=' + code + (signal ? ' signal=' + signal : '');
        log('进程退出，code=' + code + (signal ? '，signal=' + signal : ''));
        pushState();
        child = null;
    });
    return { ok: true };
}

function stop() {
    if (!child) return { error: '没有正在运行的任务' };
    state.phase = 'stopped';
    log('已请求停止（等待进程退出）');
    pushState();
    try {
        if (process.platform === 'win32') spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        else child.kill('SIGTERM');
    } catch (e) {
        log('停止失败：' + e.message);
    }
    return { ok: true };
}

/* ---------- Mojang 版本清单 ---------- */
let manifestCache = { at: 0, data: null };

function fetchJson(url, redirect = 0) {
    return new Promise((resolve, reject) => {
        const req = https.get(url, { headers: { 'User-Agent': 'xuanjian-mirror-gui/1.0' }, timeout: 15000 }, (res) => {
            if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location && redirect < 5) {
                res.resume();
                return resolve(fetchJson(res.headers.location, redirect + 1));
            }
            if (res.statusCode !== 200) { res.resume(); return reject(new Error('HTTP ' + res.statusCode)); }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => {
                try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
                catch (e) { reject(e); }
            });
        });
        req.on('timeout', () => req.destroy(new Error('timeout')));
        req.on('error', reject);
    });
}

async function getManifest() {
    if (manifestCache.data && Date.now() - manifestCache.at < 10 * 60 * 1000) return manifestCache.data;
    const data = await fetchJson('https://piston-meta.mojang.com/mc/game/version_manifest_v2.json');
    manifestCache = { at: Date.now(), data };
    return data;
}

/* ---------- 登录页 ---------- */
function loginPage(msg) {
    return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>MC 镜像同步 · 需要访问令牌</title>
<meta name="robots" content="noindex,nofollow">
<style>
:root{--bg:#0e1116;--card:#161a22;--card2:#0f1319;--border:#262c37;--text:#e6edf3;--sub:#8b98a9;--pri:#2f81f7;--bad:#f85149}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
.box{width:min(92vw,380px);background:var(--card);border:1px solid var(--border);border-radius:14px;padding:26px 24px}
h1{font-size:17px;margin:0 0 6px}p{color:var(--sub);font-size:12.5px;margin:0 0 18px}
input{width:100%;background:var(--card2);border:1px solid var(--border);color:var(--text);border-radius:9px;padding:11px 13px;font-size:14px;outline:none;margin-bottom:12px}
input:focus{border-color:var(--pri)}
button{width:100%;background:var(--pri);color:#fff;border:none;border-radius:9px;padding:11px;font-size:14px;font-weight:600;cursor:pointer}
.err{color:var(--bad);font-size:12.5px;margin:0 0 12px;min-height:18px}
</style></head><body><form class="box" method="POST" action="${BASE}/api/login">
<h1>Minecraft 镜像同步</h1>
<p>请输入访问 token 解锁控制台</p>
<div class="err">${msg ? escapeHtml(msg) : ''}</div>
<input type="password" name="token" placeholder="访问 token" autofocus autocomplete="current-password">
<button type="submit">进入</button>
</form></body></html>`;
}

/* ---------- 主页面 ---------- */
const html = /* html */ `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>MC 镜像同步 · 玄剑</title>
<style>
:root{--bg:#0e1116;--card:#161a22;--card2:#0f1319;--border:#262c37;--text:#e6edf3;--sub:#8b98a9;--pri:#2f81f7;--ok:#3fb950;--bad:#f85149;--warn:#d29922}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:14px/1.5 -apple-system,"Segoe UI","Microsoft YaHei",system-ui,sans-serif}
.wrap{max-width:1240px;margin:0 auto;padding:20px 20px 48px}
header{display:flex;align-items:center;gap:12px;flex-wrap:wrap;margin-bottom:6px}
h1{font-size:19px;margin:0;font-weight:650}
.badge{padding:3px 10px;border-radius:999px;font-size:12px;border:1px solid var(--border);color:var(--sub)}
.badge.run{color:var(--ok);border-color:#2ea043;background:#12261a}
.badge.bad{color:var(--bad);border-color:#5c2326;background:#2a1214}
.badge.done{color:var(--pri);border-color:#1f4b8f;background:#101c2e}
.sub{color:var(--sub);font-size:12.5px;margin-bottom:16px}
.sub code{background:var(--card2);border:1px solid var(--border);border-radius:5px;padding:1px 6px;color:#c9d5e1;font-size:12px}
.card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:16px;margin-bottom:14px}
.card h2{font-size:13px;margin:0 0 12px;color:var(--sub);font-weight:600;letter-spacing:.04em;text-transform:uppercase}
.vers{display:flex;flex-wrap:wrap;gap:8px;max-height:150px;overflow:auto}
.vers label{display:flex;align-items:center;gap:6px;background:var(--card2);border:1px solid var(--border);border-radius:999px;padding:6px 12px;cursor:pointer;font-size:13px}
.vers input{accent-color:var(--pri);margin:0}
.vers label.snap{opacity:.75}
.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}
input[type=number],input[type=text],select{background:var(--card2);border:1px solid var(--border);color:var(--text);border-radius:8px;padding:7px 10px;font-size:13px;outline:none}
input[type=number]{width:84px}
input[type=text]{width:150px}
select{min-width:120px}
button{background:var(--pri);color:#fff;border:none;border-radius:8px;padding:8px 18px;font-size:13px;font-weight:600;cursor:pointer}
button.ghost{background:var(--card2);border:1px solid var(--border);color:var(--text);font-weight:500}
button:disabled{opacity:.45;cursor:not-allowed}
.stats{display:grid;grid-template-columns:repeat(auto-fill,minmax(132px,1fr));gap:10px}
.stat{background:var(--card2);border:1px solid var(--border);border-radius:9px;padding:10px 12px}
.stat span{display:block;font-size:11.5px;color:var(--sub);margin-bottom:2px}
.stat b{font-size:17px;font-variant-numeric:tabular-nums;font-weight:600}
.stat b.sm{font-size:14px}
.bar{height:10px;background:var(--card2);border:1px solid var(--border);border-radius:999px;overflow:hidden;margin:14px 0 8px}
.bar i{display:block;height:100%;width:0;background:linear-gradient(90deg,#2f81f7,#3fb950);transition:width .35s ease}
.bar.sm{height:6px;margin:8px 0 0}
.bar.sm i{background:linear-gradient(90deg,#1f6feb,#2ea043)}
.vlist{display:flex;flex-direction:column;gap:8px}
.vitem{background:var(--card2);border:1px solid var(--border);border-radius:9px;padding:10px 12px}
.vitem .top{display:flex;justify-content:space-between;gap:10px;font-size:13px;align-items:center}
.vitem .id{font-weight:600;font-variant-numeric:tabular-nums}
.vitem .st{color:var(--sub);font-size:12px;font-variant-numeric:tabular-nums}
.vitem .tag{border:1px solid var(--border);border-radius:999px;padding:1px 8px;font-size:11px;color:var(--sub)}
.vitem .tag.run{color:var(--ok);border-color:#2ea043}
.vitem .tag.done{color:var(--pri);border-color:#1f4b8f}
#log{background:#080b0f;border:1px solid var(--border);border-radius:12px;padding:12px;height:400px;overflow:auto;font:12px/1.65 ui-monospace,Consolas,"Cascadia Mono",monospace;white-space:pre-wrap;word-break:break-all}
.l-err{color:var(--bad)}.l-ok{color:var(--ok)}.l-dim{color:#5c6875}
.toolbar{display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap}
.toolbar .grow{flex:1}
.chk{display:flex;align-items:center;gap:6px;font-size:12.5px;color:var(--sub);cursor:pointer}
.chk input{accent-color:var(--pri)}
.failed{max-height:200px;overflow:auto;font:12px/1.6 ui-monospace,Consolas,monospace;color:#ffb4ab;white-space:pre-wrap;word-break:break-all}
.hint{color:var(--sub);font-size:12.5px}
.warn{background:#2a2011;border:1px solid #5c421a;color:#f0c674;border-radius:9px;padding:10px 12px;font-size:13px;margin-bottom:14px}
a.out{color:var(--sub);font-size:12.5px;text-decoration:none;border-bottom:1px dashed var(--border)}
</style></head><body><div class="wrap">
<header>
  <h1>Minecraft 原版镜像同步</h1>
  <span id="badge" class="badge">空闲</span>
  <span id="pidBadge" class="badge" style="display:none"></span>
  <div style="flex:1"></div>
  <a class="out" href="${BASE}/api/logout">退出登录</a>
</header>
<div class="sub">Mojang -> 七牛 <code id="bucketTxt"></code> · <code id="domainTxt"></code> · 上传 <code id="hostTxt"></code></div>
<div id="keyWarn" class="warn" style="display:none">未检测到七牛密钥（QINIU_ACCESS_KEY / QINIU_SECRET_KEY），无法启动同步。请检查服务环境变量或 .env。</div>

<div class="card">
  <h2>选择版本</h2>
  <div class="row" style="margin:0 0 12px">
    <select id="kind">
      <option value="preset">常用版本</option>
      <option value="release">全部正式版</option>
      <option value="all">全部（含快照）</option>
    </select>
    <input type="text" id="manual" placeholder="也可手输版本号">
    <button class="ghost" id="addManual">添加</button>
  </div>
  <div class="vers" id="vers"><span class="hint">加载中…</span></div>
  <div class="row">
    <label class="chk" style="margin:0">并发 <input type="number" id="conc" value="24" min="1" max="128"></label>
    <button id="start">开始同步</button>
    <button id="stop" class="ghost" disabled>停止</button>
    <button id="retry" class="ghost" disabled>重跑失败的版本</button>
  </div>
</div>

<div class="card">
  <h2>总进度</h2>
  <div class="bar"><i id="bar"></i></div>
  <div class="row" style="margin:0 0 14px;justify-content:space-between">
    <span class="hint" id="progressTxt">0 / 0 个文件</span>
    <span class="hint" id="pctTxt">0%</span>
  </div>
  <div class="stats">
    <div class="stat"><span>当前版本</span><b class="sm" id="cur">—</b></div>
    <div class="stat"><span>当前阶段</span><b class="sm" id="stage">—</b></div>
    <div class="stat"><span>已上传</span><b id="up">0</b></div>
    <div class="stat"><span>已跳过</span><b id="sk">0</b></div>
    <div class="stat"><span>失败</span><b id="fa">0</b></div>
    <div class="stat"><span>上传流量</span><b class="sm" id="mb">0 MB</b></div>
    <div class="stat"><span>速率</span><b class="sm" id="rate">0/s</b></div>
    <div class="stat"><span>带宽</span><b class="sm" id="bw">0 MB/s</b></div>
    <div class="stat"><span>预计剩余</span><b class="sm" id="eta">—</b></div>
    <div class="stat"><span>已用时</span><b class="sm" id="elapsed">0s</b></div>
  </div>
</div>

<div class="card">
  <h2>各版本进度</h2>
  <div class="vlist" id="vlist"><span class="hint">尚未开始</span></div>
</div>

<div class="card">
  <h2>失败明细 <span id="failCount" class="hint"></span></h2>
  <div class="failed" id="failedBox"><span class="hint">无</span></div>
</div>

<div class="card">
  <div class="toolbar">
    <h2 style="margin:0">运行日志</h2>
    <div class="grow"></div>
    <label class="chk"><input type="checkbox" id="onlyErr"> 只看错误</label>
    <label class="chk"><input type="checkbox" id="stick" checked> 自动滚动</label>
    <button class="ghost" id="clear">清空</button>
  </div>
  <div id="log"></div>
</div>

<script>
var BASE = __BASE__;
var PRESET = __PRESET__;
var $ = function (id) { return document.getElementById(id); };
var state = {};
var logs = [];
var manifest = {};
var seenFail = {};

function fmt(n) { return Number(n || 0).toLocaleString('en-US'); }
function mb(b) { return (Number(b || 0) / 1048576).toFixed(1); }
function dur(sec) {
  sec = Math.max(0, Math.round(sec || 0));
  if (sec >= 3600) return Math.floor(sec / 3600) + 'h' + Math.floor((sec % 3600) / 60) + 'm';
  if (sec >= 60) return Math.floor(sec / 60) + 'm' + (sec % 60) + 's';
  return sec + 's';
}
var PHASE = { idle: '空闲', running: '运行中', done: '已完成', error: '异常结束', stopped: '已停止' };
var STAGE = { resources: '版本资源', 'version-json': '版本 JSON', assets: 'assets 对象', manifest: '版本清单' };
function zh(k, fb) { return STAGE[k] || k || fb || '—'; }

function renderVers(list, keep) {
  var box = $('vers');
  if (!list || !list.length) { box.innerHTML = '<span class="hint">没有可选项</span>'; return; }
  var sel = keep || {};
  box.innerHTML = list.map(function (v) {
    var id = typeof v === 'string' ? v : v.id;
    var snap = typeof v === 'string' ? false : v.type !== 'release';
    var on = sel[id] === undefined ? (typeof v === 'string') : sel[id];
    return '<label class="' + (snap ? 'snap' : '') + '"><input type="checkbox" value="' + id + '"' + (on ? ' checked' : '') + '>' + id + '</label>';
  }).join('');
}
function currentSel() {
  var map = {};
  [].slice.call(document.querySelectorAll('#vers input')).forEach(function (i) { map[i.value] = i.checked; });
  return map;
}
function loadKind(kind) {
  if (kind === 'preset') { renderVers(PRESET.slice()); return; }
  if (!manifest[kind]) {
    $('vers').innerHTML = '<span class="hint">加载 Mojang 版本清单…</span>';
    fetch(BASE + '/api/versions').then(function (r) { return r.json(); }).then(function (j) {
      var all = j.versions || [];
      manifest.all = all;
      manifest.release = all.filter(function (v) { return v.type === 'release'; });
      renderVers(manifest[kind], {});
    }).catch(function (e) { $('vers').innerHTML = '<span class="hint">清单加载失败：' + e.message + '</span>'; });
    return;
  }
  renderVers(manifest[kind], {});
}

function apply(s) {
  state = s;
  $('badge').textContent = PHASE[s.phase] || s.phase;
  $('badge').className = 'badge' + (s.phase === 'running' ? ' run' : s.phase === 'done' ? ' done' : s.phase === 'error' ? ' bad' : '');
  $('pidBadge').style.display = s.running && s.pid ? '' : 'none';
  $('pidBadge').textContent = 'PID ' + s.pid;
  $('bucketTxt').textContent = s.bucket || '';
  $('domainTxt').textContent = s.domain || '';
  $('hostTxt').textContent = s.uploadHost || '(SDK 直传)';
  $('keyWarn').style.display = s.keyReady ? 'none' : '';

  $('cur').textContent = s.current || '—';
  $('stage').textContent = s.phase === 'running' && s.stageTotal
    ? zh(s.stageName) + ' ' + fmt(s.stageDone) + '/' + fmt(s.stageTotal)
    : zh(s.stageName);
  $('up').textContent = fmt(s.upload);
  $('sk').textContent = fmt(s.skip);
  $('fa').textContent = fmt(s.fail);
  $('mb').textContent = mb(s.bytes) + ' MB';
  $('rate').textContent = (s.filesPerSec || 0).toFixed(1) + '/s';
  $('bw').textContent = mb(s.bytesPerSec || 0) + ' MB/s';
  $('eta').textContent = s.phase === 'running' ? (s.etaSec == null ? '计算中' : dur(s.etaSec)) : '—';

  var pct = s.total ? Math.min(100, (s.done / s.total) * 100) : (s.phase === 'done' ? 100 : 0);
  $('bar').style.width = pct.toFixed(2) + '%';
  $('progressTxt').textContent = fmt(s.done) + ' / ' + fmt(s.total) + ' 个文件';
  $('pctTxt').textContent = pct.toFixed(1) + '%';

  $('start').disabled = s.running || !s.keyReady;
  $('stop').disabled = !s.running;
  $('retry').disabled = s.running || !(s.fail > 0) || !s.keyReady;

  var vl = s.versions || [];
  $('vlist').innerHTML = vl.length ? vl.map(function (v) {
    var p = v.totalFiles ? Math.min(100, ((v.done || 0) / v.totalFiles) * 100) : (v.status === 'done' ? 100 : 0);
    var tag = v.status === 'done' ? '<span class="tag done">完成</span>'
      : v.status === 'running' ? '<span class="tag run">进行中</span>'
      : '<span class="tag">排队</span>';
    var stTxt = v.totalFiles
      ? '合计 ' + fmt(v.done) + '/' + fmt(v.totalFiles) + (v.stageTotal && v.status === 'running' ? ' · ' + zh(v.stageName) + ' ' + fmt(v.stageDone) + '/' + fmt(v.stageTotal) : '')
      : '等待';
    return '<div class="vitem"><div class="top"><span class="id">' + v.id + '</span>' + tag + '</div>'
      + '<div class="bar sm"><i style="width:' + p.toFixed(1) + '%"></i></div>'
      + '<div class="top" style="margin-top:6px"><span class="st">' + stTxt + '</span><span class="st">失败 ' + fmt(v.fail) + '</span></div></div>';
  }).join('') : '<span class="hint">尚未开始</span>';
}

function logLine(item) {
  logs.push(item);
  if (logs.length > 4000) logs.shift();
  paint(item);
}
function paint(item) {
  if ($('onlyErr').checked && !/失败|error|Error|异常/.test(item.line)) return;
  var el = document.createElement('div');
  el.textContent = new Date(item.t).toLocaleTimeString('zh-CN', { hour12: false }) + '  ' + item.line;
  if (/失败|error|Error/.test(item.line)) el.className = 'l-err';
  else if (/完成/.test(item.line)) el.className = 'l-ok';
  else if (/=====/.test(item.line)) el.className = 'l-dim';
  var box = $('log');
  box.appendChild(el);
  while (box.childNodes.length > 3000) box.removeChild(box.firstChild);
  if ($('stick').checked) box.scrollTop = box.scrollHeight;
}

function addFail(key, err) {
  var sig = key + '|' + (err || '');
  if (seenFail[sig]) return;
  seenFail[sig] = 1;
  var box = $('failedBox');
  if (box.querySelector('.hint')) box.innerHTML = '';
  var el = document.createElement('div');
  el.textContent = '[' + new Date().toLocaleTimeString('zh-CN', { hour12: false }) + '] ' + key + '  <-  ' + (err || '未知错误');
  box.appendChild(el);
  $('failCount').textContent = '（' + box.childNodes.length + ' 条）';
}

function api(method, p, body) {
  return fetch(BASE + p, {
    method: method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  }).then(function (r) {
    if (r.status === 401) { location.href = BASE + '/'; throw new Error('未登录'); }
    return r.json();
  });
}

var es = new EventSource(BASE + '/api/events');
es.onmessage = function (e) {
  var d = JSON.parse(e.data);
  if (d.type === 'log') logLine(d);
  else if (d.type === 'state') apply(d.state);
  else if (d.type === 'fail') addFail(d.key, d.error);
};
es.onerror = function () { $('badge').textContent = '连接断开，重连中…'; };

$('kind').onchange = function () { loadKind(this.value); };
$('addManual').onclick = function () {
  var v = ($('manual').value || '').trim();
  if (!v) return;
  var sel = currentSel();
  var list = [].slice.call(document.querySelectorAll('#vers input')).map(function (i) { return i.value; });
  if (list.indexOf(v) < 0) list.unshift(v);
  sel[v] = true;
  renderVers(list, sel);
  $('manual').value = '';
};
$('start').onclick = function () {
  var vs = [].slice.call(document.querySelectorAll('#vers input:checked')).map(function (i) { return i.value; });
  if (!vs.length) return alert('至少选一个版本');
  $('failedBox').innerHTML = '<span class="hint">无</span>';
  $('failCount').textContent = '';
  seenFail = {};
  api('POST', '/api/start', { versions: vs, concurrency: +$('conc').value })
    .then(function (j) { if (j.error) alert(j.error); }).catch(function () {});
};
$('stop').onclick = function () {
  if (confirm('确定停止当前同步？已上传的文件不会回滚。')) api('POST', '/api/stop').catch(function () {});
};
$('retry').onclick = function () {
  var vs = (state.versions || []).filter(function (v) { return v.fail > 0; }).map(function (v) { return v.id; });
  if (!vs.length) return;
  api('POST', '/api/start', { versions: vs, concurrency: +$('conc').value })
    .then(function (j) { if (j.error) alert(j.error); }).catch(function () {});
};
$('clear').onclick = function () { logs = []; $('log').innerHTML = ''; };
$('onlyErr').onchange = function () { $('log').innerHTML = ''; logs.forEach(paint); };

setInterval(function () {
  var s = state;
  if (!s.startedAt) { $('elapsed').textContent = '0s'; return; }
  $('elapsed').textContent = dur(((s.finishedAt || Date.now()) - s.startedAt) / 1000);
}, 1000);

renderVers(PRESET.slice());
api('GET', '/api/state').then(function (j) {
  apply(j.state);
  (j.logs || []).forEach(logLine);
  (j.failed || []).forEach(function (f) { addFail(f.key, f.error); });
}).catch(function () {});
</script></div></body></html>`;

/* ---------- 鉴权闸门 ---------- */
function isAuthed(req) {
    // 1) cookie
    if (verifySession(parseCookies(req)[COOKIE_NAME])) return true;
    // 2) HTTP Basic（token 作为密码，用户名随意）—— 给 curl / 脚本用
    const b = basicAuth(req);
    if (b && safeEqual(b, TOKEN)) return true;
    return false;
}

function setSessionCookie(res, req, tokenFromQuery) {
    const cookie = issueSession(clientIp(req));
    res.writeHead(302, { Location: BASE + '/', 'Set-Cookie': COOKIE_NAME + '=' + cookie + '; ' + cookieAttrs(req), 'Cache-Control': 'no-store' });
    res.end();
}

/* 下发会话 cookie 并跳回控制台 */
function grant(res, req) {
    const cookie = issueSession(clientIp(req));
    res.writeHead(302, {
        Location: BASE + '/',
        'Set-Cookie': COOKIE_NAME + '=' + cookie + '; ' + cookieAttrs(req),
        'Cache-Control': 'no-store'
    });
    res.end();
}

const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    let p = url.pathname.replace(/\/{2,}/g, '/');
    if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);

    // 根路径重定向到 BASE
    if (p === '' || p === '/') {
        if (BASE) { res.writeHead(302, { Location: BASE + '/' + (url.search || '') }); return res.end(); }
        p = '/';
    }

    // 只接受 BASE 前缀下的请求
    if (!p.startsWith(BASE)) {
        return sendText(res, 404, 'not found');
    }
    const sub = p.slice(BASE.length) || '/';
    const ip = clientIp(req);

    /* ---- 登录相关 ---- */
    if (sub === '/api/ping') return sendJson(res, { ok: true, needToken: true });

    if (sub === '/api/login') {
        const blocked = failCount(ip) >= MAX_FAIL;
        if (blocked) return sendJson(res, { error: '尝试次数过多，请稍后再试' }, 429);

        let token = '';
        if (req.method === 'GET') {
            token = url.searchParams.get('token') || '';
        } else {
            const ct = String(req.headers['content-type'] || '');
            if (ct.includes('application/json')) {
                const j = await readBody(req);
                token = j.token || '';
            } else {
                const body = await new Promise((r) => {
                    let b = '';
                    req.on('data', (c) => { b += c; if (b.length > 1e4) req.destroy(); });
                    req.on('end', () => r(b));
                });
                token = new URLSearchParams(body).get('token') || '';
            }
        }

        if (token && safeEqual(token, TOKEN)) {
            fails.delete(ip);
            log('登录成功：' + ip);
            const isForm = req.method === 'POST' && !String(req.headers['content-type'] || '').includes('json');
            if (isForm) return grant(res, req);
            const cookie = issueSession(ip);
            res.setHeader('Set-Cookie', COOKIE_NAME + '=' + cookie + '; ' + cookieAttrs(req));
            return sendJson(res, { ok: true });
        }
        addFail(ip);
        log('登录失败：' + ip + '（窗口内第 ' + failCount(ip) + ' 次）');
        if (req.method === 'POST' && !String(req.headers['content-type'] || '').includes('json')) {
            res.writeHead(401, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(loginPage('token 不正确'));
        }
        return sendJson(res, { error: 'token 不正确' }, 401);
    }

    if (sub === '/api/logout') {
        res.writeHead(302, { Location: BASE + '/', 'Set-Cookie': COOKIE_NAME + '=; ' + cookieAttrs(req) + '; Max-Age=0', 'Cache-Control': 'no-store' });
        return res.end();
    }

    /* ---- 以下全部需要登录 ---- */
    const authed = isAuthed(req);

    if (!authed) {
        // 带 token 的首页链接：校验后发 cookie
        const qToken = url.searchParams.get('token');
        if (qToken) {
            if (failCount(ip) < MAX_FAIL && safeEqual(qToken, TOKEN)) {
                fails.delete(ip);
                log('通过链接登录：' + ip);
                return grant(res, req);
            }
            addFail(ip);
            log('token 校验失败：' + ip);
        }
        if (sub === '/' || sub === '/index.html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
            return res.end(loginPage(failCount(ip) >= MAX_FAIL ? '尝试次数过多，请 15 分钟后再试' : ''));
        }
        return sendJson(res, { error: '未登录' }, 401);
    }

    if (req.method === 'GET' && (sub === '/' || sub === '/index.html')) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
        return res.end(html.replace('__PRESET__', JSON.stringify(PRESET)).replace('__BASE__', JSON.stringify(BASE)));
    }
    if (req.method === 'GET' && sub === '/api/state') {
        return sendJson(res, { state, logs: logs.slice(-300), failed: failedFiles.slice(-100), base: BASE });
    }
    if (req.method === 'GET' && sub === '/api/versions') {
        try {
            const m = await getManifest();
            return sendJson(res, {
                latest: m.latest,
                versions: m.versions.map((v) => ({ id: v.id, type: v.type, releaseTime: v.releaseTime }))
            });
        } catch (e) {
            return sendJson(res, { error: e.message, versions: [] }, 502);
        }
    }
    if (req.method === 'GET' && sub === '/api/events') {
        res.writeHead(200, {
            'Content-Type': 'text/event-stream; charset=utf-8',
            'Cache-Control': 'no-cache, no-transform',
            Connection: 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        res.write('retry: 2000\n\n');
        const entry = { res };
        clients.add(entry);
        const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch { /* 忽略 */ } }, 15000);
        req.on('close', () => { clearInterval(ping); clients.delete(entry); });
        return;
    }
    if (req.method === 'POST' && sub === '/api/start') {
        if (failCount(ip) >= MAX_FAIL) return sendJson(res, { error: '尝试次数过多' }, 429);
        const j = await readBody(req);
        const versions = Array.isArray(j.versions) ? j.versions.map(String) : [];
        log('请求同步 ' + versions.join(',') + '（来自 ' + ip + '）');
        return sendJson(res, start(versions, j.concurrency));
    }
    if (req.method === 'POST' && sub === '/api/stop') {
        log('请求停止（来自 ' + ip + '）');
        return sendJson(res, stop());
    }
    return sendText(res, 404, 'not found');
});

server.listen(PORT, HOST, () => {
    console.log('MC 镜像同步 GUI: http://' + HOST + ':' + PORT + BASE + '/?token=<TOKEN>');
    console.log('  bucket=' + state.bucket + '  domain=' + state.domain + '  uploadHost=' + (state.uploadHost || '(SDK 直传)'));
    console.log('  sync=' + SYNC + '  nodeModules=' + (process.env.MIRROR_NODE_MODULES || '(sync 脚本默认)'));
    if (!state.keyReady) console.log('  ! 未检测到 QINIU_ACCESS_KEY / QINIU_SECRET_KEY —— 页面会提示，无法启动同步');
});
