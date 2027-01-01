'use strict';
/**
 * 144 投影仓库升级（参考 MCVCBA 投影仓库结构）
 *
 *  1) projections 增加 slug / cover_url / category_id / cover_notified_at / updated_at；
 *  2) 新表 projection_categories（分类）、projection_versions（版本历史）、
 *     projection_screenshots（截图）、projection_collaborators（协作者）；
 *  3) notifications 增加 url 列（通知点击直达链接）；
 *  4) 旧的投影数据回填：生成唯一 slug（中文标题走拼音），各建一条 v1.0 版本记录。
 *
 * 幂等：所有 DDL 都带 IF NOT EXISTS / 先查 PRAGMA；回填只处理缺失的行。
 */
const { pinyin } = require('pinyin-pro');

const now = () => {
    const d = new Date();
    const offset = d.getTimezoneOffset() * 60000;
    return new Date(d - offset).toISOString().slice(0, 19).replace('T', ' ');
};

/** 标题 → slug（与 lib/wiki.js slugify 同规则，但不 require wiki 模块以免二次打开数据库连接） */
function slugify(title) {
    const raw = String(title || '').trim();
    if (!raw) return 'projection';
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
    if (!base) base = 'projection';
    return base.slice(0, 80).replace(/-+$/g, '') || 'projection';
}

async function hasColumn(db, table, column) {
    const cols = await db.all(`PRAGMA table_info(${table})`);
    return cols.some((c) => c.name === column);
}

const CATEGORIES = [
    ['建筑', 'jianzhu', 1],
    ['红石', 'hongshi', 2],
    ['生存', 'shengcun', 3],
    ['机械', 'jixie', 4],
    ['地图', 'ditu', 5],
    ['其他', 'qita', 99]
];

async function up(db) {
    const ts = now();

    await db.exec(`
        CREATE TABLE IF NOT EXISTS projection_categories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            slug TEXT NOT NULL UNIQUE,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        );
        CREATE TABLE IF NOT EXISTS projection_versions (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projection_id INTEGER NOT NULL,
            version TEXT NOT NULL,
            changelog TEXT NOT NULL DEFAULT '',
            file_url TEXT NOT NULL,
            file_size INTEGER NOT NULL DEFAULT 0,
            author_id INTEGER NOT NULL,
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_projection_versions_pid ON projection_versions(projection_id);
        CREATE TABLE IF NOT EXISTS projection_screenshots (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            projection_id INTEGER NOT NULL,
            url TEXT NOT NULL,
            sort_order INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
        );
        CREATE INDEX IF NOT EXISTS idx_projection_screenshots_pid ON projection_screenshots(projection_id);
        CREATE TABLE IF NOT EXISTS projection_collaborators (
            projection_id INTEGER NOT NULL,
            user_id INTEGER NOT NULL,
            added_by INTEGER,
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            PRIMARY KEY (projection_id, user_id)
        );
    `);

    // projections 新列
    if (!(await hasColumn(db, 'projections', 'slug'))) await db.run('ALTER TABLE projections ADD COLUMN slug TEXT');
    if (!(await hasColumn(db, 'projections', 'cover_url'))) await db.run('ALTER TABLE projections ADD COLUMN cover_url TEXT');
    if (!(await hasColumn(db, 'projections', 'category_id'))) await db.run('ALTER TABLE projections ADD COLUMN category_id INTEGER');
    if (!(await hasColumn(db, 'projections', 'cover_notified_at'))) await db.run('ALTER TABLE projections ADD COLUMN cover_notified_at TEXT');
    if (!(await hasColumn(db, 'projections', 'updated_at'))) await db.run('ALTER TABLE projections ADD COLUMN updated_at TEXT');
    await db.run('CREATE UNIQUE INDEX IF NOT EXISTS idx_projections_slug ON projections(slug)');

    // notifications.url
    if (!(await hasColumn(db, 'notifications', 'url'))) await db.run('ALTER TABLE notifications ADD COLUMN url TEXT');

    // 预置分类
    const catCount = await db.get('SELECT COUNT(*) AS c FROM projection_categories');
    if (!catCount.c) {
        for (const [name, slug, sort] of CATEGORIES) {
            await db.run('INSERT OR IGNORE INTO projection_categories (name, slug, sort_order) VALUES (?, ?, ?)', [name, slug, sort]);
        }
    }

    // 回填旧投影：slug + v1.0 版本 + updated_at
    const rows = await db.all('SELECT id, title, file_url, file_size, author_id, slug, created_at FROM projections ORDER BY id ASC');
    const used = new Set();
    for (const r of rows) {
        if (r.slug) used.add(r.slug);
    }
    let slugged = 0;
    let versioned = 0;
    for (const r of rows) {
        const base = slugify(r.title || ('projection-' + r.id));
        let slug = r.slug || '';
        if (!slug) {
            let candidate = base;
            let i = 1;
            while (used.has(candidate)) {
                i += 1;
                candidate = `${base}-${i}`;
            }
            slug = candidate;
            used.add(slug);
            await db.run('UPDATE projections SET slug = ? WHERE id = ?', [slug, r.id]);
            slugged++;
        }
        const vc = await db.get('SELECT COUNT(*) AS c FROM projection_versions WHERE projection_id = ?', [r.id]);
        if (!vc.c) {
            await db.run(
                'INSERT INTO projection_versions (projection_id, version, changelog, file_url, file_size, author_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
                [r.id, 'v1.0', '', r.file_url || '', Number(r.file_size) || 0, r.author_id, r.created_at || ts]
            );
            versioned++;
        }
        await db.run('UPDATE projections SET updated_at = COALESCE(updated_at, created_at) WHERE id = ?', [r.id]);
    }

    return { slugged, versioned, total: rows.length };
}

module.exports = { id: '144', name: 'projection-warehouse', up };
