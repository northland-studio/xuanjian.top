/**
 * 128 — 启动器会话表（心跳与在线人数）
 *
 * 背景：PCL2 定制版改为「不登录公会账号就不能用」，客户端每 5 分钟心跳一次，
 * 服务端按 15 分钟滑动窗口统计「启动器在线人数」。与游戏内在线（mod_online，
 * 15 分钟窗口、按 uuid 去重）分开统计，前端/官网可分别展示。
 *
 * 设计：
 *  - 一人一行（user_id 主键），多开只保留最后心跳的会话，避免刷行数；
 *  - session_id 变化时才重置 started_at，可统计「本次使用时长」；
 *  - ip_hash 只存 SHA-256 前 16 位，不落明文 IP。
 *
 * 幂等：全部 CREATE TABLE / INDEX IF NOT EXISTS。
 */

module.exports = {
    id: 128,
    name: 'launcher_sessions',
    async up(db) {
        await db.run(`CREATE TABLE IF NOT EXISTS launcher_sessions (
            user_id INTEGER PRIMARY KEY,
            session_id TEXT,
            client_version TEXT,
            os TEXT,
            ip_hash TEXT,
            started_at TEXT NOT NULL,
            last_seen TEXT NOT NULL
        )`);
        await db.run(`CREATE INDEX IF NOT EXISTS idx_launcher_sessions_last_seen
                      ON launcher_sessions(last_seen)`);
    }
};
