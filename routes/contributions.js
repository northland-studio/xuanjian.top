/**
 * 贡献点系统：互转 / 审计日志 / 管理调整
 */
const express = require('express');
const logger = require('../lib/logger');
const db = require('../database');
const { getLocalTimestamp } = require('../database');
const { authMiddleware, adminMiddleware, requirePermission, requireAnyPermission, adminOrPermission } = require('../middleware/auth');
const perms = require('../lib/permissions');
const { addContributionLog } = require('../lib/contribution');
const { createNotification } = require('./notifications');
const router = express.Router();

// 单日转出上限（防刷）
const DAILY_TRANSFER_LIMIT = 1000;

// 贡献点互转
router.post('/transfer', requirePermission('economy.contribution_points.transfer'), async (req, res) => {
    try {
        const { toUserId, amount, note } = req.body;
        const toId = parseInt(toUserId);

        if (!toId || toId === req.userId) {
            return res.status(400).json({ error: '目标用户无效' });
        }
        const amt = parseInt(amount);
        if (!amt || amt <= 0) {
            return res.status(400).json({ error: '转账数量必须大于0' });
        }
        if (amt > DAILY_TRANSFER_LIMIT) {
            return res.status(400).json({ error: `单次转账不能超过 ${DAILY_TRANSFER_LIMIT}` });
        }

        const target = await db.get('SELECT id, nickname, username, level FROM users WHERE id = ?', [toId]);
        if (!target) {
            return res.status(404).json({ error: '目标用户不存在' });
        }
        // 系统账号（如集市托管 market_escrow，level = -1）不能作为转账对象：
        // 转进去的钱不属于任何会员，还会把集市托管余额搞乱（托管余额必须等于在途订单合计）
        if ((target.level ?? 0) < 0) {
            return res.status(400).json({ error: '该账号是系统账号，不能作为转账对象' });
        }
        // 反向也一样：系统账号不能主动转出（托管余额只允许集市订单流程改动）
        const senderLevel = (await db.get('SELECT level FROM users WHERE id = ?', [req.userId]));
        if (senderLevel && (senderLevel.level ?? 0) < 0) {
            return res.status(403).json({ error: '系统账号不能发起转账' });
        }

        // 当日已转出统计
        const todaySum = await db.get(
            `SELECT COALESCE(SUM(amount), 0) AS total FROM transfers
             WHERE from_user = ? AND DATE(created_at) = DATE('now', 'localtime')`,
            [req.userId]
        );
        if ((todaySum.total + amt) > DAILY_TRANSFER_LIMIT) {
            return res.status(400).json({ error: `今日转出已达上限 ${DAILY_TRANSFER_LIMIT}` });
        }

        const user = await db.get('SELECT contribution, nickname, username FROM users WHERE id = ?', [req.userId]);
        if ((user.contribution ?? 0) < amt) {
            return res.status(400).json({ error: '贡献点不足' });
        }

        await db.transaction(async () => {
            // 扣款
            await db.run('UPDATE users SET contribution = COALESCE(contribution, 0) - ? WHERE id = ?', [amt, req.userId]);
            // 入账
            await db.run('UPDATE users SET contribution = COALESCE(contribution, 0) + ? WHERE id = ?', [amt, toId]);
            // 转账记录
            const result = await db.run(
                'INSERT INTO transfers (from_user, to_user, amount, note) VALUES (?, ?, ?, ?)',
                [req.userId, toId, amt, note?.trim() || '']
            );
            // 双方流水
            await addContributionLog(req.userId, -amt, 'transfer_out', result.id, `转给 ${target.nickname || target.username}`);
            await addContributionLog(toId, amt, 'transfer_in', result.id, `来自 ${user.nickname || user.username}`);
        });

        try {
            await createNotification({
                userId: toId,
                type: 'transfer',
                title: '收到贡献点',
                content: `${user.nickname || user.username} 向您转账了 ${amt} 贡献点${note ? `，备注：${note}` : ''}`,
                actorId: req.userId
            });
        } catch (e) {
            logger.error('转账通知失败:', e.message);
        }

        res.json({ message: '转账成功', amount: amt });
    } catch (error) {
        logger.error('贡献点互转错误:', error);
        res.status(500).json({ error: '转账失败' });
    }
});

// 我的贡献点流水
router.get('/logs', requirePermission('economy.contribution_points.access'), async (req, res) => {
    try {
        const { page = 1, limit = 30, type } = req.query;
        const offset = (page - 1) * limit;

        let sql = 'SELECT * FROM contribution_logs WHERE user_id = ?';
        const params = [req.userId];
        if (type) {
            sql += ' AND type = ?';
            params.push(type);
        }
        sql += ' ORDER BY id DESC LIMIT ? OFFSET ?';
        params.push(parseInt(limit), parseInt(offset));

        const logs = await db.all(sql, params);
        res.json({ logs });
    } catch (error) {
        logger.error('获取贡献点流水错误:', error);
        res.status(500).json({ error: '获取流水失败' });
    }
});

