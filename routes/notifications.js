const express = require('express');
const logger = require('../lib/logger');
const db = require('../database');
const { authMiddleware } = require('../middleware/auth');
const router = express.Router();

// 获取用户通知列表
router.get('/', authMiddleware, async (req, res) => {
    try {
        const { page = 1, limit = 20 } = req.query;
        const offset = (page - 1) * limit;

        const notifications = await db.all(
            `SELECT n.*, 
                    p.title as post_title, p.type as post_type,
                    c.content as comment_content,
                    u.nickname as actor_nickname, u.avatar as actor_avatar, u.username as actor_username
             FROM notifications n
             LEFT JOIN posts p ON n.post_id = p.id
             LEFT JOIN comments c ON n.comment_id = c.id
             LEFT JOIN users u ON n.actor_id = u.id
             WHERE n.user_id = ?
             ORDER BY n.created_at DESC
             LIMIT ? OFFSET ?`,
            [req.userId, parseInt(limit), parseInt(offset)]
        );

        // 获取未读通知数量
        const unreadCount = await db.get(
            'SELECT COUNT(*) as count FROM notifications WHERE user_id = ? AND is_read = 0',
            [req.userId]
        );

        res.json({
            notifications,
            unreadCount: unreadCount.count,
            pagination: {
                page: parseInt(page),
                limit: parseInt(limit)
            }
        });
    } catch (error) {
        logger.error('获取通知错误:', error);
        res.status(500).json({ error: '获取通知失败' });
    }
});

// 标记通知为已读
router.put('/:id/read', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        
        await db.run(
            'UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?',
            [id, req.userId]
        );
        
        res.json({ message: '已标记为已读' });
    } catch (error) {
        logger.error('标记通知已读错误:', error);
        res.status(500).json({ error: '操作失败' });
    }
});

// 标记所有通知为已读
router.put('/read-all', authMiddleware, async (req, res) => {
    try {
        await db.run(
            'UPDATE notifications SET is_read = 1 WHERE user_id = ?',
            [req.userId]
        );
        
        res.json({ message: '已全部标记为已读' });
    } catch (error) {
        logger.error('标记所有通知已读错误:', error);
        res.status(500).json({ error: '操作失败' });
    }
});

// 删除通知
router.delete('/:id', authMiddleware, async (req, res) => {
    try {
        const { id } = req.params;
        
        await db.run(
            'DELETE FROM notifications WHERE id = ? AND user_id = ?',
            [id, req.userId]
        );
        
        res.json({ message: '删除成功' });
    } catch (error) {
        logger.error('删除通知错误:', error);
        res.status(500).json({ error: '删除失败' });
    }
});

// 创建通知的辅助函数（供其他路由调用）
async function createNotification({ userId, type, title, content, postId, commentId, actorId, url }) {
    try {
        const result = await db.run(
            `INSERT INTO notifications (user_id, type, title, content, post_id, comment_id, actor_id, url)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            [userId, type, title, content, postId, commentId, actorId, url || null]
        );
        // WebSocket 实时广播给目标用户
        try {
            const { broadcastToUser } = require('../lib/realtime');
            broadcastToUser(userId, {
                type: 'notification',
                data: { id: result.id, type, title, content, postId, commentId, actorId, url: url || null, is_read: 0 }
            });
        } catch (e) { /* 广播失败不影响主流程 */ }

        // Web Push 站外弹窗推送（若用户已订阅）
        try {
            const { sendPushToSubscriptions } = require('../lib/push');
            const subs = await db.all('SELECT id, subscription_json FROM push_subscriptions WHERE user_id = ?', [userId]);
            if (subs && subs.length) {
                const r = await sendPushToSubscriptions(subs, {
                    title: title || '玄剑公会通知',
                    body: content || '',
                    url: `${process.env.SITE_URL || 'https://xuanjian.top'}${url || '/notifications'}`,
                    icon: `${process.env.SITE_URL || 'https://xuanjian.top'}/icon.png`,
                    badge: `${process.env.SITE_URL || 'https://xuanjian.top'}/icon.png`
                });
                if (r.expired && r.expired.length) {
                    await db.run(`DELETE FROM push_subscriptions WHERE id IN (${r.expired.join(',')})`);
                }
            }
        } catch (e) { /* 推送失败不影响主流程 */ }

        return result;
    } catch (error) {
        logger.error('创建通知错误:', error);
    }
}

module.exports = { router, createNotification };
