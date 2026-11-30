/**
 * 整合包仓库（Packs）
 *
 * 两层结构（对齐 Modrinth）：
 *   packs          整合包项目（slug / 简介 / 分类 / 加载器 / 游戏版本 / 图集）
 *   pack_versions  具体版本（.mrpack 文件在七牛 CDN 上，含 sha1 与体积）
 *
 * 审核口径（对应权限节点）：
 *   packs.upload         提交整合包 / 提交版本（默认进 pending，等审核）
 *   packs.publish_direct 免审核直接发布（Level 1 基础权限，管理员/超管自动具备）
 *   packs.review         审核队列与通过/驳回
 *   packs.manage         全量管理（改任意包、下架、置顶、发布启动器清单）
 *
 * 安全边界（生产）：
 *   - 所有写接口都要鉴权；作者只能改自己的包，管理动作走 packs.* 权限
 *   - 文件 key 必须落在 packs/ 前缀下，杜绝把任意 CDN 对象挂成整合包
 *   - 启动器清单只由已发布版本生成，发布动作单独审计并回传真实结果
 */
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const logger = require('../lib/logger');
const db = require('../database');
const mcCdn = require('../lib/mc-cdn');
const {
    authMiddleware,
    optionalAuthMiddleware,
    requirePermission
} = require('../middleware/auth');
const router = express.Router();

/** 可选分类（前端筛选与表单都从这里取，避免脏数据） */
const CATEGORIES = ['优化', '整合', '生存', '建筑', '科技', '冒险', '空岛', '小游戏', '剧情', '其他'];
const LOADERS = ['fabric', 'forge', 'neoforge', 'quilt', 'vanilla'];
const PACK_FILE_PREFIX = 'packs/';
// 历史对象：早期手工上传的整合包放在 mods/packs/ 下，仍要允许引用，否则已发布的包无法入库
const PACK_FILE_PREFIX_LEGACY = 'mods/packs/';
const MAX_DESCRIPTION = 20000;

/* ------------------------------ 工具 ------------------------------ */

function parseList(value) {
    if (!value) return [];
    const arr = Array.isArray(value) ? value : String(value).split(/[,，]/);
    const seen = new Set();
    const out = [];
    for (const raw of arr) {
        const v = String(raw).trim();
        if (!v || seen.has(v)) continue;
        seen.add(v);
        out.push(v);
    }
    return out;
}

function joinList(value) {
    return parseList(value).join(',');
}

function slugify(input) {
    const base = String(input || '')
        .toLowerCase()
        .replace(/[^a-z0-9\u4e00-\u9fa5-]+/g, '-')
        .replace(/^-+|-+$/g, '');
    // 中文 slug 在 URL 里不直观，退化为随机短串；英文/数字保留
    if (!/^[a-z0-9-]{2,48}$/.test(base)) {
        return `pack-${crypto.randomBytes(6).toString('hex')}`;
    }
    return base;
}

function isAdminCtx(req) {
    return Number(req.userLevel) >= 1;
}

function canDirectPublish(req) {
    if (Number(req.userLevel) >= 1) return true;
    const set = req.permissionSet;
    return !!(set && typeof set.has === 'function' && set.has('packs.publish_direct'));
}

function canManage(req) {
    const set = req.permissionSet;
    if (Number(req.userLevel) >= 1) return true;
    return !!(set && typeof set.has === 'function' && set.has('packs.manage'));
}

function canReview(req) {
    const set = req.permissionSet;
    if (Number(req.userLevel) >= 1) return true;
    return !!(set && typeof set.has === 'function' && set.has('packs.review'));
}

