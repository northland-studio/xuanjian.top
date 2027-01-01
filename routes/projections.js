/**
 * 投影仓库（参考 MCVCBA 投影仓库结构升级）
 *
 *  - 列表 / 详情（slug 或数字 ID 均可）/ 分类 / 搜索
 *  - 版本历史：一个投影可发布多个 .litematic 版本，各自记录变更说明
 *  - 封面 cover_url（可上传游戏内截图，或前端本机 WebGL 渲染上传；空则前端用公会 logo 占位）
 *  - 截图（最多 12 张）、协作者（可编辑/发版本）
 *  - 下载计数（按最新版本 / 指定版本）
 *  - 后台：缺封面统计 + 一键站内通知作者补图（cover_notified_at 去重）
 *
 * 文件本体仍由 /api/upload/projection-token 直传七牛，本模块只维护元数据。
 */
const express = require('express');
const logger = require('../lib/logger');
const db = require('../database');
const { authMiddleware, optionalAuthMiddleware, requirePermission, hasPermission } = require('../middleware/auth');
const { createNotification } = require('./notifications');
const router = express.Router();

const MAX_SCREENSHOTS = 12;
const MAX_VERSIONS = 50;

function localTs() {
    const d = new Date();
    const offset = d.getTimezoneOffset() * 60000;
    return new Date(d - offset).toISOString().slice(0, 19).replace('T', ' ');
}

function parseTags(tags) {
    if (!tags) return [];
    return String(tags).split(/[,，]/).map((t) => t.trim()).filter(Boolean);
}

function parseTagList(tags) {
    const arr = Array.isArray(tags) ? tags : parseTags(tags);
    return arr.map((t) => String(t).trim().slice(0, 24)).filter(Boolean).slice(0, 10);
}

/** 标题 → slug（中文走拼音；与 lib/wiki.js slugify 同规则） */
let wikiSlugify = null;
function slugBase(title) {
    if (!wikiSlugify) {
        try { wikiSlugify = require('../lib/wiki').slugify; } catch (e) { wikiSlugify = null; }
    }
    const raw = wikiSlugify ? wikiSlugify(title || 'projection') : String(title || 'projection').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    return (raw || 'projection').slice(0, 60).replace(/-+$/g, '') || 'projection';
}

async function uniqueSlug(title, excludeId = null) {
    const base = slugBase(title);
    let candidate = base;
    let i = 1;
    while (i < 200) {
        const row = excludeId
            ? await db.get('SELECT id FROM projections WHERE slug = ? AND id != ?', [candidate, excludeId])
            : await db.get('SELECT id FROM projections WHERE slug = ?', [candidate]);
        if (!row) return candidate;
        i += 1;
        candidate = `${base}-${i}`;
    }
    return `${base}-${Date.now().toString(36)}`;
}

