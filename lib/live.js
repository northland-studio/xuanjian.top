/**
 * 直播间核心模块（单直播起步、预留多人播：一切按 slug 维度操作）
 *
 * 职责：
 *  - live_streams / live_messages / live_bans / live_settings 的读写
 *  - 播放令牌（HMAC）：HK 签发，4H8G 的 nginx auth_request 回来校验；未登录=试看 token（默认 60s）
 *  - WebSocket 弹幕/聊天室（路径 /api/live/ws）：房间按 slug 划分，在线人数、历史消息、禁言/踢人即时下发
 *  - SRS 回调辅助：on_publish 准入、SRS HTTP API 读取推流分辨率/码率并在超限时断流
 *
 * 注意：媒体流本身直连 4H8G（live.xuanjian.top，DNS 灰云），HK 不经手视频数据。
 */
const crypto = require('crypto');
const WebSocket = require('ws');
const jwt = require('jsonwebtoken');
const db = require('../database');
const logger = require('./logger');

const DEFAULT_SLUG = 'main';
const PLAY_SECRET = process.env.LIVE_PLAY_SECRET || process.env.JWT_SECRET || 'xuanjian_live_play_secret';
const SRS_API = (process.env.SRS_API || 'http://127.0.0.1:1985').replace(/\/$/, '');
const SRS_VHOST = process.env.SRS_VHOST || '__defaultVhost__';

/** 弹幕/聊天最大长度（字符） */
const MAX_CHAT_LEN = 120;

/* ------------------------------ 基础工具 ------------------------------ */

function nowSec() { return Math.floor(Date.now() / 1000); }

/** 简单的串行写锁：同一时刻只允许一个写事务（WAL 下仍可能出现 SQLITE_BUSY） */
async function withWrite(fn) {
    let lastErr = null;
    for (let i = 0; i < 4; i++) {
        try { return await fn(); } catch (e) {
            lastErr = e;
            if (!/SQLITE_BUSY|database is locked/i.test(String(e && e.message))) throw e;
            await new Promise(r => setTimeout(r, 60 * (i + 1)));
        }
    }
    throw lastErr;
}

/* ------------------------------ 设置 ------------------------------ */

const SETTING_DEFAULTS = {
    enabled: '1',                 // 直播间总开关
    guest_preview: '1',           // 未登录试看开关
    guest_seconds: '60',          // 未登录试看默认秒数（每条 stream 可单独覆盖）
    transcode_ladder: '',         // 默认转码档位，如 "720p:2500,480p:1200"；空=源画质直出
    max_width: '1920',
    max_height: '1080',
    max_bitrate: '8000',
    require_guild_origin: '0'     // 1=只允许公会账号观看（外会账号按未登录处理）
};

async function getSettings() {
    const rows = await db.all('SELECT key, value FROM live_settings');
    const out = { ...SETTING_DEFAULTS };
    for (const r of rows) out[r.key] = r.value;
    return out;
}

async function setSettings(patch) {
    return withWrite(async () => {
        for (const [k, v] of Object.entries(patch)) {
            if (!(k in SETTING_DEFAULTS)) continue;
            await db.run(
                `INSERT INTO live_settings (key, value, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
                 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = CURRENT_TIMESTAMP`,
                [k, String(v === undefined || v === null ? '' : v)]
            );
        }
    });
}

/* ------------------------------ 直播频道 ------------------------------ */

/** 解析转码档位字符串："720p:2500,480p:1200" → [{name,height,bitrate}]；source 忽略 */
function parseLadder(str) {
    const out = [];
    for (const part of String(str || '').split(',')) {
        const m = part.trim().match(/^(\d{3,4})p:(\d{3,5})$/);
        if (!m) continue;
        const height = Number(m[1]);
        // 16:9 取偶数宽
        const width = Math.round(height * 16 / 9 / 2) * 2;
        out.push({ name: `${m[1]}p`, height, width, bitrate: Number(m[2]) });
    }
    return out;
}

