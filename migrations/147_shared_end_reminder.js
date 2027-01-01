/**
 * 147 共享号预约结束前（即将下线）提醒
 * - shared_bookings 增加 end_reminded_at：发送「即将结束」通知的时间（防重发）
 */
module.exports = {
    id: '147',
    name: 'shared_end_reminder',
    async up(db) {
        const cols = await db.all('PRAGMA table_info(shared_bookings)');
        if (!cols.some((c) => c.name === 'end_reminded_at')) {
            await db.exec('ALTER TABLE shared_bookings ADD COLUMN end_reminded_at TEXT');
        }
    }
};
