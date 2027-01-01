# xuanjian.top 权限体系（单角色模型）

> 本版取代 2026-11-15 的「Level + 角色」双轨模型（`LEVEL_BASE` / 11 个模块模板 / 用户可挂多角色 / 必须 `game_id` 才是成员）。
> 自迁移 `143_permissions_role_unify` 起生效（2026-12-27 上线）。

## 1. 模型

最终有效权限 = **用户所属唯一 ACTIVE 角色的权限集合**（无 Level 基础权限、无多角色并集、无用户级直接授权）。

- **一个用户同一时间只属于一个角色**：`permission_role_members` 对 `user_id` 加唯一索引；加入新角色自动替换旧角色。
- **4 个内置系统角色（同时就是 4 个角色模板）**：

| 角色 key | 名称 | 权限 | 说明 |
|---|---|---|---|
| `guild_member` | 公会成员 | 9 项：`member.access`、`economy.contribution_points.access/earn/spend/transfer`、`gis.access`、`gis.submit`、`packs.upload`、`shared.access` | 参与贡献点经济、GIS/资源包投稿与共享号预约 |
| `external` | 外会 | 3 项：`gis.access`、`gis.submit`、`packs.upload` | 非公会成员，可浏览/投稿 GIS 与资源包，无贡献点业务，**不含任何 `shared.*` 节点**（共享号不对外会开放） |
| `admin` | 管理员 | 31 项：原 Level 1 基础权限快照 + `member.access` + `admin.enter` + `shared.access/manage/review` | 管理后台入口与各模块管理权限（含共享号管理） |
| `super_admin` | 超级管理员 | 55 项：全部 ACTIVE 权限 + `admin.super` | 可管理权限中心、删除类核心权限与角色配置 |

- **自定义角色仍可创建**（权限中心 → 角色 → 新建），作用域分为全局 / 模块；自定义角色与系统角色同等地参与计算，成员同样受「单角色」约束。
- **`users.level` 降级为派生兼容字段**：`super_admin → 2`、`admin → 1`、其他 → `0`、系统账号（Level < 0）保持 `-1`。角色变更时由 `syncUserLevel()` 同步；**不再用于任何授权判定**，仅用于旧接口/展示兼容。
- **权限节点**：名称 `模块.资源.操作`，全部由 `lib/permissions/registry.js` 注册，管理员不可自创权限名；共 55 项 ACTIVE（迁移 145 新增 `shared` 模块 3 项）。
- **实时计算**：JWT 只做身份；每次受保护请求实时查库解析，角色/权限/状态/冻结变更下一次请求立即生效。
- **账号冻结**：`users.is_frozen` 语义保留；封禁后全部权限立即失效（403 `ACCOUNT_FROZEN`），不删除角色关系，解封自动恢复。

### 成员资格（原 `is_member` 字段）

`is_member` 布尔字段已取消，改为权限节点 **`member.access`**（`lib/member.js: MEMBER_PERMISSION`）：

- `isMember(user)` / `memberReason(user)` 统一解析权限后判定（`ok` / `frozen` / `not_member` / `not_found`）。
- 消费点：`routes/oauth.js`（`/verify`、`/userinfo` 返回 `permissions` 数组；`/member` 返回 `{ ok, permission:'member.access', granted, reason }`）、`routes/launcher-api.js`（profile 返回 `member: { permission:'member.access', granted, reason }`）、`routes/cdn.js`（`requireMember` 403 附 `permission` 与 `reason`）。
- 公会成员角色默认授予 `member.access`；取消成员资格 = 改角色为 `external` 或清空角色。

## 2. 权限节点（55 项 ACTIVE）