/** 允许的相对 / 绝对图片地址 */
function cleanImageUrl(u) {
    const s = String(u || '').trim();
    if (!s || s.length > 500) return '';
    if (/^https?:\/\//i.test(s) || s.startsWith('/')) return s;
    return '';
}

async function findProjection(ref) {
    const raw = String(ref || '').trim();
    if (!raw) return null;
    if (/^\d+$/.test(raw)) {
        const byId = await db.get('SELECT * FROM projections WHERE id = ?', [Number(raw)]);
        if (byId) return byId;
    }
    return db.get('SELECT * FROM projections WHERE slug = ?', [raw]);
}

async function isEditor(req, p) {
    if (!req.userId || !p) return false;
    if (Number(req.userId) === Number(p.author_id)) return true;
    const c = await db.get('SELECT 1 AS hit FROM projection_collaborators WHERE projection_id = ? AND user_id = ?', [p.id, req.userId]);
    if (c) return true;
    return hasPermission(req, 'admin.enter');
}

async function loadVersions(projectionId) {
    return db.all(
        `SELECT v.*, u.nickname AS author_nickname, u.username AS author_username
         FROM projection_versions v LEFT JOIN users u ON u.id = v.author_id
         WHERE v.projection_id = ? ORDER BY v.id DESC`,
        [projectionId]
    );
}

async function loadScreenshots(projectionId) {
    const rows = await db.all('SELECT id, url, sort_order FROM projection_screenshots WHERE projection_id = ? ORDER BY sort_order ASC, id ASC', [projectionId]);
    return rows.map((r) => ({ id: Number(r.id), url: r.url, sortOrder: Number(r.sort_order) || 0 }));
}

/** 用版本表的最新一条同步 projections.file_url / file_size / title 等信息 */
async function syncLatestFile(projectionId) {
    const latest = await db.get('SELECT file_url, file_size FROM projection_versions WHERE projection_id = ? ORDER BY id DESC LIMIT 1', [projectionId]);
    if (latest) {
        await db.run('UPDATE projections SET file_url = ?, file_size = ?, updated_at = ? WHERE id = ?', [latest.file_url, latest.file_size, localTs(), projectionId]);
    }
}

async function replaceScreenshots(projectionId, urls) {
    const list = (Array.isArray(urls) ? urls : []).map(cleanImageUrl).filter(Boolean).slice(0, MAX_SCREENSHOTS);
    await db.run('DELETE FROM projection_screenshots WHERE projection_id = ?', [projectionId]);
    let i = 0;
    for (const u of list) {
        await db.run('INSERT INTO projection_screenshots (projection_id, url, sort_order) VALUES (?, ?, ?)', [projectionId, u, i++]);
    }
    return list.length;
}

async function listCategoriesWithCount() {
    return db.all(
        `SELECT c.id, c.name, c.slug, c.sort_order,
                (SELECT COUNT(*) FROM projections p WHERE p.category_id = c.id) AS count
         FROM projection_categories c ORDER BY c.sort_order ASC, c.id ASC`
    );
}

/* ---------------------------------- 公开接口 ---------------------------------- */

// 分类
router.get('/categories', async (req, res) => {
    try {
        const items = await listCategoriesWithCount();
        res.json({ categories: items.map((c) => ({ id: Number(c.id), name: c.name, slug: c.slug, sortOrder: Number(c.sort_order) || 0, count: Number(c.count) || 0 })) });
    } catch (error) {
        logger.error('获取投影分类错误:', error);
        res.status(500).json({ error: '获取投影分类失败' });
    }
});

// 投影列表（公开：标题/标签/描述搜索 + 分类 + 作者 + 分页）
router.get('/', async (req, res) => {
    try {
        const { q, category, author } = req.query;
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 12));
        const offset = (page - 1) * limit;

        let where = '1=1';
        const params = [];
        if (q) {
            where += ' AND (p.title LIKE ? OR p.description LIKE ? OR p.tags LIKE ?)';
            params.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
        if (category) {
            if (/^\d+$/.test(String(category))) { where += ' AND p.category_id = ?'; params.push(Number(category)); }
            else { where += ' AND c.slug = ?'; params.push(String(category)); }
        }
        if (author) {
            if (/^\d+$/.test(String(author))) { where += ' AND p.author_id = ?'; params.push(Number(author)); }
            else { where += ' AND u.username = ?'; params.push(String(author)); }
        }

        const total = await db.get(
            `SELECT COUNT(*) AS count FROM projections p JOIN users u ON p.author_id = u.id LEFT JOIN projection_categories c ON p.category_id = c.id WHERE ${where}`,
            params
        );
        const rows = await db.all(
            `SELECT p.*, u.nickname AS author_nickname, u.username AS author_username, u.avatar AS author_avatar,
                    c.name AS category_name, c.slug AS category_slug,
                    (SELECT COUNT(*) FROM projection_versions v WHERE v.projection_id = p.id) AS version_count,
                    (SELECT COUNT(*) FROM projection_screenshots s WHERE s.projection_id = p.id) AS screenshot_count,
                    (SELECT v.version FROM projection_versions v WHERE v.projection_id = p.id ORDER BY v.id DESC LIMIT 1) AS latest_version
             FROM projections p
             JOIN users u ON p.author_id = u.id
             LEFT JOIN projection_categories c ON p.category_id = c.id
             WHERE ${where}
             ORDER BY p.id DESC
             LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );
        rows.forEach((r) => { r.tags = parseTags(r.tags); });

        res.json({
            projections: rows,
            total: total.count,
            page,
            totalPages: Math.ceil(total.count / limit)
        });
    } catch (error) {
        logger.error('获取投影列表错误:', error);
        res.status(500).json({ error: '获取投影列表失败' });
    }
});

/* ------------------------------- 后台：缺封面通知 ------------------------------- */

// 缺封面统计（后台）
router.get('/admin/stats', requirePermission('admin.enter'), async (req, res) => {
    try {
        const total = await db.get('SELECT COUNT(*) AS c FROM projections');
        const withCover = await db.get('SELECT COUNT(*) AS c FROM projections WHERE cover_url IS NOT NULL AND cover_url != \'\'');
        const missingRows = await db.all(
            `SELECT p.id, p.slug, p.title, p.cover_notified_at, p.created_at, u.username AS author_username, u.nickname AS author_nickname
             FROM projections p JOIN users u ON u.id = p.author_id
             WHERE (p.cover_url IS NULL OR p.cover_url = '')
             ORDER BY p.id DESC`
        );
        const missing = missingRows.map((r) => ({
            id: Number(r.id), slug: r.slug, title: r.title, authorUsername: r.author_username,
            authorNickname: r.author_nickname, notifiedAt: r.cover_notified_at || null, createdAt: r.created_at
        }));
        res.json({
            total: Number(total.c) || 0,
            withCover: Number(withCover.c) || 0,
            missingCover: missing.length,
            unnotified: missing.filter((m) => !m.notifiedAt).length,
            missing
        });
    } catch (error) {
        logger.error('投影后台统计错误:', error);
        res.status(500).json({ error: '获取统计失败' });
    }
});

// 给缺封面投影的作者发站内通知（按 cover_notified_at 去重；force=1 可重发）
router.post('/admin/notify-missing-covers', requirePermission('admin.enter'), async (req, res) => {
    try {
        const force = !!(req.body && req.body.force);
        const rows = await db.all(
            `SELECT p.id, p.slug, p.title, p.author_id, p.cover_notified_at
             FROM projections p
             WHERE (p.cover_url IS NULL OR p.cover_url = '')`
        );
        let notified = 0;
        let skipped = 0;
        const ts = localTs();
        for (const r of rows) {
            if (!force && r.cover_notified_at) { skipped++; continue; }
            const link = r.slug ? `/projections/${r.slug}` : `/projections`;
            await createNotification({
                userId: r.author_id,
                type: 'projection_cover',
                title: '投影需要补充封面',
                content: `你发布的投影「${r.title}」还没有封面。封面可选：上传游戏内截图，或在投影详情页点「渲染封面」用本机显卡生成一张（过大的投影不渲染，直接用游戏截图即可）。点击前往补充。`,
                url: link
            });
            await db.run('UPDATE projections SET cover_notified_at = ? WHERE id = ?', [ts, r.id]);
            notified++;
        }
        res.json({ ok: true, total: rows.length, notified, skipped });
    } catch (error) {
        logger.error('通知投影作者失败:', error);
        res.status(500).json({ error: '发送通知失败' });
    }
});

/* ---------------------------------- 详情 / 新建 ---------------------------------- */

// 投影详情（slug 或数字 ID）
router.get('/:ref', optionalAuthMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        const [author, category, versions, screenshots, collaborators] = await Promise.all([
            db.get('SELECT id, nickname, username, avatar FROM users WHERE id = ?', [p.author_id]),
            p.category_id ? db.get('SELECT id, name, slug FROM projection_categories WHERE id = ?', [p.category_id]) : Promise.resolve(null),
            loadVersions(p.id),
            loadScreenshots(p.id),
            db.all(
                `SELECT c.user_id, u.username, u.nickname, u.avatar FROM projection_collaborators c
                 JOIN users u ON u.id = c.user_id WHERE c.projection_id = ? ORDER BY c.created_at ASC`,
                [p.id]
            )
        ]);
        const latest = versions[0] || null;
        const row = {
            ...p,
            id: Number(p.id),
            slug: p.slug || String(p.id),
            tags: parseTags(p.tags),
            author_nickname: author ? author.nickname : '',
            author_username: author ? author.username : '',
            author_avatar: author ? author.avatar : '',
            category_name: category ? category.name : null,
            category_slug: category ? category.slug : null,
            file_url: latest ? latest.file_url : p.file_url,
            file_size: latest ? Number(latest.file_size) || 0 : Number(p.file_size) || 0,
            versions: versions.map((v) => ({
                id: Number(v.id), version: v.version, changelog: v.changelog || '',
                fileUrl: v.file_url, fileSize: Number(v.file_size) || 0,
                authorId: Number(v.author_id), authorNickname: v.author_nickname || v.author_username || '',
                createdAt: v.created_at
            })),
            screenshots,
            collaborators: collaborators.map((c) => ({
                userId: Number(c.user_id), username: c.username, nickname: c.nickname || c.username, avatar: c.avatar || ''
            }))
        };
        row.isEditor = await isEditor(req, p);
        res.json({ projection: row });
    } catch (error) {
        logger.error('获取投影详情错误:', error);
        res.status(500).json({ error: '获取投影失败' });
    }
});

// 发布投影（需登录）：标题 + 文件必填；封面/截图/分类/版本号/变更说明可选
router.post('/', authMiddleware, async (req, res) => {
    try {
        const b = req.body || {};
        const title = String(b.title || '').trim();
        const description = String(b.description || '').trim();
        const fileUrl = String(b.fileUrl || '').trim();
        const fileSize = parseInt(b.fileSize, 10) || 0;
        if (!title) return res.status(400).json({ error: '投影标题不能为空' });
        if (title.length > 80) return res.status(400).json({ error: '标题最多 80 个字符' });
        if (!fileUrl) return res.status(400).json({ error: '请先上传投影文件' });

        const version = (String(b.version || '').trim() || 'v1.0').slice(0, 20);
        const changelog = String(b.changelog || '').trim().slice(0, 2000);
        const coverUrl = cleanImageUrl(b.coverUrl) || null;
        let categoryId = null;
        if (b.categoryId !== undefined && b.categoryId !== null && String(b.categoryId).trim() !== '') {
            const cid = Number(b.categoryId);
            const cat = Number.isInteger(cid) && cid > 0 ? await db.get('SELECT id FROM projection_categories WHERE id = ?', [cid]) : null;
            if (!cat) return res.status(400).json({ error: '投影分类不存在' });
            categoryId = cid;
        }

        const slug = await uniqueSlug(title);
        const ts = localTs();
        const result = await db.run(
            `INSERT INTO projections (title, description, file_url, file_size, tags, author_id, slug, cover_url, category_id, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [title, description, fileUrl, fileSize, parseTagList(b.tags).join(','), req.userId, slug, coverUrl, categoryId, ts]
        );
        const pid = result.id;
        await db.run(
            'INSERT INTO projection_versions (projection_id, version, changelog, file_url, file_size, author_id) VALUES (?, ?, ?, ?, ?, ?)',
            [pid, version, changelog, fileUrl, fileSize, req.userId]
        );
        const shotCount = await replaceScreenshots(pid, b.screenshots);
        res.status(201).json({ message: '投影发布成功', projectionId: pid, slug, coverUrl, screenshots: shotCount });
    } catch (error) {
        logger.error('发布投影错误:', error);
        res.status(500).json({ error: '发布失败' });
    }
});

// 修改投影元数据（作者 / 协作者 / 管理员）
router.patch('/:ref', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        if (!(await isEditor(req, p))) return res.status(403).json({ error: '只有作者、协作者或管理员可以编辑' });

        const b = req.body || {};
        const fields = [];
        const params = [];
        if (b.title !== undefined) {
            const title = String(b.title).trim();
            if (!title) return res.status(400).json({ error: '投影标题不能为空' });
            if (title.length > 80) return res.status(400).json({ error: '标题最多 80 个字符' });
            fields.push('title = ?'); params.push(title);
        }
        if (b.description !== undefined) {
            fields.push('description = ?'); params.push(String(b.description || '').trim().slice(0, 5000));
        }
        if (b.tags !== undefined) {
            fields.push('tags = ?'); params.push(parseTagList(b.tags).join(','));
        }
        if (b.coverUrl !== undefined) {
            const cover = b.coverUrl === null ? null : (cleanImageUrl(b.coverUrl) || null);
            fields.push('cover_url = ?'); params.push(cover);
        }
        if (b.categoryId !== undefined) {
            let categoryId = null;
            if (b.categoryId !== null && String(b.categoryId).trim() !== '') {
                const cid = Number(b.categoryId);
                const cat = Number.isInteger(cid) && cid > 0 ? await db.get('SELECT id FROM projection_categories WHERE id = ?', [cid]) : null;
                if (!cat) return res.status(400).json({ error: '投影分类不存在' });
                categoryId = cid;
            }
            fields.push('category_id = ?'); params.push(categoryId);
        }
        if (!fields.length) return res.status(400).json({ error: '没有需要修改的字段' });
        fields.push('updated_at = ?'); params.push(localTs());
        params.push(p.id);
        await db.run(`UPDATE projections SET ${fields.join(', ')} WHERE id = ?`, params);
        if (b.screenshots !== undefined) await replaceScreenshots(p.id, b.screenshots);

        const fresh = await findProjection(p.id);
        res.json({ message: '已保存', projection: { ...fresh, tags: parseTags(fresh.tags) } });
    } catch (error) {
        logger.error('修改投影错误:', error);
        res.status(500).json({ error: '保存失败' });
    }
});

