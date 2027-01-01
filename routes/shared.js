/**
 * 公会共享号预约系统路由 /api/shared
 *
 * 用户端（shared.access）：
 *   GET  /overview                      总览（设置/共享号/我的预约/协议/冻结/配额/候补/信用/事故）
 *   GET  /agreement                     当前协议文本与签署状态
 *   POST /agreement/sign                签署当前协议
 *   GET  /calendar?accountId=&from=&days= 共享号时段网格
 *   POST /bookings                      预约时段 {accountId,startAt,slotCount}
 *   POST /bookings/:id/cancel           取消预约
 *   POST /bookings/:id/checkin          签到开始
 *   POST /bookings/:id/end              结束使用
 *   POST /bookings/:id/code             领取登录验证码（IMAP 代收，审计留痕）
 *   POST /waitlist                      加入候补 {accountId,startAt,slotCount}
 *   POST /waitlist/:id/claim            确认候补
 *   DELETE /waitlist/:id                取消候补
 *   POST /incidents                     事故申报
 *   GET  /my/code-requests              我的取码记录
 *
 * 管理端（shared.manage / shared.review）：
 *   GET  /admin/overview
 *   POST/PUT/DELETE /admin/accounts*, POST /admin/accounts/:id/test
 *   PUT  /admin/settings
 *   POST /admin/bookings/:id/action     {action:'cancel'|'done'|'missed'}
 *   PUT  /admin/credit-events/:id/reverse
 *   PUT  /admin/incidents/:id
 *   POST /admin/sweep
 *   GET  /admin/bookings/:id/code-requests
 */
const express = require('express');
const db = require('../database');
const { getLocalTimestamp } = require('../database');
const { authMiddleware, requirePermission } = require('../middleware/auth');
const perms = require('../lib/permissions');
const S = require('../lib/shared-accounts');
const logger = require('../lib/logger');
const router = express.Router();

function sendErr(res, e) {
    const status = e && (e.status || S.CODE_STATUS[e.code]) ? (e.status || S.CODE_STATUS[e.code]) : 500;
    if (status >= 500 && !e.status) logger.error('[shared] error', e);
    const body = { error: (e && e.message) || '服务器错误', code: (e && e.code) || 'INTERNAL_ERROR' };
    res.status(status).json(body);
}
function ipOf(req) {
    return String(req.headers['x-forwarded-for'] || req.ip || '').split(',')[0].trim();
}
function isReviewer(req) {
    return !!(req.permissionSet && (req.permissionSet.has('shared.review') || req.permissionSet.has('shared.manage')));
}
function requireSharedAny(...keys) {
    return (req, res, next) => {
        if (keys.some(k => req.permissionSet && req.permissionSet.has(k))) return next();
        return res.status(403).json({ error: `权限不足，需要以下任一权限：${keys.join(' / ')}`, code: 'PERMISSION_DENIED' });
    };
}

/* =============================== 用户端 =============================== */

router.get('/overview', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const settings = await S.getSettings();
        const accounts = await S.listAccounts();
        const myBookings = await S.listUserBookings(req.userId, 60);
        const text = S.agreementText(settings);
        const signed = await S.hasSignedAgreement(req.userId);
        const freeze = await S.getFreezeInfo(req.userId);
        const quota = await S.getQuotaSummary(req.userId);
        const waitlist = await db.all(
            `SELECT w.*, a.name AS account_name FROM shared_waitlist w LEFT JOIN shared_accounts a ON a.id = w.account_id
             WHERE w.user_id = ? AND w.status IN ('waiting','offered') ORDER BY w.start_at ASC`,
            [req.userId]
        );
        const events = await db.all(
            'SELECT * FROM shared_credit_events WHERE user_id = ? ORDER BY id DESC LIMIT 30', [req.userId]
        );
        const incidents = await db.all(
            'SELECT * FROM shared_incidents WHERE user_id = ? ORDER BY id DESC LIMIT 30', [req.userId]
        );
        const me = await db.get('SELECT id, nickname, username, COALESCE(contribution,0) AS contribution FROM users WHERE id = ?', [req.userId]);
        res.json({
            settings: S.publicSettings(settings),
            accounts,
            myBookings,
            agreement: { version: S.agreementVersion(settings), text, signed },
            freeze,
            quota,
            waitlist: waitlist.map(w => ({ ...S.normalizeWaitlist(w), accountName: w.account_name || '' })),
            creditEvents: events,
            incidents: incidents.map(S.normalizeIncident),
            balance: S.round2(Number(me ? me.contribution : 0)),
            serverTime: getLocalTimestamp()
        });
    } catch (e) { sendErr(res, e); }
});

