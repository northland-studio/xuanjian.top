/**
 * 141 — 直播间（单直播起步，预留多人播）
 *
 * 设计：
 *  - live_streams：一行 = 一路直播（slug 唯一，默认 main），天然支持未来多路
 *  - live_messages：弹幕 / 聊天室消息（status 支持 soft delete）
 *  - live_bans：禁言与踢出记录（muted_until 为空表示永久禁言；kicked_at 记录最近一次踢出）
 *  - live_settings：全局键值配置（直播总开关、默认试看时长等）
 */
module.exports = {
    id: 141,
    name: 'live',

    async up(db) {
        await db.exec(`
            CREATE TABLE IF NOT EXISTS live_streams (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                cover_url TEXT NOT NULL DEFAULT '',
                stream_key TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'idle' CHECK (status IN ('idle','live','offline')),
                owner_id INTEGER,
                allow_guest INTEGER NOT NULL DEFAULT 1,
                guest_seconds INTEGER NOT NULL DEFAULT 60,
                max_width INTEGER NOT NULL DEFAULT 1920,
                max_height INTEGER NOT NULL DEFAULT 1080,
                max_bitrate INTEGER NOT NULL DEFAULT 8000,
                transcode_ladder TEXT NOT NULL DEFAULT '',
                viewer_peak INTEGER NOT NULL DEFAULT 0,
                started_at DATETIME,
                ended_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS live_messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stream_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                nickname TEXT NOT NULL DEFAULT '',
                content TEXT NOT NULL,
                type TEXT NOT NULL DEFAULT 'chat' CHECK (type IN ('chat','system')),
                status TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','deleted')),
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_live_messages_stream_id ON live_messages (stream_id, id);

            CREATE TABLE IF NOT EXISTS live_bans (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                stream_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                muted_until DATETIME,
                kicked_at DATETIME,
                reason TEXT NOT NULL DEFAULT '',
                by_user_id INTEGER,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
            CREATE INDEX IF NOT EXISTS idx_live_bans_stream_user ON live_bans (stream_id, user_id);

            CREATE TABLE IF NOT EXISTS live_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL DEFAULT '',
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );
        `);

        // 默认主频道（幂等）
        const exists = await db.get('SELECT id FROM live_streams WHERE slug = ?', ['main']);
        if (!exists) {
            const crypto = require('crypto');
            const key = crypto.randomBytes(12).toString('hex');
            await db.run(
                `INSERT INTO live_streams (slug, title, description, stream_key, status, created_at, updated_at)
                 VALUES (?, ?, ?, ?, 'idle', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
                ['main', '玄剑公会直播间', '玄剑公会官方直播', key]
            );
        }
    }
};