// 更新截图（作者 / 协作者 / 管理员）
router.put('/:ref/screenshots', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        if (!(await isEditor(req, p))) return res.status(403).json({ error: '只有作者、协作者或管理员可以编辑' });
        const urls = Array.isArray(req.body && req.body.urls) ? req.body.urls : [];
        if (urls.length > MAX_SCREENSHOTS) return res.status(400).json({ error: `截图最多 ${MAX_SCREENSHOTS} 张` });
        const count = await replaceScreenshots(p.id, urls);
        await db.run('UPDATE projections SET updated_at = ? WHERE id = ?', [localTs(), p.id]);
        res.json({ ok: true, count, screenshots: await loadScreenshots(p.id) });
    } catch (error) {
        logger.error('更新投影截图错误:', error);
        res.status(500).json({ error: '保存截图失败' });
    }
});

/* ---------------------------------- 版本管理 ---------------------------------- */

// 发布新版本（作者 / 协作者 / 管理员）
router.post('/:ref/versions', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        if (!(await isEditor(req, p))) return res.status(403).json({ error: '只有作者、协作者或管理员可以发布版本' });
        const b = req.body || {};
        const fileUrl = String(b.fileUrl || '').trim();
        if (!fileUrl) return res.status(400).json({ error: '请先上传投影文件' });
        const cnt = await db.get('SELECT COUNT(*) AS c FROM projection_versions WHERE projection_id = ?', [p.id]);
        if (Number(cnt.c) >= MAX_VERSIONS) return res.status(400).json({ error: `单个投影最多保留 ${MAX_VERSIONS} 个版本` });
        const version = (String(b.version || '').trim() || `v1.${Number(cnt.c)}`).slice(0, 20);
        const changelog = String(b.changelog || '').trim().slice(0, 2000);
        const fileSize = parseInt(b.fileSize, 10) || 0;
        const result = await db.run(
            'INSERT INTO projection_versions (projection_id, version, changelog, file_url, file_size, author_id) VALUES (?, ?, ?, ?, ?, ?)',
            [p.id, version, changelog, fileUrl, fileSize, req.userId]
        );
        await syncLatestFile(p.id);
        res.status(201).json({ message: '新版本已发布', versionId: result.id, version });
    } catch (error) {
        logger.error('发布投影版本错误:', error);
        res.status(500).json({ error: '发布版本失败' });
    }
});

