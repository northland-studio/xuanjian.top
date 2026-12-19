/**
 * 直播间 API（HK）
 *
 * 公开：
 *   GET  /api/live/config
 *   GET  /api/live/stream/:slug
 *   POST /api/live/play-token        未登录 → 试看 token（默认 60s）
 *   GET  /api/live/verify            nginx auth_request 校验（4H8G 媒体服务器调用）
 *   GET  /api/live/messages          最近弹幕（WS 之外的后备）
 *   WS   /api/live/ws?slug=main      弹幕/聊天室
 *
 * 后台（live.manage / live.chat.moderate）：
 *   GET  /api/live/admin/overview
 *   PUT  /api/live/admin/settings
 *   PUT  /api/live/admin/streams/:id
 *   POST /api/live/admin/streams/:id/start|stop|rotate-key
 *   GET  /api/live/admin/messages
 *   DELETE /api/live/admin/messages/:id
 *   POST /api/live/admin/ban | /unban | /kick | /announce
 *   GET  /api/live/admin/viewers
 *
 * SRS 回调（4H8G nginx 转发，需 X-Live-Hook-Secret）：
 *   POST /api/live/srs/on_publish | on_unpublish
 */
const express = require('express');
const crypto = require('crypto');
const db = require('../database');
const live = require('../lib/live');
const { optionalAuthMiddleware, requirePermission, authMiddleware } = require('../middleware/auth');

const router = express.Router();

const MEDIA_ORIGIN = (process.env.LIVE_MEDIA_ORIGIN || 'https://live.xuanjian.top').replace(/\/$/, '');
const HOOK_SECRET = process.env.LIVE_HOOK_SECRET || crypto.createHash('sha256').update('live-hook:' + (process.env.JWT_SECRET || 'xuanjian')).digest('hex').slice(0, 32);
const LOGIN_TOKEN_TTL = 6 * 3600;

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

function hooksAuth(req, res, next) {
    const got = String(req.headers['x-live-hook-secret'] || '');
    const a = Buffer.from(got);
    const b = Buffer.from(HOOK_SECRET);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return res.status(403).json({ error: 'FORBIDDEN' });
    next();
}

/* ============================== 公开接口 ============================== */

