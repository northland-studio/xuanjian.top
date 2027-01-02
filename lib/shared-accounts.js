/**
 * 公会共享号预约系统 —— 核心服务
 *
 * 模块：
 *  - 共享号台账（shared_accounts）：邮箱 / IMAP 凭证（AES-256-GCM 加密存储，永不回传明文）
 *  - 时段预约（shared_bookings）：固定 30 分钟时段、提前 3 天预约、连续上限、每日免费 5 小时、超出按贡献点购买
 *  - 爽约惩罚（shared_credit_events）：扣贡献点 或 冻结使用 n 天（后台二选一 + 可调参），支持撤销
 *  - 验证码代收（shared_code_requests）：经 IMAP 读取企业邮中指定时间窗内的验证码，全程留痕
 *  - 候补队列（shared_waitlist）：时段释放后按先来后到发 offer，10 分钟内确认
 *  - 电子协议（shared_agreements）：版本化，最新版本签署后才可预约
 *  - 事故申报（shared_incidents）：赔付金额后台可配，默认 ¥89
 *  - sweep(): 惰性判定（过期未签到 → missed；active 超时 → done；offer 过期 → expired 并顺位下一位）
 */
const crypto = require('crypto');
const db = require('../database');
const logger = require('./logger');

const AGREEMENT_VERSION = 'v1';
const AGREEMENT_TEXT = `公会共享号使用协议（\${version}）

一、账号性质
1. 公会共享号归玄剑公会所有，仅限公会正式成员在预约时段内使用；买断与转让不在本系统服务范围内。
2. 共享号仅限用于 Minecraft 游戏登录与必要验证，禁止用于任何违规、违法或损害公会利益的行为。

二、预约与时段
1. 时段长度、每日免费时长、超出购买价格、提前预约天数、单次连续上限以页面公示与后台配置为准。
2. 同一时段同一共享号只能有一人使用；同一用户在同一时间只能使用一个共享号。
3. 每日免费时长用完后，可消耗贡献点按半小时为最小单位购买额外时长；购买一经开始使用不退。
4. 距离开始 $\{cancel_free\} 分钟以上取消不产生惩罚；否则按爽约处理。

三、签到与爽约
1. 请在预约开始后 $\{grace\} 分钟内点击「签到开始」，超时未签到视为爽约，时段自动释放给候补。
2. 爽约惩罚（扣贡献点或冻结使用资格）按后台当前配置执行，可在「我的记录」中查看；确有特殊情况的，可在 7 天内联系管理员申诉撤销。
3. 使用结束时请点击「结束使用」，超时未结束的将在时段结束后自动结束。

四、验证码代收
1. 系统仅代收与登录验证相关的邮件验证码，展示给当前时段内已签到的使用者。
2. 每次取码都会留下审计记录（时间、账号、时段、结果）；严禁尝试查看或索取他人使用期间的验证码。
3. 取码失败时，请直接联系 QQ 管理员协助处理。

五、账号安全与事故
1. 使用者不得修改共享号邮箱、密码、安全设置或其他账号安全信息，不得向他人透露共享号登录凭证与验证码。
2. 使用期间如发生封号、禁言、物品丢失、盗号等事故，请在系统内提交事故申报并附证据；经管理员核实后，按后台配置的赔付标准处理；恶意申报或伪造证据的将按公会规定处理。
3. 管理员保留在必要时暂停共享号使用、取消预约、中止约定的权利。

六、其他
1. 签署本协议即表示你已知悉并同意以上全部条款；协议版本更新后需重新签署方可继续预约。
2. 本协议与公会章程、处分制度并行执行，未尽事宜由公会管理层解释。`;

const SETTING_DEFAULTS = {
    enabled: true,
    slot_minutes: 30,
    advance_days: 3,
    max_continuous_slots: 4,
    free_hours_per_day: 5,
    extra_price_per_hour: 20,
    max_extra_hours_per_day: 4,
    cancel_free_minutes: 30,
    miss_grace_minutes: 10,
    early_checkin_minutes: 5,
    remind_minutes: 5, // 开始前多少分钟发通知提醒（0=关闭）
    end_remind_minutes: 5, // 结束前多少分钟发「即将下线」提醒（0=关闭）
    waitlist_confirm_minutes: 10,
    penalty_mode: 'points', // points | freeze
    penalty_points: 10,
    penalty_freeze_days: 3,
    penalty_repeat_escalate: true,
    compensation_default: 89,
    code_window_minutes: 15,
    code_interval_seconds: 15,
    code_max_per_booking: 20,
    agreement_version: AGREEMENT_VERSION,
    agreement_text: ''
};

const SETTING_KEYS = Object.keys(SETTING_DEFAULTS);

function clampInt(v, min, max, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.round(n)));
}
function clampNum(v, min, max, def) {
    const n = Number(v);
    if (!Number.isFinite(n)) return def;
    return Math.min(max, Math.max(min, Math.round(n * 100) / 100));
}
function round2(n) { return Math.round(Number(n) * 100) / 100; }

function normalizeSettings(patch) {
    const out = {};
    const has = (k) => Object.prototype.hasOwnProperty.call(patch, k);
    if (has('enabled')) out.enabled = !!patch.enabled;
    if (has('slot_minutes')) out.slot_minutes = clampInt(patch.slot_minutes, 15, 240, SETTING_DEFAULTS.slot_minutes);
    if (has('advance_days')) out.advance_days = clampInt(patch.advance_days, 1, 14, SETTING_DEFAULTS.advance_days);
    if (has('max_continuous_slots')) out.max_continuous_slots = clampInt(patch.max_continuous_slots, 1, 16, SETTING_DEFAULTS.max_continuous_slots);
    if (has('free_hours_per_day')) out.free_hours_per_day = clampNum(patch.free_hours_per_day, 0, 24, SETTING_DEFAULTS.free_hours_per_day);
    if (has('extra_price_per_hour')) out.extra_price_per_hour = clampNum(patch.extra_price_per_hour, 0, 100000, SETTING_DEFAULTS.extra_price_per_hour);
    if (has('max_extra_hours_per_day')) out.max_extra_hours_per_day = clampNum(patch.max_extra_hours_per_day, 0, 24, SETTING_DEFAULTS.max_extra_hours_per_day);
    if (has('cancel_free_minutes')) out.cancel_free_minutes = clampInt(patch.cancel_free_minutes, 0, 1440, SETTING_DEFAULTS.cancel_free_minutes);
    if (has('miss_grace_minutes')) out.miss_grace_minutes = clampInt(patch.miss_grace_minutes, 1, 120, SETTING_DEFAULTS.miss_grace_minutes);
    if (has('early_checkin_minutes')) out.early_checkin_minutes = clampInt(patch.early_checkin_minutes, 0, 60, SETTING_DEFAULTS.early_checkin_minutes);
    if (has('remind_minutes')) out.remind_minutes = clampInt(patch.remind_minutes, 0, 120, SETTING_DEFAULTS.remind_minutes);
    if (has('end_remind_minutes')) out.end_remind_minutes = clampInt(patch.end_remind_minutes, 0, 120, SETTING_DEFAULTS.end_remind_minutes);
    if (has('waitlist_confirm_minutes')) out.waitlist_confirm_minutes = clampInt(patch.waitlist_confirm_minutes, 1, 120, SETTING_DEFAULTS.waitlist_confirm_minutes);
    if (has('penalty_mode')) out.penalty_mode = patch.penalty_mode === 'freeze' ? 'freeze' : 'points';
    if (has('penalty_points')) out.penalty_points = clampNum(patch.penalty_points, 0, 100000, SETTING_DEFAULTS.penalty_points);
    if (has('penalty_freeze_days')) out.penalty_freeze_days = clampInt(patch.penalty_freeze_days, 1, 30, SETTING_DEFAULTS.penalty_freeze_days);
    if (has('penalty_repeat_escalate')) out.penalty_repeat_escalate = !!patch.penalty_repeat_escalate;
    if (has('compensation_default')) out.compensation_default = clampNum(patch.compensation_default, 0, 1000000, SETTING_DEFAULTS.compensation_default);
    if (has('code_window_minutes')) out.code_window_minutes = clampInt(patch.code_window_minutes, 1, 120, SETTING_DEFAULTS.code_window_minutes);
    if (has('code_interval_seconds')) out.code_interval_seconds = clampInt(patch.code_interval_seconds, 3, 300, SETTING_DEFAULTS.code_interval_seconds);
    if (has('code_max_per_booking')) out.code_max_per_booking = clampInt(patch.code_max_per_booking, 1, 100, SETTING_DEFAULTS.code_max_per_booking);
    if (has('agreement_version')) out.agreement_version = String(patch.agreement_version == null ? '' : patch.agreement_version).trim().slice(0, 40) || AGREEMENT_VERSION;
    if (has('agreement_text')) out.agreement_text = String(patch.agreement_text == null ? '' : patch.agreement_text).slice(0, 30000);
    return out;
}