// 删除版本（至少保留一个版本）
router.delete('/:ref/versions/:vid', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        if (!(await isEditor(req, p))) return res.status(403).json({ error: '只有作者、协作者或管理员可以删除版本' });
        const vid = Number(req.params.vid);
        const v = await db.get('SELECT id FROM projection_versions WHERE id = ? AND projection_id = ?', [vid, p.id]);
        if (!v) return res.status(404).json({ error: '版本不存在' });
        const cnt = await db.get('SELECT COUNT(*) AS c FROM projection_versions WHERE projection_id = ?', [p.id]);
        if (Number(cnt.c) <= 1) return res.status(400).json({ error: '至少保留一个版本；删除整个投影请直接删除投影' });
        await db.run('DELETE FROM projection_versions WHERE id = ?', [vid]);
        await syncLatestFile(p.id);
        res.json({ ok: true });
    } catch (error) {
        logger.error('删除投影版本错误:', error);
        res.status(500).json({ error: '删除版本失败' });
    }
});

/* ---------------------------------- 协作者 ---------------------------------- */

router.post('/:ref/collaborators', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        const isOwner = Number(req.userId) === Number(p.author_id) || hasPermission(req, 'admin.enter');
        if (!isOwner) return res.status(403).json({ error: '只有作者或管理员可以添加协作者' });
        const b = req.body || {};
        let user = null;
        if (b.userId) user = await db.get('SELECT id, username, nickname, avatar FROM users WHERE id = ?', [Number(b.userId)]);
        else if (b.username) user = await db.get('SELECT id, username, nickname, avatar FROM users WHERE username = ?', [String(b.username).trim()]);
        if (!user) return res.status(404).json({ error: '用户不存在' });
        if (Number(user.id) === Number(p.author_id)) return res.status(400).json({ error: '作者本人无需添加为协作者' });
        const ex = await db.get('SELECT 1 AS hit FROM projection_collaborators WHERE projection_id = ? AND user_id = ?', [p.id, user.id]);
        if (ex) return res.json({ ok: true, already: true });
        await db.run('INSERT INTO projection_collaborators (projection_id, user_id, added_by) VALUES (?, ?, ?)', [p.id, user.id, req.userId]);
        res.status(201).json({ ok: true, collaborator: { userId: Number(user.id), username: user.username, nickname: user.nickname || user.username, avatar: user.avatar || '' } });
    } catch (error) {
        logger.error('添加投影协作者错误:', error);
        res.status(500).json({ error: '添加协作者失败' });
    }
});

