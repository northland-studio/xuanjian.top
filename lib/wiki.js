/**
 * Wiki 服务层
 *
 * 职责（路由只做参数校验与响应，业务都放这里）：
 *  - 分类树：无限级、排序、路径/面包屑
 *  - 页面：slug 生成（中文转拼音）、增删改查、状态流转（draft/published/archived）
 *  - 版本：每次正式保存都留 revision；恢复历史 = 生成一条「恢复」revision 再应用，不覆盖历史
 *  - 内链：解析 [[页面名]] 与已渲染的 /wiki/<slug> 链接，维护 wiki_page_links
 *  - 短代码：{{member:123}} / {{generation:第五期}} 在「读取时」渲染成卡片（保证成员信息是最新的）
 *  - 搜索：FTS5（trigram，适配中文）+ LIKE 兜底
 *  - 浏览计数：进程内 30 分钟去重，避免刷新刷量
 *  - 内容消毒：sanitize-html 白名单（XSS / HTML 注入）
 */
const path = require('path');
const db = require('../database');
const { getLocalTimestamp } = require('../database');
const { pinyin } = require('pinyin-pro');
const sanitizeHtml = require('sanitize-html');
const logger = require('./logger');

const STATUSES = ['draft', 'published', 'archived'];
const VIEW_DEDUP_MS = 30 * 60 * 1000;

/* ==================== SSG 缓存失效 ==================== */

/**
 * 页面/分类变更后让 SSG 静态产物失效（lib/ssr.js 可选依赖，缺失或失败都不影响业务）。
 * 集中放在服务层：所有写路径都会经过这里，不用在路由里到处埋点。
 */
function invalidateSsg({ slug, categorySlug, all = false } = {}) {
    try {
        const ssr = require('./ssr');
        if (all) {
            ssr.invalidatePrefix('/wiki');
            return;
        }
        const urls = new Set(['/wiki']);
        if (slug) urls.add(`/wiki/${slug}`);
        if (categorySlug) urls.add(`/wiki/category/${categorySlug}`);
        for (const u of urls) ssr.invalidate(u);
    } catch (e) { /* lib/ssr 不可用（例如只跑脚本）时忽略 */ }
}

/** 按 pageId 查一下 slug / 分类 slug 再失效 */
async function invalidateSsgForPage(pageId) {
    try {
        const row = await db.get(
            `SELECT p.slug, c.slug AS category_slug FROM wiki_pages p
             LEFT JOIN wiki_categories c ON c.id = p.category_id WHERE p.id = ?`,
            [Number(pageId)]
        );
        invalidateSsg({ slug: row?.slug, categorySlug: row?.category_slug });
    } catch (e) { /* 忽略 */ }
}

/* ==================== 工具 ==================== */

/**
 * RAG 索引钩子：页面内容或可见性变化时通知索引器。
 * 任何异常都只记录，绝不影响 Wiki 主流程。
 */
async function ragOnChanged(pageId, reason) {
    const id = Number(pageId);
    if (!id) return;
    try {
        const rag = require('./rag/indexer');
        await rag.onPageChanged(id);
        if (reason) console.log('[rag] 已投递索引任务 page=' + id + ' reason=' + reason);
    } catch (e) {
        console.error('[rag] 索引钩子失败 page=' + id + ' reason=' + (reason || '') + '：' + e.message);
    }
}

/** 分类变更：其下所有已发布页面需要重建索引 */
async function ragOnCategoryChanged(categoryId) {
    try {
        const rag = require('./rag/indexer');
        const ids = await collectDescendantIds(Number(categoryId));
        if (!ids.length) return;
        const rows = await db.all(
            `SELECT id FROM wiki_pages WHERE status = 'published' AND category_id IN (${ids.map(() => '?').join(',')})`,
            ids
        );
        for (const r of rows) await rag.onPageChanged(r.id);
        console.log('[rag] 分类变更已投递 ' + rows.length + ' 个页面');
    } catch (e) {
        console.error('[rag] 分类变更钩子失败：' + e.message);
    }
}

function now() {
    return getLocalTimestamp();
}

function toInt(v, fallback = null) {
    const n = parseInt(v, 10);
    return Number.isFinite(n) ? n : fallback;
}

function clampText(v, max) {
    if (v === undefined || v === null) return '';
    const s = String(v);
    return s.length > max ? s.slice(0, max) : s;
}

/** 标题 → slug：中文走拼音，英文走短横线；结果只含 [a-z0-9-] */
function slugify(title) {
    const raw = String(title || '').trim();
    if (!raw) return 'page';
    let base = '';
    if (/[\u4e00-\u9fa5]/.test(raw)) {
        try {
            base = pinyin(raw, { toneType: 'none', type: 'array', nonZh: 'consecutive' }).join('-');
        } catch (e) {
            base = '';
        }
    } else {
        base = raw;
    }
    base = base
        .toLowerCase()
        .replace(/['"’]/g, '')
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .replace(/-{2,}/g, '-');
    if (!base) base = 'page';
    return base.slice(0, 80).replace(/-+$/g, '') || 'page';
}

function isFtsReady() {
    return ftsReady;
}
let ftsReady = true;   // 迁移失败时置 false，搜索自动退回 LIKE

/** 生成唯一 slug（同名自动加 -2/-3…） */
async function uniqueSlug(title, { excludeId = null, table = 'wiki_pages' } = {}) {
    const base = slugify(title);
    let candidate = base;
    let i = 1;
    // 最多试 200 次，之后用时间戳兜底，保证不无限循环
    while (i < 200) {
        const row = await db.get(
            `SELECT id FROM ${table} WHERE slug = ?${excludeId ? ' AND id != ?' : ''}`,
            excludeId ? [candidate, excludeId] : [candidate]
        );
        if (!row) return candidate;
        i += 1;
        candidate = `${base}-${i}`;
    }
    return `${base}-${Date.now().toString(36)}`;
}

/** 纯文本（供全文索引/摘要/片段用） */
function htmlToText(html) {
    return String(html || '')
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')
        .replace(/\s+/g, ' ')
        .trim();
}

/** 自动摘要：没有手填 summary 时取正文前 N 字 */
function autoSummary(html, max = 120) {
    const text = htmlToText(html);
    return text.length > max ? text.slice(0, max) + '…' : text;
}

/* ==================== 内容消毒 ==================== */

const ALLOWED_TAGS = [
    'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'del', 'mark', 'sub', 'sup', 'code', 'pre',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'ul', 'ol', 'li',
    'a', 'img', 'figure', 'figcaption',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'th', 'td', 'caption', 'colgroup', 'col',
    'span', 'div', 'input'
];

const ALLOWED_ATTRS = {
    a: ['href', 'title', 'target', 'rel', 'class', 'data-wiki', 'data-wiki-missing'],
    img: ['src', 'alt', 'title', 'width', 'height', 'class', 'loading'],
    span: ['class', 'data-type', 'data-member', 'data-generation'],
    div: ['class', 'data-type', 'data-callout'],
    input: ['type', 'checked', 'disabled'],
    th: ['colspan', 'rowspan', 'style'],
    td: ['colspan', 'rowspan', 'style'],
    code: ['class'],
    pre: ['class'],
    '*': ['class']
};

/** 白名单消毒：去脚本/事件属性/危险协议 */
function sanitizeContent(html) {
    return sanitizeHtml(String(html || ''), {
        allowedTags: ALLOWED_TAGS,
        allowedAttributes: ALLOWED_ATTRS,
        allowedSchemes: ['http', 'https', 'mailto'],
        allowedSchemesByTag: { img: ['http', 'https', 'data'] },
        allowProtocolRelative: false,
        disallowedTagsMode: 'discard',
        transformTags: {
            a: (tagName, attribs) => {
                const href = attribs.href || '';
                const isInternal = href.startsWith('/wiki/') || href.startsWith('/');
                return {
                    tagName: 'a',
                    attribs: {
                        ...attribs,
                        ...(isInternal ? {} : { target: '_blank', rel: 'noopener noreferrer' })
                    }
                };
            }
        },
        // 只保留 style 里的少量安全属性（表格对齐）
        allowedStyles: {
            '*': {
                'text-align': [/^left$|^right$|^center$/],
                'width': [/^\d{1,3}(px|%)$/]
            }
        }
    });
}

/* ==================== 内链与短代码 ==================== */

const WIKI_LINK_RE = /\[\[([^\[\]|]+)(?:\|([^\[\]]+))?\]\]/g;
const MEMBER_RE = /\{\{\s*member\s*:\s*([^}]+?)\s*\}\}/g;
const GENERATION_RE = /\{\{\s*generation\s*:\s*([^}]+?)\s*\}\}/g;
// 地点卡片：{{place:12}} / {{place:road:3}} / {{place:marker:12|自定义标题}}
const PLACE_RE = /\{\{\s*place\s*:\s*([^}|]+?)(?:\|([^}]*))?\s*\}\}/g;

