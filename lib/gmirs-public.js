/**
 * GMIRS 档案的「公开形态」裁剪
 *
 * 背景（渗透报告 H-02 + SSG 泄漏）：/gmirs 的档案里含绑定邮箱、贡献点流水明细、
 * 处分记录与防伪验证码，原本可被任意匿名请求（`GET /api/gmirs/user/:id`）拿到，
 * 而且页面预取（lib/prefetch/members.js 的 loadGmirsHome）会把第一名成员的完整
 * 档案写进静态 HTML，等于匿名可见。
 *
 * 规则：非本人 + 非管理员 → 只保留身份展示字段与贡献点总额；
 *       邮箱 / 流水分组 / 处分 / 验证码 一律不下发。
 */

/** 裁剪为公开档案（结构与前端 archive 保持一致，前端用 masked 标记判断展示） */
function toPublicArchive(archive) {
    if (!archive || !archive.user) return null;
    const u = archive.user;
    return {
        user: {
            id: u.id,
            username: u.username,
            nickname: u.nickname,
            avatar: u.avatar,
            game_id: u.game_id,
            created_at: u.created_at,
            generation: u.generation || null,
            contribution: typeof u.contribution === 'number' ? u.contribution : Number(u.contribution ?? 0)
        },
        contribution: {
            balance: archive.contribution?.balance ?? Number(u.contribution ?? 0),
            groups: []
        },
        discipline: [],
        verify_code: null,
        masked: true
    };
}

module.exports = { toPublicArchive };