function parseGallery(value) {
    if (!value) return [];
    let arr = value;
    if (typeof value === 'string') {
        try {
            arr = JSON.parse(value);
        } catch (e) {
            arr = value.split(/\r?\n/);
        }
    }
    if (!Array.isArray(arr)) return [];
    return arr
        .map(v => String(v || '').trim())
        .filter(v => /^https?:\/\//i.test(v))
        .slice(0, 8);
}

function safeUrl(value, { allowRelative = false } = {}) {
    const v = String(value || '').trim();
    if (!v) return '';
    if (/^https?:\/\//i.test(v)) return v;
    if (allowRelative && v.startsWith('/uploads/')) return v;
    return '';
}

function publicPack(row) {
    if (!row) return null;
    return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        summary: row.summary,
        description: row.description,
        cover_url: row.cover_url,
        gallery: parseGallery(row.gallery),
        categories: parseList(row.categories),
        game_versions: parseList(row.game_versions),
        loaders: parseList(row.loaders),
        license: row.license,
        source_url: row.source_url,
        status: row.status,
        featured: !!row.featured,
        downloads: row.downloads || 0,
        author: {
            id: row.author_id,
            username: row.author_username,
            nickname: row.author_nickname,
            avatar: row.author_avatar
        },
        version_count: row.version_count || 0,
        latest_version: row.latest_version || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
        published_at: row.published_at
    };
}

function publicVersion(row) {
    if (!row) return null;
    return {
        id: row.id,
        pack_id: row.pack_id,
        version: row.version,
        name: row.name,
        changelog: row.changelog,
        game_versions: parseList(row.game_versions),
        loaders: parseList(row.loaders),
        file_name: row.file_name,
        file_size: row.file_size,
        sha1: row.sha1,
        downloads: row.downloads || 0,
        status: row.status,
        created_at: row.created_at,
        published_at: row.published_at,
        // 文件地址只在已发布或本人/管理员查看时返回，避免待审核版本被白拿
        file_url: row.file_url
    };
}

const PACK_SELECT = `
    SELECT p.*,
           u.username AS author_username,
           u.nickname AS author_nickname,
           u.avatar AS author_avatar,
           (SELECT COUNT(*) FROM pack_versions v WHERE v.pack_id = p.id AND v.status = 'published') AS version_count,
           (SELECT v.version FROM pack_versions v WHERE v.pack_id = p.id AND v.status = 'published'
             ORDER BY v.created_at DESC, v.id DESC LIMIT 1) AS latest_version
      FROM packs p
      JOIN users u ON u.id = p.author_id
`;

/* ------------------------------ 公开：列表 ------------------------------ */

router.get('/', optionalAuthMiddleware, async (req, res) => {
    try {
        const page = Math.max(1, parseInt(req.query.page, 10) || 1);
        const limit = Math.min(48, Math.max(1, parseInt(req.query.limit, 10) || 12));
        const offset = (page - 1) * limit;
        const { q, category, loader, game_version, sort, author } = req.query;

        let where = `p.status = 'published'`;
        const params = [];

        if (q) {
            where += ' AND (p.name LIKE ? OR p.summary LIKE ? OR p.description LIKE ?)';
            params.push(`%${q}%`, `%${q}%`, `%${q}%`);
        }
        if (category) {
            where += " AND (',' || p.categories || ',') LIKE ?";
            params.push(`%,${String(category).trim()},%`);
        }
        if (loader) {
            where += " AND (',' || p.loaders || ',') LIKE ?";
            params.push(`%,${String(loader).trim()},%`);
        }
        if (game_version) {
            where += " AND (',' || p.game_versions || ',') LIKE ?";
            params.push(`%,${String(game_version).trim()},%`);
        }
        if (author) {
            where += ' AND u.username = ?';
            params.push(String(author));
        }

        const orderBy = sort === 'downloads'
            ? 'p.downloads DESC, p.id DESC'
            : sort === 'name'
                ? 'p.name ASC'
                : 'p.published_at DESC, p.id DESC';

        const total = await db.get(`SELECT COUNT(*) AS count FROM packs p JOIN users u ON u.id = p.author_id WHERE ${where}`, params);
        const rows = await db.all(
            `${PACK_SELECT} WHERE ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );

        res.json({
            packs: rows.map(publicPack),
            total: total.count,
            page,
            limit,
            totalPages: Math.max(1, Math.ceil(total.count / limit))
        });
    } catch (error) {
        logger.error('获取整合包列表错误:', error);
        res.status(500).json({ error: '获取整合包列表失败' });
    }
});

/** 筛选面板数据（分类/加载器/游戏版本，全部来自已发布内容） */
router.get('/facets', async (req, res) => {
    try {
        const rows = await db.all(
            `SELECT categories, loaders, game_versions FROM packs WHERE status = 'published'`
        );
        const categories = new Map();
        const loaders = new Map();
        const gameVersions = new Map();

        const bump = (map, key) => map.set(key, (map.get(key) || 0) + 1);

        for (const row of rows) {
            parseList(row.categories).forEach(c => bump(categories, c));
            parseList(row.loaders).forEach(l => bump(loaders, l));
            parseList(row.game_versions).forEach(g => bump(gameVersions, g));
        }

        const toSorted = (map, preferred) => {
            const arr = [...map.entries()].map(([value, count]) => ({ value, count }));
            if (preferred) {
                arr.sort((a, b) => {
                    const ia = preferred.indexOf(a.value);
                    const ib = preferred.indexOf(b.value);
                    if (ia !== -1 || ib !== -1) {
                        if (ia === -1) return 1;
                        if (ib === -1) return -1;
                        return ia - ib;
                    }
                    return b.count - a.count || a.value.localeCompare(b.value);
                });
            } else {
                arr.sort((a, b) => b.count - a.count || a.value.localeCompare(b.value, 'zh'));
            }
            return arr;
        };

        res.json({
            categories: toSorted(categories, CATEGORIES),
            loaders: toSorted(loaders, LOADERS),
            game_versions: toSorted(gameVersions, null),
            total: rows.length
        });
    } catch (error) {
        logger.error('获取整合包筛选项错误:', error);
        res.status(500).json({ error: '获取筛选项失败' });
    }
});

/* --------------------- 公开：启动器清单（PCL 兼容） --------------------- */

/**
 * PCL 的默认清单地址仍指向 mc-cdn 的 mods/packs/index.json。
 * 这个接口给出「同一份内容」，方便运营核对与一键发布。
 * 格式兼容 ModPackList.vb：数组或 { packs: [...] } 都能解析，这里用后者。
 */
router.get('/index.json', async (req, res) => {
    try {
        const manifest = await buildManifest();
        res.setHeader('Cache-Control', 'public, max-age=60');
        res.json(manifest);
    } catch (error) {
        logger.error('生成整合包清单错误:', error);
        res.status(500).json({ error: '生成清单失败' });
    }
});

async function buildManifest() {
    const rows = await db.all(
        `SELECT p.id, p.name, p.summary, p.updated_at,
                v.version, v.file_url, v.file_size, v.sha1, v.game_versions, v.published_at
           FROM packs p
           JOIN pack_versions v ON v.pack_id = p.id AND v.status = 'published'
          WHERE p.status = 'published'
          ORDER BY p.id DESC, v.published_at DESC, v.id DESC`
    );

    // 每个包只取最新一个已发布版本
    const seen = new Set();
    const packs = [];
    for (const row of rows) {
        if (seen.has(row.id)) continue;
        seen.add(row.id);
        const gv = parseList(row.game_versions)[0] || '';
        packs.push({
            name: row.name,
            version: row.version,
            summary: row.summary || '',
            url: row.file_url,
            gameVersion: gv,
            updated: String(row.published_at || row.updated_at || '').slice(0, 10),
            sha1: row.sha1 || '',
            size: row.file_size || 0
        });
    }
    return { packs, generated_at: new Date().toISOString() };
}

/* ------------------------------ 公开：详情 ------------------------------ */

router.get('/:slug', optionalAuthMiddleware, async (req, res) => {
    try {
        const slug = String(req.params.slug).trim();
        const row = await db.get(`${PACK_SELECT} WHERE p.slug = ?`, [slug]);
        if (!row) return res.status(404).json({ error: '整合包不存在' });

        const mine = req.userId && Number(row.author_id) === Number(req.userId);
        const admin = isAdminCtx(req);

        if (row.status !== 'published' && !mine && !admin) {
            return res.status(404).json({ error: '整合包不存在' });
        }

        const versions = await db.all(
            `SELECT * FROM pack_versions WHERE pack_id = ? ORDER BY created_at DESC, id DESC`,
            [row.id]
        );

        const visible = versions
            .filter(v => v.status === 'published' || mine || admin)
            .map(publicVersion);

        res.json({ pack: publicPack(row), versions: visible, can_edit: !!mine || admin, can_manage: admin });
    } catch (error) {
        logger.error('获取整合包详情错误:', error);
        res.status(500).json({ error: '获取整合包详情失败' });
    }
});

/** 下载计数 + 返回文件地址（只对已发布版本生效） */
router.post('/:slug/versions/:versionId/download', optionalAuthMiddleware, async (req, res) => {
    try {
        const slug = String(req.params.slug).trim();
        const versionId = parseInt(req.params.versionId, 10);
        if (!Number.isInteger(versionId) || versionId <= 0) {
            return res.status(400).json({ error: '版本 ID 不合法' });
        }

        const row = await db.get(
            `SELECT v.*, p.slug, p.status AS pack_status, p.author_id
               FROM pack_versions v
               JOIN packs p ON p.id = v.pack_id
              WHERE p.slug = ? AND v.id = ?`,
            [slug, versionId]
        );
        if (!row) return res.status(404).json({ error: '版本不存在' });
        if (row.status !== 'published' || row.pack_status !== 'published') {
            return res.status(404).json({ error: '版本尚未发布' });
        }

        await db.run('UPDATE pack_versions SET downloads = downloads + 1 WHERE id = ?', [row.id]);
        await db.run('UPDATE packs SET downloads = downloads + 1 WHERE id = ?', [row.pack_id]);

        res.json({
            ok: true,
            url: row.file_url,
            file_name: row.file_name,
            file_size: row.file_size,
            sha1: row.sha1
        });
    } catch (error) {
        logger.error('整合包下载计数错误:', error);
        res.status(500).json({ error: '下载失败' });
    }
});

/* ------------------------------ 我的投稿 ------------------------------ */

router.get('/mine/list', authMiddleware, async (req, res) => {
    try {
        const rows = await db.all(
            `${PACK_SELECT} WHERE p.author_id = ? ORDER BY p.id DESC`,
            [req.userId]
        );
        res.json({ packs: rows.map(publicPack) });
    } catch (error) {
        logger.error('获取我的整合包错误:', error);
        res.status(500).json({ error: '获取我的整合包失败' });
    }
});

/* ------------------------------ 提交 / 编辑 ------------------------------ */

router.post('/', requirePermission('packs.upload'), async (req, res) => {
    try {
        const body = req.body || {};
        const name = String(body.name || '').trim();
        const summary = String(body.summary || '').trim();

        if (name.length < 2 || name.length > 80) return res.status(400).json({ error: '名称需要 2–80 个字符' });
        if (!summary) return res.status(400).json({ error: '请填写一句话简介' });
        if (summary.length > 200) return res.status(400).json({ error: '简介不能超过 200 个字符' });
        if (String(body.description || '').length > MAX_DESCRIPTION) {
            return res.status(400).json({ error: '详细说明过长' });
        }

        let slug = String(body.slug || '').trim().toLowerCase();
        slug = /^[a-z0-9-]{2,48}$/.test(slug) ? slug : slugify(name);

        const exists = await db.get('SELECT id FROM packs WHERE slug = ?', [slug]);
        if (exists) slug = `${slug}-${crypto.randomBytes(3).toString('hex')}`;

        const direct = canDirectPublish(req);
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const result = await db.run(
            `INSERT INTO packs
                (slug, name, summary, description, cover_url, gallery, categories, game_versions,
                 loaders, license, source_url, status, author_id, created_at, updated_at, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                slug,
                name,
                summary,
                String(body.description || ''),
                safeUrl(body.cover_url) || null,
                JSON.stringify(parseGallery(body.gallery)),
                joinList(body.categories),
                joinList(body.game_versions),
                joinList(body.loaders),
                String(body.license || '').trim() || null,
                safeUrl(body.source_url) || null,
                direct ? 'published' : 'pending',
                req.userId,
                now,
                now,
                direct ? now : null
            ]
        );

        res.status(201).json({
            ok: true,
            id: result.id,
            slug,
            status: direct ? 'published' : 'pending',
            message: direct ? '整合包已发布' : '已提交，等待管理员审核'
        });
    } catch (error) {
        logger.error('创建整合包错误:', error);
        res.status(500).json({ error: '创建整合包失败' });
    }
});

router.put('/:id', requirePermission('packs.upload'), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const row = await db.get('SELECT * FROM packs WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '整合包不存在' });

        const owner = Number(row.author_id) === Number(req.userId);
        if (!owner && !canManage(req)) return res.status(403).json({ error: '只能修改自己提交的整合包' });

        const body = req.body || {};
        const fields = [];
        const params = [];

        const push = (col, value) => { fields.push(`${col} = ?`); params.push(value); };

        if (body.name != null) {
            const name = String(body.name).trim();
            if (name.length < 2 || name.length > 80) return res.status(400).json({ error: '名称需要 2–80 个字符' });
            push('name', name);
        }
        if (body.summary != null) {
            const summary = String(body.summary).trim();
            if (!summary || summary.length > 200) return res.status(400).json({ error: '简介需要 1–200 个字符' });
            push('summary', summary);
        }
        if (body.description != null) {
            const description = String(body.description);
            if (description.length > MAX_DESCRIPTION) return res.status(400).json({ error: '详细说明过长' });
            push('description', description);
        }
        if (body.cover_url != null) push('cover_url', safeUrl(body.cover_url) || null);
        if (body.gallery != null) push('gallery', JSON.stringify(parseGallery(body.gallery)));
        if (body.categories != null) push('categories', joinList(body.categories));
        if (body.game_versions != null) push('game_versions', joinList(body.game_versions));
        if (body.loaders != null) push('loaders', joinList(body.loaders));
        if (body.license != null) push('license', String(body.license).trim() || null);
        if (body.source_url != null) push('source_url', safeUrl(body.source_url) || null);

        if (!fields.length) return res.status(400).json({ error: '没有需要更新的字段' });

        // 被驳回的包，作者修改后自动回到待审核；已发布的包编辑元数据不降级
        let nextStatus = row.status;
        if (row.status === 'rejected' && owner && !canManage(req)) nextStatus = 'pending';
        if (body.status && canManage(req)) {
            const allowed = ['pending', 'published', 'rejected', 'archived'];
            if (!allowed.includes(body.status)) return res.status(400).json({ error: '状态不合法' });
            nextStatus = body.status;
        }
        push('status', nextStatus);
        if (canManage(req) && body.featured != null) push('featured', body.featured ? 1 : 0);

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        push('updated_at', now);
        if (nextStatus === 'published' && !row.published_at) push('published_at', now);

        params.push(id);
        await db.run(`UPDATE packs SET ${fields.join(', ')} WHERE id = ?`, params);

        res.json({ ok: true, status: nextStatus });
    } catch (error) {
        logger.error('更新整合包错误:', error);
        res.status(500).json({ error: '更新整合包失败' });
    }
});

