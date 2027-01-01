/**
 * 启动器 API（PCL2 定制版专用）
 *
 * 鉴权：OAuth access_token（Authorization: Bearer …）。
 * 站点 JWT 与 OAuth access_token 同密钥（lib/oauth.js 用 JWT_SECRET 签发，
 * lib/permissions/auth-context.js 只验签不验 typ），所以启动器可以直接复用
 * /api/tasks、/api/faq、/api/projections 等既有接口，本文件只补「启动器独有」的部分。
 *
 * 端点：
 *   GET  /api/launcher/profile    账号资料 + 成员身份 + 任务统计
 *   POST /api/launcher/heartbeat  心跳（5 分钟一次），返回启动器/游戏在线人数
 *   GET  /api/launcher/sync       红点增量（公告/日报/决策/Wiki/任务/通知）
 *   POST /api/launcher/ask        玄剑姬问答（独立来源类型 launcher + 独立配额）
 */
const express = require('express');
const crypto = require('crypto');
const logger = require('../lib/logger');
const db = require('../database');
const { authMiddleware } = require('../middleware/auth');
const { isMember, memberReason } = require('../lib/member');
const ragAsk = require('../lib/rag/ask');

const router = express.Router();

const SITE = (process.env.SITE_URL || 'https://xuanjian.top').replace(/\/$/, '');
/** 启动器在线判定窗口（分钟） */
const ONLINE_WINDOW_MIN = 15;

/** 统一的 UTC 时间字符串，格式与 SQLite datetime('now') 一致 */
function utcNow() {
    return new Date().toISOString().replace('T', ' ').slice(0, 19);
}

/** 把客户端传来的时间收敛成 SQLite 可比较的格式 */
function normalizeTs(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}/.test(s)) return null;
    return s.replace('T', ' ').replace('Z', '').slice(0, 19);
}

function avatarUrl(avatar) {
    if (!avatar) return `${SITE}/uploads/default-avatar.png`;
    return String(avatar).startsWith('http') ? avatar : `${SITE}${avatar}`;
}

function ipHash(req) {
    const ip = String(req.ip || '').replace(/^::ffff:/, '');
    if (!ip) return null;
    return crypto.createHash('sha256').update(ip + '|xuanjian-launcher').digest('hex').slice(0, 16);
}

async function loadUser(userId) {
    try {
        return await db.get(
            `SELECT u.id, u.username, u.nickname, u.avatar, u.level, u.contribution, u.game_id,
                    u.created_at, u.account_origin, u.is_frozen, t.name AS title_name
               FROM users u LEFT JOIN titles t ON t.id = u.equipped_title
              WHERE u.id = ?`,
            [userId]
        );
    } catch (e) {
        return db.get(
            `SELECT id, username, nickname, avatar, level, contribution, game_id,
                    created_at, account_origin, is_frozen
               FROM users WHERE id = ?`,
            [userId]
        );
    }
}

async function gameOnline() {
    try {
        const row = await db.get(
            `SELECT COUNT(DISTINCT uuid) AS c FROM mod_online
              WHERE updated_at >= datetime('now', 'localtime', ?)`,
            [`-${ONLINE_WINDOW_MIN} minutes`]
        );
        return Number(row && row.c) || 0;
    } catch (e) {
        return 0;
    }
}

async function launcherOnline() {
    try {
        const row = await db.get(
            `SELECT COUNT(*) AS c FROM launcher_sessions
              WHERE last_seen >= datetime('now', ?)`,
            [`-${ONLINE_WINDOW_MIN} minutes`]
        );
        return Number(row && row.c) || 0;
    } catch (e) {
        return 0;
    }
}

/* ==================== 账号资料 ==================== */

router.get('/profile', authMiddleware, async (req, res) => {
    try {
        const user = await loadUser(req.userId);
        if (!user) return res.status(404).json({ ok: false, error: '账号不存在' });

        const [claims, openTasks, online, session] = await Promise.all([
            db.get(
                `SELECT
                    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
                    SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
                   FROM task_claims WHERE user_id = ?`,
                [req.userId]
            ).catch(() => null),
            db.get(`SELECT COUNT(*) AS c FROM tasks WHERE is_active = 1`).catch(() => null),
            gameOnline(),
            db.get(`SELECT started_at, last_seen FROM launcher_sessions WHERE user_id = ?`, [req.userId])
                .catch(() => null)
        ]);

        const entitled = await isMember(user);
        const reason = entitled ? 'ok' : await memberReason(user);
        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            user: {
                id: user.id,
                username: user.username,
                nickname: user.nickname || user.username,
                avatar: avatarUrl(user.avatar),
                level: Number(user.level) || 0,
                title: user.title_name || null,
                contribution: Number(user.contribution) || 0,
                game_id: user.game_id || null,
                origin: user.account_origin || 'guild',
                created_at: user.created_at || null
            },
            member: {
                // 成员资格已改为权限节点 member.access（由所属角色授予），不再下发 is_member 字段
                permission: 'member.access',
                granted: entitled,
                reason
            },
            tasks: {
                pending: Number(claims && claims.pending) || 0,
                completed: Number(claims && claims.completed) || 0,
                available: Number(openTasks && openTasks.c) || 0
            },
            online: {
                launcher: await launcherOnline(),
                game: online,
                window_minutes: ONLINE_WINDOW_MIN
            },
            session: session
                ? { started_at: session.started_at, last_seen: session.last_seen }
                : null
        });
    } catch (error) {
        logger.error('启动器 profile 错误: ' + error.message);
        res.status(500).json({ ok: false, error: '获取账号资料失败' });
    }
});

