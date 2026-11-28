/**
 * 127 — 账号来源（account_origin）
 *
 * 背景：网站注册要对「外会」开放（xbed 未来对外开赛），而当前 Level 0 的基础权限是
 * `gis.submit` + `gis.access`（见 lib/permissions/registry.js 的 LEVEL_BASE）。
 * 一旦对外开放，等于把 GIS 采集/同步接口开给全网。因此引入"账号来源"维度：
 *
 *   guild    —— 公会成员（默认；保留 Level 0 的 GIS 基础权限）
 *   external —— 外会（Level 0 基础权限为空：只能论坛发帖/评论/看 Wiki）
 *
 * 非破坏：
 *  - 只追加一列（NOT NULL DEFAULT 'guild'），存量 68 个账号全部自动落在 guild；
 *  - 不动 users.level，权限模型仍是「Level 基础权限 ∪ ACTIVE 角色权限」；
 *  - 管理员可在后台把某个账号在 guild / external 之间切换（PUT /api/admin/users/:id）。
 *
 * 幂等：PRAGMA table_info 判断后再 ALTER。
 */

const hasColumn = async (db, table, column) => {
    try {
        const cols = await db.all(`PRAGMA table_info(${table})`);
        return Array.isArray(cols) && cols.some(c => c && String(c.name) === column);
    } catch (e) {
        return false;
    }
};

module.exports = {
    id: 127,
    name: 'account_origin',
    async up(db) {
        if (!(await hasColumn(db, 'users', 'account_origin'))) {
            await db.run(`ALTER TABLE users ADD COLUMN account_origin TEXT NOT NULL DEFAULT 'guild'`);
        }
        await db.run(`CREATE INDEX IF NOT EXISTS idx_users_account_origin ON users(account_origin)`);
    }
};
