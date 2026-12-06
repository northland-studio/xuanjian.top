/**
 * Northland Pressroom 投稿中心
 *
 * 定位：周报（《玄剑周报》）的素材来源。
 *  - 与 wiki_submissions 完全独立，不进 Wiki，也不进 RAG 索引；
 *  - 不设审核流，提交即可被 Pressroom 读取（Pressroom 侧把投稿视作 potentially unreliable source）；
 *  - 撤回用 status='withdrawn'，不做物理删除。
 *
 * 鉴权约定：
 *  - 写入 / 我的投稿：站内 JWT 或 OAuth 令牌（authMiddleware）；
 *  - 全量检索（GET /、GET /:id）：OAuth 需要 submissions:read，
 *    站内令牌不要求 scope，但普通会员（level < 1）只能看到自己的投稿——
 *    否则任何登录会员都能读到全站投稿，与「投稿是素材而非公开内容」的定位不符。
 */
const express = require('express');
const router = express.Router();
const db = require('../database');
const logger = require('../lib/logger');
const { authMiddleware } = require('../middleware/auth');
const { requireScope } = require('../middleware/scope');

const MAX_TITLE = 120;
const MAX_CONTENT = 20000;
const MAX_FILES = 20;
const MAX_TAGS = 200;
const LIST_LIMIT_DEFAULT = 20;
const LIST_LIMIT_MAX = 50;

/** 只允许 http(s) 的图片/附件地址，避免把 data:/javascript: 写进库 */
function safeUrl(input) {
    const raw = String(input || '').trim();
    if (!raw || raw.length > 500) return '';
    if (!/^https?:\/\//i.test(raw)) return '';
    return raw;
}

function intOrNull(v) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) && n > 0 ? n : null;
}