/* ==================== 心跳 ==================== */

router.post('/heartbeat', authMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const sessionId = String(body.session_id || '').slice(0, 64) || 'unknown';
        const version = String(body.version || '').slice(0, 32);
        const os = String(body.os || '').slice(0, 32);
        const now = utcNow();

        await db.run(
            `INSERT INTO launcher_sessions
                 (user_id, session_id, client_version, os, ip_hash, started_at, last_seen)
             VALUES (?, ?, ?, ?, ?, ?, ?)
             ON CONFLICT(user_id) DO UPDATE SET
                 started_at = CASE WHEN launcher_sessions.session_id IS NOT excluded.session_id
                                   THEN excluded.started_at ELSE launcher_sessions.started_at END,
                 session_id = excluded.session_id,
                 client_version = excluded.client_version,
                 os = excluded.os,
                 ip_hash = excluded.ip_hash,
                 last_seen = excluded.last_seen`,
            [req.userId, sessionId, version, os, ipHash(req), now, now]
        );

        const [mine, launcher, game] = await Promise.all([
            db.get(`SELECT started_at, last_seen FROM launcher_sessions WHERE user_id = ?`, [req.userId]),
            launcherOnline(),
            gameOnline()
        ]);

        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            now,
            online: { launcher, game, window_minutes: ONLINE_WINDOW_MIN },
            session: mine ? { started_at: mine.started_at, last_seen: mine.last_seen } : null
        });
    } catch (error) {
        logger.error('启动器心跳错误: ' + error.message);
        res.status(500).json({ ok: false, error: '心跳失败' });
    }
});

/* ==================== 红点增量 ==================== */

router.get('/sync', authMiddleware, async (req, res) => {
    try {
        const since = normalizeTs(req.query.since);
        const now = utcNow();

        // 首次同步（无 since）时只返回"最近 7 天"的量，避免把全部历史当新内容
        const floor = since || (await db.get(`SELECT datetime('now', '-7 days') AS t`)).t;

        const [ann, posts, wiki, claims, unread] = await Promise.all([
            db.get(
                `SELECT COUNT(*) AS c, MAX(created_at) AS latest
                   FROM announcements WHERE is_active = 1 AND created_at > ?`,
                [floor]
            ).catch(() => null),
            db.all(
                `SELECT type, COUNT(*) AS c, MAX(created_at) AS latest
                   FROM posts
                  WHERE status = 'active' AND type IN ('daily', 'decision') AND created_at > ?
                  GROUP BY type`,
                [floor]
            ).catch(() => []),
            db.get(
                `SELECT COUNT(*) AS c, MAX(updated_at) AS latest
                   FROM wiki_pages WHERE status = 'published' AND updated_at > ?`,
                [floor]
            ).catch(() => null),
            db.get(
                `SELECT SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
                        SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed
                   FROM task_claims WHERE user_id = ?`,
                [req.userId]
            ).catch(() => null),
            db.get(
                `SELECT COUNT(*) AS c FROM notifications WHERE user_id = ? AND is_read = 0`,
                [req.userId]
            ).catch(() => null)
        ]);

        const byType = { daily: null, decision: null };
        for (const row of posts) byType[row.type] = { count: Number(row.c) || 0, latest: row.latest };

        res.set('Cache-Control', 'no-store');
        res.json({
            ok: true,
            since: floor,
            now,
            announcements: { count: Number(ann && ann.c) || 0, latest: ann ? ann.latest : null },
            dailies: byType.daily || { count: 0, latest: null },
            decisions: byType.decision || { count: 0, latest: null },
            wiki: { count: Number(wiki && wiki.c) || 0, latest: wiki ? wiki.latest : null },
            tasks: {
                pending: Number(claims && claims.pending) || 0,
                completed: Number(claims && claims.completed) || 0
            },
            notifications: { unread: Number(unread && unread.c) || 0 }
        });
    } catch (error) {
        logger.error('启动器 sync 错误: ' + error.message);
        res.status(500).json({ ok: false, error: '获取更新失败' });
    }
});

/* ==================== 玄剑姬问答 ==================== */

function errStatus(type) {
    if (type === 'rate_limited') return 429;
    if (type === 'budget_exceeded' || type === 'circuit_open') return 503;
    return 400;
}

router.post('/ask', authMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const question = String(body.question || '').trim();
        if (!question) return res.status(400).json({ ok: false, error: '缺少 question' });

        const result = await ragAsk.ask({
            question,
            sourceType: 'launcher',
            subjectId: 'launcher:' + req.userId,
            conversationId: body.conversationId || null
        });

        if (!result.ok) {
            return res.status(errStatus(result.errorType)).json({
                ok: false,
                error: result.error,
                errorType: result.errorType
            });
        }

        return res.json({
            ok: true,
            requestId: result.requestId,
            conversationId: result.conversationId,
            answer: result.answer,
            abstained: result.abstained,
            sources: (result.sources || []).map((s) => ({
                title: s.title,
                url: s.url,
                categoryPath: s.categoryPath
            })),
            latencyMs: result.latencyMs,
            cached: result.cached === true,
            degraded: result.degraded === true
        });
    } catch (e) {
        logger.error('启动器问答接口错误: ' + e.message);
        return res.status(500).json({ ok: false, error: '服务内部错误' });
    }
});

module.exports = router;
