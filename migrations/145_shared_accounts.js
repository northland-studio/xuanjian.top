/**
 * 145 公会共享号预约系统
 * 表：
 *  - shared_accounts        共享号台账（IMAP 凭证 AES-256-GCM 加密保存）
 *  - shared_settings        键值设置（时段/配额/惩罚/取码窗口/赔付默认值）
 *  - shared_bookings        时段预约（booked → active → done | cancelled | missed）
 *  - shared_waitlist        候补队列（waiting → offered → claimed | expired | cancelled）
 *  - shared_code_requests   验证码代收审计
 *  - shared_agreements      电子协议签署记录
 *  - shared_credit_events   爽约信用记录（扣贡献点 / 冻结使用）
 *  - shared_incidents       事故申报与赔付
 */
const lib = require('../lib/permissions/schema');

module.exports = {
    id: '145',
    name: 'shared_accounts',
    async up(db) {
        await db.exec(`
            CREATE TABLE IF NOT EXISTS shared_accounts (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL,
                email TEXT NOT NULL DEFAULT '',
                status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','maintenance','archived')),
                note TEXT NOT NULL DEFAULT '',
                sort INTEGER NOT NULL DEFAULT 0,
                imap_host TEXT NOT NULL DEFAULT 'imap.exmail.qq.com',
                imap_port INTEGER NOT NULL DEFAULT 993,
                imap_user TEXT NOT NULL DEFAULT '',
                imap_pass TEXT NOT NULL DEFAULT '',
                from_whitelist TEXT NOT NULL DEFAULT '',
                last_code_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shared_settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS shared_bookings (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                start_at TEXT NOT NULL,
                end_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'booked' CHECK (status IN ('booked','active','done','cancelled','missed')),
                extra_cost REAL NOT NULL DEFAULT 0,
                penalty_event_id INTEGER,
                checked_in_at TEXT,
                ended_at TEXT,
                cancelled_at TEXT,
                cancel_reason TEXT NOT NULL DEFAULT '',
                note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_bookings_account_time ON shared_bookings(account_id, start_at, end_at);
            CREATE INDEX IF NOT EXISTS idx_shared_bookings_user_time ON shared_bookings(user_id, start_at);
            CREATE INDEX IF NOT EXISTS idx_shared_bookings_status ON shared_bookings(status, start_at);

            CREATE TABLE IF NOT EXISTS shared_waitlist (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                start_at TEXT NOT NULL,
                end_at TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting','offered','claimed','expired','cancelled')),
                offered_at TEXT,
                expires_at TEXT,
                created_at TEXT NOT NULL,
                updated_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_waitlist_account ON shared_waitlist(account_id, status, start_at);
            CREATE INDEX IF NOT EXISTS idx_shared_waitlist_user ON shared_waitlist(user_id, status);

            CREATE TABLE IF NOT EXISTS shared_code_requests (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL,
                booking_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                status TEXT NOT NULL,
                code TEXT NOT NULL DEFAULT '',
                subject TEXT NOT NULL DEFAULT '',
                sender TEXT NOT NULL DEFAULT '',
                detail TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_code_requests_booking ON shared_code_requests(booking_id, id);
            CREATE INDEX IF NOT EXISTS idx_shared_code_requests_user ON shared_code_requests(user_id, id);

            CREATE TABLE IF NOT EXISTS shared_agreements (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                version TEXT NOT NULL,
                content TEXT NOT NULL,
                ip TEXT NOT NULL DEFAULT '',
                signed_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_agreements_user ON shared_agreements(user_id, version);

            CREATE TABLE IF NOT EXISTS shared_credit_events (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                user_id INTEGER NOT NULL,
                booking_id INTEGER,
                account_id INTEGER,
                kind TEXT NOT NULL,
                points REAL NOT NULL DEFAULT 0,
                freeze_until TEXT,
                reason TEXT NOT NULL DEFAULT '',
                contribution_log_id INTEGER,
                reversed INTEGER NOT NULL DEFAULT 0,
                reversed_at TEXT,
                reversed_by INTEGER,
                reverse_note TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_credit_events_user ON shared_credit_events(user_id, created_at);

            CREATE TABLE IF NOT EXISTS shared_incidents (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                account_id INTEGER NOT NULL,
                booking_id INTEGER,
                user_id INTEGER NOT NULL,
                type TEXT NOT NULL DEFAULT 'other',
                description TEXT NOT NULL,
                evidence_urls TEXT NOT NULL DEFAULT '[]',
                status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','accepted','rejected','compensated')),
                compensation_default REAL NOT NULL DEFAULT 89,
                compensation_amount REAL,
                resolution_note TEXT NOT NULL DEFAULT '',
                resolved_by INTEGER,
                resolved_at TEXT,
                created_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_shared_incidents_status ON shared_incidents(status, id);
        `);

        // 默认设置
        const now = new Date();
        const p = (n) => String(n).padStart(2, '0');
        const nowStr = `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())} ${p(now.getHours())}:${p(now.getMinutes())}:${p(now.getSeconds())}`;
        const defaults = {
            enabled: true, slot_minutes: 30, advance_days: 3, max_continuous_slots: 4,
            free_hours_per_day: 5, extra_price_per_hour: 20, max_extra_hours_per_day: 4,
            cancel_free_minutes: 30, miss_grace_minutes: 10, early_checkin_minutes: 5,
            waitlist_confirm_minutes: 10, penalty_mode: 'points', penalty_points: 10,
            penalty_freeze_days: 3, penalty_repeat_escalate: true, compensation_default: 89,
            code_window_minutes: 15, code_interval_seconds: 15, code_max_per_booking: 20
        };
        for (const [k, v] of Object.entries(defaults)) {
            await db.run('INSERT OR IGNORE INTO shared_settings (key, value, updated_at) VALUES (?, ?, ?)', [k, JSON.stringify(v), nowStr]);
        }

        // 通知表 type 约束扩展：在现有 CHECK 列表后追加 shared（保留各环境已有的全部类型）
        const notifSql = await db.get("SELECT sql FROM sqlite_master WHERE type='table' AND name='notifications'");
        if (notifSql && notifSql.sql) {
            const m = notifSql.sql.match(/CHECK\s*\(\s*type\s+IN\s*\(([^)]*)\)\s*\)/i);
            if (m) {
                const existing = m[1].split(',').map(s => s.trim().replace(/^'|'$/g, '')).filter(Boolean);
                const want = existing.slice();
                for (const extra of ['system', 'shared']) if (!want.includes(extra)) want.push(extra);
                if (want.length !== existing.length) {
                    const newCheck = 'CHECK (type IN (' + want.map(v => "'" + v + "'").join(', ') + '))';
                    let createSql = notifSql.sql.replace(m[0], newCheck);
                    createSql = createSql.replace(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:"notifications"|notifications)/i, 'CREATE TABLE notifications_new');
                    const tmpSql = await db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='notifications_new'");
                    if (tmpSql) await db.exec('DROP TABLE notifications_new');
                    await db.exec(createSql);
                    const cols = (await db.all('PRAGMA table_info(notifications)')).map(c => c.name);
                    const common = cols.filter(c => c !== 'id');
                    await db.exec(`INSERT INTO notifications_new (id, ${common.join(', ')}) SELECT id, ${common.join(', ')} FROM notifications`);
                    await db.exec('DROP TABLE notifications');
                    await db.exec('ALTER TABLE notifications_new RENAME TO notifications');
                }
            }
        }

        // 权限注册表同步（新增 shared 模块节点 + 角色模板更新）
        await lib.syncRegistry(db);
        await lib.syncSystemRoles(db);
        // syncSystemRoles 只给不存在的系统角色建权限，这里把模板新增的权限补到已有系统角色上
        // （guild_member / admin / super_admin 会获得 shared.*；外会 external 模板不含 shared，不会被授权）
        const registry = require('../lib/permissions/registry');
        for (const tpl of registry.ROLE_TEMPLATES) {
            const role = await db.get('SELECT id FROM permission_roles WHERE key = ? AND is_system = 1', [tpl.key]);
            if (!role) continue;
            for (const perm of tpl.permissions || []) {
                if (!registry.isRegistered(perm) || !registry.isActive(perm)) continue;
                await db.run(
                    `INSERT OR IGNORE INTO permission_role_permissions (role_id, permission_key, granted_by, created_at)
                     VALUES (?, ?, NULL, ?)`,
                    [role.id, perm, nowStr]
                );
            }
        }
    }
};
