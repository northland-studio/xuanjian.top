/**
 * 公会成员判定（唯一来源）
 *
 * 口径（与 routes/oauth.js 旧实现完全一致）：
 *   - 非系统账号（level >= 0）
 *   - 未被冻结
 *   - 已绑定游戏 ID
 *
 * 启动器门禁、OAuth /member、CDN 鉴权全部走这里，避免多处判定口径漂移。
 */

function isMember(user) {
    if (!user) return false;
    if (user.is_frozen) return false;
    if (Number(user.level) < 0) return false;
    return Boolean(user.game_id && String(user.game_id).trim());
}

/**
 * 非成员原因，供客户端给出可读提示
 * frozen / no_game_id / not_member / ok
 */
function memberReason(user) {
    if (isMember(user)) return 'ok';
    if (!user) return 'not_found';
    if (user.is_frozen) return 'frozen';
    if (Number(user.level) < 0) return 'not_member';
    if (!user.game_id || !String(user.game_id).trim()) return 'no_game_id';
    return 'not_member';
}

module.exports = { isMember, memberReason };