async function getSettings() {
    const rows = await db.all('SELECT key, value FROM shared_settings');
    const out = { ...SETTING_DEFAULTS };
    for (const r of rows) {
        if (!SETTING_KEYS.includes(r.key)) continue;
        const v = r.value;
        if (typeof v === 'boolean' || typeof v === 'number') out[r.key] = v;
        else if (typeof v === 'string') {
            try { out[r.key] = JSON.parse(v); } catch { out[r.key] = v; }
        }
    }
    return out;
}

async function setSettings(patch) {
    const clean = normalizeSettings(patch || {});
    const now = nowLocalStr();
    for (const [k, v] of Object.entries(clean)) {
        await db.run(
            `INSERT INTO shared_settings (key, value, updated_at) VALUES (?, ?, ?)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
            [k, JSON.stringify(v), now]
        );
    }
    return getSettings();
}

/* =============================== 时间工具（北京时间 UTC+8 字符串） =============================== */

const TZ_OFFSET_MINUTES = (() => {
    const n = Number(process.env.SHARED_TZ_OFFSET_MINUTES);
    return Number.isFinite(n) ? n : 480;
})();
const TZ_MS = TZ_OFFSET_MINUTES * 60000;

function tzShifted(d) { return new Date(d.getTime() + TZ_MS); }
function fmtLocal(d) {
    const s = tzShifted(d);
    const p = (n) => String(n).padStart(2, '0');
    return `${s.getUTCFullYear()}-${p(s.getUTCMonth() + 1)}-${p(s.getUTCDate())} ${p(s.getUTCHours())}:${p(s.getUTCMinutes())}:${p(s.getUTCSeconds())}`;
}
function nowLocalStr() { return fmtLocal(new Date()); }
function parseLocal(str) {
    if (str instanceof Date) return new Date(str.getTime());
    const m = String(str || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
    const hh = Number(m[4] || 0), mi = Number(m[5] || 0), se = Number(m[6] || 0);
    return new Date(Date.UTC(y, mo - 1, da, hh, mi, se) - TZ_MS);
}
function startOfDay(d) {
    const s = tzShifted(d);
    return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()) - TZ_MS);
}
function addDays(d, n) { return new Date(d.getTime() + n * 86400000); }
function toDateStamp(d) {
    const s = tzShifted(d);
    const p = (n) => String(n).padStart(2, '0');
    return `${s.getUTCFullYear()}-${p(s.getUTCMonth() + 1)}-${p(s.getUTCDate())}`;
}

function alignSlot(d, settings) {
    const slotMs = settings.slot_minutes * 60000;
    const dayStart = startOfDay(d).getTime();
    const idx = Math.round((d.getTime() - dayStart) / slotMs);
    return new Date(dayStart + idx * slotMs);
}

/* =============================== 密码加密（AES-256-GCM） =============================== */

function secretKey() {
    const raw = process.env.SHARED_ACCOUNT_SECRET || process.env.RAG_SECRET_KEY || process.env.JWT_SECRET || 'xuanjian_shared_accounts_local_key';
    return crypto.createHash('sha256').update(String(raw)).digest();
}
function encryptSecret(plain) {
    const text = String(plain == null ? '' : plain);
    if (!text) return '';
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', secretKey(), iv);
    const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    const tag = c.getAuthTag();
    return 'v1:' + iv.toString('base64') + '.' + tag.toString('base64') + '.' + enc.toString('base64');
}
function decryptSecret(stored) {
    const s = String(stored || '');
    if (!s) return '';
    if (!s.startsWith('v1:')) return s; // 兼容明文（仅本地测试）
    try {
        const [ivB, tagB, dataB] = s.slice(3).split('.');
        const d = crypto.createDecipheriv('aes-256-gcm', secretKey(), Buffer.from(ivB, 'base64'));
        d.setAuthTag(Buffer.from(tagB, 'base64'));
        return Buffer.concat([d.update(Buffer.from(dataB, 'base64')), d.final()]).toString('utf8');
    } catch (e) {
        logger.error('shared-accounts decryptSecret failed', e);
        return '';
    }
}
function maskSecret(v) {
    const s = String(v || '');
    if (!s) return '';
    if (s.length <= 4) return '****';
    return s.slice(0, 2) + '****' + s.slice(-2);
}

/* =============================== 共享号台账 =============================== */

function publicAccount(row) {
    if (!row) return null;
    return {
        id: row.id,
        name: row.name,
        email: row.email,
        status: row.status,
        note: row.note || '',
        sort: row.sort || 0,
        hasPassword: !!row.imap_pass,
        lastCodeAt: row.last_code_at || null,
        createdAt: row.created_at,
        updatedAt: row.updated_at
    };
}
function adminAccount(row) {
    const a = publicAccount(row);
    if (!a) return null;
    a.imapHost = row.imap_host || '';
    a.imapPort = row.imap_port || 993;
    a.imapUser = row.imap_user || row.email || '';
    a.fromWhitelist = row.from_whitelist || '';
    a.imapPassMasked = row.imap_pass ? '已加密保存' : '';
    return a;
}
function normalizeAccountFields(body) {
    const out = {};
    const has = (k) => Object.prototype.hasOwnProperty.call(body, k);
    if (has('name')) out.name = String(body.name || '').trim().slice(0, 60);
    if (has('email')) out.email = String(body.email || '').trim().slice(0, 120);
    if (has('status')) out.status = ['active', 'maintenance', 'archived'].includes(body.status) ? body.status : 'active';
    if (has('note')) out.note = String(body.note || '').trim().slice(0, 500);
    if (has('sort')) out.sort = clampInt(body.sort, 0, 9999, 0);
    if (has('imapHost')) out.imap_host = String(body.imapHost || '').trim().slice(0, 120);
    if (has('imapPort')) out.imap_port = clampInt(body.imapPort, 1, 65535, 993);
    if (has('imapUser')) out.imap_user = String(body.imapUser || '').trim().slice(0, 120);
    if (has('fromWhitelist')) out.from_whitelist = String(body.fromWhitelist || '').trim().slice(0, 500);
    return out;
}

async function listAccounts({ includeArchived = false, admin = false } = {}) {
    const rows = await db.all(
        `SELECT * FROM shared_accounts ${includeArchived ? '' : "WHERE status != 'archived'"} ORDER BY sort ASC, id ASC`
    );
    return rows.map(admin ? adminAccount : publicAccount);
}
async function getAccountRow(id) {
    return db.get('SELECT * FROM shared_accounts WHERE id = ?', [id]);
}
async function createAccount(body) {
    const f = normalizeAccountFields(body || {});
    if (!f.name) throw mkErr('ACCOUNT_NAME_REQUIRED', '请填写共享号名称', 400);
    f.status = f.status || 'active';
    f.imap_host = f.imap_host || 'imap.exmail.qq.com';
    f.imap_port = f.imap_port || 993;
    f.imap_user = f.imap_user || f.email || '';
    const now = nowLocalStr();
    const pass = encryptSecret(String(body.imapPass || ''));
    const r = await db.run(
        `INSERT INTO shared_accounts (name, email, status, note, sort, imap_host, imap_port, imap_user, imap_pass, from_whitelist, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [f.name, f.email || '', f.status, f.note || '', f.sort || 0, f.imap_host, f.imap_port, f.imap_user, pass, f.from_whitelist || '', now, now]
    );
    return getAccountRow(r.id);
}
async function updateAccount(id, body) {
    const row = await getAccountRow(id);
    if (!row) throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    const f = normalizeAccountFields(body || {});
    const fields = Object.keys(f);
    if (body && Object.prototype.hasOwnProperty.call(body, 'imapPass')) {
        const p = String(body.imapPass || '');
        if (p) { fields.push('imap_pass'); f.imap_pass = encryptSecret(p); }
        else if (body.clearPassword) { fields.push('imap_pass'); f.imap_pass = ''; }
    }
    if (!fields.length) return row;
    const sets = fields.map(k => `${k} = ?`).join(', ');
    const vals = fields.map(k => f[k]);
    vals.push(nowLocalStr(), id);
    await db.run(`UPDATE shared_accounts SET ${sets}, updated_at = ? WHERE id = ?`, vals);
    return getAccountRow(id);
}
async function deleteAccount(id) {
    const row = await getAccountRow(id);
    if (!row) throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    const active = await db.get(
        "SELECT COUNT(*) AS c FROM shared_bookings WHERE account_id = ? AND status IN ('booked','active')",
        [id]
    );
    if (active.c > 0) throw mkErr('ACCOUNT_HAS_BOOKINGS', '该共享号还有进行中或待开始的预约，请先处理', 409);
    await db.run("UPDATE shared_accounts SET status = 'archived', updated_at = ? WHERE id = ?", [nowLocalStr(), id]);
    return { id, archived: true };
}

/* =============================== 错误 =============================== */

function mkErr(code, message, status = 400) {
    const e = new Error(message);
    e.code = code;
    e.status = status;
    return e;
}
const CODE_STATUS = {
    ACCOUNT_NAME_REQUIRED: 400, ACCOUNT_NOT_FOUND: 404, ACCOUNT_HAS_BOOKINGS: 409,
    DISABLED: 403, ACCOUNT_UNAVAILABLE: 409, AGREEMENT_REQUIRED: 428,
    FROZEN: 403, BAD_SLOT: 400, SLOT_PAST: 400, SLOT_TOO_FAR: 400, TOO_MANY_SLOTS: 400,
    SLOT_TAKEN: 409, USER_CONFLICT: 409, QUOTA_EXCEEDED: 400, INSUFFICIENT_POINTS: 400,
    BOOKING_NOT_FOUND: 404, BOOKING_STATE: 409, BOOKING_FORBIDDEN: 403,
    TOO_EARLY: 409, CHECKIN_EXPIRED: 409, NOT_ACTIVE: 409,
    CODE_RATE_LIMIT: 429, CODE_NOT_CONFIGURED: 400, CODE_LIMIT: 429,
    WAITLIST_NOT_FOUND: 404, WAITLIST_STATE: 409, INCIDENT_NOT_FOUND: 404
};

/* =============================== 协议 =============================== */

function agreementText(settings) {
    const custom = settings && typeof settings.agreement_text === 'string' ? settings.agreement_text.trim() : '';
    const base = custom || AGREEMENT_TEXT;
    const cancelFree = String(settings.cancel_free_minutes);
    const grace = String(settings.miss_grace_minutes);
    return base
        .replace(/\$\{\s*cancel_free\s*\}|\{\s*cancel_free\s*\}/g, cancelFree)
        .replace(/\$\{\s*grace\s*\}|\{\s*grace\s*\}/g, grace)
        .replace(/\$\{\s*version\s*\}|\{\s*version\s*\}/g, agreementVersion(settings));
}
function agreementVersion(settings) {
    const v = settings && settings.agreement_version ? String(settings.agreement_version).trim() : '';
    return v || AGREEMENT_VERSION;
}
async function hasSignedAgreement(userId, version) {
    let v = version;
    if (!v) v = agreementVersion(await getSettings());
    const r = await db.get('SELECT id FROM shared_agreements WHERE user_id = ? AND version = ? ORDER BY id DESC LIMIT 1', [userId, v]);
    return !!r;
}
async function signAgreement(userId, version, ip) {
    const settings = await getSettings();
    const current = agreementVersion(settings);
    if (version && String(version) !== current) throw mkErr('AGREEMENT_VERSION', '协议版本已更新，请刷新页面后重新阅读签署', 409);
    const text = agreementText(settings);
    const now = nowLocalStr();
    await db.run(
        'INSERT INTO shared_agreements (user_id, version, content, ip, signed_at) VALUES (?, ?, ?, ?, ?)',
        [userId, current, text, String(ip || '').slice(0, 80), now]
    );
    return { version: current, signedAt: now };
}

/* =============================== 冻结 / 信用 =============================== */

async function getFreezeInfo(userId) {
    const now = nowLocalStr();
    const row = await db.get(
        `SELECT ce.* FROM shared_credit_events ce
         WHERE ce.user_id = ? AND ce.kind = 'freeze' AND COALESCE(ce.reversed, 0) = 0 AND ce.freeze_until IS NOT NULL AND ce.freeze_until > ?
         ORDER BY ce.freeze_until DESC LIMIT 1`,
        [userId, now]
    );
    return row ? { frozen: true, until: row.freeze_until, eventId: row.id } : { frozen: false, until: null, eventId: null };
}

async function applyMissPenalty(userId, booking, settings, reason) {
    const now = nowLocalStr();
    const since = fmtLocal(addDays(new Date(), -30));
    const prev = await db.get(
        "SELECT COUNT(*) AS c FROM shared_credit_events WHERE user_id = ? AND kind IN ('miss_points','miss_freeze') AND COALESCE(reversed,0)=0 AND created_at > ?",
        [userId, since]
    );
    const repeatCount = Number(prev.c || 0);
    const escalate = settings.penalty_repeat_escalate && repeatCount >= 1;

    let kind = settings.penalty_mode === 'points' ? 'miss_points' : 'miss_freeze';
    let points = 0;
    let freezeUntil = null;
    let note = reason || '爽约未签到';

    if (settings.penalty_mode === 'points' && !escalate) {
        const user = await db.get('SELECT id, COALESCE(contribution,0) AS contribution FROM users WHERE id = ?', [userId]);
        const bal = round2(Number(user ? user.contribution : 0));
        const cost = round2(settings.penalty_points);
        if (cost <= 0) {
            return { applied: false, kind: 'none', points: 0, freezeUntil: null };
        }
        if (bal >= cost) {
            kind = 'miss_points';
            points = cost;
            logger.info('[shared] miss penalty points', { userId, bookingId: booking.id, points: cost });
        } else {
            // 余额不足 → 改冻结
            kind = 'miss_freeze';
            const days = settings.penalty_freeze_days * (escalate ? 2 : 1);
            freezeUntil = fmtLocal(new Date(Date.now() + days * 86400000));
        }
    } else if (settings.penalty_mode === 'freeze' || escalate) {
        kind = 'miss_freeze';
        let days = settings.penalty_freeze_days;
        if (escalate) {
            const exp = Math.min(4, repeatCount); // 第2次×2 第3次×3 … 最多×5
            days = settings.penalty_freeze_days * exp;
        }
        freezeUntil = fmtLocal(new Date(Date.now() + Math.max(1, days) * 86400000));
    }

    let eventId = null;
    let logId = null;
    await db.transaction(async () => {
        const r = await db.run(
            `INSERT INTO shared_credit_events (user_id, booking_id, account_id, kind, points, freeze_until, reason, reversed, created_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)`,
            [userId, booking.id, booking.account_id, kind, points, freezeUntil, note, now]
        );
        eventId = r.id;
        if (kind === 'miss_points' && points > 0) {
            const user = await db.get('SELECT COALESCE(contribution,0) AS contribution FROM users WHERE id = ?', [userId]);
            const before = round2(Number(user.contribution));
            const after = round2(Math.max(0, before - points));
            await db.run('UPDATE users SET contribution = ? WHERE id = ?', [after, userId]);
            const lr = await db.run(
                `INSERT INTO contribution_logs (user_id, amount, type, ref_id, note, balance_after, balance_before, operator_id, created_at)
                 VALUES (?, ?, 'discipline', ?, ?, ?, ?, ?, ?)`,
                [userId, -points, booking.id, '共享号爽约惩罚：' + note, after, before, 0, now]
            );
            logId = lr.id;
            await db.run('UPDATE shared_credit_events SET contribution_log_id = ? WHERE id = ?', [logId, eventId]);
        }
        await db.run('UPDATE shared_bookings SET penalty_event_id = ?, updated_at = ? WHERE id = ?', [eventId, now, booking.id]);
    });
    return { applied: true, kind, points, freezeUntil, eventId };
}

async function reverseCreditEvent(eventId, actorId, note) {
    const ev = await db.get('SELECT * FROM shared_credit_events WHERE id = ?', [eventId]);
    if (!ev) throw mkErr('EVENT_NOT_FOUND', '记录不存在', 404);
    if (Number(ev.reversed) === 1) throw mkErr('ALREADY_REVERSED', '该记录已撤销', 409);
    const now = nowLocalStr();
    await db.transaction(async () => {
        if (ev.kind === 'miss_points' && Number(ev.points) > 0) {
            const user = await db.get('SELECT COALESCE(contribution,0) AS contribution FROM users WHERE id = ?', [ev.user_id]);
            const before = round2(Number(user.contribution));
            const after = round2(before + Number(ev.points));
            await db.run('UPDATE users SET contribution = ? WHERE id = ?', [after, ev.user_id]);
            await db.run(
                `INSERT INTO contribution_logs (user_id, amount, type, ref_id, note, balance_after, balance_before, operator_id, created_at)
                 VALUES (?, ?, 'admin', ?, ?, ?, ?, ?, ?)`,
                [ev.user_id, Number(ev.points), ev.id, '共享号爽约惩罚撤销：' + (note || '管理员撤销'), after, before, actorId || 0, now]
            );
        }
        await db.run('UPDATE shared_credit_events SET reversed = 1, reversed_at = ?, reversed_by = ?, reverse_note = ? WHERE id = ?', [now, actorId || 0, note || '', eventId]);
    });
    return { id: eventId, reversed: true };
}

/* =============================== 配额 =============================== */

/** 某用户某本地日期（YYYY-MM-DD）已占用的秒数与当天结束前已预订的时段列表 */
async function dayUsage(userId, dateStamp) {
    const dayStart = dateStamp + ' 00:00:00';
    const dayEnd = dateStamp + ' 23:59:59';
    const rows = await db.all(
        `SELECT * FROM shared_bookings
         WHERE user_id = ? AND status IN ('booked','active','done','missed')
           AND end_at > ? AND start_at <= ?`,
        [userId, dayStart, dayEnd]
    );
    return rows;
}

function overlapSeconds(rows, dateStamp) {
    const ds = parseLocal(dateStamp + ' 00:00:00').getTime();
    const de = ds + 86400000;
    let total = 0;
    for (const r of rows) {
        const s = Math.max(ds, parseLocal(r.start_at).getTime());
        const e = Math.min(de, parseLocal(r.end_at).getTime());
        if (e > s) total += Math.round((e - s) / 1000);
    }
    return total;
}

async function quotaFor(userId, start, end, settings) {
    const dateStamp = toDateStamp(start);
    const rows = await dayUsage(userId, dateStamp);
    const freeSec = Math.round(settings.free_hours_per_day * 3600);
    const usedSec = overlapSeconds(rows, dateStamp);
    // 已购买但未用完的额外时长？简化：按「当天总占用 - 免费时长」逐次计费，用 booking.extra_cost 记录实际已付
    const paidRows = rows.map(r => Number(r.extra_cost || 0));
    const paidTotal = paidRows.reduce((a, b) => a + b, 0);
    const newSec = Math.round((end.getTime() - start.getTime()) / 1000);
    const overSec = Math.max(0, usedSec + newSec - freeSec);
    const halfHour = 1800;
    const billableHalf = overSec > 0 ? Math.ceil(overSec / halfHour) : 0;
    const priceHalf = round2(settings.extra_price_per_hour / 2);
    const cost = round2(billableHalf * priceHalf);
    const extraSec = Math.max(0, overSec - Math.max(0, usedSec - freeSec));
    return {
        date: dateStamp,
        freeSec, usedSec, newSec,
        usedHours: round2(usedSec / 3600),
        extraHours: round2(overSec / 3600),
        billableHalf,
        cost,
        paidTotal,
        maxExtraSec: Math.round(settings.max_extra_hours_per_day * 3600),
        exceedMax: overSec > Math.round(settings.max_extra_hours_per_day * 3600)
    };
}

/* =============================== 预约 =============================== */

function normalizeBooking(row) {
    if (!row) return null;
    return {
        id: row.id,
        accountId: row.account_id,
        userId: row.user_id,
        startAt: row.start_at,
        endAt: row.end_at,
        status: row.status,
        createdAt: row.created_at,
        checkedInAt: row.checked_in_at || null,
        endedAt: row.ended_at || null,
        cancelledAt: row.cancelled_at || null,
        cancelReason: row.cancel_reason || '',
        extraCost: Number(row.extra_cost || 0),
        penaltyEventId: row.penalty_event_id || null,
        updatedAt: row.updated_at || null
    };
}

async function listUserBookings(userId, limit = 50) {
    const rows = await db.all(
        `SELECT b.*, a.name AS account_name FROM shared_bookings b
         LEFT JOIN shared_accounts a ON a.id = b.account_id
         WHERE b.user_id = ? ORDER BY b.start_at DESC LIMIT ?`,
        [userId, limit]
    );
    return rows.map(r => ({ ...normalizeBooking(r), accountName: r.account_name || '' }));
}

async function getBookingRow(id) { return db.get('SELECT * FROM shared_bookings WHERE id = ?', [id]); }

async function assertNoOverlap({ accountId, userId, start, end, excludeId = 0 }) {
    const startStr = fmtLocal(start), endStr = fmtLocal(end);
    const a = await db.get(
        `SELECT id FROM shared_bookings WHERE account_id = ? AND id != ? AND status IN ('booked','active') AND start_at < ? AND end_at > ? LIMIT 1`,
        [accountId, excludeId, endStr, startStr]
    );
    if (a) throw mkErr('SLOT_TAKEN', '所选时段已被占用', 409);
    const u = await db.get(
        `SELECT b.id, a.name AS account_name FROM shared_bookings b LEFT JOIN shared_accounts a ON a.id = b.account_id
         WHERE b.user_id = ? AND b.id != ? AND b.status IN ('booked','active') AND b.start_at < ? AND b.end_at > ? LIMIT 1`,
        [userId, excludeId, endStr, startStr]
    );
    if (u) throw mkErr('USER_CONFLICT', `该时段你已预约了「${u.account_name || '共享号'}」，同一时间只能使用一个共享号`, 409);
}

async function createBooking({ userId, accountId, startAt, slotCount = 1, viaWaitlist = false }) {
    const settings = await getSettings();
    if (!settings.enabled) throw mkErr('DISABLED', '共享号预约暂未开放', 403);
    const acc = await getAccountRow(accountId);
    if (!acc || acc.status === 'archived') throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    if (acc.status !== 'active') throw mkErr('ACCOUNT_UNAVAILABLE', '该共享号维护中，暂不可预约', 409);

    const signed = await hasSignedAgreement(userId);
    if (!signed) throw mkErr('AGREEMENT_REQUIRED', '请先阅读并签署《公会共享号使用协议》', 428);
    const freeze = await getFreezeInfo(userId);
    if (freeze.frozen) throw mkErr('FROZEN', `你因爽约被暂停共享号使用资格，解冻时间 ${freeze.until}`, 403);

    const start = parseLocal(startAt);
    if (!start) throw mkErr('BAD_SLOT', '时段格式不正确', 400);
    const aligned = alignSlot(start, settings);
    if (Math.abs(aligned.getTime() - start.getTime()) > 1000) throw mkErr('BAD_SLOT', '时段必须与时段网格对齐', 400);
    const n = clampInt(slotCount, 1, settings.max_continuous_slots, 1);
    if (Number(slotCount) > settings.max_continuous_slots) throw mkErr('TOO_MANY_SLOTS', `单次最多连续预约 ${settings.max_continuous_slots} 个时段`, 400);
    const now = new Date();
    if (start.getTime() < now.getTime() - 1000) throw mkErr('SLOT_PAST', '不能预约已经过去的时段', 400);
    const maxDate = addDays(startOfDay(now), settings.advance_days + 1).getTime();
    if (start.getTime() >= maxDate) throw mkErr('SLOT_TOO_FAR', `最多只能提前 ${settings.advance_days} 天预约`, 400);

    const end = new Date(start.getTime() + n * settings.slot_minutes * 60000);
    await assertNoOverlap({ accountId: acc.id, userId, start, end });

    // 每日配额：按占用起止日逐一检查（跨午夜时段逐日算）
    let totalCost = 0;
    let quotaInfo = null;
    const dates = [...new Set([toDateStamp(start), toDateStamp(new Date(end.getTime() - 1000))])];
    for (const d of dates) {
        const dayStart = parseLocal(d + ' 00:00:00').getTime();
        const dayEnd = dayStart + 86400000;
        const segStart = new Date(Math.max(start.getTime(), dayStart));
        const segEnd = new Date(Math.min(end.getTime(), dayEnd));
        const q = await quotaFor(userId, segStart, segEnd, settings);
        if (q.exceedMax) throw mkErr('QUOTA_EXCEEDED', `当日超出免费时长的部分最多购买 ${settings.max_extra_hours_per_day} 小时`, 400);
        quotaInfo = q;
        totalCost += q.billableHalf > 0 && dates.length === 1 ? q.cost : (q.billableHalf > 0 ? round2(q.billableHalf * (settings.extra_price_per_hour / 2)) : 0);
    }

    const user = await db.get('SELECT id, COALESCE(contribution,0) AS contribution, nickname, username FROM users WHERE id = ?', [userId]);
    if (!user) throw mkErr('USER_NOT_FOUND', '用户不存在', 404);
    const balance = round2(Number(user.contribution));
    if (totalCost > 0 && balance < totalCost) throw mkErr('INSUFFICIENT_POINTS', `今日免费时长已用完，本次超出需 ${totalCost} 贡献点，余额不足（当前 ${balance}）`, 400);

    const nowStr = nowLocalStr();
    let bookingId = 0;
    await db.transaction(async () => {
        const ins = await db.run(
            `INSERT INTO shared_bookings (account_id, user_id, start_at, end_at, status, extra_cost, created_at, updated_at)
             VALUES (?, ?, ?, ?, 'booked', ?, ?, ?)`,
            [acc.id, userId, fmtLocal(start), fmtLocal(end), totalCost, nowStr, nowStr]
        );
        bookingId = ins.id;
        if (totalCost > 0) {
            const after = round2(balance - totalCost);
            await db.run('UPDATE users SET contribution = ? WHERE id = ?', [after, userId]);
            await db.run(
                `INSERT INTO contribution_logs (user_id, amount, type, ref_id, note, balance_after, balance_before, operator_id, created_at)
                 VALUES (?, ?, 'purchase', ?, ?, ?, ?, ?, ?)`,
                [userId, -totalCost, bookingId, `共享号超时时段购买：${acc.name} ${fmtLocal(start).slice(5, 16)} 起 ${n} 个时段`, after, balance, 0, nowStr]
            );
        }
    });

    if (viaWaitlist) { /* caller handles waitlist status */ }
    return { booking: normalizeBooking(await getBookingRow(bookingId)), quota: quotaInfo, account: publicAccount(acc) };
}

async function cancelBooking(bookingId, actor = {}, reason = '') {
    const b = await getBookingRow(bookingId);
    if (!b) throw mkErr('BOOKING_NOT_FOUND', '预约不存在', 404);
    const isAdmin = !!actor.isAdmin;
    if (!isAdmin && b.user_id !== actor.userId) throw mkErr('BOOKING_FORBIDDEN', '无权操作该预约', 403);
    if (b.status !== 'booked') throw mkErr('BOOKING_STATE', `当前状态（${b.status}）不可取消`, 409);
    const settings = await getSettings();
    const now = new Date();
    const start = parseLocal(b.start_at);
    const freeMinutes = Math.round((start.getTime() - now.getTime()) / 60000);
    const late = !isAdmin && freeMinutes < settings.cancel_free_minutes;
    const nowStr = nowLocalStr();
    await db.run(
        "UPDATE shared_bookings SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?",
        [nowStr, String(reason || (late ? '开始前取消（逾期）' : '用户取消')).slice(0, 200), nowStr, bookingId]
    );
    let penalty = null;
    if (late) penalty = await applyMissPenalty(b.user_id, b, settings, '预约开始前不足免费取消时间取消');
    await offerWaitlistForRange(b.account_id, b.start_at, b.end_at);
    return { booking: normalizeBooking(await getBookingRow(bookingId)), penalty, late };
}

async function checkinBooking(bookingId, userId) {
    const b = await getBookingRow(bookingId);
    if (!b) throw mkErr('BOOKING_NOT_FOUND', '预约不存在', 404);
    if (b.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '无权操作该预约', 403);
    await sweep();
    const fresh = await getBookingRow(bookingId);
    if (fresh.status !== 'booked') {
        if (fresh.status === 'missed') throw mkErr('CHECKIN_EXPIRED', '已超过签到宽限期，本次预约已记为爽约', 409);
        throw mkErr('BOOKING_STATE', '当前预约状态不可签到', 409);
    }
    const settings = await getSettings();
    const now = new Date();
    const start = parseLocal(fresh.start_at);
    const end = parseLocal(fresh.end_at);
    if (now.getTime() < start.getTime() - settings.early_checkin_minutes * 60000) {
        throw mkErr('TOO_EARLY', `还没到签到时间（开始前 ${settings.early_checkin_minutes} 分钟内可签到）`, 409);
    }
    if (now.getTime() > end.getTime()) throw mkErr('BOOKING_STATE', '预约时段已结束', 409);
    const nowStr = nowLocalStr();
    await db.run("UPDATE shared_bookings SET status = 'active', checked_in_at = ?, updated_at = ? WHERE id = ? AND status = 'booked'", [nowStr, nowStr, bookingId]);
    const fresh2 = await getBookingRow(bookingId);
    await db.run("UPDATE shared_accounts SET last_code_at = NULL WHERE id = ?", [fresh.account_id]);
    return normalizeBooking(fresh2);
}

async function endBooking(bookingId, userId) {
    const b = await getBookingRow(bookingId);
    if (!b) throw mkErr('BOOKING_NOT_FOUND', '预约不存在', 404);
    if (b.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '无权操作该预约', 403);
    if (b.status !== 'active') throw mkErr('NOT_ACTIVE', '当前没有进行中的使用', 409);
    const now = new Date();
    const end = parseLocal(b.end_at);
    const actualEnd = now.getTime() < end.getTime() ? now : end;
    const nowStr = fmtLocal(actualEnd);
    await db.run("UPDATE shared_bookings SET status = 'done', ended_at = ?, updated_at = ? WHERE id = ?", [nowStr, nowLocalStr(), bookingId]);
    // 提前结束释放剩余时段 → 候补通知
    if (actualEnd.getTime() < end.getTime()) {
        await offerWaitlistForRange(b.account_id, fmtLocal(actualEnd), b.end_at);
    }
    return normalizeBooking(await getBookingRow(bookingId));
}

/* =============================== sweep：自动判定 =============================== */

let sweeping = false;
async function sweep() {
    if (sweeping) return { skipped: true };
    sweeping = true;
    const result = { missed: 0, done: 0, offersExpired: 0, reminded: 0, endReminded: 0 };
    try {
        const settings = await getSettings();
        const now = new Date();
        const nowStr = nowLocalStr();

        // 0) 即将开始：开始前 remind_minutes 分钟内发一次通知（站内 + WebPush），reminded_at 防重发
        if (settings.remind_minutes > 0) {
            const soon = await db.all(
                "SELECT * FROM shared_bookings WHERE status = 'booked' AND reminded_at IS NULL AND start_at > ? AND start_at <= ? ORDER BY start_at ASC LIMIT 100",
                [nowStr, fmtLocal(new Date(now.getTime() + settings.remind_minutes * 60000))]
            );
            for (const b of soon) {
                const upd = await db.run(
                    "UPDATE shared_bookings SET reminded_at = ? WHERE id = ? AND reminded_at IS NULL AND status = 'booked'",
                    [nowStr, b.id]
                );
                if (!upd.changes) continue;
                result.reminded++;
                try {
                    const acc = await db.get('SELECT name FROM shared_accounts WHERE id = ?', [b.account_id]);
                    const { createNotification } = require('../routes/notifications');
                    await createNotification({
                        userId: b.user_id,
                        type: 'system',
                        title: '共享号预约即将开始',
                        content: `你预约的 ${acc ? acc.name : '共享号'} 时段将在 ${fmtLocal(parseLocal(b.start_at)).slice(11, 16)} 开始（${b.start_at.slice(0, 16)}），开始前 ${settings.early_checkin_minutes} 分钟起可签到并领取验证码。`,
                        url: '/shared-accounts'
                    });
                } catch (e) { logger.warn('[shared] notify reminder failed', e.message); }
            }
        }

        // 0.5) 即将下线：active 且结束前 end_remind_minutes 分钟内发一次「即将结束」通知，end_reminded_at 防重发
        if (settings.end_remind_minutes > 0) {
            const ending = await db.all(
                "SELECT * FROM shared_bookings WHERE status = 'active' AND end_reminded_at IS NULL AND end_at > ? AND end_at <= ? ORDER BY end_at ASC LIMIT 100",
                [nowStr, fmtLocal(new Date(now.getTime() + settings.end_remind_minutes * 60000))]
            );
            for (const b of ending) {
                const upd = await db.run(
                    "UPDATE shared_bookings SET end_reminded_at = ? WHERE id = ? AND end_reminded_at IS NULL AND status = 'active'",
                    [nowStr, b.id]
                );
                if (!upd.changes) continue;
                result.endReminded++;
                try {
                    const acc = await db.get('SELECT name FROM shared_accounts WHERE id = ?', [b.account_id]);
                    const { createNotification } = require('../routes/notifications');
                    await createNotification({
                        userId: b.user_id,
                        type: 'system',
                        title: '共享号预约即将结束',
                        content: `你正在使用的 ${acc ? acc.name : '共享号'} 时段将在 ${fmtLocal(parseLocal(b.end_at)).slice(11, 16)} 结束（${b.end_at.slice(0, 16)}），请及时保存并下线；到点后时段会自动释放给候补。`,
                        url: '/shared-accounts'
                    });
                } catch (e) { logger.warn('[shared] notify end reminder failed', e.message); }
            }
        }

        // 1) booked 且超过签到宽限 → missed + 惩罚 + 释放时段
        const overdue = await db.all(
            "SELECT * FROM shared_bookings WHERE status = 'booked' AND start_at <= ? ORDER BY start_at ASC",
            [fmtLocal(new Date(now.getTime() - settings.miss_grace_minutes * 60000))]
        );
        for (const b of overdue) {
            const upd = await db.run(
                "UPDATE shared_bookings SET status = 'missed', updated_at = ? WHERE id = ? AND status = 'booked'",
                [nowStr, b.id]
            );
            if (!upd.changes) continue;
            result.missed++;
            await applyMissPenalty(b.user_id, b, settings, '预约开始后未在宽限期内签到');
            await offerWaitlistForRange(b.account_id, b.start_at, b.end_at);
        }

        // 2) active 且已过结束时间 → done
        const overAct = await db.all("SELECT * FROM shared_bookings WHERE status = 'active' AND end_at <= ?", [nowStr]);
        for (const b of overAct) {
            await db.run("UPDATE shared_bookings SET status = 'done', ended_at = ?, updated_at = ? WHERE id = ? AND status = 'active'", [b.end_at, nowStr, b.id]);
            result.done++;
        }

        // 3) 过期的 offer / booked 的 waitlist 自动过期
        const exp = await db.run(
            "UPDATE shared_waitlist SET status = 'expired', updated_at = ? WHERE status = 'offered' AND expires_at IS NOT NULL AND expires_at <= ?",
            [nowStr, nowStr]
        );
        if (exp.changes) {
            result.offersExpired += exp.changes;
            // 顺位下一位
            const expired = await db.all("SELECT * FROM shared_waitlist WHERE status = 'expired' AND offered_at IS NOT NULL ORDER BY updated_at DESC LIMIT 20");
            for (const w of expired) await offerWaitlistForRange(w.account_id, w.start_at, w.end_at);
        }
    } catch (e) {
        logger.error('shared sweep error', e);
    } finally {
        sweeping = false;
    }
    return result;
}

let schedulerTimer = null;
function startScheduler(ms = 60000) {
    if (schedulerTimer) return schedulerTimer;
    // 启动时先跑一次（等 DB 就绪）
    setTimeout(() => { sweep(); }, 8000);
    schedulerTimer = setInterval(() => { sweep(); }, ms);
    if (schedulerTimer.unref) schedulerTimer.unref();
    return schedulerTimer;
}

/* =============================== 候补队列 =============================== */

async function offerWaitlistForRange(accountId, startAt, endAt) {
    const settings = await getSettings();
    const waiting = await db.all(
        `SELECT * FROM shared_waitlist WHERE account_id = ? AND status = 'waiting'
           AND start_at < ? AND end_at > ? ORDER BY created_at ASC, id ASC`,
        [accountId, endAt, startAt]
    );
    for (const w of waiting) {
        // 该候补时段内是否还有冲突
        const conflict = await db.get(
            `SELECT id FROM shared_bookings WHERE account_id = ? AND status IN ('booked','active') AND start_at < ? AND end_at > ? LIMIT 1`,
            [w.account_id, w.end_at, w.start_at]
        );
        if (conflict) continue;
        const already = await db.get("SELECT id FROM shared_waitlist WHERE id = ? AND status = 'waiting'", [w.id]);
        if (!already) continue;
        const now = new Date();
        const nowStr = nowLocalStr();
        const expiresAt = fmtLocal(new Date(now.getTime() + settings.waitlist_confirm_minutes * 60000));
        await db.run(
            "UPDATE shared_waitlist SET status = 'offered', offered_at = ?, expires_at = ?, updated_at = ? WHERE id = ? AND status = 'waiting'",
            [nowStr, expiresAt, nowStr, w.id]
        );
        try {
            const { createNotification } = require('../routes/notifications');
            await createNotification({
                userId: w.user_id,
                type: 'system',
                title: '共享号候补有位置了',
                content: `你候补的共享号时段（${fmtLocal(parseLocal(w.start_at)).slice(5, 16)} ~ ${fmtLocal(parseLocal(w.end_at)).slice(11, 16)}）已释放，请在 ${settings.waitlist_confirm_minutes} 分钟内确认，否则顺位给下一位。`,
                url: '/shared-accounts'
            });
        } catch (e) { logger.warn('[shared] notify waitlist failed', e.message); }
        break; // 一次只 offer 第一个候选人
    }
}

async function joinWaitlist(userId, { accountId, startAt, slotCount = 1 }) {
    const settings = await getSettings();
    const acc = await getAccountRow(accountId);
    if (!acc || acc.status !== 'active') throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    const start = parseLocal(startAt);
    if (!start) throw mkErr('BAD_SLOT', '时段格式不正确', 400);
    const aligned = alignSlot(start, settings);
    if (Math.abs(aligned.getTime() - start.getTime()) > 1000) throw mkErr('BAD_SLOT', '时段必须与时段网格对齐', 400);
    const n = clampInt(slotCount, 1, settings.max_continuous_slots, 1);
    const end = new Date(start.getTime() + n * settings.slot_minutes * 60000);
    if (end.getTime() < Date.now()) throw mkErr('SLOT_PAST', '不能候补已经过去的时段', 400);
    const dup = await db.get(
      `SELECT id FROM shared_waitlist WHERE account_id = ? AND user_id = ? AND status IN ('waiting','offered') AND start_at < ? AND end_at > ? LIMIT 1`,
      [accountId, userId, fmtLocal(end), fmtLocal(start)]
    );
    if (dup) throw mkErr('WAITLIST_STATE', '你已在该时段候补', 409);
    const now = nowLocalStr();
    const r = await db.run(
      `INSERT INTO shared_waitlist (account_id, user_id, start_at, end_at, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
      [accountId, userId, fmtLocal(start), fmtLocal(end), now, now]
    );
    return normalizeWaitlist(await db.get('SELECT * FROM shared_waitlist WHERE id = ?', [r.id]));
}

function normalizeWaitlist(row) {
    if (!row) return null;
    return {
        id: row.id, accountId: row.account_id, userId: row.user_id,
        startAt: row.start_at, endAt: row.end_at, status: row.status,
        offeredAt: row.offered_at || null, expiresAt: row.expires_at || null, createdAt: row.created_at
    };
}

async function cancelWaitlist(id, userId) {
    const w = await db.get('SELECT * FROM shared_waitlist WHERE id = ?', [id]);
    if (!w) throw mkErr('WAITLIST_NOT_FOUND', '候补记录不存在', 404);
    if (w.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '无权操作', 403);
    if (!['waiting', 'offered'].includes(w.status)) throw mkErr('WAITLIST_STATE', '当前候补状态不可取消', 409);
    await db.run("UPDATE shared_waitlist SET status = 'cancelled', updated_at = ? WHERE id = ?", [nowLocalStr(), id]);
    if (w.status === 'offered') await offerWaitlistForRange(w.account_id, w.start_at, w.end_at);
    return { id, status: 'cancelled' };
}

async function claimWaitlist(id, userId) {
    await sweep();
    const w = await db.get('SELECT * FROM shared_waitlist WHERE id = ?', [id]);
    if (!w) throw mkErr('WAITLIST_NOT_FOUND', '候补记录不存在', 404);
    if (w.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '无权操作', 403);
    if (w.status !== 'offered') throw mkErr('WAITLIST_STATE', '当前候补不可确认', 409);
    const settings = await getSettings();
    const start = parseLocal(w.start_at);
    const end = parseLocal(w.end_at);
    const slotCount = Math.max(1, Math.round((end.getTime() - start.getTime()) / (settings.slot_minutes * 60000)));
    const res = await createBooking({ userId, accountId: w.account_id, startAt: w.start_at, slotCount, viaWaitlist: true });
    await db.run("UPDATE shared_waitlist SET status = 'claimed', updated_at = ? WHERE id = ?", [nowLocalStr(), id]);
    return res;
}

/* =============================== 日历格 =============================== */

async function buildCalendar(accountId, { days = 3, userId = 0, from = null } = {}) {
    const settings = await getSettings();
    const acc = await getAccountRow(accountId);
    if (!acc || acc.status === 'archived') throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    const now = new Date();
    const baseDay = from ? startOfDay(parseLocal(from + ' 00:00:00')) : startOfDay(now);
    const totalSlots = Math.round(1440 / settings.slot_minutes);
    const slotMs = settings.slot_minutes * 60000;
    const rangeStart = fmtLocal(baseDay);
    const rangeEnd = fmtLocal(new Date(baseDay.getTime() + days * 86400000));
    const bookings = await db.all(
        `SELECT id, user_id, start_at, end_at, status FROM shared_bookings
         WHERE account_id = ? AND status IN ('booked','active') AND start_at < ? AND end_at > ?`,
        [accountId, rangeEnd, rangeStart]
    );
    const mine = userId ? await db.all(
        `SELECT b.id, b.account_id, a.name AS account_name, b.start_at, b.end_at FROM shared_bookings b
         LEFT JOIN shared_accounts a ON a.id = b.account_id
         WHERE b.user_id = ? AND b.status IN ('booked','active') AND b.start_at < ? AND b.end_at > ?`,
        [userId, rangeEnd, rangeStart]
    ) : [];
    const waitlistMine = userId ? await db.all(
        `SELECT id, start_at, end_at, status FROM shared_waitlist WHERE account_id = ? AND user_id = ? AND status IN ('waiting','offered') AND start_at < ? AND end_at > ?`,
        [accountId, userId, rangeEnd, rangeStart]
    ) : [];

    const out = [];
    for (let d = 0; d < days; d++) {
        const dayStart = new Date(baseDay.getTime() + d * 86400000);
        const dateStamp = toDateStamp(dayStart);
        const slots = [];
        for (let i = 0; i < totalSlots; i++) {
            const s = new Date(dayStart.getTime() + i * slotMs);
            const e = new Date(s.getTime() + slotMs);
            const sStr = fmtLocal(s), eStr = fmtLocal(e);
            let state = 'free';
            let bookingId = null;
            if (e.getTime() <= now.getTime()) state = 'past';
            else if (s.getTime() < now.getTime()) state = 'past';
            const hit = bookings.find(b => b.start_at < eStr && b.end_at > sStr);
            if (hit) {
                if (userId && hit.user_id === userId) { state = 'mine'; bookingId = hit.id; }
                else state = 'occupied';
            }
            if (state !== 'past' && waitlistMine.some(w => w.start_at < eStr && w.end_at > sStr)) {
                if (state === 'free') state = 'waitlisted';
            }
            slots.push({ start: sStr, end: eStr, state, bookingId, label: sStr.slice(11, 16) });
        }
        out.push({ date: dateStamp, label: `${dateStamp.slice(5)} 周${'日一二三四五六'[new Date(dateStamp + 'T00:00:00Z').getUTCDay()]}`, slots });
    }
    const conflicts = mine.map(b => ({ id: b.id, accountId: b.account_id, accountName: b.account_name || '', startAt: b.start_at, endAt: b.end_at }));
    return { account: publicAccount(acc), settings: publicSettings(settings), days: out, myOtherBookings: conflicts };
}

function publicSettings(s) {
    return {
        enabled: s.enabled,
        slot_minutes: s.slot_minutes,
        advance_days: s.advance_days,
        max_continuous_slots: s.max_continuous_slots,
        free_hours_per_day: s.free_hours_per_day,
        extra_price_per_hour: s.extra_price_per_hour,
        max_extra_hours_per_day: s.max_extra_hours_per_day,
        cancel_free_minutes: s.cancel_free_minutes,
        miss_grace_minutes: s.miss_grace_minutes,
        early_checkin_minutes: s.early_checkin_minutes,
        remind_minutes: s.remind_minutes,
        end_remind_minutes: s.end_remind_minutes,
        waitlist_confirm_minutes: s.waitlist_confirm_minutes,
        penalty_mode: s.penalty_mode,
        penalty_points: s.penalty_points,
        penalty_freeze_days: s.penalty_freeze_days,
        compensation_default: s.compensation_default,
        agreement_version: agreementVersion(s)
    };
}

async function getQuotaSummary(userId) {
    const settings = await getSettings();
    const today = toDateStamp(new Date());
    const rows = await dayUsage(userId, today);
    const usedSec = overlapSeconds(rows, today);
    return {
        date: today,
        freeSec: Math.round(settings.free_hours_per_day * 3600),
        usedSec,
        usedHours: round2(usedSec / 3600),
        freeHours: settings.free_hours_per_day,
        extraPricePerHour: settings.extra_price_per_hour,
        extraHours: round2(Math.max(0, usedSec - settings.free_hours_per_day * 3600) / 3600)
    };
}

/* =============================== 验证码代收（IMAP） =============================== */

function defaultWhitelist(account) {
    const raw = String(account.from_whitelist || '').trim();
    const base = ['microsoft.com', 'accountprotection.microsoft.com', 'microsoftonline.com', 'live.com', 'outlook.com', 'xbox.com', 'mojang.com', 'minecraft.net'];
    const extra = raw ? raw.split(/[,\s;]+/).map(s => s.trim().toLowerCase()).filter(Boolean) : [];
    return [...new Set([...extra, ...base])];
}

function fromAllowed(fromAddr, whitelist) {
    const addr = String(fromAddr || '').toLowerCase();
    const dom = addr.includes('@') ? addr.split('@').pop() : addr;
    return whitelist.some(w => dom === w || dom.endsWith('.' + w) || addr.includes(w));
}

function extractCode(text) {
    const t = String(text || '');
    const patterns = [
        /(?:code|代码|验证码|驗證碼|安全码)[^\d]{0,30}(\d{4,8})/i,
        /(\d{4,8})[^\d]{0,20}(?:code|代码|验证码|驗證碼)/i,
        /(?:is|为|為)\s*[:：]?\s*(\d{4,8})/i,
    ];
    for (const p of patterns) {
        const m = t.match(p);
        if (m) return m[1];
    }
    const any = t.match(/\b(\d{6,8})\b/);
    return any ? any[1] : null;
}

async function fetchLatestCodeFromImap(account, { windowMinutes = 15 } = {}) {
    const pass = decryptSecret(account.imap_pass);
    if (!pass) throw mkErr('CODE_NOT_CONFIGURED', '该共享号尚未配置 IMAP 授权码，请联系管理员', 400);
    const { ImapFlow } = require('imapflow');
    const { simpleParser } = require('mailparser');
    const client = new ImapFlow({
        host: account.imap_host || 'imap.exmail.qq.com',
        port: Number(account.imap_port) || 993,
        secure: true,
        auth: { user: account.imap_user || account.email, pass },
        logger: false,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 30000
    });
    const whitelist = defaultWhitelist(account);
    const since = new Date(Date.now() - windowMinutes * 60000);
    await client.connect();
    try {
        const lock = await client.getMailboxLock('INBOX');
        try {
            const found = await client.search({ since }, { uid: true });
            const uids = Array.isArray(found) ? found.slice(-15).reverse() : [];
            for (const uid of uids) {
                let msg;
                try { msg = await client.fetchOne(String(uid), { uid: true, source: true }, { uid: true }); } catch { continue; }
                if (!msg || !msg.source) continue;
                let parsed;
                try { parsed = await simpleParser(msg.source); } catch { continue; }
                const fromAddr = (parsed.from && parsed.from.value && parsed.from.value[0] && parsed.from.value[0].address) || '';
                if (!fromAllowed(fromAddr, whitelist)) continue;
                const text = String(parsed.text || '').replace(/\s+/g, ' ');
                const code = extractCode((parsed.subject || '') + ' ' + text);
                if (code) {
                    return {
                        code,
                        subject: String(parsed.subject || '').slice(0, 160),
                        from: fromAddr,
                        date: parsed.date ? parsed.date.toISOString() : null,
                        receivedAt: msg.internalDate ? new Date(msg.internalDate).toISOString() : null
                    };
                }
            }
            return null;
        } finally { lock.release(); }
    } finally {
        try { await client.logout(); } catch { try { client.close(); } catch {} }
    }
}

async function testImapConnection(account) {
    const pass = decryptSecret(account.imap_pass);
    if (!pass) throw mkErr('CODE_NOT_CONFIGURED', '尚未保存 IMAP 授权码', 400);
    const { ImapFlow } = require('imapflow');
    const client = new ImapFlow({
        host: account.imap_host || 'imap.exmail.qq.com',
        port: Number(account.imap_port) || 993,
        secure: true,
        auth: { user: account.imap_user || account.email, pass },
        logger: false,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000
    });
    const start = Date.now();
    await client.connect();
    try {
        const lock = await client.getMailboxLock('INBOX');
        try {
            const count = await client.search({}, { uid: true });
            return { ok: true, host: account.imap_host, mailbox: 'INBOX', messages: Array.isArray(count) ? count.length : 0, elapsedMs: Date.now() - start };
        } finally { lock.release(); }
    } finally {
        try { await client.logout(); } catch { try { client.close(); } catch {} }
    }
}

async function requestCode(bookingId, userId) {
    await sweep();
    const b = await getBookingRow(bookingId);
    if (!b) throw mkErr('BOOKING_NOT_FOUND', '预约不存在', 404);
    if (b.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '只有当前时段使用人可领取验证码', 403);
    if (b.status !== 'active') throw mkErr('NOT_ACTIVE', '请先签到开始使用后再领取验证码', 409);
    const settings = await getSettings();
    const acc = await getAccountRow(b.account_id);
    if (!acc) throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);

    const now = Date.now();
    const last = await db.get(
        "SELECT created_at FROM shared_code_requests WHERE booking_id = ? AND status IN ('found','not_found') ORDER BY id DESC LIMIT 1",
        [bookingId]
    );
    if (last) {
        const lastMs = parseLocal(last.created_at).getTime();
        if (now - lastMs < settings.code_interval_seconds * 1000) {
            throw mkErr('CODE_RATE_LIMIT', `领取过于频繁，请 ${settings.code_interval_seconds - Math.floor((now - lastMs) / 1000)} 秒后再试`, 429);
        }
    }
    const cnt = await db.get('SELECT COUNT(*) AS c FROM shared_code_requests WHERE booking_id = ?', [bookingId]);
    if (Number(cnt.c) >= settings.code_max_per_booking) throw mkErr('CODE_LIMIT', '本次预约领取验证码次数已达上限，请联系管理员', 429);

    const nowStr = nowLocalStr();
    let res = null, err = null;
    try {
        res = await fetchLatestCodeFromImap(acc, { windowMinutes: settings.code_window_minutes });
    } catch (e) {
        err = e;
    }
    const status = err ? 'error' : (res ? 'found' : 'not_found');
    await db.run(
        `INSERT INTO shared_code_requests (account_id, booking_id, user_id, status, code, subject, sender, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [accountIdOf(b), bookingId, userId, status,
         res ? res.code : '', res ? res.subject : '', res ? res.from : '',
         err ? String(err.message || err).slice(0, 300) : (res ? 'ok' : `最近 ${settings.code_window_minutes} 分钟内未找到新验证码邮件`), nowStr]
    );
    if (err) throw mkErr('CODE_FETCH_FAILED', '读取邮箱失败：' + String(err.message || err) + '（可联系 QQ 管理员协助）', 502);
    if (!res) {
        return { found: false, message: `最近 ${settings.code_window_minutes} 分钟内没有收到新的验证码邮件，请在游戏内触发验证码后 10 秒再试`, accountName: acc.name };
    }
    await db.run('UPDATE shared_accounts SET last_code_at = ? WHERE id = ?', [nowStr, acc.id]);
    return { found: true, code: res.code, subject: res.subject, from: res.from, date: res.date, accountName: acc.name };
}
function accountIdOf(b) { return b.account_id; }

/* =============================== 事故申报 =============================== */

async function createIncident(userId, { accountId, bookingId, type, description, evidenceUrls }) {
    const desc = String(description || '').trim();
    if (desc.length < 5) throw mkErr('VALIDATION_ERROR', '请填写事故经过（至少 5 个字）', 400);
    const settings = await getSettings();
    const acc = await getAccountRow(accountId);
    if (!acc) throw mkErr('ACCOUNT_NOT_FOUND', '共享号不存在', 404);
    let bid = bookingId ? Number(bookingId) : null;
    if (bid) {
        const b = await getBookingRow(bid);
        if (!b || b.user_id !== userId) throw mkErr('BOOKING_FORBIDDEN', '无权引用该预约', 403);
    }
    const urls = Array.isArray(evidenceUrls) ? evidenceUrls.map(u => String(u).slice(0, 500)).slice(0, 10) : [];
    const now = nowLocalStr();
    const r = await db.run(
        `INSERT INTO shared_incidents (account_id, booking_id, user_id, type, description, evidence_urls, status, compensation_default, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?)`,
        [acc.id, bid, userId, String(type || 'other').slice(0, 30), desc.slice(0, 2000), JSON.stringify(urls), settings.compensation_default, now]
    );
    return normalizeIncident(await db.get('SELECT * FROM shared_incidents WHERE id = ?', [r.id]));
}
function normalizeIncident(row) {
    if (!row) return null;
    let urls = [];
    try { urls = JSON.parse(row.evidence_urls || '[]'); } catch {}
    return {
        id: row.id, accountId: row.account_id, bookingId: row.booking_id, userId: row.user_id,
        type: row.type, description: row.description, evidenceUrls: urls, status: row.status,
        compensationAmount: row.compensation_amount == null ? null : Number(row.compensation_amount),
        compensationDefault: Number(row.compensation_default || 0),
        resolutionNote: row.resolution_note || '', resolvedBy: row.resolved_by || null, resolvedAt: row.resolved_at || null,
        createdAt: row.created_at
    };
}
async function resolveIncident(id, actorId, { status, compensationAmount, resolutionNote }) {
    const row = await db.get('SELECT * FROM shared_incidents WHERE id = ?', [id]);
    if (!row) throw mkErr('INCIDENT_NOT_FOUND', '事故申报不存在', 404);
    const st = ['open', 'accepted', 'rejected', 'compensated'].includes(status) ? status : null;
    if (!st) throw mkErr('VALIDATION_ERROR', '状态不正确', 400);
    const now = nowLocalStr();
    const comp = st === 'compensated' ? round2(Math.max(0, Number(compensationAmount == null ? row.compensation_default : compensationAmount))) : null;
    await db.run(
        'UPDATE shared_incidents SET status = ?, compensation_amount = ?, resolution_note = ?, resolved_by = ?, resolved_at = ? WHERE id = ?',
        [st, comp, String(resolutionNote || '').slice(0, 500), actorId || 0, now, id]
    );
    try {
        const { createNotification } = require('../routes/notifications');
        await createNotification({
            userId: row.user_id, type: 'system',
            title: '共享号事故申报已处理',
            content: `你的共享号事故申报（#${id}）处理结果：${st}${comp != null ? `，赔付金额 ¥${comp}` : ''}${resolutionNote ? '，说明：' + resolutionNote : ''}`,
            url: '/shared-accounts'
        });
    } catch (e) { logger.warn('[shared] notify incident failed', e.message); }
    return normalizeIncident(await db.get('SELECT * FROM shared_incidents WHERE id = ?', [id]));
}

/* =============================== 共享号管理端调度 =============================== */

async function adminForceStatus(bookingId, actorId, action) {
    const b = await getBookingRow(bookingId);
    if (!b) throw mkErr('BOOKING_NOT_FOUND', '预约不存在', 404);
    const nowStr = nowLocalStr();
    if (action === 'cancel') {
        await db.run("UPDATE shared_bookings SET status = 'cancelled', cancelled_at = ?, cancel_reason = ?, updated_at = ? WHERE id = ?", [nowStr, '管理员取消', nowStr, bookingId]);
        await offerWaitlistForRange(b.account_id, b.start_at, b.end_at);
    } else if (action === 'done') {
        if (b.status !== 'active') throw mkErr('BOOKING_STATE', '只有进行中的预约才能标记完成', 409);
        await db.run("UPDATE shared_bookings SET status = 'done', ended_at = ?, updated_at = ? WHERE id = ?", [nowStr, nowStr, bookingId]);
        await offerWaitlistForRange(b.account_id, nowStr, b.end_at);
    } else if (action === 'missed') {
        if (b.status !== 'booked') throw mkErr('BOOKING_STATE', '只有待开始的预约才能标记爽约', 409);
        await db.run("UPDATE shared_bookings SET status = 'missed', updated_at = ? WHERE id = ?", [nowStr, bookingId]);
        const settings = await getSettings();
        await applyMissPenalty(b.user_id, b, settings, '管理员标记爽约');
        await offerWaitlistForRange(b.account_id, b.start_at, b.end_at);
    } else {
        throw mkErr('VALIDATION_ERROR', '未知操作', 400);
    }
    return normalizeBooking(await getBookingRow(bookingId));
}

module.exports = {
    AGREEMENT_VERSION,
    SETTING_DEFAULTS,
    CODE_STATUS,
    mkErr,
    fmtLocal, nowLocalStr, parseLocal, alignSlot, toDateStamp, startOfDay, addDays, round2, TZ_OFFSET_MINUTES,
    encryptSecret, decryptSecret, maskSecret,
    getSettings, setSettings, publicSettings,
    normalizeSettings,
    listAccounts, getAccountRow, createAccount, updateAccount, deleteAccount,
    publicAccount, adminAccount,
    agreementText, agreementVersion, hasSignedAgreement, signAgreement,
    getFreezeInfo, applyMissPenalty, reverseCreditEvent,
    dayUsage, quotaFor, getQuotaSummary,
    normalizeBooking, listUserBookings, createBooking, cancelBooking, checkinBooking, endBooking,
    sweep, startScheduler,
    joinWaitlist, cancelWaitlist, claimWaitlist, normalizeWaitlist, offerWaitlistForRange,
    buildCalendar,
    fetchLatestCodeFromImap, testImapConnection, requestCode, extractCode,
    createIncident, normalizeIncident, resolveIncident,
    adminForceStatus
};