router.delete('/:ref/collaborators/:userId', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        const isOwner = Number(req.userId) === Number(p.author_id) || hasPermission(req, 'admin.enter');
        if (!isOwner) return res.status(403).json({ error: '只有作者或管理员可以移除协作者' });
        await db.run('DELETE FROM projection_collaborators WHERE projection_id = ? AND user_id = ?', [p.id, Number(req.params.userId) || 0]);
        res.json({ ok: true });
    } catch (error) {
        logger.error('移除投影协作者错误:', error);
        res.status(500).json({ error: '移除协作者失败' });
    }
});

/* ---------------------------------- 下载 ---------------------------------- */

// 下载计数（公开，返回文件直链；不传 versionId 用最新版本）
router.post('/:ref/download/:vid?', async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        const vid = req.params.vid ? Number(req.params.vid) : 0;
        let url = p.file_url;
        if (vid) {
            const v = await db.get('SELECT file_url FROM projection_versions WHERE id = ? AND projection_id = ?', [vid, p.id]);
            if (!v) return res.status(404).json({ error: '版本不存在' });
            url = v.file_url;
        } else {
            const latest = await db.get('SELECT file_url FROM projection_versions WHERE projection_id = ? ORDER BY id DESC LIMIT 1', [p.id]);
            if (latest) url = latest.file_url;
        }
        if (!url) return res.status(404).json({ error: '投影文件不存在' });
        await db.run('UPDATE projections SET downloads = downloads + 1 WHERE id = ?', [p.id]);
        res.json({ url });
    } catch (error) {
        logger.error('投影下载计数错误:', error);
        res.status(500).json({ error: '操作失败' });
    }
});

// 删除投影（作者 / 协作者 / 管理员）
router.delete('/:ref', authMiddleware, async (req, res) => {
    try {
        const p = await findProjection(req.params.ref);
        if (!p) return res.status(404).json({ error: '投影不存在' });
        if (!(await isEditor(req, p))) return res.status(403).json({ error: '只有作者、协作者或管理员可以删除' });
        await db.run('DELETE FROM projection_versions WHERE projection_id = ?', [p.id]);
        await db.run('DELETE FROM projection_screenshots WHERE projection_id = ?', [p.id]);
        await db.run('DELETE FROM projection_collaborators WHERE projection_id = ?', [p.id]);
        await db.run('DELETE FROM projections WHERE id = ?', [p.id]);
        res.json({ message: '投影已删除' });
    } catch (error) {
        logger.error('删除投影错误:', error);
        res.status(500).json({ error: '删除失败' });
    }
});

module.exports = router;
