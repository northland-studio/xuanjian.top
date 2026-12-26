/**
 * 直播间 API（HK）
 *
 * 公开：
 *   GET  /api/live/config                 ?slug= 或 ?event=
 *   GET  /api/live/events                 进行中的赛事（多路直播）
 *   GET  /api/live/event/:slug            单个赛事详情（含主播位列表）
 *   GET  /api/live/stream/:slug           单频道信息
 *   POST /api/live/play-token             body { slug } 或 { event }；未登录 → 试看（cookie 固定试看起点）
 *   GET  /api/live/verify                 nginx auth_request 校验（4H8G 媒体服务器调用）
 *   GET  /api/live/messages               ?slug= 或 ?event=
 *   WS   /api/live/ws?slug=main | ?event=slug
 *
 * 登录：
 *   GET  /api/live/my-streams             我负责（或有 live.broadcast 权限）的频道与推流码
 *
 * 后台（live.manage / live.chat.moderate）：
 *   GET    /api/live/admin/overview
 *   PUT    /api/live/admin/settings
 *   POST   /api/live/admin/streams            新建频道（主播位）
 *   PUT    /api/live/admin/streams/:id
 *   DELETE /api/live/admin/streams/:id
 *   POST   /api/live/admin/streams/:id/start|stop|rotate-key
 *   POST   /api/live/admin/events             新建赛事
 *   PUT    /api/live/admin/events/:id
 *   DELETE /api/live/admin/events/:id
 *   POST   /api/live/admin/events/:id/start|end
 *   GET    /api/live/admin/messages
 *   DELETE /api/live/admin/messages/:id
 *   POST   /api/live/admin/ban | /unban | /kick | /announce   （streamId 或 eventId）
 *   GET    /api/live/admin/viewers?slug= | ?event=
 *
 * SRS 回调（4H8G nginx 转发，需 X-Live-Hook-Secret）：
 *   POST /api/live/srs/on_publish | on_unpublish
 */
const express = require('express');
const crypto = require('crypto');
const db = require('../database');
const live = require('../lib/live');
const { optionalAuthMiddleware, requirePermission, authMiddleware } = require('../middleware/auth');
const { hasPermission } = require('../lib/permissions/auth-context');

const router = express.Router();

const MEDIA_ORIGIN = (process.env.LIVE_MEDIA_ORIGIN || 'https://live.xuanjian.top').replace(/\/$/, '');
const HOOK_SECRET = process.env.LIVE_HOOK_SECRET || crypto.createHash('sha256').update('live-hook:' + (process.env.JWT_SECRET || 'xuanjian')).digest('hex').slice(0, 32);
const LOGIN_TOKEN_TTL = 6 * 3600;
const TRIAL_COOKIE = 'xj_live_trial';