| 模块 | 节点 |
|---|---|
| 管理后台 `admin` | `admin.enter`（进入后台）、`admin.super`（核心/超管）、`admin.dashboard.view`、`admin.statistics.view`、`admin.users.view`、`admin.users.edit`、`admin.users.role`、`admin.posts.moderate`、`admin.theme.manage`、`admin.permissions.manage`、`admin.permissions.view` |
| 成员 `member` | `member.access` |
| Wiki `wiki` | `wiki.access`、`wiki.page.create`、`wiki.page.edit`、`wiki.page.delete`、`wiki.page.review`、`wiki.category.manage`、`wiki.category.delete`、`wiki.revision.restore`、`wiki.review.config`、`wiki.place.manage` |
| 公告 `announcement` | `announcement.create`、`announcement.edit`、`announcement.publish`、`announcement.delete` |
| 内容 `content` | `content.daily.publish` |
| 贡献点经济 `economy` | `economy.contribution_points.access`、`.earn`、`.spend`、`.transfer`、`.manage`、`.adjust` |
| GIS `gis` | `gis.access`、`gis.submit`、`gis.road.edit`、`gis.district.edit`、`gis.object.review`、`gis.admin` |
| 公会集市 `market` | `market.access`、`market.product.review`、`market.shop.manage`、`market.order.manage`、`market.dispute.manage`、`market.finance.manage` |
| 资源包 `packs` | `packs.upload`、`packs.publish_direct`、`packs.review`、`packs.manage` |
| 直播 `live` | `live.manage`、`live.chat.moderate`、`live.broadcast` |
| 公会共享号 `shared` | `shared.access`（成员使用：预约/签到/取码/候补/事故申报）、`shared.manage`（共享号台账、系统设置、预约强制操作）、`shared.review`（撤销爽约处罚、处理事故赔付） |

- 受保护节点（`protected`，仅持有 `admin.super` 的账号可授予）：`admin.super`、`admin.users.role`、`admin.permissions.manage`、`wiki.page.delete`、`wiki.category.delete`、`economy.contribution_points.manage`、`economy.contribution_points.adjust`。
- 每个节点的 `description` 由 `schema.js` 的 `annotate()` 自动补充：权限节点 / 模块 / 资源 / 操作 / 默认归属 / 后端鉴权点 / 受保护说明 / 状态，权限中心「权限节点」页可直接搜索这些文字。

## 3. 鉴权语义（中间件）

| 旧写法 | 新语义 |
|---|---|
| `adminMiddleware`（Level ≥ 1） | `requirePermission('admin.enter')` |
| `superAdminMiddleware`（Level ≥ 2） | `requirePermission('admin.super')` |
| `requireLevel(1)` | `requirePermission('admin.enter')` |
| `requireLevel(2)` | `requirePermission('admin.super')` |
| `adminOrPermission(keys)` | `requirePermission(keys)`（不再按 Level 放行） |
| 前端 `user.level >= 1 / >= 2` | `isAdmin(user)` / `isSuperAdmin(user)`（= `hasPermission('admin.enter')` / `hasPermission('admin.super')`） |

- `routes/admin.js` 用户角色变更：`PUT /api/admin/users/:id/role`（原 `PUT /users/:id/level` 已删除），需 `admin.users.role`；接受 `{ role_key }`、`{ role_id }` 或 `{ role_ids:[id] }`，空值 = 清空角色；保护最后一个 `super_admin` 不被清空（400 `LAST_SUPER_ADMIN`）。
- `PUT /api/permissions/users/:id/roles` 同样只接受一个角色；传多个返回 400 `VALIDATION_ERROR`（「一个用户同一时间只能属于一个角色，请先移除原角色」）。
- 权限中心查看：`admin.permissions.view` 或 `admin.permissions.manage`；写入：`admin.permissions.manage`（或 `admin.super`）。
- 非超管不能操作持有 `super_admin` 角色的账号，也不能修改自己所属角色或授予自己没有的 `admin.*` 权限。

## 4. 贡献点经济资格（角色决定）

- 经济资格权限：`access` / `earn` / `spend` / `transfer` / `manage` / `adjust`；`earn/spend/transfer` 以 `access` 为前提。
- 无 `access`：`/api/auth/me` 不返回余额、流水不可见、不可赚/花/转；余额与历史流水保留，重新获得角色后自动恢复。
- `economyGate` 在业务路由前统一校验贡献点入口（打卡 / 任务 / 商城 / 头衔 / 集市下单 / 支付 / 转账等，见 `lib/permissions/economy.js` 规则表）。
- 集市下单 = 已登录 + `economy.contribution_points.access` + `.spend`；`market.access` 只管商家后台与管理面。

