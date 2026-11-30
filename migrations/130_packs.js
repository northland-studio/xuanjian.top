/**
 * 130 — 整合包仓库（Packs）
 *
 * 设计对应 Modrinth 的项目/版本两层结构：
 *  - packs          一个整合包（项目），有 slug、简介、分类、支持的加载器/游戏版本、图集
 *  - pack_versions  一个整合包的具体版本，指向 CDN 上的 .mrpack 文件（sha1 + 体积）
 *
 * 审核口径：
 *  - 普通成员提交 → status = 'pending'，需管理员在后台审核（packs.review）
 *  - 管理员/超管（packs.publish_direct）提交 → 直接 'published'
 *
 * 启动器兼容：已发布版本的清单由 routes/packs.js 生成到 /api/packs/index.json，
 * 运营人员可一键同步到 mc-cdn 的 mods/packs/index.json（PCL 默认地址不变）。
 *
 * 全部语句幂等（IF NOT EXISTS），可重复执行。
 */

module.exports = {
    id: 130,
    name: 'packs',
    async up(db) {
        await db.exec(`
            CREATE TABLE IF NOT EXISTS packs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL UNIQUE,
                name TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                cover_url TEXT,
                gallery TEXT NOT NULL DEFAULT '[]',
                categories TEXT NOT NULL DEFAULT '',
                game_versions TEXT NOT NULL DEFAULT '',
                loaders TEXT NOT NULL DEFAULT '',
                license TEXT,
                source_url TEXT,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','published','rejected','archived')),
                featured INTEGER NOT NULL DEFAULT 0,
                downloads INTEGER NOT NULL DEFAULT 0,
                author_id INTEGER NOT NULL,
                reviewed_by INTEGER,
                review_note TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                published_at DATETIME
            );

            CREATE TABLE IF NOT EXISTS pack_versions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                pack_id INTEGER NOT NULL,
                version TEXT NOT NULL,
                name TEXT,
                changelog TEXT NOT NULL DEFAULT '',
                game_versions TEXT NOT NULL DEFAULT '',
                loaders TEXT NOT NULL DEFAULT '',
                file_key TEXT NOT NULL,
                file_url TEXT NOT NULL,
                file_name TEXT NOT NULL,
                file_size INTEGER NOT NULL DEFAULT 0,
                sha1 TEXT,
                downloads INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'pending'
                    CHECK (status IN ('pending','published','rejected')),
                uploader_id INTEGER NOT NULL,
                reviewed_by INTEGER,
                review_note TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                published_at DATETIME,
                UNIQUE (pack_id, version)
            );

            CREATE INDEX IF NOT EXISTS idx_packs_status ON packs(status, published_at);
            CREATE INDEX IF NOT EXISTS idx_packs_author ON packs(author_id);
            CREATE INDEX IF NOT EXISTS idx_pack_versions_pack ON pack_versions(pack_id, status, created_at);
            CREATE INDEX IF NOT EXISTS idx_pack_versions_status ON pack_versions(status, created_at);
        `);
    },

    async down(db) {
        await db.exec(`
            DROP TABLE IF EXISTS pack_versions;
            DROP TABLE IF EXISTS packs;
        `);
    }
};
