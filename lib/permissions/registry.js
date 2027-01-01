/**
 * 权限注册表（唯一权威来源）
 *
 * 设计要点（见《xuanjian.top 权限组体系升级》）：
 *  - 权限名 = `模块.资源.操作`，**全部由代码注册**；数据库只持久化同步结果。
 *  - 不允许单用户直接授权/拒绝：有效权限 = 该用户唯一角色的全部权限（系统账号除外）；不再有 Level 基础权限。
 *  - 只有真实存在后端鉴权点的权限才会被注册；尚未接入的模块以 DISABLED 占位，不参与有效权限计算、不可分配。
 *  - 该文件不依赖数据库（纯数据 + 少量文件探测），可被迁移脚本、测试脚本直接 require。
 */
const fs = require('fs');
const path = require('path');

/** 模块定义：module → 展示名（权限中心按模块分组展示） */
const MODULES = {
    member: '成员资格',
    admin: '管理后台',
    wiki: 'Wiki',
    gis: 'GIS 地图',
    market: '公会集市',
    announcement: '公告',
    content: '内容',
    economy: '贡献点经济',
    packs: '整合包仓库',
    live: '直播间',
    shared: '公会共享号'
};

/** 可选模块：只有当对应路由文件真实存在（即鉴权点已落地）时才 ACTIVE，避免注册“虚假权限” */
const OPTIONAL_MODULE_FILES = {
    gis: '../../routes/gis.js',
    live: '../../routes/live.js',
    shared: '../../routes/shared.js'
};

function moduleAvailable(moduleName) {
    const rel = OPTIONAL_MODULE_FILES[moduleName];
    if (!rel) return true;
    try {
        return fs.existsSync(path.join(__dirname, rel));
    } catch (e) {
        return false;
    }
}

/**
 * 权限注册表
 *  - level1: true 表示 Level 1 管理员基础权限（保留现有全部管理能力）
 *  - protected: true 表示核心权限，只有 Level 2 能把该权限授予角色（普通权限管理员不能突破）
 *  - status: ACTIVE 参与计算；DISABLED 仅保留历史、不参与计算、不可分配
 *  - wiredBy: 真实后端鉴权点位置（供盘点与审计核对；不允许留空）
 */