function ladderToString(list) {
    const seen = new Set();
    const parts = [];
    for (const it of list || []) {
        const h = Number(it && it.height);
        const b = Number(it && it.bitrate);
        if (!Number.isFinite(h) || !Number.isFinite(b)) continue;
        const hh = Math.min(2160, Math.max(240, Math.round(h / 2) * 2));
        const bb = Math.min(20000, Math.max(200, Math.round(b)));
        const name = `${hh}p`;
        if (seen.has(name)) continue;
        seen.add(name);
        parts.push(`${hh}p:${bb}`);
    }
    return parts.join(',');
}

function normalizeStream(row, settings) {
    if (!row) return null;
    const s = settings || {};
    return {
        id: row.id,
        slug: row.slug,
        title: row.title || '',
        description: row.description || '',
        coverUrl: row.cover_url || '',
        status: row.status,
        ownerId: row.owner_id || null,
        allowGuest: !!row.allow_guest,
        guestSeconds: Number(row.guest_seconds) || 60,
        maxWidth: Number(row.max_width) || 1920,
        maxHeight: Number(row.max_height) || 1080,
        maxBitrate: Number(row.max_bitrate) || 8000,
        transcodeLadder: row.transcode_ladder || '',
        viewerPeak: Number(row.viewer_peak) || 0,
        startedAt: row.started_at || null,
        endedAt: row.ended_at || null,
        enabled: s.enabled !== '0',
        guestPreview: s.guest_preview !== '0',
        requireGuildOrigin: s.require_guild_origin === '1'
    };
}

async function getStreamBySlug(slug) {
    const row = await db.get('SELECT * FROM live_streams WHERE slug = ?', [slug || DEFAULT_SLUG]);
    return normalizeStream(row, await getSettings());
}

async function getStreamById(id) {
    const row = await db.get('SELECT * FROM live_streams WHERE id = ?', [id]);
    return normalizeStream(row, await getSettings());
}

async function getStreamByKey(streamKey) {
    const row = await db.get('SELECT * FROM live_streams WHERE stream_key = ?', [streamKey]);
    return normalizeStream(row, await getSettings());
}

/** 后台可改字段白名单 → 列名映射 */
function pickStreamFields(body) {
    const out = {};
    if (body.title !== undefined) out.title = String(body.title).slice(0, 80);
    if (body.description !== undefined) out.description = String(body.description).slice(0, 500);
    if (body.coverUrl !== undefined || body.cover_url !== undefined) {
        out.cover_url = String(body.coverUrl !== undefined ? body.coverUrl : body.cover_url).slice(0, 500);
    }
    if (body.allowGuest !== undefined) out.allow_guest = body.allowGuest ? 1 : 0;
    if (body.guestSeconds !== undefined) out.guest_seconds = Math.min(600, Math.max(0, Number(body.guestSeconds) || 0));
    if (body.maxWidth !== undefined) out.max_width = Math.min(3840, Math.max(160, Number(body.maxWidth) || 1920));
    if (body.maxHeight !== undefined) out.max_height = Math.min(2160, Math.max(120, Number(body.maxHeight) || 1080));
    if (body.maxBitrate !== undefined) out.max_bitrate = Math.min(30000, Math.max(200, Number(body.maxBitrate) || 8000));
    if (body.transcodeLadder !== undefined) out.transcode_ladder = ladderToString(typeof body.transcodeLadder === 'string' ? parseLadder(body.transcodeLadder) : body.transcodeLadder);
    if (body.ownerId !== undefined) out.owner_id = body.ownerId ? Number(body.ownerId) : null;
    return out;
}