function escapeHtml(s) {
    return String(s || '')
        .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/**
 * 解析内容里的 Wiki 链接：
 *  - 已渲染成 /wiki/<slug> 的 <a> 直接收集
 *  - 原始 [[页面名]] / [[页面名|显示文本]] 转成 <a>，目标不存在时标成「待创建」（红链）
 * 返回 { html, targetIds, missing }
 */
async function resolveWikiLinks(html) {
    let out = String(html || '');
    const targetIds = new Set();
    const missing = [];

    // 1) 已有锚点：href="/wiki/<slug>"
    const hrefRe = /href="\/wiki\/([a-z0-9-]+)"/g;
    let m;
    while ((m = hrefRe.exec(out))) {
        const row = await db.get('SELECT id FROM wiki_pages WHERE slug = ?', [m[1]]);
        if (row) targetIds.add(row.id);
    }

    // 2) 原始 [[...]] 语法
    const raws = [...out.matchAll(WIKI_LINK_RE)];
    for (const hit of raws) {
        const title = String(hit[1]).trim();
        const label = (hit[2] || title).trim();
        if (!title) continue;
        const page = await db.get(
            'SELECT id, slug, title, status FROM wiki_pages WHERE title = ? OR slug = ? ORDER BY (status = \'published\') DESC LIMIT 1',
            [title, slugify(title)]
        );
        if (page && page.status !== 'archived') {
            targetIds.add(page.id);
            out = out.replace(hit[0],
                `<a href="/wiki/${page.slug}" class="wiki-link" data-wiki="${page.slug}">${escapeHtml(label)}</a>`);
        } else {
            missing.push(title);
            out = out.replace(hit[0],
                `<a href="/wiki/editor?title=${encodeURIComponent(title)}" class="wiki-link wiki-link-missing" data-wiki-missing="1">${escapeHtml(label)}</a>`);
        }
    }

    return { html: out, targetIds: [...targetIds], missing };
}

/** 把 {{member:...}} / {{generation:...}} 渲染成卡片（读取时渲染，成员信息始终最新） */
async function renderShortcodes(html) {
    let out = String(html || '');
    const { resolveGeneration } = require('./generation');

    const memberHits = [...out.matchAll(MEMBER_RE)];
    for (const hit of memberHits) {
        const key = String(hit[1]).trim();
        const user = /^\d+$/.test(key)
            ? await db.get('SELECT id, username, nickname, avatar, game_id, contribution, created_at, generation FROM users WHERE id = ?', [toInt(key)])
            : await db.get('SELECT id, username, nickname, avatar, game_id, contribution, created_at, generation FROM users WHERE username = ?', [key]);
        if (!user) {
            out = out.replace(hit[0], `<span class="wiki-member-card wiki-member-missing">成员「${escapeHtml(key)}」不存在</span>`);
            continue;
        }
        const gen = await resolveGeneration(user).catch(() => null);
        const name = escapeHtml(user.nickname || user.username);
        out = out.replace(hit[0],
            `<a class="wiki-member-card" data-member="${user.id}" href="/profile/${encodeURIComponent(user.username)}">` +
            `<img src="${escapeHtml(user.avatar || '/images/default-avatar.png')}" alt="${name}" loading="lazy" />` +
            `<span class="wiki-member-meta"><b>${name}</b>` +
            `<i>用户ID ${escapeHtml(user.username)} · 账号ID ${user.id}${gen ? ' · ' + escapeHtml(gen.name) : ''}</i>` +
            (user.game_id ? `<i>游戏ID ${escapeHtml(user.game_id)}</i>` : '') +
            `</span></a>`);
    }

    const genHits = [...out.matchAll(GENERATION_RE)];
    for (const hit of genHits) {
        const name = String(hit[1]).trim();
        const row = await db.get('SELECT * FROM generations WHERE name = ? ORDER BY sort_order LIMIT 1', [name]);
        if (!row) {
            out = out.replace(hit[0], `<span class="wiki-gen-card wiki-gen-missing">代系「${escapeHtml(name)}」不存在</span>`);
            continue;
        }
        const cnt = await db.get('SELECT COUNT(*) AS c FROM users WHERE generation = ?', [row.name]);
        const range = row.start_date
            ? `${String(row.start_date).slice(0, 10)} ~ ${row.end_date ? String(row.end_date).slice(0, 10) : '至今'}`
            : '';
        out = out.replace(hit[0],
            `<span class="wiki-gen-card" data-generation="${escapeHtml(row.name)}" style="--gen-color:${escapeHtml(row.color || '#004AAD')}">` +
            `<b>${escapeHtml(row.name)}</b>` +
            `<i>${range ? escapeHtml(range) : '未设置区间'} · 手动指定 ${cnt?.c || 0} 人</i>` +
            `</span>`);
    }

    /* ---------- 地点卡片：{{place:id}}，数据来自 GIS（读取时渲染，名称/坐标始终最新） ---------- */
    const placeHits = [...out.matchAll(PLACE_RE)];
    if (placeHits.length) {
        const { MARKER_CATEGORY_LABEL } = require('./gis/constants');
        const DIM_LABEL = { overworld: '主世界', nether: '下界', end: '末地', custom: '自定义' };
        const TYPE_LABEL = { marker: '地点', road: '道路', district: '城区' };
        const worldCache = new Map();
        const worldOf = async (wid) => {
            if (!worldCache.has(wid)) {
                const w = await db.get('SELECT world_key, server_name FROM gis_worlds WHERE id = ?', [wid]).catch(() => null);
                worldCache.set(wid, w);
            }
            return worldCache.get(wid);
        };
        for (const hit of placeHits) {
            const key = String(hit[1]).trim();
            const custom = hit[2] ? String(hit[2]).trim() : '';
            let type = 'marker';
            let id = 0;
            const dm = key.match(/^(marker|road|district)[:/](\d+)$/i);
            if (dm) { type = dm[1].toLowerCase(); id = Number(dm[2]); } else if (/^\d+$/.test(key)) { id = Number(key); }
            if (!id) {
                out = out.replace(hit[0], `<span class="wiki-place-card wiki-place-missing">地点「${escapeHtml(key)}」格式不正确（示例 {{place:12}}）</span>`);
                continue;
            }
            let row = null;
            if (type === 'marker') row = await db.get('SELECT id, world_id, dimension, name, category, x, y, z, status FROM gis_markers WHERE id = ?', [id]).catch(() => null);
            else if (type === 'road') row = await db.get('SELECT id, world_id, dimension, name, road_type, width, min_x, max_x, min_z, max_z, status FROM gis_roads WHERE id = ?', [id]).catch(() => null);
            else row = await db.get('SELECT id, world_id, dimension, name, district_type, min_x, max_x, min_z, max_z, status FROM gis_districts WHERE id = ?', [id]).catch(() => null);
            if (!row || row.status !== 'PUBLISHED') {
                out = out.replace(hit[0], `<span class="wiki-place-card wiki-place-missing">${escapeHtml(TYPE_LABEL[type] || '地点')} #${id} ${row ? '尚未发布' : '不存在'}</span>`);
                continue;
            }
            const w = await worldOf(row.world_id);
            const worldText = w ? `${w.server_name || ''} · ${w.world_key}`.replace(/^ · /, '') : `世界 ${row.world_id}`;
            const dimText = DIM_LABEL[row.dimension] || row.dimension || '';
            const r = (v) => Math.round(Number(v) || 0);
            let coords = '';
            let tag = '';
            if (type === 'marker') {
                tag = MARKER_CATEGORY_LABEL[row.category] || '地点';
                coords = `X ${r(row.x)} · Y ${r(row.y)} · Z ${r(row.z)}`;
            } else {
                tag = type === 'road' ? '道路' : '城区';
                const cx = (Number(row.min_x) + Number(row.max_x)) / 2;
                const cz = (Number(row.min_z) + Number(row.max_z)) / 2;
                const w2 = Number(row.max_x) - Number(row.min_x);
                const h2 = Number(row.max_z) - Number(row.min_z);
                coords = type === 'district' ? `中心 X ${r(cx)} · Z ${r(cz)} · 范围 ${r(w2)} × ${r(h2)}` : `中心 X ${r(cx)} · Z ${r(cz)} · 宽 ${r(row.width) || 5}`;
            }
            const label = custom || row.name || '未命名';
            const cardHtml = `<a class="wiki-place-card wiki-place-card--${type}" data-place="${type}:${id}" href="/gis/?object=${type}:${id}" title="在 GIS 地图中查看">` +
                `<span class="wiki-place-pin" aria-hidden="true"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21s7-6.1 7-11.5A7 7 0 0 0 5 9.5C5 14.9 12 21 12 21z"/><circle cx="12" cy="9.5" r="2.5"/></svg></span>` +
                `<span class="wiki-place-body"><b>${escapeHtml(label)}</b>` +
                `<i>${escapeHtml(worldText)}${dimText ? ' · ' + escapeHtml(dimText) : ''} · ${escapeHtml(tag)}</i>` +
                `<i>${escapeHtml(coords)}</i></span>` +
                `<span class="wiki-place-go">在 GIS 中查看</span></a>`;
            out = out.replace(hit[0], () => cardHtml);
        }
    }

    return out;
}

/** 读取时对正文做的完整处理：内链 + 短代码 */
async function renderContent(html) {
    const { html: linked } = await resolveWikiLinks(html);
    return renderShortcodes(linked);
}

/* ==================== 分类 ==================== */

async function listCategories({ includeInactive = false } = {}) {
    const where = includeInactive ? '' : 'WHERE is_active = 1';
    return db.all(
        `SELECT c.*, (SELECT COUNT(*) FROM wiki_pages p WHERE p.category_id = c.id AND p.status = 'published') AS page_count
         FROM wiki_categories c ${where}
         ORDER BY c.sort_order, c.id`
    );
}

/** 分类树（无限级） */
async function getCategoryTree({ includeInactive = false } = {}) {
    const flat = await listCategories({ includeInactive });
    const byId = new Map(flat.map(c => [c.id, { ...c, children: [] }]));
    const roots = [];
    for (const node of byId.values()) {
        if (node.parent_id && byId.has(node.parent_id)) byId.get(node.parent_id).children.push(node);
        else roots.push(node);
    }
    return roots;
}

async function getCategoryBySlug(slug) {
    return db.get('SELECT * FROM wiki_categories WHERE slug = ?', [slug]);
}

async function getCategoryById(id) {
    return db.get('SELECT * FROM wiki_categories WHERE id = ?', [id]);
}

/** 分类面包屑（从根到当前） */
async function categoryBreadcrumb(categoryId) {
    const chain = [];
    let cur = categoryId ? await getCategoryById(categoryId) : null;
    let guard = 0;
    while (cur && guard < 20) {
        chain.unshift({ id: cur.id, name: cur.name, slug: cur.slug });
        cur = cur.parent_id ? await getCategoryById(cur.parent_id) : null;
        guard += 1;
    }
    return chain;
}

async function createCategory(data, userId) {
    const name = clampText(data.name, 60).trim();
    if (!name) throw Object.assign(new Error('分类名称不能为空'), { status: 400 });
    const parentId = toInt(data.parent_id);
    if (parentId) {
        const parent = await getCategoryById(parentId);
        if (!parent) throw Object.assign(new Error('父分类不存在'), { status: 400 });
    }
    const slug = data.slug
        ? String(data.slug).toLowerCase().replace(/[^a-z0-9-]/g, '-')
        : await uniqueSlug(name, { table: 'wiki_categories' });
    const dup = await db.get('SELECT id FROM wiki_categories WHERE slug = ?', [slug]);
    if (dup) throw Object.assign(new Error('该分类标识已存在'), { status: 409 });

    const r = await db.run(
        `INSERT INTO wiki_categories (name, slug, description, icon, parent_id, sort_order, is_active, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, slug, clampText(data.description, 500), clampText(data.icon, 60), parentId || null,
            toInt(data.sort_order, 0), data.is_active === false ? 0 : 1, userId || null, now(), now()]
    );
    invalidateSsg({ all: true });      // 分类树变了，所有页面的侧边导航都要重建
    return getCategoryById(r.id);
}

async function updateCategory(id, patch) {
    const cat = await getCategoryById(id);
    if (!cat) throw Object.assign(new Error('分类不存在'), { status: 404 });
    const parentId = patch.parent_id === undefined ? cat.parent_id : toInt(patch.parent_id);
    if (parentId) {
        if (parentId === Number(id)) throw Object.assign(new Error('父分类不能是自己'), { status: 400 });
        // 防止把分类挂到自己的子孙下面造成环
        const descendants = await collectDescendantIds(id);
        if (descendants.includes(parentId)) throw Object.assign(new Error('父分类不能是自己的子分类'), { status: 400 });
    }
    const slug = patch.slug ? String(patch.slug).toLowerCase().replace(/[^a-z0-9-]/g, '-') : cat.slug;
    if (slug !== cat.slug) {
        const dup = await db.get('SELECT id FROM wiki_categories WHERE slug = ? AND id != ?', [slug, id]);
        if (dup) throw Object.assign(new Error('该分类标识已存在'), { status: 409 });
    }
    await db.run(
        `UPDATE wiki_categories SET name = ?, slug = ?, description = ?, icon = ?, parent_id = ?, sort_order = ?, is_active = ?, updated_at = ?
         WHERE id = ?`,
        [
            patch.name !== undefined ? clampText(patch.name, 60).trim() : cat.name,
            slug,
            patch.description !== undefined ? clampText(patch.description, 500) : cat.description,
            patch.icon !== undefined ? clampText(patch.icon, 60) : cat.icon,
            parentId || null,
            patch.sort_order !== undefined ? toInt(patch.sort_order, 0) : cat.sort_order,
            patch.is_active !== undefined ? (patch.is_active ? 1 : 0) : cat.is_active,
            now(), id
        ]
    );
    invalidateSsg({ all: true });
    await ragOnCategoryChanged(id);
    return getCategoryById(id);
}

async function collectDescendantIds(id) {
    const all = await db.all('SELECT id, parent_id FROM wiki_categories');
    const byParent = new Map();
    for (const c of all) {
        if (!byParent.has(c.parent_id)) byParent.set(c.parent_id, []);
        byParent.get(c.parent_id).push(c.id);
    }
    const out = [];
    const walk = (pid) => {
        for (const cid of byParent.get(pid) || []) {
            out.push(cid);
            walk(cid);
        }
    };
    walk(Number(id));
    return out;
}

/** 删除分类：有子分类或有页面时拒绝（避免把页面变成孤儿） */
async function deleteCategory(id) {
    const cat = await getCategoryById(id);
    if (!cat) throw Object.assign(new Error('分类不存在'), { status: 404 });
    const children = await db.get('SELECT COUNT(*) AS c FROM wiki_categories WHERE parent_id = ?', [id]);
    if (children.c > 0) throw Object.assign(new Error('该分类下还有子分类，请先处理子分类'), { status: 400 });
    const pages = await db.get('SELECT COUNT(*) AS c FROM wiki_pages WHERE category_id = ?', [id]);
    if (pages.c > 0) throw Object.assign(new Error(`该分类下还有 ${pages.c} 篇文章，请先移动或删除`), { status: 400 });
    await db.run('DELETE FROM wiki_categories WHERE id = ?', [id]);
    invalidateSsg({ all: true });
    return true;
}

/* ==================== 页面 ==================== */

const PAGE_LIST_COLUMNS = `p.id, p.category_id, p.title, p.slug, p.summary, p.cover_image, p.author_id,
    p.last_editor_id, p.status, p.is_featured, p.is_pinned, p.views, p.created_at, p.updated_at, p.published_at`;

async function listPages({
    categoryId = null, includeChildCategories = false, status = 'published', authorId = null,
    featured = null, q = '', page = 1, limit = 20, sort = 'updated'
} = {}) {
    const where = ['1=1'];
    const params = [];

    if (categoryId) {
        if (includeChildCategories) {
            const ids = [Number(categoryId), ...(await collectDescendantIds(categoryId))];
            where.push(`p.category_id IN (${ids.map(() => '?').join(',')})`);
            params.push(...ids);
        } else {
            where.push('p.category_id = ?');
            params.push(Number(categoryId));
        }
    }
    if (status && status !== 'all') {
        where.push('p.status = ?');
        params.push(status);
    }
    if (authorId) {
        where.push('p.author_id = ?');
        params.push(Number(authorId));
    }
    if (featured === true) where.push('p.is_featured = 1');
    if (q) {
        where.push('(p.title LIKE ? OR p.summary LIKE ?)');
        params.push(`%${q}%`, `%${q}%`);
    }

    const orderBy = sort === 'views' ? 'p.views DESC, p.updated_at DESC'
        : sort === 'created' ? 'p.created_at DESC'
            : sort === 'title' ? 'p.title ASC'
                : 'p.updated_at DESC';

    const total = (await db.get(`SELECT COUNT(*) AS c FROM wiki_pages p WHERE ${where.join(' AND ')}`, params))?.c || 0;
    const safePage = Math.max(1, toInt(page, 1));
    const safeLimit = Math.min(100, Math.max(1, toInt(limit, 20)));
    const offset = (safePage - 1) * safeLimit;

    const rows = await db.all(
        `SELECT ${PAGE_LIST_COLUMNS}, u.nickname AS author_name, u.username AS author_username,
                c.name AS category_name, c.slug AS category_slug
         FROM wiki_pages p
         LEFT JOIN users u ON u.id = p.author_id
         LEFT JOIN wiki_categories c ON c.id = p.category_id
         WHERE ${where.join(' AND ')}
         ORDER BY p.is_pinned DESC, ${orderBy}
         LIMIT ? OFFSET ?`,
        [...params, safeLimit, offset]
    );

    return {
        pages: rows,
        total,
        page: safePage,
        limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(total / safeLimit))
    };
}

async function getPageById(id) {
    return db.get(
        `SELECT p.*, u.nickname AS author_name, u.username AS author_username,
                e.nickname AS editor_name, e.username AS editor_username,
                c.name AS category_name, c.slug AS category_slug
         FROM wiki_pages p
         LEFT JOIN users u ON u.id = p.author_id
         LEFT JOIN users e ON e.id = p.last_editor_id
         LEFT JOIN wiki_categories c ON c.id = p.category_id
         WHERE p.id = ?`,
        [Number(id)]
    );
}

async function getPageBySlug(slug, { includeUnpublished = false } = {}) {
    const where = includeUnpublished ? '' : "AND p.status = 'published'";
    return db.get(
        `SELECT p.*, u.nickname AS author_name, u.username AS author_username,
                e.nickname AS editor_name, e.username AS editor_username,
                c.name AS category_name, c.slug AS category_slug
         FROM wiki_pages p
         LEFT JOIN users u ON u.id = p.author_id
         LEFT JOIN users e ON e.id = p.last_editor_id
         LEFT JOIN wiki_categories c ON c.id = p.category_id
         WHERE p.slug = ? ${where}`,
        [slug]
    );
}

/** 同分类相邻文章（上一篇/下一篇，按 updated_at） */
async function getNeighbors(page) {
    if (!page) return { prev: null, next: null };
    const prev = await db.get(
        `SELECT id, title, slug FROM wiki_pages
         WHERE status = 'published' AND category_id IS ? AND updated_at < ?
         ORDER BY updated_at DESC LIMIT 1`,
        [page.category_id, page.updated_at]
    );
    const next = await db.get(
        `SELECT id, title, slug FROM wiki_pages
         WHERE status = 'published' AND category_id IS ? AND updated_at > ?
         ORDER BY updated_at ASC LIMIT 1`,
        [page.category_id, page.updated_at]
    );
    return { prev: prev || null, next: next || null };
}

/** 相关文章：内链（双向）优先，其次同分类最新 */
async function relatedPages(pageId, limit = 10) {
    const linked = await db.all(
        `SELECT p.id, p.title, p.slug, p.summary, p.updated_at, 'link' AS reason
         FROM wiki_page_links l JOIN wiki_pages p ON p.id = l.target_page_id
         WHERE l.page_id = ? AND p.status = 'published'
         UNION
         SELECT p.id, p.title, p.slug, p.summary, p.updated_at, 'backlink' AS reason
         FROM wiki_page_links l JOIN wiki_pages p ON p.id = l.page_id
         WHERE l.target_page_id = ? AND p.status = 'published'
         LIMIT ?`,
        [Number(pageId), Number(pageId), Number(limit)]
    );
    if (linked.length >= limit) return linked.slice(0, limit);

    const page = await getPageById(pageId);
    if (!page) return linked;
    const same = await db.all(
        `SELECT id, title, slug, summary, updated_at, 'same_category' AS reason
         FROM wiki_pages
         WHERE status = 'published' AND id != ? AND category_id IS ?
         ORDER BY updated_at DESC LIMIT ?`,
        [Number(pageId), page.category_id, Number(limit)]
    );
    const seen = new Set(linked.map(l => l.id));
    for (const s of same) {
        if (linked.length >= limit) break;
        if (!seen.has(s.id)) { linked.push(s); seen.add(s.id); }
    }
    return linked;
}

/** 写入/更新全文索引 */
async function reindexPage(pageId) {
    // SSG 产物失效（即使 FTS 不可用也要失效，页面内容已经变了）
    await invalidateSsgForPage(pageId);
    if (!ftsReady) return;
    const page = await db.get('SELECT id, title, summary, content, status FROM wiki_pages WHERE id = ?', [pageId]);
    try {
        await db.run('DELETE FROM wiki_search WHERE page_id = ?', [Number(pageId)]);
        if (page && page.status !== 'archived') {
            await db.run(
                'INSERT INTO wiki_search (page_id, title, summary, content) VALUES (?, ?, ?, ?)',
                [page.id, page.title, page.summary || '', htmlToText(page.content)]
            );
        }
    } catch (e) {
        logger.error('Wiki 全文索引写入失败:', e.message);
    }
}

async function reindexAll() {
    if (!ftsReady) return 0;
    const rows = await db.all("SELECT id FROM wiki_pages WHERE status != 'archived'");
    for (const r of rows) await reindexPage(r.id);
    return rows.length;
}

/** 维护内链表 */
async function syncLinks(pageId, targetIds) {
    await db.run('DELETE FROM wiki_page_links WHERE page_id = ?', [Number(pageId)]);
    for (const tid of targetIds) {
        if (Number(tid) === Number(pageId)) continue;   // 不记录自链接
        try {
            await db.run('INSERT OR IGNORE INTO wiki_page_links (page_id, target_page_id) VALUES (?, ?)', [Number(pageId), Number(tid)]);
        } catch (e) { /* 忽略重复 */ }
    }
}

async function createPage(data, userId) {
    const title = clampText(data.title, 200).trim();
    if (!title) throw Object.assign(new Error('标题不能为空'), { status: 400 });
    const rawContent = String(data.content || '');
    if (!rawContent.trim()) throw Object.assign(new Error('正文不能为空'), { status: 400 });
    if (rawContent.length > 400000) throw Object.assign(new Error('正文过长（上限 40 万字符）'), { status: 400 });

    const status = STATUSES.includes(data.status) ? data.status : 'draft';
    const categoryId = toInt(data.category_id);
    if (categoryId) {
        const cat = await getCategoryById(categoryId);
        if (!cat) throw Object.assign(new Error('分类不存在'), { status: 400 });
    }
    const slug = data.slug
        ? String(data.slug).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '')
        : await uniqueSlug(title);
    if (!slug) throw Object.assign(new Error('slug 不合法'), { status: 400 });
    const dupSlug = await db.get('SELECT id FROM wiki_pages WHERE slug = ?', [slug]);
    if (dupSlug) throw Object.assign(new Error('该 slug 已被占用'), { status: 409 });

    const { html, targetIds } = await resolveWikiLinks(rawContent);
    const content = sanitizeContent(html);
    const publishedAt = status === 'published' ? now() : null;

    const result = await db.transaction(async () => {
        const r = await db.run(
            `INSERT INTO wiki_pages (category_id, title, slug, summary, content, cover_image, author_id, last_editor_id,
                status, is_featured, is_pinned, views, created_at, updated_at, published_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
            [categoryId || null, title, slug, clampText(data.summary, 500) || autoSummary(content), content,
                clampText(data.cover_image, 500), userId, userId, status,
                data.is_featured ? 1 : 0, data.is_pinned ? 1 : 0, now(), now(), publishedAt]
        );
        await db.run(
            `INSERT INTO wiki_revisions (page_id, title, content, summary, editor_id, revision_note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [r.id, title, content, clampText(data.summary, 500) || autoSummary(content), userId, '创建页面', now()]
        );
        return r.id;
    });

    await ragOnChanged(result, 'create');
    await syncLinks(result, targetIds);
    await reindexPage(result);
    return getPageById(result);
}

async function updatePage(id, patch, userId, revisionNote = '') {
    const page = await getPageById(id);
    if (!page) throw Object.assign(new Error('页面不存在'), { status: 404 });

    const title = patch.title !== undefined ? clampText(patch.title, 200).trim() : page.title;
    if (!title) throw Object.assign(new Error('标题不能为空'), { status: 400 });
    const rawContent = patch.content !== undefined ? String(patch.content) : page.content;
    if (!rawContent.trim()) throw Object.assign(new Error('正文不能为空'), { status: 400 });

    const categoryId = patch.category_id === undefined ? page.category_id : toInt(patch.category_id);
    const status = patch.status !== undefined && STATUSES.includes(patch.status) ? patch.status : page.status;
    // slug 保持稳定：只有显式传 slug 才改（req.md §9：改标题不动旧链接）
    let slug = page.slug;
    if (patch.slug !== undefined && String(patch.slug).trim()) {
        const wanted = String(patch.slug).toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '');
        if (wanted && wanted !== page.slug) {
            const dup = await db.get('SELECT id FROM wiki_pages WHERE slug = ? AND id != ?', [wanted, id]);
            if (dup) throw Object.assign(new Error('该 slug 已被占用'), { status: 409 });
            slug = wanted;
        }
    }

    const { html, targetIds } = await resolveWikiLinks(rawContent);
    const content = sanitizeContent(html);
    const summary = patch.summary !== undefined
        ? (clampText(patch.summary, 500) || autoSummary(content))
        : (page.summary || autoSummary(content));
    const publishedAt = status === 'published' ? (page.published_at || now()) : page.published_at;

    await db.transaction(async () => {
        await db.run(
            `UPDATE wiki_pages SET category_id = ?, title = ?, slug = ?, summary = ?, content = ?, cover_image = ?,
                last_editor_id = ?, status = ?, is_featured = ?, is_pinned = ?, updated_at = ?, published_at = ?
             WHERE id = ?`,
            [categoryId || null, title, slug, summary, content,
                patch.cover_image !== undefined ? clampText(patch.cover_image, 500) : page.cover_image,
                userId, status,
                patch.is_featured !== undefined ? (patch.is_featured ? 1 : 0) : page.is_featured,
                patch.is_pinned !== undefined ? (patch.is_pinned ? 1 : 0) : page.is_pinned,
                now(), publishedAt, id]
        );
        // 每次正式保存都留一个版本（内容未变则跳过，避免灌水版本）
        if (content !== page.content || title !== page.title || summary !== page.summary) {
            await db.run(
                `INSERT INTO wiki_revisions (page_id, title, content, summary, editor_id, revision_note, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [id, title, content, summary, userId, clampText(revisionNote, 200) || '编辑更新', now()]
            );
        }
    });

    await ragOnChanged(id, 'update');
    await syncLinks(id, targetIds);
    await reindexPage(id);
    return getPageById(id);
}