router.get('/agreement', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const settings = await S.getSettings();
        const signed = await S.hasSignedAgreement(req.userId);
        res.json({ version: S.agreementVersion(settings), text: S.agreementText(settings), signed });
    } catch (e) { sendErr(res, e); }
});

router.post('/agreement/sign', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const r = await S.signAgreement(req.userId, (req.body && req.body.version) || null, ipOf(req));
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.get('/calendar', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const accountId = Number(req.query.accountId);
        if (!accountId) return res.status(400).json({ error: '缺少 accountId', code: 'VALIDATION_ERROR' });
        const days = Math.min(7, Math.max(1, Number(req.query.days) || 3));
        const from = req.query.from ? String(req.query.from) : null;
        if (from && !/^\d{4}-\d{2}-\d{2}$/.test(from)) return res.status(400).json({ error: 'from 格式应为 YYYY-MM-DD', code: 'VALIDATION_ERROR' });
        const cal = await S.buildCalendar(accountId, { days, userId: req.userId, from });
        res.json(cal);
    } catch (e) { sendErr(res, e); }
});

router.post('/bookings', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const { accountId, startAt, slotCount } = req.body || {};
        const r = await S.createBooking({ userId: req.userId, accountId: Number(accountId), startAt, slotCount: slotCount || 1 });
        res.status(201).json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.post('/bookings/:id/cancel', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const r = await S.cancelBooking(Number(req.params.id), { userId: req.userId, isAdmin: false }, req.body && req.body.reason);
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.post('/bookings/:id/checkin', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const booking = await S.checkinBooking(Number(req.params.id), req.userId);
        res.json({ ok: true, booking });
    } catch (e) { sendErr(res, e); }
});

router.post('/bookings/:id/end', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const booking = await S.endBooking(Number(req.params.id), req.userId);
        res.json({ ok: true, booking });
    } catch (e) { sendErr(res, e); }
});

router.post('/bookings/:id/code', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const r = await S.requestCode(Number(req.params.id), req.userId);
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.get('/my/code-requests', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const rows = await db.all(
            `SELECT r.id, r.account_id, r.booking_id, r.status, r.subject, r.sender, r.detail, r.created_at, a.name AS account_name
             FROM shared_code_requests r LEFT JOIN shared_accounts a ON a.id = r.account_id
             WHERE r.user_id = ? ORDER BY r.id DESC LIMIT 50`,
            [req.userId]
        );
        res.json({ items: rows.map(r => ({
            id: r.id, accountId: r.account_id, accountName: r.account_name || '', bookingId: r.booking_id,
            status: r.status, subject: r.subject, sender: r.sender, detail: r.detail, createdAt: r.created_at
        })) });
    } catch (e) { sendErr(res, e); }
});

router.post('/waitlist', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const { accountId, startAt, slotCount } = req.body || {};
        const w = await S.joinWaitlist(req.userId, { accountId: Number(accountId), startAt, slotCount: slotCount || 1 });
        res.status(201).json({ ok: true, waitlist: w });
    } catch (e) { sendErr(res, e); }
});