/* ---------- 简易内存限流（按 IP） ---------- */
const buckets = new Map();
function rateLimit(name, max, windowMs) {
    return (req, res, next) => {
        const ip = (req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').toString().split(',')[0].trim();
        const key = name + ':' + ip;
        const now = Date.now();
        let b = buckets.get(key);
        if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
        b.count++;
        if (b.count > max) {
            res.setHeader('Retry-After', Math.ceil((windowMs - (now - b.start)) / 1000));
            return res.status(429).json({ error: 'RATE_LIMITED', message: '请求过于频繁' });
        }
        next();
    };
}
setInterval(() => {
    const now = Date.now();
    for (const [k, b] of buckets) if (now - b.start > 600000) buckets.delete(k);
}, 300000).unref();

function slugOf(req) {
    return String((req.query && req.query.slug) || (req.body && req.body.slug) || live.DEFAULT_SLUG).slice(0, 32) || live.DEFAULT_SLUG;
}
function eventSlugOf(req) {
    return String((req.query && req.query.event) || (req.body && req.body.event) || '').trim().toLowerCase().slice(0, 48);
}

function hooksAuth(req, res, next) {
    const got = String(req.headers['x-live-hook-secret'] || '');
    const a = Buffer.from(got);
    const b = Buffer.from(HOOK_SECRET);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
}

/** 把 live 模块的错误码映射成 HTTP 状态 */
const ERR_STATUS = {
    BAD_SLUG: 400, SLUG_TAKEN: 409, NOT_FOUND: 404, STREAM_NOT_FOUND: 400,
    CANNOT_DELETE_MAIN: 400, STREAM_LIVE: 409
};
function sendLibError(res, e) {
    if (e && e.code && ERR_STATUS[e.code]) return res.status(ERR_STATUS[e.code]).json({ error: e.code });
    console.error('live route error:', e && e.message);
    return res.status(500).json({ error: 'SERVER_ERROR' });
}

function parseCookies(req) {
    const out = {};
    const raw = String(req.headers.cookie || '');
    for (const part of raw.split(';')) {
        const i = part.indexOf('=');
        if (i < 0) continue;
        const k = part.slice(0, i).trim();
        const v = part.slice(i + 1).trim();
        if (k) { try { out[k] = decodeURIComponent(v); } catch (e) { out[k] = v; } }
    }
    return out;
}

/**
 * 游客试看状态：用签名 cookie 固定第一次开始试看的时间，
 * 刷新页面 / 换视角都从同一个起点继续计时，不能靠刷新续期。
 */
function trialState(req, guestSeconds) {
    const now = Math.floor(Date.now() / 1000);
    const raw = parseCookies(req)[TRIAL_COOKIE] || '';
    let start = live.verifyTrialStart(raw);
    let fresh = false;
    if (start === null || start > now + 5 || start < now - 7 * 86400) {
        start = now;
        fresh = true;
    }
    const elapsed = now - start;
    const left = Math.max(0, Number(guestSeconds) - elapsed);
    return { start, left, fresh };
}

function setTrialCookie(req, res, start) {
    const secure = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
    const val = live.signTrialStart(start);
    res.setHeader('Set-Cookie', `${TRIAL_COOKIE}=${val}; Path=/; Max-Age=${7 * 86400}; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}

/* ============================== 公开接口 ============================== */

router.get('/config', async (req, res) => {
    try {
        const settings = await live.getSettings();
        const evSlug = eventSlugOf(req);
        if (evSlug) {
            const ev = await live.getEventBySlug(evSlug);
            if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
            return res.json({
                enabled: settings.enabled !== '0',
                guestPreview: settings.guest_preview !== '0',
                event: live.publicEventInfo(ev),
                streams: ev.streams.map(s => ({ streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...live.publicStreamInfo(s) })),
                stream: ev.streams.length ? live.publicStreamInfo(ev.streams.find(s => s.streamId === ev.primaryStreamId) || ev.streams[0]) : null,
                mediaOrigin: MEDIA_ORIGIN
            });
        }
        const stream = await live.getStreamBySlug(slugOf(req));
        res.json({
            enabled: settings.enabled !== '0',
            guestPreview: settings.guest_preview !== '0',
            stream: stream ? live.publicStreamInfo(stream) : null,
            mediaOrigin: MEDIA_ORIGIN
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/** 进行中的赛事（多路直播聚合） */
router.get('/events', rateLimit('events', 120, 60000), async (req, res) => {
    try {
        const includeEnded = String(req.query.includeEnded || '') === '1';
        const events = await live.listEvents({ includeEnded });
        res.json({
            events: events.map(ev => ({
                ...live.publicEventInfo(ev),
                online: live.viewerCount(live.eventRoom(ev.id)),
                streams: ev.streams.map(s => ({ streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...live.publicStreamInfo(s) }))
            }))
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.get('/event/:slug', rateLimit('event', 240, 60000), async (req, res) => {
    try {
        const ev = await live.getEventBySlug(String(req.params.slug || '').slice(0, 48));
        if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
        res.json({
            event: live.publicEventInfo(ev),
            online: live.viewerCount(live.eventRoom(ev.id)),
            streams: ev.streams.map(s => ({ streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...live.publicStreamInfo(s) }))
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.get('/stream/:slug', async (req, res) => {
    try {
        const stream = await live.getStreamBySlug(String(req.params.slug || live.DEFAULT_SLUG).slice(0, 32));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        res.json({
            stream: live.publicStreamInfo(stream),
            online: live.viewerCount(live.streamRoom(stream.id)),
            events: (await live.eventsOfStream(stream.id)).map(e => ({ slug: e.slug }))
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/**
 * 签发播放令牌
 * body: { slug? } 或 { event: '<赛事 slug>' }
 * 未登录：需要 allowGuest + guest_preview 且 guest_seconds>0；试看起点用签名 cookie 固定，token 有效期 = 剩余试看秒数
 * 已登录：有效期 6 小时，令牌同时覆盖赛事内全部主播位（ss）
 */
router.post('/play-token', rateLimit('play-token', 180, 60000), optionalAuthMiddleware, async (req, res) => {
    try {
        const settings = await live.getSettings();
        if (settings.enabled === '0') return res.status(403).json({ error: 'LIVE_DISABLED', message: '直播间暂未开放' });

        const evSlug = eventSlugOf(req);
        let ev = null;
        let streams = [];
        let primary = null;
        if (evSlug) {
            ev = await live.getEventBySlug(evSlug);
            if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
            if (!ev.streams.length) return res.status(404).json({ error: 'NO_STREAMS', message: '赛事尚未配置直播视角' });
            streams = ev.streams;
            primary = streams.find(s => s.streamId === ev.primaryStreamId) || streams[0];
        } else {
            const slug = slugOf(req);
            const stream = await live.getStreamBySlug(slug);
            if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
            streams = [stream];
            primary = stream;
        }
        const slugs = streams.map(s => s.slug);
        const eventId = ev ? ev.id : 0;

        let user = null;
        if (req.userId) {
            user = await db.get('SELECT id, level, is_frozen, account_origin FROM users WHERE id = ?', [req.userId]);
            if (user && user.is_frozen) user = null;
            if (user && settings.require_guild_origin === '1' && user.account_origin === 'external' && Number(user.level) < 1) user = null;
        }

        const primaryPublic = live.publicStreamInfo(primary);
        if (!user) {
            const guestSeconds = Math.max(0, Number(primary.guestSeconds) || 0);
            const guestOk = settings.guest_preview !== '0' && primary.allowGuest && guestSeconds > 0;
            if (!guestOk) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED', message: '登录后才能观看直播' });
            }
            const trial = trialState(req, guestSeconds);
            if (trial.fresh) setTrialCookie(req, res, trial.start);
            if (trial.left <= 0) {
                return res.status(429).json({
                    error: 'PREVIEW_ENDED', message: '试看已结束，登录后可观看完整直播',
                    previewSeconds: guestSeconds, previewLeft: 0
                });
            }
            const ttl = trial.left;
            const token = live.signPlayToken({ userId: 0, slug: primary.slug, slugs, eventId, guest: true, ttl });
            const exp = Math.floor(Date.now() / 1000) + ttl;
            return res.json({
                guest: true, token, expiresAt: exp, ttl,
                previewSeconds: guestSeconds, previewLeft: trial.left,
                urls: buildPlayUrls(primary.slug, token),
                urlsBySlug: buildUrlsBySlug(slugs, token),
                stream: primaryPublic,
                streams: streams.map(s => ({ streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...live.publicStreamInfo(s) })),
                event: ev ? live.publicEventInfo(ev) : null
            });
        }

        const token = live.signPlayToken({ userId: user.id, slug: primary.slug, slugs, eventId, guest: false, ttl: LOGIN_TOKEN_TTL });
        const exp = Math.floor(Date.now() / 1000) + LOGIN_TOKEN_TTL;
        res.json({
            guest: false, token, expiresAt: exp, ttl: LOGIN_TOKEN_TTL,
            previewSeconds: 0, previewLeft: 0,
            urls: buildPlayUrls(primary.slug, token),
            urlsBySlug: buildUrlsBySlug(slugs, token),
            stream: primaryPublic,
            streams: streams.map(s => ({ streamId: s.streamId, roleLabel: s.roleLabel, sort: s.sort, ...live.publicStreamInfo(s) })),
            event: ev ? live.publicEventInfo(ev) : null
        });
    } catch (e) {
        console.error('play-token error:', e.message);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

function buildPlayUrls(slug, token) {
    const q = '?token=' + encodeURIComponent(token);
    return {
        hls: `${MEDIA_ORIGIN}/live/${encodeURIComponent(slug)}.m3u8${q}`,
        flv: `${MEDIA_ORIGIN}/live/${encodeURIComponent(slug)}.flv${q}`
    };
}
function buildUrlsBySlug(slugs, token) {
    const out = {};
    for (const s of slugs) out[s] = buildPlayUrls(s, token);
    return out;
}

/** nginx auth_request 校验：?token=xxx / Authorization: Bearer / X-Original-URI 里的 ?token= 与 /live/<name>.* */
router.get('/verify', rateLimit('verify', 12000, 60000), (req, res) => {
    const original = String(req.headers['x-original-uri'] || '');
    let token = String(req.query.token || '');
    if (!token) {
        const h = req.headers.authorization || '';
        if (/^Bearer /i.test(h)) token = h.slice(7);
    }
    // nginx auth_request 子请求不继承 query 串：从 X-Original-URI 里取 ?token=
    if (!token) {
        const q = original.split('?')[1] || '';
        if (q) {
            try { token = new URLSearchParams(q).get('token') || ''; } catch (e) { /* 忽略 */ }
        }
    }
    const p = live.verifyPlayToken(token);
    if (!p) return res.status(401).json({ error: 'INVALID_TOKEN' });

    // 请求的媒体名：/live/<name>.m3u8 或 /live/<name>.flv；令牌必须覆盖这个主播位（ss 列表）
    let name = '';
    if (original) {
        try {
            const pathname = new URL(original, 'http://localhost').pathname;
            const m = pathname.match(/\/live\/([^/]+?)\.(?:m3u8|flv)$/i);
            if (m) name = decodeURIComponent(m[1]);
        } catch (e) { name = ''; }
    }
    if (name && !live.tokenAllowsStream(p, name)) {
        return res.status(403).json({ error: 'STREAM_NOT_ALLOWED' });
    }
    res.setHeader('X-Live-User', String(p.u || 0));
    res.setHeader('X-Live-Guest', p.g ? '1' : '0');
    res.setHeader('X-Live-Slug', name || p.s || live.DEFAULT_SLUG);
    res.setHeader('X-Live-Event', String(p.ev || 0));
    res.setHeader('X-Live-Expires', String(p.e));
    res.status(200).json({ ok: true, user: p.u || 0, guest: !!p.g, eventId: p.ev || 0, expiresAt: p.e });
});

/** 最近弹幕（后备/首屏）：?slug= 或 ?event= */
router.get('/messages', rateLimit('messages', 120, 60000), async (req, res) => {
    try {
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const evSlug = eventSlugOf(req);
        let rows;
        if (evSlug) {
            const ev = await live.getEventBySlug(evSlug);
            if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
            rows = await db.all(
                `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
                 WHERE event_id = ? AND status = 'ok' ORDER BY id DESC LIMIT ?`,
                [ev.id, limit]
            );
        } else {
            const stream = await live.getStreamBySlug(slugOf(req));
            if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
            rows = await db.all(
                `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
                 WHERE stream_id = ? AND event_id = 0 AND status = 'ok' ORDER BY id DESC LIMIT ?`,
                [stream.id, limit]
            );
        }
        rows.reverse();
        res.json({
            messages: rows.map(m => ({
                id: m.id, userId: m.user_id, nickname: m.nickname, content: m.content,
                type: m.type, createdAt: m.created_at
            }))
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/** 我负责的频道与推流码（主播自查；有 live.broadcast 权限可看全部） */
router.get('/my-streams', authMiddleware, async (req, res) => {
    try {
        let streams;
        if (hasPermission(req, 'live.broadcast')) {
            streams = await live.listStreams();
        } else {
            streams = await live.listStreams({ ownerId: req.userId });
        }
        res.json({
            streams: streams.map(s => ({
                id: s.id, slug: s.slug, title: s.title, status: s.status,
                streamKey: s.streamKey, ownerId: s.ownerId,
                pushServer: 'rtmp://live.xuanjian.top/live',
                pushKey: `${s.slug}?key=${s.streamKey}`,
                pushUrl: `rtmp://live.xuanjian.top/live/${s.slug}?key=${s.streamKey}`
            }))
        });
    } catch (e) {
        sendLibError(res, e);
    }
});