/** 状态流转 */
async function setPageStatus(id, status, userId) {
    if (!STATUSES.includes(status)) throw Object.assign(new Error('状态不合法'), { status: 400 });
    const page = await getPageById(id);
    if (!page) throw Object.assign(new Error('页面不存在'), { status: 404 });
    await db.run(
        'UPDATE wiki_pages SET status = ?, published_at = ?, last_editor_id = ?, updated_at = ? WHERE id = ?',
        [status, status === 'published' ? (page.published_at || now()) : page.published_at, userId, now(), id]
    );
    await ragOnChanged(id, 'status');
    if (status === 'archived') {
        if (ftsReady) await db.run('DELETE FROM wiki_search WHERE page_id = ?', [Number(id)]).catch(() => {});
        await invalidateSsgForPage(id);
    } else {
        await reindexPage(id);
    }
    return getPageById(id);
}

/** 彻底删除（超级管理员）：连带 revisions / links / 索引 */
async function deletePage(id) {
    const page = await getPageById(id);
    if (!page) throw Object.assign(new Error('页面不存在'), { status: 404 });
    await db.transaction(async () => {
        await db.run('DELETE FROM wiki_revisions WHERE page_id = ?', [Number(id)]);
        await db.run('DELETE FROM wiki_page_links WHERE page_id = ? OR target_page_id = ?', [Number(id), Number(id)]);
        await db.run('DELETE FROM wiki_pages WHERE id = ?', [Number(id)]);
    });
    if (ftsReady) await db.run('DELETE FROM wiki_search WHERE page_id = ?', [Number(id)]).catch(() => {});
    try {
        const rag = require('./rag/indexer');
        await rag.removeIndex(Number(id));
    } catch (e) {
        console.error('[rag] 删除索引失败 page=' + id + '：' + e.message);
    }
    invalidateSsg({ slug: page.slug, categorySlug: page.category_slug });
    return true;
}