const PERMISSIONS = [
    // ============ 管理后台 / 用户管理 ============
    {
        key: 'admin.dashboard.view', module: 'admin', resource: 'dashboard', action: 'view',
        description: '查看管理后台数据看板', level1: true, wiredBy: 'routes/admin.js GET /api/admin/dashboard'
    },
    {
        key: 'admin.statistics.view', module: 'admin', resource: 'statistics', action: 'view',
        description: '查看站点统计接口', level1: true, wiredBy: 'routes/admin.js GET /api/admin/statistics'
    },
    {
        key: 'admin.users.view', module: 'admin', resource: 'users', action: 'view',
        description: '查看用户管理数据与用户权限溯源', level1: true, wiredBy: 'routes/admin.js GET /api/admin/users'
    },
    {
        key: 'admin.users.edit', module: 'admin', resource: 'users', action: 'edit',
        description: '修改用户资料（昵称/邮箱/密码）', level1: true, wiredBy: 'routes/admin.js PUT /api/admin/users/:id'
    },
    {
        key: 'admin.posts.moderate', module: 'admin', resource: 'posts', action: 'moderate',
        description: '查看全站内容并置顶/取消置顶', level1: true, wiredBy: 'routes/admin.js GET/PUT /api/admin/posts*'
    },
    {
        key: 'admin.theme.manage', module: 'admin', resource: 'theme', action: 'manage',
        description: '切换站点主题', level1: true, wiredBy: 'routes/admin.js PUT /api/admin/theme'
    },
    {
        key: 'admin.permissions.manage', module: 'admin', resource: 'permissions', action: 'manage',
        description: '权限管理员：管理角色、角色权限、成员与审计（权限中心）', protected: true,
        wiredBy: 'routes/permissions.js 全部管理接口'
    },
    {
        key: 'admin.permissions.view', module: 'admin', resource: 'permissions', action: 'view',
        description: '查看权限中心（角色/权限/审计只读；Level 1 基础权限）', level1: true,
        wiredBy: 'routes/permissions.js GET 接口'
    },

    // ============ Wiki ============
    {
        key: 'wiki.access', module: 'wiki', resource: 'wiki', action: 'access',
        description: '进入 Wiki 管理/审核（查看管理数据、待审队列）', level1: true, wiredBy: 'routes/wiki.js GET /api/wiki/admin/* /stats /submissions*'
    },
    {
        key: 'wiki.page.create', module: 'wiki', resource: 'page', action: 'create',
        description: '直接创建并发布 Wiki 页面（跳过投稿审核）', level1: true, wiredBy: 'routes/wiki.js POST /api/wiki'
    },
    {
        key: 'wiki.page.edit', module: 'wiki', resource: 'page', action: 'edit',
        description: '直接编辑并保存 Wiki 页面（无需审核）', level1: true, wiredBy: 'routes/wiki.js PUT /api/wiki/:id'
    },
    {
        key: 'wiki.page.delete', module: 'wiki', resource: 'page', action: 'delete',
        description: '彻底删除 Wiki 页面（含版本与内链）', protected: true, wiredBy: 'routes/wiki.js DELETE /api/wiki/:id'
    },
    {
        key: 'wiki.page.review', module: 'wiki', resource: 'page', action: 'review',
        description: '审核 Wiki 投稿（通过/驳回/补发奖励）与发布/归档/恢复页面', level1: true,
        wiredBy: 'routes/wiki.js /submissions/:id/* /:id/publish|archive|restore'
    },
    {
        key: 'wiki.category.manage', module: 'wiki', resource: 'category', action: 'manage',
        description: '新建/编辑 Wiki 分类', level1: true, wiredBy: 'routes/wiki.js POST/PUT /api/wiki/categories'
    },
    {
        key: 'wiki.category.delete', module: 'wiki', resource: 'category', action: 'delete',
        description: '删除 Wiki 分类（超级管理员专用）', protected: true, wiredBy: 'routes/wiki.js DELETE /api/wiki/categories/:id'
    },
    {
        key: 'wiki.revision.restore', module: 'wiki', resource: 'revision', action: 'restore',
        description: '恢复 Wiki 历史版本', level1: true, wiredBy: 'routes/wiki.js POST /api/wiki/:id/revisions/:rid/restore'
    },
    {
        key: 'wiki.review.config', module: 'wiki', resource: 'review', action: 'config',
        description: '配置 Wiki 自动审核（GLM）参数', level1: true, wiredBy: 'routes/wiki.js /review-config*'
    },

    // ============ 公告 ============
    {
        key: 'announcement.create', module: 'announcement', resource: 'announcement', action: 'create',
        description: '创建公告', level1: true, wiredBy: 'routes/admin.js POST /api/admin/announcements'
    },
    {
        key: 'announcement.edit', module: 'announcement', resource: 'announcement', action: 'edit',
        description: '编辑公告', level1: true, wiredBy: 'routes/admin.js PUT /api/admin/announcements/:id'
    },
    {
        key: 'announcement.publish', module: 'announcement', resource: 'announcement', action: 'publish',
        description: '发布/上线公告（isActive 置为真）', level1: true, wiredBy: 'routes/admin.js PUT /api/admin/announcements/:id (isActive)'
    },
    {
        key: 'announcement.delete', module: 'announcement', resource: 'announcement', action: 'delete',
        description: '删除公告', level1: true, wiredBy: 'routes/admin.js DELETE /api/admin/announcements/:id'
    },
    {
        key: 'content.daily.publish', module: 'content', resource: 'daily', action: 'publish',
        description: '发布/编辑公会日报（无需 Level 1，用于外会官号等特殊角色）', level1: true,
        wiredBy: 'routes/posts.js POST /api/posts (type=daily)'
    },

    // ============ 贡献点经济 ============
    {
        key: 'economy.contribution_points.access', module: 'economy', resource: 'contribution_points', action: 'access',
        description: '贡献点账户准入：查看自己的余额与流水（经济成员角色授予，与 Level 无关）',
        wiredBy: 'routes/contributions.js GET /api/contributions/logs + economyGate'
    },
    {
        key: 'economy.contribution_points.earn', module: 'economy', resource: 'contribution_points', action: 'earn',
        description: '获取贡献点（签到/任务等，需同时具备 access）',
        wiredBy: 'economyGate + routes/contributions.js'
    },
    {
        key: 'economy.contribution_points.spend', module: 'economy', resource: 'contribution_points', action: 'spend',
        description: '消费贡献点（商城/头衔/集市等，需同时具备 access）',
        wiredBy: 'economyGate'
    },
    {
        key: 'economy.contribution_points.transfer', module: 'economy', resource: 'contribution_points', action: 'transfer',
        description: '转账贡献点（需同时具备 access）',
        wiredBy: 'routes/contributions.js POST /api/contributions/transfer'
    },
    {
        key: 'economy.contribution_points.manage', module: 'economy', resource: 'contribution_points', action: 'manage',
        description: '全局经济管理：查看所有账户流水、人工调整贡献点（不赋予其它模块权限）', protected: true,
        wiredBy: 'routes/contributions.js PUT /api/contributions/admin/:userId + adminOrPermission 读接口'
    },

    // ============ GIS（由 gis-platform 路由接入；文件不存在时自动 DISABLED） ============
    {
        key: 'gis.access', module: 'gis', resource: 'gis', action: 'access',
        description: '进入 GIS 管理与查看管理数据', wiredBy: 'routes/gis.js'
    },
    {
        key: 'gis.submit', module: 'gis', resource: 'gis', action: 'submit',
        description: '提交 GIS 草稿数据（模组/网页上传）', wiredBy: 'routes/gis.js'
    },
    {
        key: 'gis.road.edit', module: 'gis', resource: 'road', action: 'edit',
        description: '编辑 GIS 道路', wiredBy: 'routes/gis.js'
    },
    {
        key: 'gis.district.edit', module: 'gis', resource: 'district', action: 'edit',
        description: '编辑 GIS 城区', wiredBy: 'routes/gis.js'
    },
    {
        key: 'gis.object.review', module: 'gis', resource: 'object', action: 'review',
        description: '审核 GIS 提交与发布', wiredBy: 'routes/gis.js'
    },
    {
        key: 'gis.admin', module: 'gis', resource: 'gis', action: 'admin',
        description: 'GIS 全局管理（世界注册、地形、快照、配置）', level1: true, wiredBy: 'routes/gis.js'
    },

    // ============ 公会集市（已注册，待 market.js 释放后接入 → 届时改 status） ============
    {
        key: 'market.access', module: 'market', resource: 'market', action: 'access',
        description: '进入集市管理与商家经营后台', wiredBy: 'routes/market.js /api/market/merchant/**（商家经营后台）'
    },
    {
        key: 'market.product.review', module: 'market', resource: 'product', action: 'review',
        description: '审核集市店铺/商品上架', wiredBy: 'routes/market.js GET /api/market/admin/stores + POST /admin/stores/:id/review'
    },
    {
        key: 'market.shop.manage', module: 'market', resource: 'shop', action: 'manage',
        description: '集市店铺管理（状态/分类/配置）', wiredBy: 'routes/market.js POST /admin/stores/:id/status + /admin/categories* + /admin/audit + /admin/jobs/run + /admin/notify/*'
    },
    {
        key: 'market.order.manage', module: 'market', resource: 'order', action: 'manage',
        description: '集市订单管理（人工退款/核销异常）', wiredBy: 'routes/market.js GET /api/market/admin/orders + POST /admin/orders/:id/refund + /admin/archives'
    },
    {
        key: 'market.dispute.manage', module: 'market', resource: 'dispute', action: 'manage',
        description: '集市争议裁决', wiredBy: 'routes/market.js GET /api/market/admin/disputes + POST /admin/disputes/:id/resolve'
    },
    {
        key: 'market.finance.manage', module: 'market', resource: 'finance', action: 'manage',
        description: '集市财政分户账、费率税务与人工调账', wiredBy: 'routes/market.js /api/market/admin/config* + /admin/finance* + /admin/reconcile'
    },

    // ============ 整合包仓库 ============
    {
        key: 'packs.upload', module: 'packs', resource: 'pack', action: 'upload',
        description: '提交整合包与整合包版本（提交后进入待审核队列）', level1: true,
        wiredBy: 'routes/packs.js POST /api/packs + POST /api/packs/:id/versions + routes/upload.js POST /api/upload/pack-token'
    },
    {
        key: 'packs.publish_direct', module: 'packs', resource: 'pack', action: 'publish_direct',
        description: '上传整合包/版本免审核直接发布', level1: true,
        wiredBy: 'routes/packs.js POST /api/packs + POST /api/packs/:id/versions（status 直出 published）'
    },
    {
        key: 'packs.review', module: 'packs', resource: 'pack', action: 'review',
        description: '审核整合包与版本的上架/驳回', level1: true,
        wiredBy: 'routes/packs.js GET /api/packs/admin/queue + POST /api/packs/admin/:id/review + /admin/versions/:id/review'
    },
    {
        key: 'packs.manage', module: 'packs', resource: 'pack', action: 'manage',
        description: '整合包全量管理（编辑任意包、下架、置顶、发布启动器清单）', level1: true,
        wiredBy: 'routes/packs.js PUT/DELETE /api/packs/:id + GET /api/packs/admin/index/preview + POST /api/packs/admin/index/publish'
    },

    // ============ 直播间 ============
    {
        key: 'live.manage', module: 'live', resource: 'stream', action: 'manage',
        description: '直播间管理：修改标题/简介/封面/试看时长、开播与下播、轮换推流码、转码与画质限制', level1: true,
        wiredBy: 'routes/live.js GET/PUT /api/live/admin/settings + POST /api/live/admin/streams* + POST /api/live/admin/streams/:id/start|stop'
    },
    {
        key: 'live.chat.moderate', module: 'live', resource: 'chat', action: 'moderate',
        description: '弹幕/聊天室管理：删除弹幕、禁言、踢出直播间、解禁', level1: true,
        wiredBy: 'routes/live.js GET /api/live/admin/messages + DELETE /api/live/admin/messages/:id + POST /api/live/admin/ban|kick|unban'
    },
    {
        key: 'live.broadcast', module: 'live', resource: 'stream', action: 'broadcast',
        description: '作为主播推流（获取推流码并开播；预留多人播）', level1: false,
        wiredBy: 'routes/live.js POST /api/live/admin/streams/:id/start（owner 或 live.broadcast）'
    },
    // ============ 成员资格 / 角色入口 / 贡献点调整 / Wiki 地点 ============
    {
        key: 'member.access', module: 'member', resource: 'guild', action: 'access',
        description: '公会成员资格：拥有该权限即视为公会正式成员（可参与公会身份相关业务，如启动器会员权益与 CDN 会员下载）',
        level1: true, wiredBy: 'lib/member.js isMember()（由 routes/oauth.js / routes/launcher-api.js / routes/cdn.js 调用）'
    },
    {
        key: 'admin.enter', module: 'admin', resource: 'console', action: 'enter',
        description: '进入管理后台并调用后台管理接口（原「Level 1 管理员」的入口权限；管理员与超级管理员默认拥有）',
        level1: true, wiredBy: 'lib/permissions/middleware.js adminOnly() / 各路由 adminMiddleware'
    },
    {
        key: 'admin.super', module: 'admin', resource: 'console', action: 'super',
        description: '超级管理员权限：授予/调整核心权限节点、修改系统角色、调整任意后台配置（原「Level 2」能力边界）',
        level1: false, protected: true, wiredBy: 'lib/permissions/middleware.js superAdminOnly() / requireLevel(2)'
    },
    {
        key: 'admin.users.role', module: 'admin', resource: 'users', action: 'role',
        description: '调整用户角色：为单个用户分配或更换所属角色（一个用户同一时间只能属于一个角色，变更时同步角色层级）',
        level1: false, protected: true, wiredBy: 'routes/admin.js PUT /api/admin/users/:id/role'
    },
    {
        key: 'economy.contribution_points.adjust', module: 'economy', resource: 'contribution_points', action: 'adjust',
        description: '人工调整用户贡献点：按两位小数给予或扣除贡献点，必须填写理由并写入贡献点流水（同时进入成员档案）',
        level1: false, wiredBy: 'routes/contributions.js POST /api/contributions/admin/adjust'
    },
    {
        key: 'wiki.place.manage', module: 'wiki', resource: 'place', action: 'manage',
        description: '维护 Wiki 地点库：新建、编辑、删除可在 Wiki 正文中内嵌引用的地点（坐标取自 GIS 地图）',
        level1: false, wiredBy: 'routes/wiki.js GET/POST/PUT/DELETE /api/wiki/places*'
    },
    // ============ 公会共享号（仅公会成员/管理员/超级管理员，外会角色不开放） ============
    {
        key: 'shared.access', module: 'shared', resource: 'account', action: 'access',
        description: '使用公会共享号：查看共享号列表与时段、签署电子协议、预约/候补/签到/结束时段、领取登录验证码、提交事故申报',
        level1: true, wiredBy: 'routes/shared.js GET /api/shared/* + POST /api/shared/bookings|code|incidents'
    },
    {
        key: 'shared.manage', module: 'shared', resource: 'account', action: 'manage',
        description: '管理共享号台账与预约：新建/编辑/停用共享号、配置邮箱 IMAP 凭证并测试连通、修改时段与配额价格/爽约惩罚/取码窗口等设置、管理全部预约',
        level1: true, wiredBy: 'routes/shared.js GET/POST/PUT/DELETE /api/shared/admin/accounts* + PUT /api/shared/admin/settings'
    },
    {
        key: 'shared.review', module: 'shared', resource: 'incident', action: 'review',
        description: '处理共享号事故申报与信用记录：审核事故赔付金额、撤销爽约惩罚（退回贡献点或解除冻结）、查看验证码取码审计',
        level1: true, wiredBy: 'routes/shared.js PUT /api/shared/admin/incidents/:id|credit-events/:id/reverse'
    }
];