### 人工调整贡献点（管理后台「贡献点调整」tab）

- 接口：`PUT /api/contributions/admin/:userId`，权限 `economy.contribution_points.adjust` 或 `economy.contribution_points.manage`。
- 参数：`amount`（可正可负，**最多两位小数**；三位小数返回 400 `TOO_MANY_DECIMALS`，0 返回 400）、`reason`（理由，必填）。
- 校验：系统账号（Level < 0）拒绝；调整后余额不得为负（400 `NEGATIVE_BALANCE`）。
- 落库：同一事务内更新 `users.contribution`，写 `contribution_logs`（`type='admin'`、`amount`、`ref_id=操作者`、`note=理由`、`balance_before/after`、`operator_id`），并写 `permission_audit_logs`（`action='economy_adjust'`）。流水即进入 GMIRS 档案。
- 前端：`frontend/src/components/ContributionAdjustPanel.jsx`（用户搜索 → 填数量与理由 → 提交，展示调整前后余额与最近人工调整记录）。

## 5. 权限中心（并入 /admin）

- 角色 tab：列表/搜索/状态筛选、角色详情、权限勾选（按模块分组、核心节点标记）、成员管理（角色侧搜索/批量加入/移除，加入时提示单角色替换）、状态管理（禁用/归档/恢复）、新建角色。
- 权限节点 tab：展示全部节点（按模块分组），支持搜索 key / 描述 / 资源 / 操作与模块筛选，描述为多行详细注释。
- 模板 tab：列出 4 个内置角色模板。
- 用户权限溯源弹窗：查看用户角色、最终有效权限与来源、失效原因；角色分配为单选（含「不分配角色 · 视为普通成员」）。
- 审计日志 tab：操作者 / 动作 / 目标 / 前后差异 / 时间。

## 6. 统一错误语义

| 场景 | HTTP | 错误码 |
|---|---|---|
| 未登录 / token 无效 | 401 | `UNAUTHORIZED` |
| 已登录无权限 | 403 | `PERMISSION_DENIED`（带 required） |
| 账号冻结 | 403 | `ACCOUNT_FROZEN` |
| 无经济资格 | 403 | `ECONOMY_ACCESS_REQUIRED` |
| 有资格但缺操作权限 | 403 | `ECONOMY_PERMISSION_REQUIRED` |
| 后台入口（`admin.enter`） | 403 | `PERMISSION_DENIED` |

## 7. 数据库与迁移

- 表：`permission_definitions` / `permission_roles` / `permission_role_permissions` / `permission_role_members`（`user_id` 唯一索引）/ `permission_audit_logs`；无单用户直接授权表。
- `migrations/143_permissions_role_unify.js`：
  1. `syncRegistry()` + `syncSystemRoles()`（写入 4 个系统角色与其模板权限）；
  2. 把 key 不在 `guild_member/external/admin/super_admin` 内的角色全部置为 `ARCHIVED` 并清空其成员关系（含旧 9 个模块模板与自定义角色「外会官号」）；
  3. 按旧 Level / 账号来源迁移成员：`level ≥ 2 → super_admin`、`level = 1 → admin`、`level = 0 且 guild → guild_member`、其余 `level = 0 → external`、`level < 0` 不分配；
  4. 同步 `users.level`（2 / 1 / 0，系统账号保持 -1）。
- 校验：重复成员行在 `ensureSchema()` 建唯一索引前先按 `user_id` 去重。
- 执行：`node migrations/run.js --dry-run` / `node migrations/run.js`（自动备份 `data/guild.db.bak`）。

## 8. 上线记录

- 本地：迁移 143 在 `data/guild.db` 副本上完整跑通 128–143；4 个活跃角色权限数 8 / 3 / 28 / 52；成员分布 admin 4 / guild_member 37 / super_admin 2。
- 生产（HK `/var/www/xuanjian-guild`）：`node migrations/run.js` 应用 142 之后的 143，`pm2 restart xuanjian-guild --update-env`，前端 dist / dist-ssr 重建 + `node scripts/prerender.js --clean`。