/* ==================== 版本历史 ==================== */

async function listRevisions(pageId, limit = 100) {
    return db.all(
        `SELECT r.id, r.page_id, r.title, r.summary, r.editor_id, r.revision_note, r.created_at,
                u.nickname AS editor_name, u.username AS editor_username,
                LENGTH(r.content) AS content_length
         FROM wiki_revisions r
         LEFT JOIN users u ON u.id = r.editor_id
         WHERE r.page_id = ?
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ?`,
        [Number(pageId), Number(limit)]
    );
}

async function getRevision(pageId, revisionId) {
    return db.get(
        `SELECT r.*, u.nickname AS editor_name, u.username AS editor_username
         FROM wiki_revisions r LEFT JOIN users u ON u.id = r.editor_id
         WHERE r.id = ? AND r.page_id = ?`,
        [Number(revisionId), Number(pageId)]
    );
}

/** 全站最近的版本记录（后台「历史版本」分页用） */
async function listRecentRevisions(limit = 50) {
    return db.all(
        `SELECT r.id, r.page_id, r.title, r.revision_note, r.created_at, r.editor_id,
                u.nickname AS editor_name, u.username AS editor_username,
                p.slug AS page_slug, p.status AS page_status
         FROM wiki_revisions r
         LEFT JOIN users u ON u.id = r.editor_id
         LEFT JOIN wiki_pages p ON p.id = r.page_id
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT ?`,
        [Math.min(200, Number(limit) || 50)]
    );
}

