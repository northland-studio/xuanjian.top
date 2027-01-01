/**
 * 公会成员判定（唯一来源）
 *
 * 口径（权限节点化之后）：
 *   - 拥有 `member.access` 权限节点（由所属角色授予：公会成员 / 管理员 / 超级管理员默认拥有；外会与未分配角色没有）
 *   - 账号未被冻结、非系统账号（level < 0）
 *
 * 启动器门禁、OAuth、CDN 鉴权全部走这里，避免多处判定口径漂移。
 * 权限实时查库（lib/permissions/resolver），角色调整下一次请求立即生效。
 */
const perms = require('./permissions');

const MEMBER_PERMISSION = 'member.access';

/** 公会成员判定（异步：权限节点实时解析） */
async function isMember(user) {
    if (!user) return false;
    if (user.is_frozen) return false;
    if (Number(user.level) < 0) return false;
    const uid = Number(user.id || user.userId);
    if (!uid) return false;
    try {
        const ctx = await perms.resolveUser(uid);
        if (!ctx || ctx.frozen || ctx.isSystemAccount) return false;
        return ctx.permissionSet.has(MEMBER_PERMISSION);
    } catch (e) {
        return false;
    }
}

/**
 * 非成员原因，供客户端给出可读提示
 * frozen / no_game_id / not_member / ok / not_found
 */
async function memberReason(user) {
    if (!user) return 'not_found';
    if (user.is_frozen) return 'frozen';
    if (Number(user.level) < 0) return 'not_member';
    const uid = Number(user.id || user.userId);
    if (!uid) return 'not_found';
    try {
        const ctx = await perms.resolveUser(uid);
        if (!ctx) return 'not_found';
        if (ctx.frozen) return 'frozen';
        if (ctx.permissionSet.has(MEMBER_PERMISSION)) return 'ok';
        return ctx.permissionSet.has(MEMBER_PERMISSION) ? 'ok' : 'not_member';
    } catch (e) {
        return 'not_member';
    }
}

module.exports = { isMember, memberReason, MEMBER_PERMISSION };