const PERMISSION_MAP = new Map(PERMISSIONS.map(p => [p.key, p]));

/** 兼容：GIS 等可选模块路由文件不存在时，其权限自动降级为 DISABLED */
for (const p of PERMISSIONS) {
    if (!p.status && p.module && OPTIONAL_MODULE_FILES[p.module] && !moduleAvailable(p.module)) {
        p.status = 'DISABLED';
    }
    if (!p.status) p.status = 'ACTIVE';
}

/** 角色层级（兼容旧数值语义，仅用于 users.level 派生字段与展示，不再参与授权） */
const ROLE_TIER = { super_admin: 2, admin: 1, guild_member: 0, external: 0 };

/**
 * 角色模板（只保留 4 个内置角色；系统角色由 schema.syncSystemRoles 按模板建库）
 * 一个用户同一时间只能属于一个角色；角色权限即该用户的全部权限（系统账号除外）。
 *  - guild_member 公会成员：外会成员之外的正式成员，可参与贡献点相关业务
 *  - external    外会：只能使用 GIS 读取/提交与整合包投稿，无贡献点业务、无成员资格
 *  - admin       管理员：原 Level 1 管理员的全部基础权限 + 成员资格 + 后台入口
 *  - super_admin 超级管理员：全部已注册权限
 */