/**
 * 恢复历史版本：把旧内容写成一条「新的」revision 再应用（不覆盖、不删除任何历史）
 */
async function restoreRevision(pageId, revisionId, userId) {
    const rev = await getRevision(pageId, revisionId);
    if (!rev) throw Object.assign(new Error('历史版本不存在'), { status: 404 });
    const page = await getPageById(pageId);
    if (!page) throw Object.assign(new Error('页面不存在'), { status: 404 });

    await db.transaction(async () => {
        await db.run(
            `INSERT INTO wiki_revisions (page_id, title, content, summary, editor_id, revision_note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`,
            [pageId, rev.title, rev.content, rev.summary || autoSummary(rev.content), userId,
                `恢复自版本 #${rev.id}（${rev.created_at}）`, now()]
        );
        await db.run(
            `UPDATE wiki_pages SET title = ?, content = ?, summary = ?, last_editor_id = ?, updated_at = ? WHERE id = ?`,
            [rev.title, rev.content, rev.summary || autoSummary(rev.content), userId, now(), pageId]
        );
    });

    const { targetIds } = await resolveWikiLinks(rev.content);
    await syncLinks(pageId, targetIds);
    await ragOnChanged(pageId, 'restore');
    await reindexPage(pageId);
    return getPageById(pageId);
}