/* ============================== SRS 回调 ============================== */

/** on_publish: SRS 推流时调用。推流名 = <slug>，鉴权串放在 param（?key=xxx） */
router.post('/srs/on_publish', hooksAuth, async (req, res) => {
    try {
        const body = req.body || {};
        const name = String(body.stream || body.streamName || '');
        const param = String(body.param || '');
        const app = String(body.app || 'live');
        const m = param.match(/(?:^|[?&])key=([^&]+)/);
        const key = m ? decodeURIComponent(m[1]) : '';
        if (!name || !key) return res.status(403).end('1');

        const stream = await live.getStreamBySlug(name);
        if (!stream) return res.status(403).end('1');
        const row = await db.get('SELECT stream_key FROM live_streams WHERE id = ?', [stream.id]);
        if (!row || row.stream_key !== key) return res.status(403).end('1');

        await db.run(
            `UPDATE live_streams SET status = 'live', started_at = COALESCE(started_at, CURRENT_TIMESTAMP),
             ended_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [stream.id]
        );
        const fresh = await live.getStreamBySlug(name);
        const events = await live.broadcastStreamEverywhere(fresh);
        await live.systemMessage({ streamId: fresh.id, content: '直播开始了', only: true });
        for (const e of events) {
            const rel = await db.get(
                'SELECT role_label FROM live_event_streams WHERE event_id = ? AND stream_id = ?',
                [e.id, fresh.id]
            );
            const label = (rel && rel.role_label) || fresh.title || fresh.slug;
            await live.systemMessage({ eventId: e.id, content: `${label} 视角已上线` });
        }
        live.enforcePublishLimits(name, 5000);
        res.status(200).end('0');
    } catch (e) {
        console.error('on_publish error:', e.message);
        res.status(200).end('1');
    }
});

/** on_unpublish: 推流结束 */
router.post('/srs/on_unpublish', hooksAuth, async (req, res) => {
    try {
        const body = req.body || {};
        const name = String(body.stream || body.streamName || '');
        const stream = name ? await live.getStreamBySlug(name) : null;
        if (stream) {
            await db.run(
                `UPDATE live_streams SET status = 'offline', ended_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
                [db.getLocalTimestamp(), stream.id]
            );
            const fresh = await live.getStreamBySlug(name);
            const events = await live.broadcastStreamEverywhere(fresh);
            await live.systemMessage({ streamId: fresh.id, content: '直播已结束，感谢观看', only: true });
            for (const e of events) {
                const rel = await db.get(
                    'SELECT role_label FROM live_event_streams WHERE event_id = ? AND stream_id = ?',
                    [e.id, fresh.id]
                );
                const label = (rel && rel.role_label) || fresh.title || fresh.slug;
                await live.systemMessage({ eventId: e.id, content: `${label} 视角已下线` });
            }
        }
        res.status(200).end('0');
    } catch (e) {
        res.status(200).end('1');
    }
});