const ADMIN_BASE_KEYS = PERMISSIONS.filter(p => p.level1 && p.status === 'ACTIVE').map(p => p.key);
const GUILD_MEMBER_KEYS = [
    'member.access',
    'economy.contribution_points.access', 'economy.contribution_points.earn',
    'economy.contribution_points.spend', 'economy.contribution_points.transfer',
    'gis.access', 'gis.submit', 'packs.upload',
    'shared.access'
];
const EXTERNAL_KEYS = ['gis.access', 'gis.submit', 'packs.upload'];
const ROLE_TEMPLATES = [
    {
        key: 'guild_member', name: '公会成员', scope: 'global', module: null,
        description: '公会正式成员：拥有成员资格（member.access），可参与贡献点相关业务（查看余额流水、获取、消费、转账）',
        permissions: GUILD_MEMBER_KEYS
    },
    {
        key: 'external', name: '外会', scope: 'global', module: null,
        description: '外会成员：可使用 GIS 地图与整合包投稿，无贡献点相关业务与公会成员资格',
        permissions: EXTERNAL_KEYS
    },
    {
        key: 'admin', name: '管理员', scope: 'global', module: null,
        description: '管理员：原 Level 1 管理员的全部基础权限 + 成员资格 + 管理后台入口（admin.enter）',
        permissions: ADMIN_BASE_KEYS
    },
    {
        key: 'super_admin', name: '超级管理员', scope: 'global', module: null,
        description: '超级管理员：拥有全部已注册权限（含核心权限授予、系统角色管理与后台全部配置）',
        permissions: PERMISSIONS.filter(p => p.status === 'ACTIVE').map(p => p.key)
    }
];

