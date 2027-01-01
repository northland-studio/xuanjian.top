/**
 * Web Push 订阅管理（后台）
 *
 * 数据来源：push_subscriptions(id, user_id, endpoint, subscription_json, created_at)
 * 挂载：app.use('/api/admin/push', adminPushRoutes)（server.js，位于 /api/admin 之前）
 *
 *  - GET    /api/admin/push/subscriptions?search=&limit=&offset=   按账号聚合的订阅列表
 *  - DELETE /api/admin/push/subscriptions/:id                     移除某台设备的订阅
 *
 * 说明：浏览器「通知权限已允许」只有客户端知道，服务端能看到的只有真正完成订阅并入库的记录。
 */
const express = require('express');
const logger = require('../lib/logger');
const db = require('../database');
const { requirePermission } = require('../middleware/auth');
const { isEnabled } = require('../lib/push');

const router = express.Router();

/** 从 endpoint 里取出推送服务主机名（Google / Mozilla / Apple / WNS 等） */
function hostOf(endpoint) {
    try {
        return new URL(String(endpoint)).host;
    } catch (e) {
        return String(endpoint || '').replace(/^https?:\/\//, '').split('/')[0].slice(0, 60);
    }
}

router.get('/subscriptions', requirePermission('admin.users.view'), async (req, res) => {
    try {
        const search = String(req.query.search || '').trim();
        const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));
        const offset = Math.max(0, parseInt(req.query.offset, 10) || 0);

        // 全局统计（不受搜索影响）
        const total = await db.get(
            `SELECT COUNT(*) AS devices, COUNT(DISTINCT user_id) AS users FROM push_subscriptions`
        );

        let where = 'WHERE 1=1';
        const params = [];
        if (search) {
            const kw = `%${search}%`;
            const asId = /^\d+$/.test(search) ? parseInt(search, 10) : null;
            where += asId ? ' AND (u.id = ? OR u.username LIKE ? OR u.nickname LIKE ?)' : ' AND (u.username LIKE ? OR u.nickname LIKE ?)';
            if (asId) params.push(asId);
            params.push(kw, kw);
        }

        // 按账号分页
        const userRows = await db.all(
            `SELECT u.id AS user_id, u.username, u.nickname, u.avatar, u.level,
                    COUNT(p.id) AS device_count, MAX(p.created_at) AS last_at, MIN(p.created_at) AS first_at
               FROM push_subscriptions p
               JOIN users u ON u.id = p.user_id
               ${where}
              GROUP BY u.id
              ORDER BY last_at DESC
              LIMIT ? OFFSET ?`,
            [...params, limit, offset]
        );

        const matched = await db.get(
            `SELECT COUNT(DISTINCT p.user_id) AS users, COUNT(*) AS devices
               FROM push_subscriptions p JOIN users u ON u.id = p.user_id ${where}`,
            params
        );

        const items = [];
        for (const u of userRows) {
            const devices = await db.all(
                `SELECT id, endpoint, created_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC`,
                [u.user_id]
            );
            items.push({
                userId: u.user_id,
                username: u.username,
                nickname: u.nickname || u.username,
                avatar: u.avatar || '',
                level: u.level,
                deviceCount: u.device_count,
                firstAt: u.first_at,
                lastAt: u.last_at,
                devices: devices.map((d) => ({
                    id: d.id,
                    host: hostOf(d.endpoint),
                    createdAt: d.created_at
                }))
            });
        }

        res.json({
            ok: true,
            enabled: isEnabled(),
            total: { users: total?.users || 0, devices: total?.devices || 0 },
            matched: { users: matched?.users || 0, devices: matched?.devices || 0 },
            items,
            limit,
            offset
        });
    } catch (error) {
        logger.error('查询 Web Push 订阅错误:', error);
        res.status(500).json({ ok: false, error: '查询失败' });
    }
});

router.delete('/subscriptions/:id', requirePermission('admin.users.edit'), async (req, res) => {
    try {
        const id = parseInt(req.params.id, 10);
        if (!Number.isFinite(id) || id <= 0) return res.status(400).json({ ok: false, error: '无效的订阅 ID' });
        const r = await db.run('DELETE FROM push_subscriptions WHERE id = ?', [id]);
        if (!r || !r.changes) return res.status(404).json({ ok: false, error: '订阅不存在' });
        res.json({ ok: true, id });
    } catch (error) {
        logger.error('删除 Web Push 订阅错误:', error);
        res.status(500).json({ ok: false, error: '删除失败' });
    }
});

module.exports = router;
