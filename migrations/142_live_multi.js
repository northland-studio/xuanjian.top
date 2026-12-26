/**
 * 142 — 多路直播：赛事（live_events）+ 赛事挂载的主播位（live_event_streams）
 *
 * 设计：
 *  - live_streams 保持「频道池」角色：一行 = 一个可推流的主播位，数量不限，与赛事解耦
 *  - live_events：一场活动 = N 个主播位的聚合（猎人游戏等多视角直播）
 *  - live_event_streams：赛事 ↔ 频道 的挂载表，带角色标签 role_label / 排序 sort
 *  - live_messages.event_id：0 = 单频道聊天室消息；>0 = 赛事共享聊天室消息（此时 stream_id=0）
 *  - live_bans.event_id：0 = 按频道（stream_id）禁言；>0 = 按赛事禁言（此时 stream_id=0）
 *
 * 幂等：表 IF NOT EXISTS，列通过 PRAGMA table_info 检查后再 ALTER。
 */
module.exports = {
    id: 142,
    name: 'live_multi',

    async up(db) {
        await db.exec(`
            CREATE TABLE IF NOT EXISTS live_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                slug TEXT NOT NULL UNIQUE,
                title TEXT NOT NULL DEFAULT '',
                description TEXT NOT NULL DEFAULT '',
                cover_url TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'standby' CHECK (status IN ('standby','live','ended')),
                primary_stream_id INTEGER,
                started_at DATETIME,
                ended_at DATETIME,
                created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
                updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
            );

            CREATE TABLE IF NOT EXISTS live_event_streams (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                event_id INTEGER NOT NULL,
                stream_id INTEGER NOT NULL,
                role_label TEXT NOT NULL DEFAULT '',
                sort INTEGER NOT NULL DEFAULT 0,
                UNIQUE (event_id, stream_id)
            );
            CREATE INDEX IF NOT EXISTS idx_live_event_streams_event ON live_event_streams (event_id, sort);
            CREATE INDEX IF NOT EXISTS idx_live_event_streams_stream ON live_event_streams (stream_id);
        `);

        const msgCols = await db.all('PRAGMA table_info(live_messages)');
        if (!msgCols.some(c => c.name === 'event_id')) {
            await db.exec('ALTER TABLE live_messages ADD COLUMN event_id INTEGER NOT NULL DEFAULT 0');
        }
        await db.exec('CREATE INDEX IF NOT EXISTS idx_live_messages_event ON live_messages (event_id, id)');

        const banCols = await db.all('PRAGMA table_info(live_bans)');
        if (!banCols.some(c => c.name === 'event_id')) {
            await db.exec('ALTER TABLE live_bans ADD COLUMN event_id INTEGER NOT NULL DEFAULT 0');
        }
        await db.exec('CREATE INDEX IF NOT EXISTS idx_live_bans_event_user ON live_bans (event_id, user_id)');
    }
};
