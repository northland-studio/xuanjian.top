/**
 * 146 共享号预约开始前提醒
 * - shared_bookings 增加 reminded_at：发送「即将开始」通知的时间（防重发）
 */
module.exports = {
    id: '146',
    name: 'shared_reminder',
    async up(db) {
        const cols = await db.all('PRAGMA table_info(shared_bookings)');
        if (!cols.some((c) => c.name === 'reminded_at')) {
            await db.exec('ALTER TABLE shared_bookings ADD COLUMN reminded_at TEXT');
        }
    }
};
