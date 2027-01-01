'use strict';
/**
 * 143 权限体系 · 角色单一化迁移
 *
 * 背景：
 *  - 权限不再按 users.level / account_origin 推导基础权限，改为「角色 → 权限节点」；
 *  - 一个用户同一时间只属于一个角色（唯一索引 permission_role_members(user_id)）；
 *  - 系统角色收敛为 4 个：super_admin / admin / guild_member / external；
 *  - 「公会成员」改为权限节点 member.access（lib/member.js），不再来自 game_id 绑定。
 *
 * 本迁移做四件事（幂等）：
 *  1) 同步权限定义与 4 个系统角色模板；
 *  2) 归档旧的系统模板角色（wiki_editor … pack_reviewer）与自定义角色（只留历史，不参与鉴权）；
 *  3) 清空全部成员关系，按原 level / account_origin 一次性分配唯一角色：
 *       level >= 2        → super_admin
 *       level == 1        → admin
 *       level == 0 公会   → guild_member
 *       level == 0 外会   → external
 *       level <  0        → 不分配（系统账号）
 *  4) users.level 与角色层级对齐（super_admin=2, admin=1, 其余=0；系统账号保持 -1）
 */
const registry = require('../lib/permissions/registry');
const schema = require('../lib/permissions/schema');

const NEW_KEYS = registry.ROLE_TEMPLATES.map(t => t.key);
const TIER_OF_ROLE = { super_admin: 2, admin: 1, guild_member: 0, external: 0 };

function roleKeyForUser(u) {
    const lvl = Number(u.level);
    if (lvl >= 2) return 'super_admin';
    if (lvl === 1) return 'admin';
    if (String(u.origin || 'guild') === 'guild') return 'guild_member';
    return 'external';
}

async function up(db) {
    const ts = schema.now();

    await schema.ensureSchema(db);
    await schema.syncRegistry(db);
    await schema.syncSystemRoles(db);

    const roles = await db.all('SELECT id, key, type, status FROM permission_roles');
    const byKey = new Map(roles.map(r => [r.key, r]));
    for (const k of NEW_KEYS) {
        if (!byKey.has(k)) throw new Error('143: 缺少系统角色 ' + k);
    }
    const roleIdOf = (k) => byKey.get(k).id;

    // 1) 归档旧角色 + 清空其成员关系
    let archived = 0;
    for (const r of roles) {
        if (NEW_KEYS.includes(r.key)) continue;
        if (r.status !== 'ARCHIVED') {
            await db.run(
                "UPDATE permission_roles SET status = 'ARCHIVED', archived_at = ?, updated_at = ? WHERE id = ?",
                [ts, ts, r.id]
            );
            archived++;
        }
        await db.run('DELETE FROM permission_role_members WHERE role_id = ?', [r.id]);
    }

    // 2) 全量重建成员关系（单角色）+ 对齐 level
    const users = await db.all("SELECT id, level, COALESCE(account_origin, 'guild') AS origin FROM users");
    const counts = { super_admin: 0, admin: 0, guild_member: 0, external: 0 };
    let assigned = 0;
    for (const u of users) {
        const lvl = Number(u.level);
        if (lvl < 0) {
            await db.run('DELETE FROM permission_role_members WHERE user_id = ?', [u.id]);
            continue;
        }
        const key = roleKeyForUser(u);
        await db.run('DELETE FROM permission_role_members WHERE user_id = ?', [u.id]);
        await db.run(
            'INSERT INTO permission_role_members (role_id, user_id, granted_by, created_at) VALUES (?, ?, NULL, ?)',
            [roleIdOf(key), u.id, ts]
        );
        const target = TIER_OF_ROLE[key];
        if (lvl !== target) await db.run('UPDATE users SET level = ? WHERE id = ?', [target, u.id]);
        counts[key]++;
        assigned++;
    }

    return { archived, assigned, counts, roles: NEW_KEYS };
}

module.exports = { id: '143', name: 'permissions-role-unify', up };