/* ==================== 搜索 ==================== */

function escapeFts(q) {
    return `"${String(q).replace(/"/g, '""')}"`;
}

/**
 * 搜索：≥3 字走 FTS5（trigram），<3 字退回 LIKE；结果都限流。
 */
async function searchWiki(q, { categoryId = null, limit = 20, page = 1 } = {}) {
    const keyword = String(q || '').trim();
    const safeLimit = Math.min(50, Math.max(1, toInt(limit, 20)));
    const safePage = Math.max(1, toInt(page, 1));
    const offset = (safePage - 1) * safeLimit;

    if (!keyword) {
        // 空搜索：返回最近更新
        const r = await listPages({ status: 'published', page: safePage, limit: safeLimit, sort: 'updated' });
        return { ...r, mode: 'recent', q: '' };
    }

    const catFilter = categoryId
        ? ` AND p.category_id IN (${[Number(categoryId), ...(await collectDescendantIds(categoryId))].map(() => '?').join(',')})`
        : '';
    const catParams = categoryId ? [Number(categoryId), ...(await collectDescendantIds(categoryId))] : [];

    if (ftsReady && keyword.length >= 3) {
        try {
            const rows = await db.all(
                `SELECT p.id, p.title, p.slug, p.summary, p.category_id, p.updated_at, p.views,
                        c.name AS category_name, c.slug AS category_slug,
                        snippet(wiki_search, 2, '「', '」', '…', 16) AS snippet
                 FROM wiki_search
                 JOIN wiki_pages p ON p.id = wiki_search.page_id
                 LEFT JOIN wiki_categories c ON c.id = p.category_id
                 WHERE wiki_search MATCH ? AND p.status = 'published'${catFilter}
                 ORDER BY rank LIMIT ? OFFSET ?`,
                [escapeFts(keyword), ...catParams, safeLimit, offset]
            );
            const total = (await db.get(
                `SELECT COUNT(*) AS c FROM wiki_search JOIN wiki_pages p ON p.id = wiki_search.page_id
                 WHERE wiki_search MATCH ? AND p.status = 'published'${catFilter}`,
                [escapeFts(keyword), ...catParams]
            ))?.c || 0;
            return {
                pages: rows, total, page: safePage, limit: safeLimit,
                totalPages: Math.max(1, Math.ceil(total / safeLimit)), mode: 'fts', q: keyword
            };
        } catch (e) {
            logger.error('Wiki FTS 搜索失败，退回 LIKE:', e.message);
        }
    }

    // LIKE 兜底（短词 / FTS 不可用）
    const like = `%${keyword}%`;
    const rows = await db.all(
        `SELECT p.id, p.title, p.slug, p.summary, p.category_id, p.updated_at, p.views,
                c.name AS category_name, c.slug AS category_slug,
                substr(p.content, 1, 160) AS snippet
         FROM wiki_pages p LEFT JOIN wiki_categories c ON c.id = p.category_id
         WHERE p.status = 'published' AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)${catFilter}
         ORDER BY (p.title LIKE ?) DESC, p.updated_at DESC
         LIMIT ? OFFSET ?`,
        [like, like, like, ...catParams, like, safeLimit, offset]
    );
    const total = (await db.get(
        `SELECT COUNT(*) AS c FROM wiki_pages p
         WHERE p.status = 'published' AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)${catFilter}`,
        [like, like, like, ...catParams]
    ))?.c || 0;
    return {
        pages: rows.map(r => ({ ...r, snippet: htmlToText(r.snippet) })),
        total, page: safePage, limit: safeLimit,
        totalPages: Math.max(1, Math.ceil(total / safeLimit)), mode: 'like', q: keyword
    };
}

/* ==================== 浏览计数 ==================== */

const viewCache = new Map();   // pageId -> Map<clientKey, ts>

/**
 * 浏览 +1（同一 IP/用户在 30 分钟内只算一次）。
 * req.md §16 允许「进程内缓存即可」，重启后计数缓存清空是可接受的。
 */
function bumpViews(pageId, clientKey = 'anon') {
    const id = Number(pageId);
    let bucket = viewCache.get(id);
    if (!bucket) { bucket = new Map(); viewCache.set(id, bucket); }
    const last = bucket.get(clientKey) || 0;
    const t = Date.now();
    if (t - last < VIEW_DEDUP_MS) return false;
    bucket.set(clientKey, t);
    // 顺手清理过期条目，避免 Map 无限增长
    if (bucket.size > 5000) {
        for (const [k, v] of bucket) if (t - v > VIEW_DEDUP_MS) bucket.delete(k);
    }
    db.run('UPDATE wiki_pages SET views = COALESCE(views, 0) + 1 WHERE id = ?', [id])
        .catch(e => logger.error('Wiki 浏览量更新失败:', e.message));
    return true;
}

/* ==================== 首页/统计 ==================== */

async function wikiHomeData() {
    const [featured, recent, popular, contributors, categories, total] = await Promise.all([
        db.all(
            `SELECT ${PAGE_LIST_COLUMNS}, c.name AS category_name, c.slug AS category_slug
             FROM wiki_pages p LEFT JOIN wiki_categories c ON c.id = p.category_id
             WHERE p.status = 'published' AND p.is_featured = 1
             ORDER BY p.updated_at DESC LIMIT 6`
        ),
        db.all(
            `SELECT ${PAGE_LIST_COLUMNS}, c.name AS category_name, c.slug AS category_slug
             FROM wiki_pages p LEFT JOIN wiki_categories c ON c.id = p.category_id
             WHERE p.status = 'published' ORDER BY p.updated_at DESC LIMIT 10`
        ),
        db.all(
            `SELECT ${PAGE_LIST_COLUMNS}, c.name AS category_name, c.slug AS category_slug
             FROM wiki_pages p LEFT JOIN wiki_categories c ON c.id = p.category_id
             WHERE p.status = 'published' ORDER BY p.views DESC, p.updated_at DESC LIMIT 10`
        ),
        db.all(
            `SELECT u.id, u.username, u.nickname, u.avatar, COUNT(*) AS edits, MAX(p.updated_at) AS last_at
             FROM wiki_pages p JOIN users u ON u.id = p.last_editor_id
             WHERE p.status = 'published' GROUP BY u.id ORDER BY last_at DESC LIMIT 8`
        ),
        getCategoryTree(),
        (await db.get("SELECT COUNT(*) AS c FROM wiki_pages WHERE status = 'published'"))?.c || 0
    ]);
    return { featured, recent, popular, contributors, categories, totalPages: total };
}

async function wikiStats() {
    const byStatus = await db.all('SELECT status, COUNT(*) AS c FROM wiki_pages GROUP BY status');
    const statusMap = { draft: 0, published: 0, archived: 0 };
    for (const r of byStatus) statusMap[r.status] = r.c;

    const categories = (await db.get('SELECT COUNT(*) AS c FROM wiki_categories'))?.c || 0;
    const totalViews = (await db.get('SELECT COALESCE(SUM(views), 0) AS v FROM wiki_pages'))?.v || 0;
    const updated30 = (await db.get(
        "SELECT COUNT(*) AS c FROM wiki_pages WHERE updated_at >= datetime('now','localtime','-30 day')"
    ))?.c || 0;
    const editors = await db.all(
        `SELECT u.id, u.username, u.nickname, COUNT(*) AS edits
         FROM wiki_revisions r JOIN users u ON u.id = r.editor_id
         WHERE r.created_at >= datetime('now','localtime','-30 day')
         GROUP BY u.id ORDER BY edits DESC LIMIT 10`
    );
    const revisions = (await db.get('SELECT COUNT(*) AS c FROM wiki_revisions'))?.c || 0;

    return {
        total: statusMap.draft + statusMap.published + statusMap.archived,
        published: statusMap.published,
        draft: statusMap.draft,
        archived: statusMap.archived,
        categories,
        totalViews,
        updated30,
        revisions,
        editors,
        fts: ftsReady
    };
}