router.post('/waitlist/:id/claim', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const r = await S.claimWaitlist(Number(req.params.id), req.userId);
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.delete('/waitlist/:id', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const r = await S.cancelWaitlist(Number(req.params.id), req.userId);
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.post('/incidents', authMiddleware, requirePermission('shared.access'), async (req, res) => {
    try {
        const { accountId, bookingId, type, description, evidenceUrls } = req.body || {};
        const incident = await S.createIncident(req.userId, { accountId: Number(accountId), bookingId, type, description, evidenceUrls });
        res.status(201).json({ ok: true, incident });
    } catch (e) { sendErr(res, e); }
});

/* =============================== 管理端 =============================== */

router.get('/admin/overview', authMiddleware, requireSharedAny('shared.manage', 'shared.review'), async (req, res) => {
    try {
        await S.sweep();
        const settings = await S.getSettings();
        const accounts = await S.listAccounts({ includeArchived: true, admin: true });
        const now = getLocalTimestamp();
        const bookings = await db.all(
            `SELECT b.*, u.nickname AS user_nickname, u.username AS user_username, a.name AS account_name
             FROM shared_bookings b
             LEFT JOIN users u ON u.id = b.user_id
             LEFT JOIN shared_accounts a ON a.id = b.account_id
             ORDER BY b.start_at DESC LIMIT 200`
        );
        const stats = {
            accounts: accounts.filter(a => a.status === 'active').length,
            activeBookings: await db.get("SELECT COUNT(*) AS c FROM shared_bookings WHERE status IN ('booked','active')"),
            openIncidents: await db.get("SELECT COUNT(*) AS c FROM shared_incidents WHERE status = 'open'"),
            agreements: await db.get('SELECT COUNT(*) AS c FROM shared_agreements'),
            pendingOffers: await db.get("SELECT COUNT(*) AS c FROM shared_waitlist WHERE status = 'offered'")
        };
        const waitlist = await db.all(
            `SELECT w.*, u.nickname AS user_nickname, u.username AS user_username, a.name AS account_name
             FROM shared_waitlist w LEFT JOIN users u ON u.id = w.user_id LEFT JOIN shared_accounts a ON a.id = w.account_id
             WHERE w.status IN ('waiting','offered') ORDER BY w.start_at ASC LIMIT 100`
        );
        const creditEvents = await db.all(
            `SELECT ce.*, u.nickname AS user_nickname, u.username AS user_username
             FROM shared_credit_events ce LEFT JOIN users u ON u.id = ce.user_id
             ORDER BY ce.id DESC LIMIT 100`
        );
        const incidents = await db.all(
            `SELECT i.*, u.nickname AS user_nickname, u.username AS user_username, a.name AS account_name
             FROM shared_incidents i LEFT JOIN users u ON u.id = i.user_id LEFT JOIN shared_accounts a ON a.id = i.account_id
             ORDER BY i.id DESC LIMIT 100`
        );
        const codeRequests = await db.all(
            `SELECT r.*, u.nickname AS user_nickname, u.username AS user_username, a.name AS account_name
             FROM shared_code_requests r LEFT JOIN users u ON u.id = r.user_id LEFT JOIN shared_accounts a ON a.id = r.account_id
             ORDER BY r.id DESC LIMIT 100`
        );
        const agreements = await db.all(
            `SELECT g.id, g.user_id, g.version, g.ip, g.signed_at, u.nickname AS user_nickname, u.username AS user_username
             FROM shared_agreements g LEFT JOIN users u ON u.id = g.user_id ORDER BY g.id DESC LIMIT 50`
        );
        res.json({
            settings,
            accounts,
            stats: {
                accounts: stats.accounts,
                activeBookings: stats.activeBookings.c,
                openIncidents: stats.openIncidents.c,
                agreements: stats.agreements.c,
                pendingOffers: stats.pendingOffers.c
            },
            bookings: bookings.map(b => ({
                ...S.normalizeBooking(b),
                userNickname: b.user_nickname, userUsername: b.user_username, accountName: b.account_name || ''
            })),
            waitlist: waitlist.map(w => ({ ...S.normalizeWaitlist(w), userNickname: w.user_nickname, userUsername: w.user_username, accountName: w.account_name || '' })),
            creditEvents: creditEvents.map(e => ({
                id: e.id, userId: e.user_id, bookingId: e.booking_id, accountId: e.account_id, kind: e.kind,
                points: Number(e.points || 0), freezeUntil: e.freeze_until, reason: e.reason,
                reversed: Number(e.reversed) === 1, reversedAt: e.reversed_at, reverseNote: e.reverse_note,
                userNickname: e.user_nickname, userUsername: e.user_username, createdAt: e.created_at
            })),
            incidents: incidents.map(i => ({ ...S.normalizeIncident(i), userNickname: i.user_nickname, userUsername: i.user_username, accountName: i.account_name || '' })),
            codeRequests: codeRequests.map(r => ({
                id: r.id, accountId: r.account_id, accountName: r.account_name || '', bookingId: r.booking_id,
                userId: r.user_id, userNickname: r.user_nickname, userUsername: r.user_username,
                status: r.status, code: r.code, subject: r.subject, sender: r.sender, detail: r.detail, createdAt: r.created_at
            })),
            agreements,
            agreementPreviewText: S.agreementText(settings),
            agreementDefaultText: S.agreementText({ cancel_free_minutes: settings.cancel_free_minutes, miss_grace_minutes: settings.miss_grace_minutes, agreement_text: '' }),
            serverTime: now
        });
    } catch (e) { sendErr(res, e); }
});

router.post('/admin/accounts', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const row = await S.createAccount(req.body || {});
        res.status(201).json({ ok: true, account: S.adminAccount(row) });
    } catch (e) { sendErr(res, e); }
});

