/**
 * 140 — Northland Pressroom 投稿中心
 *
 * 与 wiki_submissions 完全独立：投稿是周报素材，不进入 Wiki，也不进入 RAG 索引
 * （RAG 只索引 status='published' 的 Wiki 页面，投稿表不参与索引器）。
 * 不设审核流：status 只有 submitted / withdrawn。
 */
module.exports = {
    id: 140,
    name: 'pressroom-submissions',

    async up(db) {
        await db.exec(`
            CREATE TABLE IF NOT EXISTS pressroom_submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                author_id INTEGER NOT NULL,
                title TEXT NOT NULL,
                summary TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                tags TEXT NOT NULL DEFAULT '',
                source_url TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'submitted'
                    CHECK (status IN ('submitted','withdrawn')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS pressroom_submission_files (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                submission_id INTEGER NOT NULL,
                kind TEXT NOT NULL CHECK (kind IN ('image','attachment')),
                url TEXT NOT NULL,
                name TEXT NOT NULL DEFAULT '',
                mime_type TEXT NOT NULL DEFAULT '',
                size INTEGER NOT NULL DEFAULT 0,
                width INTEGER,
                height INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE INDEX IF NOT EXISTS idx_pr_submissions_author
                ON pressroom_submissions(author_id, created_at);
            CREATE INDEX IF NOT EXISTS idx_pr_submissions_created
                ON pressroom_submissions(created_at);
            CREATE INDEX IF NOT EXISTS idx_pr_submission_files_sub
                ON pressroom_submission_files(submission_id);
        `);
    },

    async down(db) {
        await db.exec(`
            DROP TABLE IF EXISTS pressroom_submission_files;
            DROP TABLE IF EXISTS pressroom_submissions;
        `);
    }
};