async function updateStream(id, patch) {
    const cols = Object.keys(patch);
    if (!cols.length) return;
    const sets = cols.map(c => `${c} = ?`).join(', ');
    await withWrite(async () => {
        await db.run(`UPDATE live_streams SET ${sets}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [...cols.map(c => patch[c]), id]);
    });
}

/* ------------------------------ 播放令牌 ------------------------------ */

function signPlayToken({ userId, slug, guest, ttl }) {
    const payload = {
        u: userId ? Number(userId) : 0,
        s: slug || DEFAULT_SLUG,
        g: guest ? 1 : 0,
        iat: nowSec(),
        e: nowSec() + Math.max(10, Number(ttl) || 60)
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', PLAY_SECRET).update(body).digest('base64url');
    return `${body}.${sig}`;
}

function verifyPlayToken(token) {
    try {
        const [body, sig] = String(token || '').split('.');
        if (!body || !sig) return null;
        const expect = crypto.createHmac('sha256', PLAY_SECRET).update(body).digest('base64url');
        const a = Buffer.from(sig);
        const b = Buffer.from(expect);
        if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
        const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
        if (!payload || !payload.e || payload.e < nowSec()) return null;
        return payload;
    } catch (e) {
        return null;
    }
}

/** 看完一个试看 token 后需要等多久才能再领（防刷）：token 到期时间 e 即下次可领时间 */
function previewReadyAt(token) {
    const p = verifyPlayToken(token);
    return p ? p.e : null;
}

/* ------------------------------ WebSocket 弹幕/聊天室 ------------------------------ */

/** slug -> Set<client>；client = { ws, userId, username, nickname, avatar, guest, slug, ip, connectedAt, muted:false } */
const rooms = new Map();
/** slug -> { at, count } 最近一次人数广播 */
const countCache = new Map();

function roomOf(slug) {
    if (!rooms.has(slug)) rooms.set(slug, new Set());
    return rooms.get(slug);
}

function viewerCount(slug) {
    const set = rooms.get(slug);
    if (!set) return 0;
    let n = 0;
    for (const c of set) if (c.ws.readyState === WebSocket.OPEN) n++;
    return n;
}

/** 在线观众列表（按 userId 去重；游客 userId=null 汇总为一条） */
function getViewers(slug) {
    const set = rooms.get(slug) || new Set();
    const map = new Map();
    let guests = 0;
    for (const c of set) {
        if (c.ws.readyState !== WebSocket.OPEN) continue;
        if (!c.userId) { guests++; continue; }
        const cur = map.get(c.userId) || {
            userId: c.userId, username: c.username, nickname: c.nickname, avatar: c.avatar,
            muted: !!c.muted, connects: 0, connectedAt: c.connectedAt, ip: c.ip
        };
        cur.connects++;
        cur.connectedAt = Math.min(cur.connectedAt, c.connectedAt);
        map.set(c.userId, cur);
    }
    const list = [...map.values()].map(v => ({ ...v, connectedAt: new Date(v.connectedAt).toISOString().slice(0, 19).replace('T', ' ') }));
    return { viewers: list, guests, total: list.length + guests };
}

function broadcast(slug, obj) {
    const set = rooms.get(slug);
    if (!set) return;
    const data = JSON.stringify(obj);
    for (const c of set) {
        if (c.ws.readyState === WebSocket.OPEN) {
            try { c.ws.send(data); } catch (e) { /* 忽略 */ }
        }
    }
}

function pushCount(slug, force) {
    const now = Date.now();
    const last = countCache.get(slug);
    if (!force && last && now - last.at < 4000) return;
    countCache.set(slug, { at: now, count: viewerCount(slug) });
    broadcast(slug, { type: 'online', count: viewerCount(slug) });
}

function broadcastStream(slug, payload) {
    broadcast(slug, { type: 'stream', stream: payload });
}

/** 某用户在某频道所有连接 */
function userClients(slug, userId) {
    const out = [];
    for (const c of roomOf(slug)) if (c.userId === userId) out.push(c);
    return out;
}

function kickUser(slug, userId, reason) {
    const list = userClients(slug, userId);
    for (const c of list) {
        try {
            c.ws.send(JSON.stringify({ type: 'kicked', reason: reason || '你已被管理员移出直播间' }));
            c.ws.close(4004, 'kicked');
        } catch (e) { /* 忽略 */ }
    }
    return list.length;
}

function setMutedLocal(slug, userId, muted) {
    for (const c of roomOf(slug)) if (c.userId === userId) c.muted = muted;
}

/* 聊天发送频率限制：userId -> 最近发送时间数组 */
const sendTimes = new Map();
function chatAllowed(userId) {
    const now = Date.now();
    const arr = (sendTimes.get(userId) || []).filter(t => now - t < 20000);
    if (arr.length >= 8) { sendTimes.set(userId, arr); return { ok: false, reason: '发送太快了，歇一会儿' }; }
    if (arr.length && now - arr[arr.length - 1] < 800) return { ok: false, reason: '发送太快了' };
    arr.push(now);
    sendTimes.set(userId, arr);
    return { ok: true };
}

function cleanContent(s) {
    return String(s || '')
        .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, MAX_CHAT_LEN);
}

async function isMuted(slug, userId) {
    const row = await db.get(
        `SELECT muted_until, kicked_at FROM live_bans WHERE stream_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`,
        [slug, userId]
    );
    if (!row || !row.muted_until) return false;
    const until = row.muted_until;
    return until === 'permanent' || until > new Date().toISOString().slice(0, 19).replace('T', ' ');
}

/** 解析站点 JWT（与 /ws 同口径）；返回用户资料或 null */
async function authFromToken(token) {
    if (!token) return null;
    let decoded;
    try { decoded = jwt.verify(token, process.env.JWT_SECRET); } catch (e) { return null; }
    if (!decoded || !decoded.userId) return null;
    const u = await db.get(
        'SELECT id, username, nickname, avatar, level, is_frozen, account_origin FROM users WHERE id = ?',
        [decoded.userId]
    );
    if (!u || u.is_frozen) return null;
    return u;
}

function initLiveWs(server) {
    // noServer + 自己分发（与 /ws 共存：不能再用 { server, path }，否则会把其它 WS 路径打成 400）
    const wss = new WebSocket.Server({ noServer: true });
    server.on('upgrade', (req, socket, head) => {
        let pathname = '';
        try { pathname = new URL(req.url, 'http://localhost').pathname; } catch (e) { pathname = ''; }
        if (pathname !== '/api/live/ws') return;
        wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    });
    wss.on('connection', async (ws, req) => {
        try {
            const url = new URL(req.url, 'http://localhost');
            const slug = (url.searchParams.get('slug') || DEFAULT_SLUG).slice(0, 32);
            const token = url.searchParams.get('token') || '';
            const settings = await getSettings();
            if (settings.enabled === '0') { ws.close(4003, 'live_disabled'); return; }
            const stream = await getStreamBySlug(slug);
            if (!stream) { ws.close(4004, 'no_stream'); return; }

            let user = await authFromToken(token);
            // 外会账号在 require_guild_origin 开启时按未登录处理
            if (user && settings.require_guild_origin === '1' && user.account_origin === 'external' && Number(user.level) < 1) {
                user = null;
            }

            const client = {
                ws,
                userId: user ? user.id : null,
                username: user ? user.username : '',
                nickname: user ? (user.nickname || user.username) : '游客',
                avatar: user ? (user.avatar || '') : '',
                guest: !user,
                slug,
                ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim(),
                connectedAt: Date.now(),
                muted: false
            };
            if (user) client.muted = await isMuted(slug, user.id);

            roomOf(slug).add(client);
            ws.isAlive = true;
            ws.on('pong', () => { ws.isAlive = true; });

            // 初始化：最近 50 条消息 + 在线人数 + 直播间信息
            let history = [];
            try {
                history = await db.all(
                    `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
                     WHERE stream_id = ? AND status = 'ok' ORDER BY id DESC LIMIT 50`,
                    [stream.id]
                );
                history.reverse();
            } catch (e) { /* 表未建时忽略 */ }

            safeSend(ws, {
                type: 'init',
                self: { id: client.userId, nickname: client.nickname, guest: client.guest, muted: client.muted },
                stream: publicStreamInfo(stream),
                online: viewerCount(slug),
                history: history.map(m => ({
                    id: m.id, userId: m.user_id, nickname: m.nickname, content: m.content,
                    type: m.type, createdAt: m.created_at, deleted: false
                }))
            });
            pushCount(slug, true);

            ws.on('message', async (data) => {
                let msg;
                try { msg = JSON.parse(String(data)); } catch (e) { return; }
                if (!msg || typeof msg !== 'object') return;
                if (msg.type === 'ping') { safeSend(ws, { type: 'pong', t: Date.now() }); return; }
                if (msg.type !== 'chat') return;

                if (client.guest) { safeSend(ws, { type: 'chat_error', reason: '登录后才能发言' }); return; }
                const content = cleanContent(msg.content);
                if (!content) return;
                if (client.muted || await isMuted(slug, client.userId)) {
                    client.muted = true;
                    safeSend(ws, { type: 'chat_error', reason: '你已被禁言' });
                    return;
                }
                const allowed = chatAllowed(client.userId);
                if (!allowed.ok) { safeSend(ws, { type: 'chat_error', reason: allowed.reason }); return; }

                let inserted;
                try {
                    inserted = await db.run(
                        `INSERT INTO live_messages (stream_id, user_id, nickname, content, type) VALUES (?, ?, ?, ?, 'chat')`,
                        [stream.id, client.userId, client.nickname, content]
                    );
                } catch (e) { logger.error('live chat insert failed:', e.message); return; }

                broadcast(slug, {
                    type: 'chat',
                    message: {
                        id: inserted.id, userId: client.userId, nickname: client.nickname,
                        avatar: client.avatar, content, type: 'chat',
                        createdAt: new Date().toISOString().slice(0, 19).replace('T', ' ')
                    }
                });
            });

            ws.on('close', () => {
                roomOf(slug).delete(client);
                pushCount(slug, true);
            });
            ws.on('error', () => { /* 忽略 */ });
        } catch (e) {
            logger.error('live ws connection error:', e.message);
            try { ws.close(1011, 'error'); } catch (err) { /* 忽略 */ }
        }
    });

    // 心跳：30s 一次 ping，清理僵死连接
    const hb = setInterval(() => {
        for (const set of rooms.values()) {
            for (const c of set) {
                if (c.ws.isAlive === false) { try { c.ws.terminate(); } catch (e) { /* 忽略 */ } continue; }
                c.ws.isAlive = false;
                try { c.ws.ping(); } catch (e) { /* 忽略 */ }
            }
        }
    }, 30000);
    if (hb.unref) hb.unref();

    wss.on('error', (err) => logger.error('live ws server error:', err.message));
    logger.info('直播间 WebSocket 服务已启动 (/api/live/ws)');
    return wss;
}

function safeSend(ws, obj) {
    try { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj)); } catch (e) { /* 忽略 */ }
}

/** 前端可见的直播间信息（不含推流码） */
function publicStreamInfo(stream) {
    return {
        slug: stream.slug,
        title: stream.title,
        description: stream.description,
        coverUrl: stream.coverUrl,
        status: stream.status,
        allowGuest: stream.allowGuest,
        guestSeconds: stream.guestSeconds,
        startedAt: stream.startedAt
    };
}

/* ------------------------------ SRS 集成 ------------------------------ */

/** 调 SRS HTTP API（默认 http://127.0.0.1:1985；生产走 https://live.xuanjian.top/srs-api 带密钥头） */
const SRS_API_SECRET = process.env.LIVE_HOOK_SECRET || crypto.createHash('sha256').update('live-hook:' + (process.env.JWT_SECRET || 'xuanjian')).digest('hex').slice(0, 32);
async function srsApi(pathname, method) {
    const res = await fetch(SRS_API + pathname, {
        method: method || 'GET',
        headers: { 'X-Live-Hook-Secret': SRS_API_SECRET }
    });
    const text = await res.text();
    let body = null;
    try { body = JSON.parse(text); } catch (e) { body = { raw: text }; }
    return { ok: res.ok, status: res.status, body };
}

/** 读取当前推流信息（宽高、码率） */
async function fetchSrsStream(name) {
    try {
        const r = await srsApi(`/api/v1/streams/?start=0&count=100`);
        const streams = (r.body && r.body.streams) || [];
        return streams.find(s => s.name === name) || null;
    } catch (e) {
        logger.error('SRS API 不可用:', e.message);
        return null;
    }
}

/**
 * 推流准入限制：在 on_publish 后稍等推流稳定，再检查分辨率/码率是否超过后台配置。
 * 超限 → 通过 SRS API 断流并写系统消息。
 */
async function enforcePublishLimits(slug, delayMs = 5000) {
    setTimeout(async () => {
        try {
            const stream = await getStreamBySlug(slug);
            if (!stream) return;
            const info = await fetchSrsStream(stream.slug);
            if (!info) return;
            const w = Number(info.video && info.video.width) || 0;
            const h = Number(info.video && info.video.height) || 0;
            const kbps = Math.round(Number(info.kbps && info.kbps.recv_30s) || 0);
            const overRes = (w > stream.maxWidth) || (h > stream.maxHeight);
            const overBitrate = kbps > stream.maxBitrate;
            if (!overRes && !overBitrate) return;
            // 断流
            const name = info.name || stream.slug;
            await srsApi(`/api/v1/streams/${encodeURIComponent(name)}`, 'DELETE').catch(() => {});
            await db.run(
                `UPDATE live_streams SET status = 'offline', ended_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
                [db.getLocalTimestamp(), stream.id]
            );
            const reason = overBitrate
                ? `推流码率 ${kbps}kbps 超过上限 ${stream.maxBitrate}kbps，已断开`
                : `推流分辨率 ${w}×${h} 超过上限 ${stream.maxWidth}×${stream.maxHeight}，已断开`;
            broadcast(stream.slug, { type: 'system', content: reason });
            broadcastStream(stream.slug, publicStreamInfo({ ...stream, status: 'offline' }));
            await db.run(
                `INSERT INTO live_messages (stream_id, user_id, nickname, content, type) VALUES (?, 0, '系统', ?, 'system')`,
                [stream.id, reason]
            );
            logger.warn(`直播间 ${stream.slug} 推流超限已断流: ${reason}`);
        } catch (e) {
            logger.error('enforcePublishLimits 失败:', e.message);
        }
    }, Math.max(500, Number(delayMs) || 5000));
}