/* ==================== 开放编辑：提交与审核 ==================== */

const MAX_COMMENT_LENGTH = 2000;

/** 某人今天已提交几篇（用于每人每日上限） */
async function countSubmissionsToday(userId) {
    const row = await db.get(
        `SELECT COUNT(*) AS c FROM wiki_submissions
          WHERE submitter_id = ? AND DATE(created_at) = DATE('now', 'localtime')`,
        [Number(userId)]
    );
    return row ? row.c : 0;
}

/**
 * 建一张待审提交单（新建 / 修改共用）。
 * 内容用与正式保存完全相同的清洗链路（内链解析 + 白名单清洗），
 * 保证"审核时看到的"就是"发布后的"。
 * 线上页面此时**完全不动**。
 */
async function createSubmission({ pageId = null, kind, title, content, summary = '', categoryId = null, submitterId, autoReview = null }) {
    const t = clampText(title, 200).trim();
    if (!t) throw Object.assign(new Error('标题不能为空'), { status: 400 });
    const raw = String(content || '');
    if (!raw.trim()) throw Object.assign(new Error('正文不能为空'), { status: 400 });
    const { html } = await resolveWikiLinks(raw);
    const clean = sanitizeContent(html);
    if (!clean.trim()) throw Object.assign(new Error('正文为空或全部被过滤'), { status: 400 });
    const sum = clampText(summary, 500) || autoSummary(clean);

    const result = await db.run(
        `INSERT INTO wiki_submissions
            (page_id, kind, submitter_id, category_id, title, summary, content, status, auto_review, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        [pageId ? Number(pageId) : null, kind === 'edit' ? 'edit' : 'new', Number(submitterId),
            categoryId ? Number(categoryId) : null, t, sum, clean,
            autoReview ? JSON.stringify(autoReview) : null, now()]
    );
    return getSubmissionById(result.id);
}

async function getSubmissionById(id) {
    return db.get(
        `SELECT s.*, u.username AS submitter_username, u.nickname AS submitter_nickname,
                p.title AS page_title, p.slug AS page_slug, c.name AS category_name, c.slug AS category_slug,
                r.username AS reviewer_username
           FROM wiki_submissions s
           LEFT JOIN users u ON u.id = s.submitter_id
           LEFT JOIN wiki_pages p ON p.id = s.page_id
           LEFT JOIN wiki_categories c ON c.id = s.category_id
           LEFT JOIN users r ON r.id = s.reviewer_id
          WHERE s.id = ?`,
        [Number(id)]
    );
}

async function listSubmissions({ status = 'pending', limit = 20, page = 1, submitterId = null } = {}) {
    const where = [];
    const params = [];
    if (status && status !== 'all') { where.push('s.status = ?'); params.push(status); }
    if (submitterId) { where.push('s.submitter_id = ?'); params.push(Number(submitterId)); }
    const sql = `FROM wiki_submissions s
        LEFT JOIN users u ON u.id = s.submitter_id
        LEFT JOIN wiki_pages p ON p.id = s.page_id
        LEFT JOIN wiki_categories c ON c.id = s.category_id
        LEFT JOIN wiki_rewards w ON w.submission_id = s.id
        ${where.length ? 'WHERE ' + where.join(' AND ') : ''}`;
    const total = await db.get(`SELECT COUNT(*) AS c ${sql}`, params);
    const lim = Math.min(100, Math.max(1, Number(limit) || 20));
    const offset = (Math.max(1, Number(page) || 1) - 1) * lim;
    const items = await db.all(
        `SELECT s.id, s.page_id, s.kind, s.title, s.summary, s.status, s.submitter_id, s.reviewer_id,
                s.review_note, s.auto_review, s.created_at, s.reviewed_at, LENGTH(s.content) AS content_length,
                u.username AS submitter_username, u.nickname AS submitter_nickname,
                p.title AS page_title, p.slug AS page_slug, c.name AS category_name,
                w.points AS reward_points, w.ai_points AS reward_ai_points, w.created_at AS reward_at
         ${sql} ORDER BY (s.status = 'pending') DESC, s.created_at DESC LIMIT ? OFFSET ?`,
        [...params, lim, offset]
    );
    return { items, total: total.c, page: Number(page) || 1, limit: lim };
}

/** 待审队列计数（后台红点用） */
async function pendingSubmissionCount() {
    const row = await db.get(`SELECT COUNT(*) AS c FROM wiki_submissions WHERE status = 'pending'`);
    return row ? row.c : 0;
}

/** 某页面是否有待审修改（页面顶部横幅用） */
async function pendingSubmissionForPage(pageId) {
    return db.get(
        `SELECT s.id, s.kind, s.title, s.created_at, u.nickname AS submitter_nickname, u.username AS submitter_username
           FROM wiki_submissions s LEFT JOIN users u ON u.id = s.submitter_id
          WHERE s.page_id = ? AND s.status = 'pending' ORDER BY s.id DESC LIMIT 1`,
        [Number(pageId)]
    );
}

/** 我自己的待审提交（编辑页用来提示"你已提交过"） */
async function myPendingSubmission({ pageId = null, submitterId }) {
    return db.get(
        `SELECT id, kind, title, status, review_note, created_at FROM wiki_submissions
          WHERE submitter_id = ? AND status = 'pending'
            AND (page_id IS ? OR page_id = ?)
          ORDER BY id DESC LIMIT 1`,
        [Number(submitterId), pageId ? Number(pageId) : null, pageId ? Number(pageId) : null]
    );
}

/**
 * 审核通过：草稿落成正式页面/版本。
 * 版本与页面的作者记为**提交者**（内容是他写的），版本备注写清审核人与提交单号。
 */
async function approveSubmission(id, reviewerId, note = '') {
    const sub = await getSubmissionById(id);
    if (!sub) throw Object.assign(new Error('提交不存在'), { status: 404 });
    if (sub.status !== 'pending') throw Object.assign(new Error('该提交已处理过'), { status: 409 });

    let page;
    if (sub.kind === 'new') {
        page = await createPage({
            title: sub.title,
            content: sub.content,
            summary: sub.summary,
            category_id: sub.category_id,
            status: 'published'
        }, sub.submitter_id);
    } else {
        if (!sub.page_id) throw Object.assign(new Error('该提交缺少目标页面'), { status: 400 });
        page = await updatePage(sub.page_id, {
            title: sub.title,
            content: sub.content,
            summary: sub.summary,
            ...(sub.category_id ? { category_id: sub.category_id } : {})
        }, sub.submitter_id, `经审核通过（提交 #${sub.id} · 审核人 #${reviewerId}）`);
    }

    await db.run(
        `UPDATE wiki_submissions SET status = 'approved', reviewer_id = ?, review_note = ?, reviewed_at = ? WHERE id = ?`,
        [Number(reviewerId), clampText(note, 500), now(), Number(id)]
    );
    return { submission: await getSubmissionById(id), page };
}

/** 审核驳回：只标记，不落库到页面 */
async function rejectSubmission(id, reviewerId, note = '') {
    const sub = await getSubmissionById(id);
    if (!sub) throw Object.assign(new Error('提交不存在'), { status: 404 });
    if (sub.status !== 'pending') throw Object.assign(new Error('该提交已处理过'), { status: 409 });
    await db.run(
        `UPDATE wiki_submissions SET status = 'rejected', reviewer_id = ?, review_note = ?, reviewed_at = ? WHERE id = ?`,
        [Number(reviewerId), clampText(note, 500) || '未通过审核', now(), Number(id)]
    );
    return getSubmissionById(id);
}