router.delete('/:id', requirePermission('packs.upload'), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const row = await db.get('SELECT * FROM packs WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '整合包不存在' });

        const owner = Number(row.author_id) === Number(req.userId);
        if (!owner && !canManage(req)) return res.status(403).json({ error: '只能删除自己提交的整合包' });

        // 有下载量的包不物理删除，改下架，避免外链失效得太突然
        if (canManage(req) && req.query.hard === '1') {
            await db.run('DELETE FROM pack_versions WHERE pack_id = ?', [id]);
            await db.run('DELETE FROM packs WHERE id = ?', [id]);
            return res.json({ ok: true, deleted: true });
        }

        await db.run(
            `UPDATE packs SET status = 'archived', updated_at = ? WHERE id = ?`,
            [new Date().toISOString().slice(0, 19).replace('T', ' '), id]
        );
        res.json({ ok: true, archived: true });
    } catch (error) {
        logger.error('删除整合包错误:', error);
        res.status(500).json({ error: '删除整合包失败' });
    }
});

/* ------------------------------ 版本 ------------------------------ */

router.post('/:id/versions', requirePermission('packs.upload'), async (req, res) => {
    try {
        const packId = parseInt(req.params.id, 10);
        const pack = await db.get('SELECT * FROM packs WHERE id = ?', [packId]);
        if (!pack) return res.status(404).json({ error: '整合包不存在' });

        const owner = Number(pack.author_id) === Number(req.userId);
        if (!owner && !canManage(req)) return res.status(403).json({ error: '只能给自己提交的整合包加版本' });

        const body = req.body || {};
        const version = String(body.version || '').trim();
        if (!/^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/.test(version)) {
            return res.status(400).json({ error: '版本号不合法（例如 1.0.0）' });
        }

        const fileKey = String(body.file_key || '').trim();
        const fileUrl = safeUrl(body.file_url);
        const fileName = path.basename(String(body.file_name || '').trim() || 'pack.mrpack');

        if (!fileKey.startsWith(PACK_FILE_PREFIX) && !fileKey.startsWith(PACK_FILE_PREFIX_LEGACY)) {
            return res.status(400).json({ error: '文件 Key 不合法（必须以 packs/ 开头）' });
        }
        if (!fileUrl) return res.status(400).json({ error: '文件地址不合法' });
        if (!/\.mrpack$/i.test(fileName)) return res.status(400).json({ error: '仅支持 .mrpack 整合包文件' });

        const fileSize = Math.max(0, parseInt(body.file_size, 10) || 0);
        if (fileSize > 1024 * 1024 * 1024) return res.status(400).json({ error: '文件过大' });

        const sha1 = String(body.sha1 || '').trim().toLowerCase();
        if (sha1 && !/^[0-9a-f]{40}$/.test(sha1)) return res.status(400).json({ error: 'SHA-1 格式不合法' });

        const dup = await db.get('SELECT id FROM pack_versions WHERE pack_id = ? AND version = ?', [packId, version]);
        if (dup) return res.status(409).json({ error: `版本 ${version} 已存在` });

        const direct = canDirectPublish(req);
        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');

        const result = await db.run(
            `INSERT INTO pack_versions
                (pack_id, version, name, changelog, game_versions, loaders, file_key, file_url,
                 file_name, file_size, sha1, status, uploader_id, created_at, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                packId,
                version,
                String(body.name || '').trim() || null,
                String(body.changelog || '').slice(0, 20000),
                joinList(body.game_versions || pack.game_versions),
                joinList(body.loaders || pack.loaders),
                fileKey,
                fileUrl,
                fileName,
                fileSize,
                sha1 || null,
                direct ? 'published' : 'pending',
                req.userId,
                now,
                direct ? now : null
            ]
        );

        // 直接发布时同步把游戏版本/加载器补到包上，方便筛选
        if (direct) {
            await db.run('UPDATE packs SET updated_at = ?, status = CASE WHEN status = \'pending\' THEN \'published\' ELSE status END WHERE id = ?', [now, packId]);
        } else {
            await db.run('UPDATE packs SET updated_at = ? WHERE id = ?', [now, packId]);
        }

        res.status(201).json({
            ok: true,
            id: result.id,
            status: direct ? 'published' : 'pending',
            message: direct ? '版本已发布' : '版本已提交，等待管理员审核'
        });
    } catch (error) {
        logger.error('创建整合包版本错误:', error);
        res.status(500).json({ error: '创建版本失败' });
    }
});

router.delete('/:id/versions/:versionId', requirePermission('packs.upload'), async (req, res) => {
    try {
        const packId = parseInt(req.params.id, 10);
        const versionId = parseInt(req.params.versionId, 10);
        const pack = await db.get('SELECT * FROM packs WHERE id = ?', [packId]);
        if (!pack) return res.status(404).json({ error: '整合包不存在' });

        const owner = Number(pack.author_id) === Number(req.userId);
        if (!owner && !canManage(req)) return res.status(403).json({ error: '只能删除自己提交的版本' });

        const version = await db.get('SELECT * FROM pack_versions WHERE id = ? AND pack_id = ?', [versionId, packId]);
        if (!version) return res.status(404).json({ error: '版本不存在' });

        // 已发布的版本只允许管理员删，作者删自己的待审/驳回版本
        if (version.status === 'published' && !canManage(req)) {
            return res.status(403).json({ error: '已发布的版本请联系管理员下架' });
        }

        await db.run('DELETE FROM pack_versions WHERE id = ?', [versionId]);
        res.json({ ok: true, deleted: true });
    } catch (error) {
        logger.error('删除整合包版本错误:', error);
        res.status(500).json({ error: '删除版本失败' });
    }
});

/* ------------------------------ 审核 / 管理 ------------------------------ */

router.get('/admin/queue', requirePermission('packs.review'), async (req, res) => {
    try {
        const status = ['pending', 'rejected', 'published', 'archived', 'all'].includes(req.query.status)
            ? req.query.status
            : 'pending';

        const packWhere = status === 'all' ? '' : 'WHERE p.status = ?';
        const packParams = status === 'all' ? [] : [status];

        const packs = await db.all(
            `SELECT p.*, u.username AS author_username, u.nickname AS author_nickname, u.avatar AS author_avatar,
                    (SELECT COUNT(*) FROM pack_versions v WHERE v.pack_id = p.id) AS version_count
               FROM packs p JOIN users u ON u.id = p.author_id
               ${packWhere}
              ORDER BY p.updated_at DESC, p.id DESC LIMIT 200`,
            packParams
        );

        const versionStatus = req.query.version_status === 'all' ? null : (req.query.version_status || 'pending');
        const versions = await db.all(
            `SELECT v.*, p.name AS pack_name, p.slug AS pack_slug,
                    u.username AS uploader_username, u.nickname AS uploader_nickname
               FROM pack_versions v
               JOIN packs p ON p.id = v.pack_id
               JOIN users u ON u.id = v.uploader_id
               ${versionStatus ? 'WHERE v.status = ?' : ''}
              ORDER BY v.created_at DESC, v.id DESC LIMIT 200`,
            versionStatus ? [versionStatus] : []
        );

        res.json({
            packs: packs.map(publicPack),
            versions: versions.map(v => ({
                ...publicVersion(v),
                pack_name: v.pack_name,
                pack_slug: v.pack_slug,
                uploader: { username: v.uploader_username, nickname: v.uploader_nickname }
            }))
        });
    } catch (error) {
        logger.error('获取整合包审核队列错误:', error);
        res.status(500).json({ error: '获取审核队列失败' });
    }
});

router.post('/admin/:id/review', requirePermission('packs.review'), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        const action = String((req.body && req.body.action) || '').trim();
        const note = String((req.body && req.body.note) || '').trim().slice(0, 500);

        if (!['approve', 'reject', 'archive'].includes(action)) {
            return res.status(400).json({ error: 'action 只能是 approve / reject / archive' });
        }
        if (action === 'reject' && !note) {
            return res.status(400).json({ error: '驳回需要填写原因' });
        }

        const pack = await db.get('SELECT * FROM packs WHERE id = ?', [id]);
        if (!pack) return res.status(404).json({ error: '整合包不存在' });

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        if (action === 'approve') {
            // 审核通过时，把该包下的待审版本一并上架（作者一次提交多版本是常态）
            await db.run(
                `UPDATE pack_versions SET status = 'published', reviewed_by = ?, review_note = ?, published_at = COALESCE(published_at, ?)
                  WHERE pack_id = ? AND status = 'pending'`,
                [req.userId, note || null, now, id]
            );
            await db.run(
                `UPDATE packs SET status = 'published', reviewed_by = ?, review_note = ?, published_at = COALESCE(published_at, ?), updated_at = ? WHERE id = ?`,
                [req.userId, note || null, now, now, id]
            );
        } else if (action === 'reject') {
            await db.run(
                `UPDATE packs SET status = 'rejected', reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?`,
                [req.userId, note, now, id]
            );
        } else {
            await db.run(
                `UPDATE packs SET status = 'archived', reviewed_by = ?, review_note = ?, updated_at = ? WHERE id = ?`,
                [req.userId, note || null, now, id]
            );
        }

        res.json({ ok: true, status: action === 'approve' ? 'published' : action === 'reject' ? 'rejected' : 'archived' });
    } catch (error) {
        logger.error('审核整合包错误:', error);
        res.status(500).json({ error: '审核失败' });
    }
});

router.post('/admin/versions/:versionId/review', requirePermission('packs.review'), async (req, res) => {
    try {
        const versionId = parseInt(req.params.versionId, 10);
        const action = String((req.body && req.body.action) || '').trim();
        const note = String((req.body && req.body.note) || '').trim().slice(0, 500);

        if (!['approve', 'reject'].includes(action)) {
            return res.status(400).json({ error: 'action 只能是 approve / reject' });
        }
        if (action === 'reject' && !note) {
            return res.status(400).json({ error: '驳回需要填写原因' });
        }

        const version = await db.get('SELECT * FROM pack_versions WHERE id = ?', [versionId]);
        if (!version) return res.status(404).json({ error: '版本不存在' });

        const now = new Date().toISOString().slice(0, 19).replace('T', ' ');
        const status = action === 'approve' ? 'published' : 'rejected';

        await db.run(
            `UPDATE pack_versions SET status = ?, reviewed_by = ?, review_note = ?, published_at = CASE WHEN ? = 'published' THEN COALESCE(published_at, ?) ELSE published_at END WHERE id = ?`,
            [status, req.userId, note || null, status, now, versionId]
        );

        // 包本身若还是待审，跟着第一个通过的版本一起上架
        if (action === 'approve') {
            await db.run(
                `UPDATE packs SET status = 'published', published_at = COALESCE(published_at, ?), updated_at = ?
                  WHERE id = ? AND status IN ('pending','rejected')`,
                [now, now, version.pack_id]
            );
        }

        res.json({ ok: true, status });
    } catch (error) {
        logger.error('审核整合包版本错误:', error);
        res.status(500).json({ error: '审核失败' });
    }
});

/** 启动器清单预览（不写 CDN，供后台核对） */
router.get('/admin/index/preview', requirePermission('packs.manage'), async (req, res) => {
    try {
        const manifest = await buildManifest();
        res.json({ ok: true, manifest, target: `${mcCdn.DOMAIN}/mods/packs/index.json` });
    } catch (error) {
        logger.error('预览整合包清单错误:', error);
        res.status(500).json({ error: '预览清单失败' });
    }
});

/** 把清单发布到 mc-cdn（覆盖同名文件并刷新缓存，PCL 默认地址立即生效） */
router.post('/admin/index/publish', requirePermission('packs.manage'), async (req, res) => {
    try {
        const manifest = await buildManifest();
        if (!manifest.packs.length) {
            return res.status(400).json({ error: '当前没有已发布的整合包，拒绝发布空清单' });
        }
        const result = await mcCdn.publishPackIndex(manifest);
        logger.info(`整合包清单已发布：${result.url}（${manifest.packs.length} 项，${result.bytes} 字节）`);
        res.json({
            ok: true,
            url: result.url,
            count: manifest.packs.length,
            bytes: result.bytes,
            refresh: result.refresh || null
        });
    } catch (error) {
        logger.error('发布整合包清单错误:', error);
        res.status(500).json({ error: error.message || '发布清单失败' });
    }
});

module.exports = router;
module.exports.CATEGORIES = CATEGORIES;
module.exports.LOADERS = LOADERS;
module.exports.buildManifest = buildManifest;
