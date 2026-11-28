/**
 * 129 — 玄剑姬来源类型增加 launcher（启动器内置问答）
 *
 * 背景：rag_conversations.source_type 的 CHECK 只允许
 *   ('web_guest','web_user','qq_group','qq_private')
 * 启动器内置玄剑姬走 POST /api/launcher/ask（source_type='launcher'），
 * 建会话时会被 CHECK 拒绝（SQLITE_CONSTRAINT: CHECK constraint failed）。
 *
 * SQLite 不支持修改 CHECK，只能重建表。rag_conversations 目前很小（生产 0 行），
 * 整表复制代价可忽略；id / subject_hash / 过期时间全部原样保留。
 */

const OLD_CHECK = `source_type IN ('web_guest','web_user','qq_group','qq_private')`;
const NEW_CHECK = `source_type IN ('web_guest','web_user','qq_group','qq_private','launcher')`;

module.exports = {
    id: 129,
    name: 'rag_launcher_source',
    async up(db) {
        const row = await db.get(
            `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'rag_conversations'`
        );
        const sql = (row && row.sql) || '';

        // 已经是新口径（或表不存在）就跳过，保证幂等
        if (!sql || sql.includes("'launcher'")) return;

        await db.exec(`
            CREATE TABLE rag_conversations_new (
                id TEXT PRIMARY KEY,
                source_type TEXT NOT NULL CHECK (${NEW_CHECK}),
                subject_hash TEXT NOT NULL,
                group_hash TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                last_active_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                expires_at DATETIME NOT NULL
            );
            INSERT INTO rag_conversations_new
                (id, source_type, subject_hash, group_hash, created_at, last_active_at, expires_at)
            SELECT id, source_type, subject_hash, group_hash, created_at, last_active_at, expires_at
              FROM rag_conversations;
            DROP TABLE rag_conversations;
            ALTER TABLE rag_conversations_new RENAME TO rag_conversations;
            CREATE INDEX IF NOT EXISTS idx_rag_conv_expire ON rag_conversations(expires_at);
        `);
    },

    async down(db) {
        const row = await db.get(
            `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'rag_conversations'`
        );
        const sql = (row && row.sql) || '';
        if (!sql || !sql.includes("'launcher'")) return;
        await db.exec(`
            DELETE FROM rag_conversations WHERE source_type = 'launcher';
            CREATE TABLE rag_conversations_old (
                id TEXT PRIMARY KEY,
                source_type TEXT NOT NULL CHECK (${OLD_CHECK}),
                subject_hash TEXT NOT NULL,
                group_hash TEXT,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                last_active_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                expires_at DATETIME NOT NULL
            );
            INSERT INTO rag_conversations_old
                (id, source_type, subject_hash, group_hash, created_at, last_active_at, expires_at)
            SELECT id, source_type, subject_hash, group_hash, created_at, last_active_at, expires_at
              FROM rag_conversations;
            DROP TABLE rag_conversations;
            ALTER TABLE rag_conversations_old RENAME TO rag_conversations;
            CREATE INDEX IF NOT EXISTS idx_rag_conv_expire ON rag_conversations(expires_at);
        `);
    }
};