/** 记自动审核结论（不改状态，供后台展示与留痕） */
async function attachAutoReview(id, autoReview) {
    await db.run('UPDATE wiki_submissions SET auto_review = ? WHERE id = ?', [
        autoReview ? JSON.stringify(autoReview) : null, Number(id)
    ]);
}

/* ==================== 页面评论 ==================== */

async function listComments(pageId, { limit = 50, page = 1 } = {}) {
    const lim = Math.min(100, Math.max(1, Number(limit) || 50));
    const offset = (Math.max(1, Number(page) || 1) - 1) * lim;
    const items = await db.all(
        `SELECT c.id, c.content, c.created_at, c.user_id,
                u.username, u.nickname, u.avatar, u.level
           FROM wiki_comments c LEFT JOIN users u ON u.id = c.user_id
          WHERE c.page_id = ? AND c.status = 'visible'
          ORDER BY c.id DESC LIMIT ? OFFSET ?`,
        [Number(pageId), lim, offset]
    );
    const total = await db.get(
        `SELECT COUNT(*) AS c FROM wiki_comments WHERE page_id = ? AND status = 'visible'`,
        [Number(pageId)]
    );
    return { items, total: total.c, page: Number(page) || 1, limit: lim };
}

async function addComment({ pageId, userId, content }) {
    const text = String(content || '').replace(/\r\n/g, '\n').trim();
    if (!text) throw Object.assign(new Error('评论内容不能为空'), { status: 400 });
    if (text.length > MAX_COMMENT_LENGTH) {
        throw Object.assign(new Error(`评论过长（上限 ${MAX_COMMENT_LENGTH} 字）`), { status: 400 });
    }
    const page = await getPageById(pageId);
    if (!page) throw Object.assign(new Error('页面不存在'), { status: 404 });
    const r = await db.run(
        `INSERT INTO wiki_comments (page_id, user_id, content, status, created_at) VALUES (?, ?, ?, 'visible', ?)`,
        [Number(pageId), Number(userId), text, now()]
    );
    const row = await db.get(
        `SELECT c.id, c.content, c.created_at, c.user_id, u.username, u.nickname, u.avatar, u.level
           FROM wiki_comments c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?`,
        [r.id]
    );
    return { comment: row, page };
}

async function setCommentStatus(id, status) {
    if (!['visible', 'hidden'].includes(status)) throw Object.assign(new Error('状态不合法'), { status: 400 });
    await db.run('UPDATE wiki_comments SET status = ? WHERE id = ?', [status, Number(id)]);
    return db.get('SELECT * FROM wiki_comments WHERE id = ?', [Number(id)]);
}

async function getCommentById(id) {
    return db.get('SELECT * FROM wiki_comments WHERE id = ?', [Number(id)]);
}

async function commentCount(pageId) {
    const row = await db.get(
        `SELECT COUNT(*) AS c FROM wiki_comments WHERE page_id = ? AND status = 'visible'`, [Number(pageId)]
    );
    return row ? row.c : 0;
}

/* ==================== 投稿奖励（贡献点回赠） ==================== */

/**
 * 发放贡献点。
 *  - **幂等**：wiki_rewards.submission_id 上有唯一索引，重复点「通过」不会重复发分
 *  - **每日上限**：同一作者当天累计达上限后，本次自动夹到剩余额度
 *  - 走既有经济：users.contribution + contribution_logs(type='reward')
 *  - ai_points / ai_reason 与实发 points 分开存，供影子模式校准
 */
async function awardSubmissionPoints({
    submissionId, userId, pageId = null, points = 0,
    aiPoints = null, aiReason = '', reviewerId = null, note = '', maxPoints = 10, dailyMax = 0
}) {
    const sid = Number(submissionId);
    const uid = Number(userId);
    const existing = await db.get('SELECT * FROM wiki_rewards WHERE submission_id = ?', [sid]);
    if (existing) return { already: true, awarded: existing.points, record: existing };

    let want = Math.max(0, Math.round(Number(points) || 0));
    if (maxPoints > 0) want = Math.min(want, maxPoints);

    const todayRow = await db.get(
        `SELECT COALESCE(SUM(points), 0) AS s FROM wiki_rewards
          WHERE user_id = ? AND DATE(created_at) = DATE('now', 'localtime')`,
        [uid]
    );
    const usedToday = todayRow ? todayRow.s : 0;
    let capped = false;
    let final = want;
    if (dailyMax > 0) {
        const remain = Math.max(0, dailyMax - usedToday);
        if (final > remain) { final = remain; capped = true; }
    }

    await db.transaction(async () => {
        await db.run(
            `INSERT INTO wiki_rewards (submission_id, page_id, user_id, points, ai_points, ai_reason, reviewer_id, note, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [sid, pageId ? Number(pageId) : null, uid, final,
                aiPoints === null || aiPoints === undefined ? null : Math.round(Number(aiPoints) || 0),
                clampText(aiReason, 200), reviewerId === null || reviewerId === undefined ? null : Number(reviewerId),
                clampText(note, 200), now()]
        );
        await db.run('UPDATE users SET contribution = COALESCE(contribution, 0) + ? WHERE id = ?', [final, uid]);
        const { addContributionLog } = require('./contribution');
        await addContributionLog(uid, final, 'reward', sid, `Wiki 投稿奖励（提交 #${sid}${capped ? '，已受每日上限限制' : ''}）`);
    });

    return { already: false, awarded: final, requested: want, capped, dailyUsed: usedToday, dailyMax };
}

async function getRewardBySubmission(submissionId) {
    return db.get('SELECT * FROM wiki_rewards WHERE submission_id = ?', [Number(submissionId)]);
}

/** 作者的回赠情况（审核台给人看的那份"账本"，不进 prompt） */
async function getAuthorRewardStats(userId) {
    const uid = Number(userId);
    const d30 = await db.get(
        `SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS times FROM wiki_rewards
          WHERE user_id = ? AND created_at >= DATETIME('now', 'localtime', '-30 day')`, [uid]
    );
    const today = await db.get(
        `SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS times FROM wiki_rewards
          WHERE user_id = ? AND DATE(created_at) = DATE('now', 'localtime')`, [uid]
    );
    const all = await db.get('SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS times FROM wiki_rewards WHERE user_id = ?', [uid]);
    const site = await db.get(
        `SELECT COALESCE(SUM(points), 0) AS points, COUNT(*) AS times FROM wiki_rewards
          WHERE created_at >= DATETIME('now', 'localtime', '-30 day')`
    );
    const avg = site.times > 0 ? Math.round((site.points / site.times) * 10) / 10 : 0;
    return {
        points30: d30.points, times30: d30.times,
        pointsToday: today.points, timesToday: today.times,
        pointsAll: all.points, timesAll: all.times,
        sitePoints30: site.points, siteTimes30: site.times, siteAvg: avg
    };
}

module.exports = {
    // 工具
    slugify, uniqueSlug, htmlToText, autoSummary, sanitizeContent, escapeHtml,
    // 分类
    listCategories, getCategoryTree, getCategoryBySlug, getCategoryById, categoryBreadcrumb,
    createCategory, updateCategory, deleteCategory, collectDescendantIds,
    // 页面
    listPages, getPageById, getPageBySlug, getNeighbors, relatedPages,
    createPage, updatePage, setPageStatus, deletePage,
    // 版本
    listRevisions, getRevision, restoreRevision, listRecentRevisions,
    // 内链/短代码
    resolveWikiLinks, renderShortcodes, renderContent, syncLinks,
    // 搜索/索引
    searchWiki, reindexPage, reindexAll, isFtsReady,
    // 计数/统计
    bumpViews, wikiHomeData, wikiStats,
    // 开放编辑：提交与审核
    countSubmissionsToday, createSubmission, getSubmissionById, listSubmissions,
    pendingSubmissionCount, pendingSubmissionForPage, myPendingSubmission,
    approveSubmission, rejectSubmission, attachAutoReview,
    // 页面评论
    listComments, addComment, setCommentStatus, getCommentById, commentCount,
    // 投稿奖励（贡献点回赠）
    awardSubmissionPoints, getRewardBySubmission, getAuthorRewardStats,
    MAX_COMMENT_LENGTH,
    STATUSES
};