function parseTags(raw) {
    const arr = String(raw || '')
        .split(/[,，\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    return [...new Set(arr)].slice(0, 20).join(',');
}

function shapeAuthor(row) {
    return {
        id: row.author_id,
        username: row.author_username || '',
        nickname: row.author_nickname || row.author_username || '',
        avatar: row.author_avatar || ''
    };
}

function shapeFile(f) {
    return {
        kind: f.kind,
        url: f.url,
        name: f.name || '',
        mimeType: f.mime_type || '',
        size: Number(f.size) || 0,
        width: f.width === null || f.width === undefined ? null : Number(f.width),
        height: f.height === null || f.height === undefined ? null : Number(f.height)
    };
}

function shapeSubmission(row, files) {
    return {
        id: row.id,
        title: row.title,
        summary: row.summary || '',
        content: row.content,
        tags: row.tags || '',
        status: row.status,
        sourceUrl: row.source_url || '',
        author: shapeAuthor(row),
        files: files.map(shapeFile),
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}

const SELECT_BASE = `
    SELECT s.*,
           u.username AS author_username,
           u.nickname AS author_nickname,
           u.avatar   AS author_avatar
      FROM pressroom_submissions s
      LEFT JOIN users u ON u.id = s.author_id
`;

/** 站内令牌的普通会员只能看自己的投稿 */
function restrictToSelf(req) {
    if (req.tokenType === 'oauth') return null;
    const level = Number(req.userLevel || 0);
    if (level >= 1) return null;
    return Number(req.userId);
}

/** 批量取文件，按 submission_id 分组 */
async function loadFiles(ids) {
    const map = new Map();
    if (!ids.length) return map;
    const placeholders = ids.map(() => '?').join(',');
    const rows = await db.all(
        `SELECT * FROM pressroom_submission_files WHERE submission_id IN (${placeholders}) ORDER BY id ASC`,
        ids
    );
    for (const r of rows) {
        if (!map.has(r.submission_id)) map.set(r.submission_id, []);
        map.get(r.submission_id).push(r);
    }
    return map;
}

/** 提交投稿 */
router.post('/', authMiddleware, async (req, res) => {
    try {
        const body = req.body || {};
        const title = String(body.title || '').trim();
        const content = String(body.content || '').trim();

        if (!title) return res.status(400).json({ error: '缺少标题' });
        if (title.length > MAX_TITLE) return res.status(400).json({ error: `标题不能超过 ${MAX_TITLE} 字` });
        if (!content) return res.status(400).json({ error: '缺少正文' });
        if (content.length > MAX_CONTENT) return res.status(400).json({ error: `正文不能超过 ${MAX_CONTENT} 字` });

        const files = Array.isArray(body.files) ? body.files.slice(0, MAX_FILES) : [];
        const cleaned = [];
        for (const f of files) {
            const kind = f && f.kind === 'attachment' ? 'attachment' : 'image';
            const url = safeUrl(f && f.url);
            if (!url) return res.status(400).json({ error: '文件地址必须是 http(s) 链接' });
            cleaned.push({
                kind,
                url,
                name: String((f && f.name) || '').slice(0, 200),
                mimeType: String((f && (f.mimeType || f.mime_type)) || '').slice(0, 100),
                size: Math.max(0, parseInt(f && f.size, 10) || 0),
                width: intOrNull(f && f.width),
                height: intOrNull(f && f.height)
            });
        }

        const now = db.getLocalTimestamp();
        const result = await db.transaction(async (tx) => {
            const r = await tx.run(
                `INSERT INTO pressroom_submissions
                    (author_id, title, summary, content, tags, source_url, status, created_at, updated_at)
                 VALUES (?, ?, ?, ?, ?, ?, 'submitted', ?, ?)`,
                [
                    req.userId,
                    title,
                    String(body.summary || '').slice(0, 2000),
                    content,
                    parseTags(body.tags).slice(0, MAX_TAGS),
                    safeUrl(body.sourceUrl || body.source_url),
                    now,
                    now
                ]
            );
            const submissionId = r.id;
            for (const f of cleaned) {
                await tx.run(
                    `INSERT INTO pressroom_submission_files
                        (submission_id, kind, url, name, mime_type, size, width, height, created_at)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    [submissionId, f.kind, f.url, f.name, f.mimeType, f.size, f.width, f.height, now]
                );
            }
            return submissionId;
        });

        res.status(201).json({ id: result });
    } catch (e) {
        logger.error('提交投稿失败:', e);
        res.status(500).json({ error: '提交投稿失败' });
    }
});

/** 我的投稿 */
router.get('/mine', authMiddleware, async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(LIST_LIMIT_MAX, Math.max(1, parseInt(req.query.limit, 10) || LIST_LIMIT_DEFAULT));
        const offset = (page - 1) * limit;

        const totalRow = await db.get(
            `SELECT COUNT(*) AS c FROM pressroom_submissions WHERE author_id = ? AND status != 'withdrawn'`,
            [req.userId]
        );
        const rows = await db.all(
            `${SELECT_BASE} WHERE s.author_id = ? AND s.status != 'withdrawn' ORDER BY s.created_at DESC, s.id DESC LIMIT ? OFFSET ?`,
            [req.userId, limit, offset]
        );
        const files = await loadFiles(rows.map((r) => r.id));

        res.json({
            items: rows.map((r) => shapeSubmission(r, files.get(r.id) || [])),
            page,
            limit,
            total: totalRow ? totalRow.c : 0
        });
    } catch (e) {
        logger.error('读取我的投稿失败:', e);
        res.status(500).json({ error: '读取投稿失败' });
    }
});

/** 检索投稿（Pressroom 入口） */
router.get('/', authMiddleware, requireScope('submissions:read'), async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(LIST_LIMIT_MAX, Math.max(1, parseInt(req.query.limit, 10) || LIST_LIMIT_DEFAULT));
        const offset = (page - 1) * limit;

        const where = [];
        const params = [];

        // 管理员 / Pressroom（OAuth）可以看全部状态；普通会员只看自己的「已提交」
        const isManager = req.tokenType === 'oauth' || Number(req.userLevel || 0) >= 1;
        const status = String(req.query.status || '').trim();
        if (status === 'all' && isManager) {
            // 不加状态条件
        } else if (status && ['submitted', 'withdrawn'].includes(status)) {
            where.push('s.status = ?');
            params.push(status);
        } else {
            where.push(`s.status = 'submitted'`);
        }

        const selfId = restrictToSelf(req);
        if (selfId !== null) {
            where.push('s.author_id = ?');
            params.push(selfId);
        }

        const q = String(req.query.q || '').trim();
        if (q) {
            where.push('(s.title LIKE ? OR s.summary LIKE ? OR s.content LIKE ? OR s.tags LIKE ?)');
            const like = `%${q}%`;
            params.push(like, like, like, like);
        }

        const author = String(req.query.author || '').trim();
        if (author) {
            where.push('(u.username = ? OR u.nickname = ?)');
            params.push(author, author);
        }

        const from = String(req.query.from || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(from)) {
            where.push('s.created_at >= ?');
            params.push(`${from} 00:00:00`);
        }
        const to = String(req.query.to || '').trim();
        if (/^\d{4}-\d{2}-\d{2}$/.test(to)) {
            where.push('s.created_at <= ?');
            params.push(`${to} 23:59:59`);
        }

        const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : '';
        const orderSql = String(req.query.sort || 'latest') === 'oldest'
            ? 'ORDER BY s.created_at ASC, s.id ASC'
            : 'ORDER BY s.created_at DESC, s.id DESC';

        const totalRow = await db.get(
            `SELECT COUNT(*) AS c FROM pressroom_submissions s LEFT JOIN users u ON u.id = s.author_id ${whereSql}`,
            params
        );
        const rows = await db.all(
            `${SELECT_BASE} ${whereSql} ${orderSql} LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );
        const files = await loadFiles(rows.map((r) => r.id));

        res.json({
            items: rows.map((r) => shapeSubmission(r, files.get(r.id) || [])),
            page,
            limit,
            total: totalRow ? totalRow.c : 0
        });
    } catch (e) {
        logger.error('检索投稿失败:', e);
        res.status(500).json({ error: '检索投稿失败' });
    }
});

/** 投稿详情 */
router.get('/:id', authMiddleware, requireScope('submissions:read'), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id)) return res.status(400).json({ error: '投稿 ID 不合法' });

        const row = await db.get(`${SELECT_BASE} WHERE s.id = ?`, [id]);
        if (!row) return res.status(404).json({ error: '投稿不存在' });

        const selfId = restrictToSelf(req);
        if (selfId !== null && Number(row.author_id) !== selfId) {
            return res.status(404).json({ error: '投稿不存在' });
        }

        const files = await loadFiles([row.id]);
        res.json(shapeSubmission(row, files.get(row.id) || []));
    } catch (e) {
        logger.error('读取投稿详情失败:', e);
        res.status(500).json({ error: '读取投稿失败' });
    }
});

/** 撤回投稿（本人；不物理删除） */
router.delete('/:id', authMiddleware, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id)) return res.status(400).json({ error: '投稿 ID 不合法' });

        const row = await db.get('SELECT id, author_id, status FROM pressroom_submissions WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '投稿不存在' });

        const level = Number(req.userLevel || 0);
        if (Number(row.author_id) !== Number(req.userId) && level < 1) {
            return res.status(403).json({ error: '只能撤回自己的投稿' });
        }
        if (row.status === 'withdrawn') return res.json({ ok: true, id });

        await db.run(
            `UPDATE pressroom_submissions SET status = 'withdrawn', updated_at = ? WHERE id = ?`,
            [db.getLocalTimestamp(), id]
        );
        res.json({ ok: true, id });
    } catch (e) {
        logger.error('撤回投稿失败:', e);
        res.status(500).json({ error: '撤回投稿失败' });
    }
});

/** 管理员切换投稿状态（撤回 / 恢复），不做物理删除 */
router.patch('/:id', authMiddleware, async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id)) return res.status(400).json({ error: '投稿 ID 不合法' });

        if (Number(req.userLevel || 0) < 1) {
            return res.status(403).json({ error: '没有管理投稿的权限' });
        }

        const status = String((req.body && req.body.status) || '').trim();
        if (!['submitted', 'withdrawn'].includes(status)) {
            return res.status(400).json({ error: '状态只能是 submitted 或 withdrawn' });
        }

        const row = await db.get('SELECT id, status FROM pressroom_submissions WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '投稿不存在' });
        if (row.status === status) return res.json({ ok: true, id, status });

        await db.run(
            `UPDATE pressroom_submissions SET status = ?, updated_at = ? WHERE id = ?`,
            [status, db.getLocalTimestamp(), id]
        );
        res.json({ ok: true, id, status });
    } catch (e) {
        logger.error('切换投稿状态失败:', e);
        res.status(500).json({ error: '切换投稿状态失败' });
    }
});

module.exports = router;