router.get('/config', async (req, res) => {
    try {
        const settings = await live.getSettings();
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

router.get('/stream/:slug', async (req, res) => {
    try {
        const stream = await live.getStreamBySlug(String(req.params.slug || live.DEFAULT_SLUG).slice(0, 32));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        res.json({ stream: live.publicStreamInfo(stream), online: live.viewerCount(stream.slug) });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

/**
 * 签发播放令牌
 * body: { slug? }
 * 未登录：需要 allowGuest + guest_preview 且 guest_seconds>0，token 有效期=试看秒数
 * 已登录：有效期 6 小时
 */
router.post('/play-token', rateLimit('play-token', 120, 60000), optionalAuthMiddleware, async (req, res) => {
    try {
        const slug = slugOf(req);
        const settings = await live.getSettings();
        if (settings.enabled === '0') return res.status(403).json({ error: 'LIVE_DISABLED', message: '直播间暂未开放' });
        const stream = await live.getStreamBySlug(slug);
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });

        let user = null;
        if (req.userId) {
            user = await db.get('SELECT id, level, is_frozen, account_origin FROM users WHERE id = ?', [req.userId]);
            if (user && user.is_frozen) user = null;
            if (user && settings.require_guild_origin === '1' && user.account_origin === 'external' && Number(user.level) < 1) user = null;
        }

        if (!user) {
            const guestOk = settings.guest_preview !== '0' && stream.allowGuest && stream.guestSeconds > 0;
            if (!guestOk) {
                return res.status(401).json({ error: 'LOGIN_REQUIRED', message: '登录后才能观看直播' });
            }
            const token = live.signPlayToken({ userId: 0, slug, guest: true, ttl: stream.guestSeconds });
            const exp = Math.floor(Date.now() / 1000) + stream.guestSeconds;
            return res.json({
                guest: true, token, expiresAt: exp, ttl: stream.guestSeconds,
                previewSeconds: stream.guestSeconds,
                urls: buildPlayUrls(slug, token),
                stream: live.publicStreamInfo(stream)
            });
        }

        const token = live.signPlayToken({ userId: user.id, slug, guest: false, ttl: LOGIN_TOKEN_TTL });
        const exp = Math.floor(Date.now() / 1000) + LOGIN_TOKEN_TTL;
        res.json({
            guest: false, token, expiresAt: exp, ttl: LOGIN_TOKEN_TTL,
            previewSeconds: 0,
            urls: buildPlayUrls(slug, token),
            stream: live.publicStreamInfo(stream)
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

/** nginx auth_request 校验：?token=xxx 或 Authorization: Bearer */
router.get('/verify', rateLimit('verify', 6000, 60000), (req, res) => {
    let token = String(req.query.token || '');
    if (!token) {
        const h = req.headers.authorization || '';
        if (/^Bearer /i.test(h)) token = h.slice(7);
    }
    // nginx auth_request 子请求不继承 query 串：从 X-Original-URI 里取 ?token=
    if (!token) {
        const raw = String(req.headers['x-original-uri'] || '');
        const q = raw.split('?')[1] || '';
        if (q) {
            try { token = new URLSearchParams(q).get('token') || ''; } catch (e) { /* 忽略 */ }
        }
    }
    const p = live.verifyPlayToken(token);
    if (!p) return res.status(401).json({ error: 'INVALID_TOKEN' });
    res.setHeader('X-Live-User', String(p.u || 0));
    res.setHeader('X-Live-Guest', p.g ? '1' : '0');
    res.setHeader('X-Live-Slug', p.s || live.DEFAULT_SLUG);
    res.setHeader('X-Live-Expires', String(p.e));
    res.status(200).json({ ok: true, user: p.u || 0, guest: !!p.g, expiresAt: p.e });
});

/** 最近弹幕（后备/首屏） */
router.get('/messages', rateLimit('messages', 120, 60000), async (req, res) => {
    try {
        const slug = slugOf(req);
        const stream = await live.getStreamBySlug(slug);
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
        const rows = await db.all(
            `SELECT id, user_id, nickname, content, type, created_at FROM live_messages
             WHERE stream_id = ? AND status = 'ok' ORDER BY id DESC LIMIT ?`,
            [stream.id, limit]
        );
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
        live.broadcast(name, { type: 'stream', stream: live.publicStreamInfo(fresh) });
        live.broadcast(name, { type: 'system', content: '直播开始了' });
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
            live.broadcast(name, { type: 'stream', stream: live.publicStreamInfo(fresh) });
            live.broadcast(name, { type: 'system', content: '直播已结束，感谢观看' });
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
        const rows = await db.all('SELECT * FROM live_streams ORDER BY id ASC');
        const streams = [];
        for (const r of rows) {
            const s = live.normalizeStream(r, settings);
            s.streamKey = r.stream_key;
            s.online = live.viewerCount(r.slug);
            s.pushServer = 'rtmp://live.xuanjian.top/live';
            s.transcodeConf = live.buildSrsTranscodeConf(s);
            streams.push(s);
        }
        let srsOnline = false;
        try {
            const r = await live.srsApi('/api/v1/versions');
            srsOnline = !!(r && r.ok);
        } catch (e) { srsOnline = false; }
        res.json({ settings, streams, srsOnline, mediaOrigin: MEDIA_ORIGIN });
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

router.put('/admin/streams/:id', authMiddleware, permManage, async (req, res) => {
    try {
        const stream = await live.getStreamById(Number(req.params.id));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const patch = live.pickStreamFields(req.body || {});
        await live.updateStream(stream.id, patch);
        const fresh = await live.getStreamById(stream.id);
        live.broadcastStream(fresh.slug, live.publicStreamInfo(fresh));
        res.json({ ok: true, stream: fresh });
    } catch (e) {
        console.error('live admin update stream:', e.message);
        res.status(500).json({ error: 'SERVER_ERROR' });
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
        live.broadcastStream(fresh.slug, live.publicStreamInfo(fresh));
        live.broadcast(fresh.slug, { type: 'system', content: '直播开始了' });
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
        live.broadcastStream(fresh.slug, live.publicStreamInfo(fresh));
        live.broadcast(fresh.slug, { type: 'system', content: '直播已结束，感谢观看' });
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

/* ============================== 后台：弹幕管理 ============================== */

router.get('/admin/messages', authMiddleware, permModerate, async (req, res) => {
    try {
        const streamId = Number(req.query.streamId) || 0;
        const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 100));
        const rows = streamId
            ? await db.all(`SELECT * FROM live_messages WHERE stream_id = ? ORDER BY id DESC LIMIT ?`, [streamId, limit])
            : await db.all(`SELECT * FROM live_messages ORDER BY id DESC LIMIT ?`, [limit]);
        res.json({
            messages: rows.map(m => ({
                id: m.id, streamId: m.stream_id, userId: m.user_id, nickname: m.nickname,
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
        const stream = await db.get('SELECT slug FROM live_streams WHERE id = ?', [msg.stream_id]);
        if (stream) live.broadcast(stream.slug, { type: 'delete', id: msg.id });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/ban', authMiddleware, permModerate, async (req, res) => {
    try {
        const { streamId, userId, seconds, reason } = req.body || {};
        const stream = await live.getStreamById(Number(streamId));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(userId);
        if (!uid || uid <= 0) return res.status(400).json({ error: 'BAD_USER' });
        if (uid === req.userId) return res.status(400).json({ error: 'CANNOT_BAN_SELF' });

        let until = 'permanent';
        if (Number(seconds) > 0) {
            until = new Date(Date.now() + Number(seconds) * 1000).toISOString().slice(0, 19).replace('T', ' ');
        }
        await db.run(
            `INSERT INTO live_bans (stream_id, user_id, muted_until, reason, by_user_id) VALUES (?, ?, ?, ?, ?)`,
            [stream.id, uid, until, String(reason || '').slice(0, 200), req.userId]
        );
        live.setMutedLocal(stream.slug, uid, true);
        live.broadcast(stream.slug, { type: 'mute', userId: uid, until });
        res.json({ ok: true, until });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/unban', authMiddleware, permModerate, async (req, res) => {
    try {
        const { streamId, userId } = req.body || {};
        const stream = await live.getStreamById(Number(streamId));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(userId);
        await db.run(`UPDATE live_bans SET muted_until = NULL WHERE stream_id = ? AND user_id = ?`, [stream.id, uid]);
        live.setMutedLocal(stream.slug, uid, false);
        live.broadcast(stream.slug, { type: 'unmute', userId: uid });
        res.json({ ok: true });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/kick', authMiddleware, permModerate, async (req, res) => {
    try {
        const { streamId, userId, reason } = req.body || {};
        const stream = await live.getStreamById(Number(streamId));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const uid = Number(userId);
        if (!uid || uid <= 0) return res.status(400).json({ error: 'BAD_USER' });
        if (uid === req.userId) return res.status(400).json({ error: 'CANNOT_KICK_SELF' });
        await db.run(`UPDATE live_bans SET kicked_at = CURRENT_TIMESTAMP WHERE stream_id = ? AND user_id = ?`, [stream.id, uid]);
        const n = live.kickUser(stream.slug, uid, reason);
        live.broadcast(stream.slug, { type: 'system', content: '一名观众已被移出直播间' });
        res.json({ ok: true, kicked: n });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.post('/admin/announce', authMiddleware, permModerate, async (req, res) => {
    try {
        const { streamId, content } = req.body || {};
        const stream = await live.getStreamById(Number(streamId));
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        const text = String(content || '').trim().slice(0, 200);
        if (!text) return res.status(400).json({ error: 'EMPTY' });
        const ins = await db.run(
            `INSERT INTO live_messages (stream_id, user_id, nickname, content, type) VALUES (?, 0, '系统', ?, 'system')`,
            [stream.id, text]
        );
        live.broadcast(stream.slug, {
            type: 'chat',
            message: { id: ins.id, userId: 0, nickname: '系统', content: text, type: 'system', createdAt: db.getLocalTimestamp() }
        });
        res.json({ ok: true, id: ins.id });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

router.get('/admin/viewers', authMiddleware, permModerate, async (req, res) => {
    try {
        const slug = slugOf(req);
        const stream = await live.getStreamBySlug(slug);
        if (!stream) return res.status(404).json({ error: 'NOT_FOUND' });
        // 通过 live 模块的 rooms 读取
        const info = live.getViewers(slug);
        res.json({ slug, online: info.total, viewers: info.viewers, guests: info.guests });
    } catch (e) {
        res.status(500).json({ error: 'SERVER_ERROR' });
    }
});

module.exports = router;
module.exports.HOOK_SECRET = HOOK_SECRET;