// 管理端：全部贡献点流水（可筛选用户/类型）
router.get('/all-logs', adminOrPermission('economy.contribution_points.manage'), async (req, res) => {
    try {
        const { page = 1, limit = 30, userId, type } = req.query;
        const offset = (page - 1) * limit;

        let sql = `SELECT cl.*, u.nickname, u.username
                   FROM contribution_logs cl
                   JOIN users u ON cl.user_id = u.id
                   WHERE 1=1`;
        const params = [];
        if (userId) {
            sql += ' AND cl.user_id = ?';
            params.push(parseInt(userId));
        }
        if (type) {
            sql += ' AND cl.type = ?';
            params.push(type);
        }
        sql += ' ORDER BY cl.id DESC LIMIT ? OFFSET ?';
        params.push(parseInt(limit), parseInt(offset));

        const logs = await db.all(sql, params);
        res.json({ logs });
    } catch (error) {
        logger.error('获取全部贡献点流水错误:', error);
        res.status(500).json({ error: '获取流水失败' });
    }
});

// 管理端：全部转账记录
router.get('/all-transfers', adminOrPermission('economy.contribution_points.manage'), async (req, res) => {
    try {
        const { page = 1, limit = 30 } = req.query;
        const offset = (page - 1) * limit;

        const transfers = await db.all(
            `SELECT t.*, fu.nickname AS from_nickname, fu.username AS from_username,
                    tu.nickname AS to_nickname, tu.username AS to_username
             FROM transfers t
             JOIN users fu ON t.from_user = fu.id
             JOIN users tu ON t.to_user = tu.id
             ORDER BY t.id DESC LIMIT ? OFFSET ?`,
            [parseInt(limit), parseInt(offset)]
        );
        res.json({ transfers });
    } catch (error) {
        logger.error('获取转账记录错误:', error);
        res.status(500).json({ error: '获取转账记录失败' });
    }
});

// 管理端：手动调整用户贡献点（正负均可，支持两位小数，记 admin 流水）
// 权限：economy.contribution_points.adjust 或 economy.contribution_points.manage
// 审计：操作者 / 目标用户 / 金额 / 理由（必填）/ 调整前后余额 / 时间 —— 禁止直接改余额而不写账本
const round2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;

router.put('/admin/:userId', requireAnyPermission(['economy.contribution_points.adjust', 'economy.contribution_points.manage']), async (req, res) => {
    try {
        const { userId } = req.params;
        const { amount, note, reason } = req.body;
        const raw = String(amount ?? '').trim();
        const num = Number(raw);
        const adjustReason = String(reason || note || '').trim().slice(0, 200);

        if (raw === '' || !Number.isFinite(num)) {
            return res.status(400).json({ error: '调整数量必须是数字', code: 'VALIDATION_ERROR' });
        }
        if (Math.abs(num * 100 - Math.round(num * 100)) > 1e-6) {
            return res.status(400).json({ error: '调整数量最多保留两位小数', code: 'TOO_MANY_DECIMALS' });
        }
        const amt = round2(num);
        if (amt === 0) {
            return res.status(400).json({ error: '调整数量不能为0', code: 'VALIDATION_ERROR' });
        }
        if (!adjustReason) {
            return res.status(400).json({ error: '请填写调整理由（将写入贡献点流水）', code: 'REASON_REQUIRED' });
        }

        const target = await db.get(
            'SELECT id, nickname, username, level, COALESCE(contribution, 0) AS contribution FROM users WHERE id = ?',
            [userId]
        );
        if (!target) {
            return res.status(404).json({ error: '用户不存在', code: 'USER_NOT_FOUND' });
        }
        if (Number(target.level) < 0) {
            return res.status(400).json({ error: '系统账号不能人工调整贡献点', code: 'SYSTEM_ACCOUNT' });
        }

        const beforeBalance = round2(Number(target.contribution || 0));
        const afterBalance = round2(beforeBalance + amt);
        if (afterBalance < 0) {
            return res.status(400).json({ error: '调整后贡献点为负数，操作取消', code: 'NEGATIVE_BALANCE' });
        }

        const ip = (req.headers['x-forwarded-for'] || req.ip || '').toString().split(',')[0].trim();
        const logId = await db.transaction(async () => {
            await db.run('UPDATE users SET contribution = ? WHERE id = ?', [afterBalance, target.id]);
            // 账本：operator_id / balance_before / balance_after 全部落库（migration 104 新增列）
            const r = await db.run(
                `INSERT INTO contribution_logs
                    (user_id, amount, type, ref_id, note, balance_after, balance_before, operator_id, created_at)
                 VALUES (?, ?, 'admin', ?, ?, ?, ?, ?, ?)`,
                [target.id, amt, req.userId, adjustReason, afterBalance, beforeBalance, req.userId, getLocalTimestamp()]
            );
            await perms.audit.record({
                actorId: req.userId, action: 'economy_adjust', targetType: 'user', targetId: target.id,
                before: { balance: beforeBalance },
                after: { balance: afterBalance, amount: amt, reason: adjustReason, logId: r.id },
                note: '人工调整贡献点：' + (target.nickname || target.username) + ' ' + (amt > 0 ? '+' : '') + amt + '（' + adjustReason + '）',
                ip
            });
            return r.id;
        });

        res.json({
            message: '贡献点调整成功',
            userId: target.id,
            amount: amt,
            reason: adjustReason,
            balanceBefore: beforeBalance,
            balanceAfter: afterBalance,
            logId
        });
    } catch (error) {
        if (String(error.message || '').includes('负数')) {
            return res.status(400).json({ error: error.message, code: 'NEGATIVE_BALANCE' });
        }
        logger.error('管理调整贡献点错误:', error);
        res.status(500).json({ error: '调整失败' });
    }
});

module.exports = router;