/** 生成 SRS vhost 转码配置片段（给后台/运维用；真正生效需写入 srs.conf 并重启或 reload） */
function buildSrsTranscodeConf(stream) {
    const ladder = parseLadder(stream.transcodeLadder);
    if (!ladder.length) return '';
    const lines = ['    transcode {'];
    lines.push('        enabled     on;');
    lines.push('        ffmpeg      ./objs/ffmpeg/bin/ffmpeg;');
    for (const l of ladder) {
        lines.push(`        engine ${l.name} {`);
        lines.push('            enabled     on;');
        lines.push('            vfilter     scale=-2:' + l.height);
        lines.push(`            vcodec      libx264;`);
        lines.push('            vpreset     veryfast;');
        lines.push('            vbitrate    ' + l.bitrate + ';');
        lines.push('            acodec      libaacplus;');
        lines.push('            abitrate    64;');
        lines.push('        }');
    }
    lines.push('    }');
    return lines.join('\n');
}

module.exports = {
    DEFAULT_SLUG,
    MAX_CHAT_LEN,
    parseLadder,
    ladderToString,
    getSettings,
    setSettings,
    normalizeStream,
    getStreamBySlug,
    getStreamById,
    getStreamByKey,
    pickStreamFields,
    updateStream,
    signPlayToken,
    verifyPlayToken,
    previewReadyAt,
    initLiveWs,
    viewerCount,
    getViewers,
    broadcast,
    pushCount,
    broadcastStream,
    kickUser,
    setMutedLocal,
    isMuted,
    authFromToken,
    publicStreamInfo,
    srsApi,
    fetchSrsStream,
    enforcePublishLimits,
    buildSrsTranscodeConf
};