/* ============================== 后台：直播间管理 ============================== */

const permManage = requirePermission(['live.manage']);
const permModerate = requirePermission(['live.chat.moderate']);

router.get('/admin/overview', authMiddleware, permManage, async (req, res) => {
    try {
        const settings = await live.getSettings();
        const all = await live.listStreams();
        const streams = all.map(s => ({
            ...s,
            online: live.viewerCount(live.streamRoom(s.id)),
            pushServer: 'rtmp://live.xuanjian.top/live',
            transcodeConf: live.buildSrsTranscodeConf(s)
        }));
        const events = (await live.listEvents({ includeEnded: true })).map(ev => ({
            ...ev,
            online: live.viewerCount(live.eventRoom(ev.id))
        }));
        let srsOnline = false;
        try {
            const r = await live.srsApi('/api/v1/versions');
            srsOnline = !!(r && r.ok);
        } catch (e) { srsOnline = false; }
        res.json({ settings, streams, events, srsOnline, mediaOrigin: MEDIA_ORIGIN });
    } catch (e) {
        console.error('live admin overview:', e.message);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.put('/admin/settings', authMiddleware, permManage, async (req, res) => {
    try {
        const b = req.body || {};
        const patch = {};
        if (b.enabled !== undefined) patch.enabled = b.enabled ? '1' : '0';
        if (b.guestPreview !== undefined) patch.guest_preview = b.guestPreview ? '1' : '0';
        if (b.guestSeconds !== undefined) patch.guest_seconds = String(Math.min(600, Math.max(0, Number(b.guestSeconds) || 0)));
        if (b.transcodeLadder !== undefined) {
            const parsed = typeof b.transcodeLadder === 'string' ? live.parseLadder(b.transcodeLadder) : b.transcodeLadder;
            patch.transcode_ladder = live.ladderToString(parsed);
        }
        if (b.maxWidth !== undefined) patch.max_width = String(Math.min(3840, Math.max(160, Number(b.maxWidth) || 1920)));
        if (b.maxHeight !== undefined) patch.max_height = String(Math.min(2160, Math.max(120, Number(b.maxHeight) || 1080)));
        if (b.maxBitrate !== undefined) patch.max_bitrate = String(Math.min(30000, Math.max(200, Number(b.maxBitrate) || 8000)));
        if (b.requireGuildOrigin !== undefined) patch.require_guild_origin = b.requireGuildOrigin ? '1' : '0';
        await live.setSettings(patch);
        res.json({ ok: true, settings: await live.getSettings() });
    } catch (e) {
        console.error('live admin settings:', e.message);
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/* ---------- 频道池（主播位）CRUD ---------- */

router.post('/admin/streams', authMiddleware, permManage, async (req, res) => {
    try {
        const fresh = await live.createStream(req.body || {});
        await db.run('UPDATE live_streams SET updated_at = CURRENT_TIMESTAMP WHERE id = ?', [fresh.id]);
        const fresh2 = await live.getStreamById(fresh.id);
        res.status(201).json({ ok: true, stream: fresh2 });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.put('/admin/streams/:id', authMiddleware, permManage, async (req, res) => {
    try {
        const stream = await live.getStreamById(Number(req.params.id));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const patch = live.pickStreamFields(req.body || {});
        await live.updateStream(stream.id, patch);
        const fresh = await live.getStreamById(stream.id);
        const events = await live.broadcastStreamEverywhere(fresh);
        // 挂载赛事的频道改了标题/说明也叫赛事房间更新一次
        for (const e of events) live.broadcast(live.eventRoom(e.id), { type: 'event-updated' });
        res.json({ ok: true, stream: fresh });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.delete('/admin/streams/:id', authMiddleware, permManage, async (req, res) => {
    try {
        const removed = await live.deleteStream(Number(req.params.id));
        res.json({ ok: true, slug: removed.slug });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.post('/admin/streams/:id/start', authMiddleware, permManage, async (req, res) => {
    try {
        const stream = await live.getStreamById(Number(req.params.id));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        await db.run(
            `UPDATE live_streams SET status = 'live', started_at = CURRENT_TIMESTAMP, ended_at = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [stream.id]
        );
        const fresh = await live.getStreamById(stream.id);
        await live.broadcastStreamEverywhere(fresh);
        await live.systemMessage({ streamId: fresh.id, content: '直播开始了' });
        res.json({ ok: true, stream: live.publicStreamInfo(fresh) });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/streams/:id/stop', authMiddleware, permManage, async (req, res) => {
    try {
        const stream = await live.getStreamById(Number(req.params.id));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        await db.run(
            `UPDATE live_streams SET status = 'offline', ended_at = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
            [db.getLocalTimestamp(), stream.id]
        );
        const fresh = await live.getStreamById(stream.id);
        await live.broadcastStreamEverywhere(fresh);
        await live.systemMessage({ streamId: fresh.id, content: '直播已结束，感谢观看' });
        res.json({ ok: true, stream: live.publicStreamInfo(fresh) });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/streams/:id/rotate-key', authMiddleware, permManage, async (req, res) => {
    try {
        const stream = await live.getStreamById(Number(req.params.id));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const newKey = crypto.randomBytes(12).toString('hex');
        await db.run(`UPDATE live_streams SET stream_key = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, [newKey, stream.id]);
        res.json({ ok: true, streamKey: newKey });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/* ---------- 赛事（多路直播聚合）管理 ---------- */

router.post('/admin/events', authMiddleware, permManage, async (req, res) => {
    try {
        const ev = await live.createEvent(req.body || {});
        res.status(201).json({ ok: true, event: ev });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.put('/admin/events/:id', authMiddleware, permManage, async (req, res) => {
    try {
        const ev = await live.updateEvent(Number(req.params.id), req.body || {});
        live.broadcast(live.eventRoom(ev.id), { type: 'event-updated' });
        res.json({ ok: true, event: ev });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.delete('/admin/events/:id', authMiddleware, permManage, async (req, res) => {
    try {
        const ev = await live.deleteEvent(Number(req.params.id));
        res.json({ ok: true, slug: ev.slug });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.post('/admin/events/:id/start', authMiddleware, permManage, async (req, res) => {
    try {
        const ev = await live.updateEvent(Number(req.params.id), { status: 'live' });
        if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
        live.broadcast(live.eventRoom(ev.id), { type: 'event-updated' });
        res.json({ ok: true, event: ev });
    } catch (e) {
        sendLibError(res, e);
    }
});

router.post('/admin/events/:id/end', authMiddleware, permManage, async (req, res) => {
    try {
        const ev = await live.updateEvent(Number(req.params.id), { status: 'ended' });
        if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
        live.broadcast(live.eventRoom(ev.id), { type: 'event-updated' });
        res.json({ ok: true, event: ev });
    } catch (e) {
        sendLibError(res, e);
    }
});

/* ============================== 后台：弹幕管理 ============================== */

/** 解析管理动作的作用域：{ eventId } 或 { streamId } → { eventId, streamId, room } */
async function resolveTarget(body) {
    const eventId = Number(body && body.eventId) || 0;
    const streamId = Number(body && body.streamId) || 0;
    if (eventId) {
        const ev = await live.getEventById(eventId);
        if (!ev) return null;
        return { eventId, streamId: 0, room: live.eventRoom(eventId), event: ev };
    }
    const stream = await live.getStreamById(streamId);
    if (!stream) return null;
    return { eventId: 0, streamId: stream.id, room: live.streamRoom(stream.id), stream };
}

router.get('/admin/messages', authMiddleware, permModerate, async (req, res) => {
    try {
        const streamId = Number(req.query.streamId) || 0;
        const eventId = Number(req.query.eventId) || 0;
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
        let rows;
        if (eventId) {
            rows = await db.all(`SELECT * FROM live_messages WHERE event_id = ? ORDER BY id DESC LIMIT ?`, [eventId, limit]);
        } else if (streamId) {
            rows = await db.all(`SELECT * FROM live_messages WHERE stream_id = ? AND event_id = 0 ORDER BY id DESC LIMIT ?`, [streamId, limit]);
        } else {
            rows = await db.all(`SELECT * FROM live_messages ORDER BY id DESC LIMIT ?`, [limit]);
        }
        res.json({
            messages: rows.map(m => ({
                id: m.id, streamId: m.stream_id, eventId: m.event_id || 0, userId: m.user_id, nickname: m.nickname,
                content: m.content, type: m.type, status: m.status, createdAt: m.created_at
            }))
        });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.delete('/admin/messages/:id', authMiddleware, permModerate, async (req, res) => {
    try {
        const msg = await db.get('SELECT * FROM live_messages WHERE id = ?', [Number(req.params.id)]);
        if (!msg) return res.status(404).json({ error: 'NOT_FOUND' });
        await db.run(`UPDATE live_messages SET status = 'deleted' WHERE id = ?`, [msg.id]);
        const room = msg.event_id ? live.eventRoom(msg.event_id) : live.streamRoom(msg.stream_id);
        live.broadcast(room, { type: 'delete', id: msg.id });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/ban', authMiddleware, permModerate, async (req, res) => {
    try {
        const b = req.body || {};
        const target = await resolveTarget(b);
        if (!target) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(b.userId);
        if (!uid || uid <= 0) return res.status(400).json({ error: 'BAD_USER' });
        if (uid === req.userId) return res.status(400).json({ error: 'CANNOT_BAN_SELF' });

        let until = 'permanent';
        if (Number(b.seconds) > 0) {
            until = new Date(Date.now() + Number(b.seconds) * 1000).toISOString().slice(0, 19).replace('T', ' ');
        }
        await db.run(
            `INSERT INTO live_bans (stream_id, event_id, user_id, muted_until, reason, by_user_id) VALUES (?, ?, ?, ?, ?, ?)`,
            [target.streamId, target.eventId, uid, until, String(b.reason || '').slice(0, 200), req.userId]
        );
        live.setMutedLocal(target.room, uid, true);
        live.broadcast(target.room, { type: 'mute', userId: uid, until });
        res.json({ ok: true, until });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/unban', authMiddleware, permModerate, async (req, res) => {
    try {
        const b = req.body || {};
        const target = await resolveTarget(b);
        if (!target) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(b.userId);
        if (target.eventId) {
            await db.run(`UPDATE live_bans SET muted_until = NULL WHERE event_id = ? AND user_id = ?`, [target.eventId, uid]);
        } else {
            await db.run(`UPDATE live_bans SET muted_until = NULL WHERE stream_id = ? AND event_id = 0 AND user_id = ?`, [target.streamId, uid]);
        }
        live.setMutedLocal(target.room, uid, false);
        live.broadcast(target.room, { type: 'unmute', userId: uid });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/kick', authMiddleware, permModerate, async (req, res) => {
    try {
        const b = req.body || {};
        const target = await resolveTarget(b);
        if (!target) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(b.userId);
        if (!uid || uid <= 0) return res.status(400).json({ error: 'BAD_USER' });
        if (uid === req.userId) return res.status(400).json({ error: 'CANNOT_KICK_SELF' });
        if (target.eventId) {
            await db.run(`UPDATE live_bans SET kicked_at = CURRENT_TIMESTAMP WHERE event_id = ? AND user_id = ?`, [target.eventId, uid]);
        } else {
            await db.run(`UPDATE live_bans SET kicked_at = CURRENT_TIMESTAMP WHERE stream_id = ? AND event_id = 0 AND user_id = ?`, [target.streamId, uid]);
        }
        const n = live.kickUser(target.room, uid, b.reason);
        live.broadcast(target.room, { type: 'system', content: '一名观众已被移出直播间' });
        res.json({ ok: true, kicked: n });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/announce', authMiddleware, permModerate, async (req, res) => {
    try {
        const b = req.body || {};
        const target = await resolveTarget(b);
        if (!target) return res.status(404).json({ error: 'NOT_FOUND' });
        const text = String(b.content || '').trim().slice(0, 200);
        if (!text) return res.status(400).json({ error: 'EMPTY' });
        const message = await live.systemMessage({
            streamId: target.eventId ? 0 : target.streamId,
            eventId: target.eventId || 0,
            content: text
        });
        res.json({ ok: true, id: message ? message.id : 0 });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.get('/admin/viewers', authMiddleware, permModerate, async (req, res) => {
    try {
        if (eventSlugOf(req) || req.query.eventId) {
            const ev = req.query.eventId
                ? await live.getEventById(Number(req.query.eventId))
                : await live.getEventBySlug(eventSlugOf(req));
            if (!ev) return res.status(404).json({ error: 'NOT_FOUND' });
            const info = live.getViewers(live.eventRoom(ev.id));
            return res.json({ event: ev.slug, eventId: ev.id, online: info.total, viewers: info.viewers, guests: info.guests });
        }
        const slug = slugOf(req);
        const stream = await live.getStreamBySlug(slug);
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const info = live.getViewers(live.streamRoom(stream.id));
        res.json({ slug, streamId: stream.id, online: info.total, viewers: info.viewers, guests: info.guests });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

module.exports = router;
module.exports.HOOK_SECRET = HOOK_SECRET;
