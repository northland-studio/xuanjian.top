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

/** 全部频道（含 streamKey，仅供后台/所有者接口使用） */
async function listStreams({ ownerId } = {}) {
    const settings = await getSettings();
    const rows = ownerId !== undefined && ownerId !== null
        ? await db.all('SELECT * FROM live_streams WHERE owner_id = ? ORDER BY id ASC', [Number(ownerId)])
        : await db.all('SELECT * FROM live_streams ORDER BY id ASC');
    return rows.map(r => ({ ...normalizeStream(r, settings), streamKey: r.stream_key }));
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

/* ------------------------------ 频道池（主播位）新增 / 删除 ------------------------------ */

function isValidStreamSlug(s) { return /^[a-z0-9][a-z0-9_-]{1,31}$/.test(String(s || '')); }
function isValidEventSlug(s) { return /^[a-z0-9][a-z0-9_-]{1,47}$/.test(String(s || '')); }

function mkErr(code) { const e = new Error(code); e.code = code; return e; }

/** 新建频道（主播位）：slug 必填、全局唯一；自动生成 32 位随机推流密钥 */
async function createStream(body = {}) {
    const slug = String(body.slug || '').trim().toLowerCase();
    if (!isValidStreamSlug(slug)) throw mkErr('BAD_SLUG');
    const exists = await db.get('SELECT id FROM live_streams WHERE slug = ?', [slug]);
    if (exists) throw mkErr('SLUG_TAKEN');
    const f = pickStreamFields(body);
    const key = crypto.randomBytes(16).toString('hex');
    const r = await db.run(
        `INSERT INTO live_streams (slug, title, description, cover_url, stream_key, status, owner_id,
            allow_guest, guest_seconds, max_width, max_height, max_bitrate, transcode_ladder)
         VALUES (?, ?, ?, ?, ?, 'idle', ?, ?, ?, ?, ?, ?, ?)`,
        [
            slug, f.title || slug, f.description || '', f.cover_url || '', key, f.owner_id ?? null,
            f.allow_guest ?? 1, f.guest_seconds ?? 60, f.max_width ?? 1920, f.max_height ?? 1080,
            f.max_bitrate ?? 8000, f.transcode_ladder ?? ''
        ]
    );
    return getStreamById(r.id);
}

/** 删除频道：保护主频道 main；推流中的要先下播；同时清理赛事挂载 */
async function deleteStream(id) {
    const s = await getStreamById(id);
    if (!s) throw mkErr('NOT_FOUND');
    if (s.slug === DEFAULT_SLUG) throw mkErr('CANNOT_DELETE_MAIN');
    if (s.status === 'live') throw mkErr('STREAM_LIVE');
    await withWrite(async () => {
        await db.run('DELETE FROM live_event_streams WHERE stream_id = ?', [s.id]);
        await db.run(`UPDATE live_events SET primary_stream_id = NULL WHERE primary_stream_id = ?`, [s.id]);
        await db.run('DELETE FROM live_streams WHERE id = ?', [s.id]);
    });
    return s;
}

/* ------------------------------ 赛事（多路直播聚合） ------------------------------ */

function normalizeEvent(row) {
    if (!row) return null;
    return {
        id: row.id,
        slug: row.slug,
        title: row.title || '',
        description: row.description || '',
        coverUrl: row.cover_url || '',
        status: row.status,
        primaryStreamId: row.primary_stream_id || null,
        startedAt: row.started_at || null,
        endedAt: row.ended_at || null
    };
}

/** 前端可见的赛事信息（不含推流码） */
function publicEventInfo(ev) {
    if (!ev) return null;
    return {
        id: ev.id, slug: ev.slug, title: ev.title, description: ev.description, coverUrl: ev.coverUrl,
        status: ev.status, primaryStreamId: ev.primaryStreamId, startedAt: ev.startedAt, endedAt: ev.endedAt
    };
}

/** 赛事挂载的频道（按 sort, id 排序）：公开信息 + roleLabel/sort */
async function eventStreams(eventId) {
    const settings = await getSettings();
    const rows = await db.all(
        `SELECT s.*, es.role_label AS es_role_label, es.sort AS es_sort, es.id AS es_id
         FROM live_event_streams es JOIN live_streams s ON s.id = es.stream_id
         WHERE es.event_id = ? ORDER BY es.sort ASC, es.id ASC`,
        [Number(eventId) || 0]
    );
    return rows.map(r => ({
        streamId: r.id,
        ...publicStreamInfo(normalizeStream(r, settings)),
        roleLabel: r.es_role_label || '',
        sort: Number(r.es_sort) || 0
    }));
}

/** 频道挂载到哪些未结束的赛事（on_publish 广播用） */
async function eventsOfStream(streamId) {
    return db.all(
        `SELECT e.id, e.slug FROM live_events e JOIN live_event_streams es ON es.event_id = e.id
         WHERE es.stream_id = ? AND e.status IN ('standby','live')`,
        [Number(streamId) || 0]
    );
}

async function getEventById(id) {
    const row = await db.get('SELECT * FROM live_events WHERE id = ?', [Number(id) || 0]);
    if (!row) return null;
    const ev = normalizeEvent(row);
    ev.streams = await eventStreams(ev.id);
    return ev;
}

async function getEventBySlug(slug) {
    const row = await db.get('SELECT * FROM live_events WHERE slug = ?', [String(slug || '').trim().toLowerCase().slice(0, 48)]);
    if (!row) return null;
    const ev = normalizeEvent(row);
    ev.streams = await eventStreams(ev.id);
    return ev;
}

async function listEvents({ includeEnded = false } = {}) {
    const rows = includeEnded
        ? await db.all(`SELECT * FROM live_events ORDER BY CASE status WHEN 'live' THEN 0 WHEN 'standby' THEN 1 ELSE 2 END, id DESC`)
        : await db.all(`SELECT * FROM live_events WHERE status IN ('standby','live') ORDER BY CASE status WHEN 'live' THEN 0 ELSE 1 END, id DESC`);
    const out = [];
    for (const r of rows) {
        const ev = normalizeEvent(r);
        ev.streams = await eventStreams(ev.id);
        out.push(ev);
    }
    return out;
}

/** 替换赛事的主播位列表：members = [{streamId, roleLabel, sort}] */
async function setEventStreams(eventId, members) {
    const raw = Array.isArray(members) ? members : [];
    const seen = new Set();
    const list = [];
    for (let i = 0; i < raw.length; i++) {
        const m = raw[i] || {};
        const streamId = Number(m.streamId ?? m.stream_id ?? m.id) || 0;
        if (!streamId || seen.has(streamId)) continue;
        seen.add(streamId);
        const s = await db.get('SELECT id FROM live_streams WHERE id = ?', [streamId]);
        if (!s) throw mkErr('STREAM_NOT_FOUND');
        list.push({
            streamId,
            roleLabel: String(m.roleLabel ?? m.role_label ?? '').slice(0, 24),
            sort: Number.isFinite(Number(m.sort)) ? Number(m.sort) : i
        });
    }
    await withWrite(async () => {
        await db.run('DELETE FROM live_event_streams WHERE event_id = ?', [eventId]);
        for (const m of list) {
            await db.run(
                'INSERT INTO live_event_streams (event_id, stream_id, role_label, sort) VALUES (?, ?, ?, ?)',
                [eventId, m.streamId, m.roleLabel, m.sort]
            );
        }
    });
    return eventStreams(eventId);
}

/** 主视角兜底：未指定或不在成员里 → 取第一个成员 */
async function fixEventPrimary(ev) {
    if (!ev) return ev;
    if (ev.streams.length && !ev.streams.some(s => s.streamId === ev.primaryStreamId)) {
        await db.run('UPDATE live_events SET primary_stream_id = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?', [ev.streams[0].streamId, ev.id]);
        return getEventById(ev.id);
    }
    return ev;
}

async function createEvent(body = {}) {
    const slug = String(body.slug || '').trim().toLowerCase();
    if (!isValidEventSlug(slug)) throw mkErr('BAD_SLUG');
    const exists = await db.get('SELECT id FROM live_events WHERE slug = ?', [slug]);
    if (exists) throw mkErr('SLUG_TAKEN');
    const r = await db.run(
        `INSERT INTO live_events (slug, title, description, cover_url, status, primary_stream_id)
         VALUES (?, ?, ?, ?, 'standby', ?)`,
        [
            slug, String(body.title || slug).slice(0, 120), String(body.description || '').slice(0, 500),
            String(body.coverUrl || body.cover_url || '').slice(0, 500), Number(body.primaryStreamId) || null
        ]
    );
    if (body.members || body.streamIds) {
        const members = body.members || (body.streamIds || []).map((id, i) => ({ streamId: id, sort: i }));
        await setEventStreams(r.id, members);
    }
    return fixEventPrimary(await getEventById(r.id));
}

async function updateEvent(id, body = {}) {
    const ev = await getEventById(id);
    if (!ev) throw mkErr('NOT_FOUND');
    const sets = [];
    const params = [];
    if (body.title !== undefined) { sets.push('title = ?'); params.push(String(body.title).slice(0, 120)); }
    if (body.description !== undefined) { sets.push('description = ?'); params.push(String(body.description).slice(0, 500)); }
    if (body.coverUrl !== undefined || body.cover_url !== undefined) {
        sets.push('cover_url = ?'); params.push(String(body.coverUrl !== undefined ? body.coverUrl : body.cover_url).slice(0, 500));
    }
    if (body.primaryStreamId !== undefined) {
        sets.push('primary_stream_id = ?'); params.push(Number(body.primaryStreamId) || null);
    }
    if (body.status !== undefined && ['standby', 'live', 'ended'].includes(body.status)) {
        sets.push('status = ?'); params.push(body.status);
        if (body.status === 'live') sets.push('started_at = COALESCE(started_at, CURRENT_TIMESTAMP), ended_at = NULL');
        if (body.status === 'ended') sets.push('ended_at = CURRENT_TIMESTAMP');
    }
    if (sets.length) {
        await db.run(`UPDATE live_events SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [...params, ev.id]);
    }
    if (body.members || body.streamIds) {
        const members = body.members || (body.streamIds || []).map((sid, i) => ({ streamId: sid, sort: i }));
        await setEventStreams(ev.id, members);
    }
    const fresh = await getEventById(ev.id);
    // 赛事开播：成员频道里还在 standby/idle 的，事件级开播不改频道本身状态（频道状态由推流决定）
    return fixEventPrimary(fresh);
}

async function deleteEvent(id) {
    const ev = await getEventById(id);
    if (!ev) throw mkErr('NOT_FOUND');
    await withWrite(async () => {
        await db.run('DELETE FROM live_event_streams WHERE event_id = ?', [ev.id]);
        await db.run('DELETE FROM live_events WHERE id = ?', [ev.id]);
    });
    return ev;
}

/* ------------------------------ 播放令牌 ------------------------------ */

/**
 * 播放令牌（事件级）：ss = 允许观看的 slug 列表（单频道 = [slug]，赛事 = 该赛事全部频道）
 *  - 4H8G nginx auth_request → /api/live/verify 会解析 X-Original-URI 里的 /live/<name>.m3u8 并校验 name ∈ ss
 */
function signPlayToken({ userId, slug, slugs, eventId, guest, ttl }) {
    const list = (Array.isArray(slugs) ? slugs : [slug || DEFAULT_SLUG]).filter(Boolean).map(String);
    const payload = {
        u: userId ? Number(userId) : 0,
        s: list[0] || DEFAULT_SLUG,
        ss: list,
        ev: Number(eventId) || 0,
        g: guest ? 1 : 0,
        iat: nowSec(),
        e: nowSec() + Math.max(5, Number(ttl) || 60)
    };
    const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
    const sig = crypto.createHmac('sha256', PLAY_SECRET).update(body).digest('base64url');
    return `${body}.${sig}`;
}

/** 令牌是否放行某个流名（slug） */
function tokenAllowsStream(payload, name) {
    if (!payload || !name) return false;
    const list = Array.isArray(payload.ss) && payload.ss.length ? payload.ss : [payload.s || DEFAULT_SLUG];
    return list.includes(String(name));
}

/** 游客试看起点 cookie：{start}.{hmac}（签发/校验，防止刷新白嫖与伪造） */
function signTrialStart(startSec) {
    const body = String(Math.floor(Number(startSec) || 0));
    const sig = crypto.createHmac('sha256', PLAY_SECRET).update('trial:' + body).digest('base64url').slice(0, 16);
    return `${body}.${sig}`;
}

function verifyTrialStart(value) {
    const [body, sig] = String(value || '').split('.');
    if (!body || !sig) return null;
    const expect = crypto.createHmac('sha256', PLAY_SECRET).update('trial:' + body).digest('base64url').slice(0, 16);
    const a = Buffer.from(sig);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const n = Number(body);
    return Number.isFinite(n) && n > 0 ? n : null;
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

/** 房间键：单频道 stream:<id>；赛事 event:<id>（聊天室/在线数/广播都按房间键） */
function streamRoom(streamId) { return `stream:${Number(streamId) || 0}`; }
function eventRoom(eventId) { return `event:${Number(eventId) || 0}`; }

/** roomKey -> Set<client>；client = { ws, userId, username, nickname, avatar, guest, room, streamId, eventId, eventSlug, ip, connectedAt, muted:false } */
const rooms = new Map();
/** roomKey -> { at, count } 最近一次人数广播 */
const countCache = new Map();

function roomOf(roomKey) {
    if (!rooms.has(roomKey)) rooms.set(roomKey, new Set());
    return rooms.get(roomKey);
}

function viewerCount(roomKey) {
    const set = rooms.get(roomKey);
    if (!set) return 0;
    let n = 0;
    for (const c of set) if (c.ws.readyState === WebSocket.OPEN) n++;
    return n;
}

/** 在线观众列表（按 userId 去重；游客汇总计数） */
function getViewers(roomKey) {
    const set = rooms.get(roomKey) || new Set();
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

function broadcast(roomKey, obj) {
    const set = rooms.get(roomKey);
    if (!set) return;
    const data = JSON.stringify(obj);
    for (const c of set) {
        if (c.ws.readyState === WebSocket.OPEN) {
            try { c.ws.send(data); } catch (e) { /* 忽略 */ }
        }
    }
}

function pushCount(roomKey, force) {
    const now = Date.now();
    const last = countCache.get(roomKey);
    if (!force && last && now - last.at < 4000) return;
    countCache.set(roomKey, { at: now, count: viewerCount(roomKey) });
    broadcast(roomKey, { type: 'online', count: viewerCount(roomKey) });
}

function broadcastStream(roomKey, payload) {
    broadcast(roomKey, { type: 'stream', stream: payload });
}

/** 某用户在某房间的所有连接 */
function userClients(roomKey, userId) {
    const out = [];
    for (const c of roomOf(roomKey)) if (c.userId === userId) out.push(c);
    return out;
}

function kickUser(roomKey, userId, reason) {
    const list = userClients(roomKey, userId);
    for (const c of list) {
        try {
            c.ws.send(JSON.stringify({ type: 'kicked', reason: reason || '你已被管理员移出直播间' }));
            c.ws.close(4004, 'kicked');
        } catch (e) { /* 忽略 */ }
    }
    return list.length;
}

function setMutedLocal(roomKey, userId, muted) {
    for (const c of roomOf(roomKey)) if (c.userId === userId) c.muted = muted;
}

/**
 * 频道状态变化（上/下线）时向所有相关房间广播：
 *  - 频道自己的房间 stream:<id>
 *  - 挂载了该频道且未结束的赛事房间 event:<id>
 * 返回被通知的赛事列表。
 */
async function broadcastStreamEverywhere(stream) {
    const info = publicStreamInfo(stream);
    broadcast(streamRoom(stream.id), { type: 'stream', stream: info });
    let events = [];
    try { events = await eventsOfStream(stream.id); } catch (e) { events = []; }
    for (const e of events) broadcast(eventRoom(e.id), { type: 'stream', stream: info });
    return events;
}

/** 往赛事房间（以及频道自己的房间）发一条系统消息，并入库 */
async function systemMessage({ streamId = 0, eventId = 0, content, only = false }) {
    const text = cleanContent(content);
    if (!text) return null;
    let ins = null;
    try {
        ins = await db.run(
            `INSERT INTO live_messages (stream_id, event_id, user_id, nickname, content, type) VALUES (?, ?, 0, '系统', ?, 'system')`,
            [Number(streamId) || 0, Number(eventId) || 0, text]
        );
    } catch (e) { /* 记录失败不阻断广播 */ }
    const message = {
        id: ins ? ins.id : 0, userId: 0, nickname: '系统', content: text, type: 'system',
        createdAt: db.getLocalTimestamp ? db.getLocalTimestamp() : new Date().toISOString().slice(0, 19).replace('T', ' ')
    };
    if (eventId) broadcast(eventRoom(eventId), { type: 'chat', message });
    else if (streamId) {
        broadcast(streamRoom(streamId), { type: 'chat', message });
        if (!only) {
            try {
                const evs = await eventsOfStream(streamId);
                for (const e of evs) broadcast(eventRoom(e.id), { type: 'chat', message });
            } catch (e) { /* 忽略 */ }
        }
    }
    return message;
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

/**
 * 是否在某房间被禁言：event 房间查 event_id；频道房间查 stream_id 且 event_id = 0。
 * target = { streamId, eventId }
 */
async function isMutedInRoom(target, userId) {
    const eventId = Number(target && target.eventId) || 0;
    const streamId = Number(target && target.streamId) || 0;
    let row;
    if (eventId) {
        row = await db.get(
            `SELECT muted_until FROM live_bans WHERE event_id = ? AND user_id = ? ORDER BY id DESC LIMIT 1`,
            [eventId, userId]
        );
    } else {
        row = await db.get(
            `SELECT muted_until FROM live_bans WHERE stream_id = ? AND event_id = 0 AND user_id = ? ORDER BY id DESC LIMIT 1`,
            [streamId, userId]
        );
    }
    if (!row || !row.muted_until) return false;
    const until = row.muted_until;
    return until === 'permanent' || until > db.getLocalTimestamp();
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
            const eventSlug = (url.searchParams.get('event') || '').trim().toLowerCase().slice(0, 48);
            const slug = (url.searchParams.get('slug') || DEFAULT_SLUG).slice(0, 32);
            const token = url.searchParams.get('token') || '';
            const settings = await getSettings();
            if (settings.enabled === '0') { ws.close(4003, 'live_disabled'); return; }

            // 解析房间：赛事模式（event=<slug>）或单频道模式（slug=<slug>）
            let ev = null;
            let stream = null;
            let eventId = 0;
            let streamsPayload = null;
            if (eventSlug) {
                ev = await getEventBySlug(eventSlug);
                if (!ev) { ws.close(4004, 'no_event'); return; }
                eventId = ev.id;
                if (ev.streams.length) {
                    const primary = ev.streams.find(s => s.streamId === ev.primaryStreamId) || ev.streams[0];
                    stream = await getStreamById(primary.streamId);
                    streamsPayload = ev.streams.map(s => ({
                        streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...publicStreamInfo(s)
                    }));
                }
            } else {
                stream = await getStreamBySlug(slug);
                if (!stream) { ws.close(4004, 'no_stream'); return; }
            }
            const streamId = stream ? stream.id : 0;
            const room = eventId ? eventRoom(eventId) : streamRoom(streamId);
            const target = { streamId, eventId };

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
                slug: stream ? stream.slug : '',
                streamId,
                eventId,
                errorSlug: eventSlug,
                room,
                ip: (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim(),
                connectedAt: Date.now(),
                muted: false
            };
            if (user) client.muted = await isMutedInRoom(target, user.id);

            roomOf(room).add(client);
            ws.isAlive = true;
            ws.on('pong', () => { ws.isAlive = true; });

            // 初始化：最近 50 条消息 + 在线人数 + 直播间/赛事信息
            let history = [];
            try {
                if (eventId) {
                    history = await db.all(
                        `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
                         WHERE event_id = ? AND status = 'ok' ORDER BY id DESC LIMIT 50`,
                        [eventId]
                    );
                } else {
                    history = await db.all(
                        `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
                         WHERE stream_id = ? AND event_id = 0 AND status = 'ok' ORDER BY id DESC LIMIT 50`,
                        [streamId]
                    );
                }
                history.reverse();
            } catch (e) { /* 表未建时忽略 */ }

            safeSend(ws, {
                type: 'init',
                self: { id: client.userId, nickname: client.nickname, guest: client.guest, muted: client.muted },
                mode: eventId ? 'event' : 'stream',
                stream: stream ? publicStreamInfo(stream) : null,
                streams: streamsPayload,
                event: ev ? publicEventInfo(ev) : null,
                online: viewerCount(room),
                history: history.map(m => ({
                    id: m.id, userId: m.user_id, nickname: m.nickname, content: m.content,
                    type: m.type, createdAt: m.created_at, deleted: false
                }))
            });
            pushCount(room, true);

            ws.on('message', async (data) => {
                let msg;
                try { msg = JSON.parse(String(data)); } catch (e) { return; }
                if (!msg || typeof msg !== 'object') return;
                if (msg.type === 'ping') { safeSend(ws, { type: 'pong', t: Date.now() }); return; }
                if (msg.type !== 'chat') return;

                if (client.guest) { safeSend(ws, { type: 'chat_error', reason: '登录后才能发言' }); return; }
                const content = cleanContent(msg.content);
                if (!content) return;
                if (client.muted || await isMutedInRoom(target, client.userId)) {
                    client.muted = true;
                    safeSend(ws, { type: 'chat_error', reason: '你已被禁言' });
                    return;
                }
                const allowed = chatAllowed(client.userId);
                if (!allowed.ok) { safeSend(ws, { type: 'chat_error', reason: allowed.reason }); return; }

                let inserted;
                try {
                    inserted = await db.run(
                        `INSERT INTO live_messages (stream_id, event_id, user_id, nickname, content, type) VALUES (?, ?, ?, ?, ?, 'chat')`,
                        [eventId ? 0 : streamId, eventId, client.userId, client.nickname, content]
                    );
                } catch (e) { logger.error('live chat insert failed:', e.message); return; }

                broadcast(room, {
                    type: 'chat',
                    message: {
                        id: inserted.id, userId: client.userId, nickname: client.nickname,
                        avatar: client.avatar, content, type: 'chat',
                        createdAt: new Date().toISOString().slice(0, 19).replace('T', ' ')
                    }
                });
            });

            ws.on('close', () => {
                roomOf(room).delete(client);
                pushCount(room, true);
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
            const updated = { ...stream, status: 'offline' };
            await broadcastStreamEverywhere(updated);
            await systemMessage({ streamId: stream.id, content: reason });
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
    listStreams,
    pickStreamFields,
    updateStream,
    isValidStreamSlug,
    isValidEventSlug,
    createStream,
    deleteStream,
    signPlayToken,
    verifyPlayToken,
    tokenAllowsStream,
    signTrialStart,
    verifyTrialStart,
    previewReadyAt,
    /* 赛事（多路直播） */
    normalizeEvent,
    publicEventInfo,
    eventStreams,
    eventsOfStream,
    getEventById,
    getEventBySlug,
    listEvents,
    setEventStreams,
    createEvent,
    updateEvent,
    deleteEvent,
    /* WebSocket */
    initLiveWs,
    streamRoom,
    eventRoom,
    viewerCount,
    getViewers,
    broadcast,
    pushCount,
    broadcastStream,
    broadcastStreamEverywhere,
    systemMessage,
    kickUser,
    setMutedLocal,
    isMutedInRoom,
    authFromToken,
    publicStreamInfo,
    srsApi,
    fetchSrsStream,
    enforcePublishLimits,
    buildSrsTranscodeConf
};