/** 角色 key → 兼容层级数值（用于派生 users.level）；未知角色返回 null */
function levelOfRoleKey(key) {
    return Object.prototype.hasOwnProperty.call(ROLE_TIER, key) ? ROLE_TIER[key] : null;
}

function getDefinition(key) {
    return PERMISSION_MAP.get(key) || null;
}

function isRegistered(key) {
    return PERMISSION_MAP.has(key);
}

function isActive(key) {
    const p = PERMISSION_MAP.get(key);
    return !!p && p.status === 'ACTIVE';
}

function isProtected(key) {
    const p = PERMISSION_MAP.get(key);
    return !!p && !!p.protected;
}

function listActivePermissions() {
    return PERMISSIONS.filter(p => p.status === 'ACTIVE');
}

function listActiveKeys() {
    return listActivePermissions().map(p => p.key);
}

function getTemplate(key) {
    return ROLE_TEMPLATES.find(t => t.key === key) || null;
}

function permissionsOfModule(moduleName) {
    return listActivePermissions().filter(p => p.module === moduleName);
}

module.exports = {
    MODULES,
    PERMISSIONS,
    ROLE_TEMPLATES,
    getDefinition,
    isRegistered,
    isActive,
    isProtected,
    listActivePermissions,
    listActiveKeys,
    getTemplate,
    permissionsOfModule,
    moduleAvailable,
    ROLE_TIER,
    levelOfRoleKey
};