router.put('/admin/accounts/:id', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const row = await S.updateAccount(Number(req.params.id), req.body || {});
        res.json({ ok: true, account: S.adminAccount(row) });
    } catch (e) { sendErr(res, e); }
});

router.delete('/admin/accounts/:id', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const r = await S.deleteAccount(Number(req.params.id));
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.post('/admin/accounts/:id/test', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const row = await S.getAccountRow(Number(req.params.id));
        if (!row) return res.status(404).json({ error: '共享号不存在', code: 'ACCOUNT_NOT_FOUND' });
        const r = await S.testImapConnection(row);
        res.json({ ok: true, ...r });
    } catch (e) {
        res.status(502).json({ error: 'IMAP 连接失败：' + (e.message || e), code: 'IMAP_TEST_FAILED' });
    }
});

router.put('/admin/settings', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const settings = await S.setSettings(req.body || {});
        await perms.audit.record({
            actorId: req.userId, action: 'shared_settings_update', targetType: 'system', targetId: 0,
            after: settings, note: '更新共享号系统设置', ip: ipOf(req)
        }).catch(() => {});
        res.json({ ok: true, settings });
    } catch (e) { sendErr(res, e); }
});

router.post('/admin/bookings/:id/action', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const action = String((req.body && req.body.action) || '');
        const booking = await S.adminForceStatus(Number(req.params.id), req.userId, action);
        res.json({ ok: true, booking });
    } catch (e) { sendErr(res, e); }
});

router.put('/admin/credit-events/:id/reverse', authMiddleware, requirePermission('shared.review'), async (req, res) => {
    try {
        const r = await S.reverseCreditEvent(Number(req.params.id), req.userId, (req.body && req.body.note) || '');
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.put('/admin/incidents/:id', authMiddleware, requirePermission('shared.review'), async (req, res) => {
    try {
        const { status, compensationAmount, resolutionNote } = req.body || {};
        const incident = await S.resolveIncident(Number(req.params.id), req.userId, { status, compensationAmount, resolutionNote });
        res.json({ ok: true, incident });
    } catch (e) { sendErr(res, e); }
});

router.post('/admin/sweep', authMiddleware, requirePermission('shared.manage'), async (req, res) => {
    try {
        const r = await S.sweep();
        res.json({ ok: true, ...r });
    } catch (e) { sendErr(res, e); }
});

router.get('/admin/bookings/:id/code-requests', authMiddleware, requireSharedAny('shared.manage', 'shared.review'), async (req, res) => {
    try {
        const rows = await db.all(
            'SELECT * FROM shared_code_requests WHERE booking_id = ? ORDER BY id DESC LIMIT 50',
            [Number(req.params.id)]
        );
        res.json({ items: rows });
    } catch (e) { sendErr(res, e); }
});

module.exports = router;
