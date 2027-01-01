# 公会共享号使用申请系统（Shared Accounts）

面向公会成员的「共享微软账号时段预约 + 登录验证码代收 + 电子协议 + 爽约信用 + 事故赔付」系统。
后端 `lib/shared-accounts.js` + `routes/shared.js`，前端 `/shared-accounts`（用户）与 `/admin#shared`（管理）。

## 一、资产与规则模型

- 共享号归公会所有，成员仅在预约时段内拥有使用权，买断不做。
- 每个共享号一条 `shared_accounts` 记录：名称、微软邮箱、状态（`active` / `maintenance` / `archived`）、排序、备注、IMAP 配置（主机/端口/用户名/加密后的密码）与发件人白名单。
- 预约存在状态机：`booked`（已预约）→ `active`（已签到，使用中）→ `done`（结束/到点自动结束）；另有 `cancelled` 与 `missed`（爽约）。
- 同一共享号同一时刻只能被一条 `booked` 或 `active` 预约占用；同一用户同一时刻只能有一条进行中的预约（`USER_CONFLICT`）。
- 每日免费时长、单次连续格数、可提前预约天数、超出免费时长的贡献点单价与可购买时长全部由后台设置（`shared_settings`）。

### 默认参数（`lib/shared-accounts.js` → `SETTING_DEFAULTS`）

| 设置项 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 预约系统总开关 |
| `slot_minutes` | `30` | 时段长度（15–240 分钟） |
| `advance_days` | `3` | 最多提前几天预约（1–14） |
| `max_continuous_slots` | `4` | 单次最多连续格数（1–16） |
| `free_hours_per_day` | `5` | 每人每日免费时长（小时） |
| `extra_price_per_hour` | `20` | 超出免费时长的单价（贡献点/小时） |
| `max_extra_hours_per_day` | `4` | 每日最多可购买的小时数 |
| `cancel_free_minutes` | `30` | 距开始超过该分钟数取消不追责，否则按爽约 |
| `miss_grace_minutes` | `10` | 预约开始后签到宽限（超过判爽约） |
| `early_checkin_minutes` | `5` | 可提前签到的分钟数 |
| `remind_minutes` | `5` | 预约开始前多少分钟发「即将开始」通知（站内通知 + WebPush），`0` 关闭 |
| `end_remind_minutes` | `5` | 预约结束前多少分钟发「即将结束（即将下线）」通知，`0` 关闭 |
| `waitlist_confirm_minutes` | `10` | 候补被释放后的确认时限 |
| `penalty_mode` | `points` | 爽约惩罚：`points` 扣贡献点 / `freeze` 冻结使用 |
| `penalty_points` | `10` | 爽约扣贡献点数 |
| `penalty_freeze_days` | `3` | 冻结天数 |
| `penalty_repeat_escalate` | `true` | 30 天内重复爽约时在两种惩罚间自动升级 |
| `compensation_default` | `89` | 事故赔付默认金额（Minecraft Java 最低档） |
| `code_window_minutes` | `15` | 取码时检索最近多少分钟的邮件 |
| `code_interval_seconds` | `15` | 两次取码的最小间隔 |
| `code_max_per_booking` | `20` | 每次预约最多取码次数 |

## 二、状态机与自动回收

- `sweep()` 每 60 秒执行一次（同时在 server 启动 8 秒后先跑一次），并在管理端概览与用户 `requestCode` 前被调用：
  0. **开始前提醒**：`booked` 且 `start_at` 落在「当前时间 ~ 当前时间 + `remind_minutes`」之间、且 `reminded_at IS NULL` → 写 `reminded_at` 并发一条 `type='system'`、`url='/shared-accounts'` 的通知「共享号预约即将开始」（站内通知；若用户订了 WebPush 则同时推送）。同一预约只提醒一次。
  0.5. **结束前提醒（即将下线）**：`active` 且 `end_at` 落在「当前时间 ~ 当前时间 + `end_remind_minutes`」之间、且 `end_reminded_at IS NULL` → 写 `end_reminded_at` 并发通知「共享号预约即将结束」，提示保存并下线、到点自动释放给候补。同一预约只提醒一次。
  1. `booked` 且 `start_at` 早于「当前时间 - 签到宽限」→ 判 `missed`，按设置施加惩罚并释放时段、优先触发候补 `offerWaitlistForRange`。
  2. `active` 且 `end_at` 已过 → `done`（`ended_at = end_at`）。
  3. 过期的候补 offer → `expired`，并顺位给下一位（一次只 offer 第一个人）。
- 用户结束使用（提前）→ `done`，并立刻释放剩余时段给候补。
- 用户取消预约：距开始尚有免费取消时限时无责取消；超时取消按爽约流程（`missed` + 惩罚）。
- 惩罚记录写 `shared_credit_events`（`kind`: `miss_points` / `miss_freeze` / `freeze`），同步写贡献点流水（`contribution_logs.type = 'discipline'`）；管理员撤销时回退贡献点并写 `type = 'admin'` 流水。

## 三、配额与扣点

- 每日用量 = 预约区间与「当日」重叠的秒数（`overlapSeconds`），免费额度用完后的超出部分按 **半小时向上取整** ×（`extra_price_per_hour` / 2）扣贡献点。
- 超出 `max_extra_hours_per_day` 直接拒绝（`QUOTA_EXCEEDED`）。
- 下单预约时立即预扣超时费（写流水，`type = 'purchase'`），实际使用时长短于预约不影响已扣金额；提前结束不会自动退差额（与页面提示一致）。

## 四、IMAP 验证码代收

- 使用 `imapflow` + `mailparser`，默认连接腾讯企业邮 `imap.exmail.qq.com:993`（SSL），读取最近 `code_window_minutes` 分钟内最多 15 封邮件。
- 发件人白名单：默认包含 `microsoft.com`、`accountprotection.microsoft.com`、`microsoftonline.com`、`live.com`、`outlook.com`、`xbox.com`、`mojang.com`、`minecraft.net`，后台可按共享号追加。
- 验证码提取规则：`extractCode()` 优先匹配「code/代码/验证码/安全码 + 4–8 位数字」等模式，兜底任意 6–8 位数字。
- 只有**当前使用中（active）**预约的使用人可领取验证码；每次取码都会写入 `shared_code_requests` 审计（状态、命中邮件主题/发件人、失败原因）。
- 取码失败（读取邮箱异常）会返回中文错误并提示联系 QQ 管理员人工协助。
- 后台「共享号台账 → 测试连接」调用 `POST /api/shared/admin/accounts/:id/test` 实际验证 IMAP 登录与 INBOX 读取。

## 五、电子协议

- 协议版本默认 `AGREEMENT_VERSION = 'v1'`，正文由 `agreementText(settings)` 动态替换占位符后返回。
- 占位符：`${cancel_free}`（免费取消时限，分钟）、`${grace}`（签到宽限，分钟）、`${version}`（当前协议版本号，默认正文标题使用）。
- 后台「协议编辑」页签可修改 `agreement_version` 与 `agreement_text`（留空 = 使用内置默认正文，点击「恢复默认文本」写回空串）；改变版本号后所有成员需重新签署，仅改文字不改版本号则已签成员不受影响。`admin/overview` 同时返回 `agreementPreviewText`（按当前设置替换占位符后的生效文本）与 `agreementDefaultText`（内置默认正文，供文本框占位提示）。
- 未签当前版本协议时预约接口返回 `AGREEMENT_REQUIRED`（前端自动弹出协议并引导签署）。
- 签署记录表 `shared_agreements`（用户、版本、IP、签署时间）。

## 六、事故申报与赔付

- 用户在学习中/结束后可在 `/shared-accounts` 提交事故申报：类型（封禁 / 踢下线 / 物品丢失 / 密码被改 / 其他）、经过（≥5 字）、可选关联预约。
- 状态：`open`（待受理）→ `accepted`（受理）→ `compensated`（赔付，金额可改，默认 `compensation_default = 89`）/ `rejected`（驳回）。
- 处理结果会通过 `createNotification` 通知申报人（`type = 'system'`，`url = '/shared-accounts'`）。

### 通知一览（均走站内通知，订阅 WebPush 的用户会同步收到推送）

| 事件 | 标题 | 触发点 |
|---|---|---|
| 预约即将开始 | 共享号预约即将开始 | `sweep()`，开始前 `remind_minutes`（默认 5）分钟，`reminded_at` 防重发 |
| 预约即将结束 | 共享号预约即将结束 | `sweep()`，结束前 `end_remind_minutes`（默认 5）分钟，`end_reminded_at` 防重发 |
| 候补有位置了 | 共享号候补有位置了 | 释放时段后 `offerWaitlistForRange` |
| 事故申报已处理 | 共享号事故申报已处理 | `resolveIncident()` |

## 七、权限节点

权限注册表（`lib/permissions/registry.js`）新增模块 `shared`（公会共享号）：

| 权限 key | module | 说明 |
|---|---|---|
| `shared.access` | shared | 使用共享号预约系统（用户端全部 `/api/shared/*`） |
| `shared.manage` | shared | 管理共享号台账、设置、预约强制操作（`/api/shared/admin/*` 账号/设置/预约/sweep） |
| `shared.review` | shared | 审核：撤销信用处罚、处理事故申报 |

内置角色模板：
- `guild_member`：新增 `shared.access`
- `admin`：新增 `shared.access` / `shared.manage` / `shared.review`（经 `level1: true` 自动进入 ADMIN_BASE_KEYS）
- `super_admin`：全部
- `external`：**不含任何 shared 节点**（外会成员看不到入口，后端也拒绝）

迁移 145 会在升级后把新增权限节点同步进 `permission_role_permissions`，并为已有的系统角色补齐模板权限（`syncRegistry` + `syncSystemRoles` + 按 `ROLE_TEMPLATES` 补齐）。

管理台权限：`shared.manage` 或 `shared.review` 任一即可看到「共享号管理」页签（`usePermissions.js` → `TAB_PERMISSIONS.shared`）。

## 八、接口清单（`/api/shared`）

全部接口要求 JWT 登录。

### 用户端（`shared.access`）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/shared/overview` | 总览：设置、可用共享号、我的预约、协议签署状态、冻结、配额、候补、信用、事故、贡献点余额、服务端时间 |
| GET | `/api/shared/agreement` | 当前协议文本与签署状态 |
| POST | `/api/shared/agreement/sign` | 签署当前版本协议 `{version}` |
| GET | `/api/shared/calendar?accountId=&days=&from=` | 共享号时段网格（最多 7 天），每格状态 `free/past/mine/occupied/waitlisted` |
| POST | `/api/shared/bookings` | 预约 `{accountId,startAt,slotCount}` |
| POST | `/api/shared/bookings/:id/cancel` | 取消预约 `{reason}` |
| POST | `/api/shared/bookings/:id/checkin` | 签到开始使用（限签到窗口内） |
| POST | `/api/shared/bookings/:id/end` | 结束使用 |
| POST | `/api/shared/bookings/:id/code` | 领取登录验证码（仅 active 预约） |
| GET | `/api/shared/my/code-requests` | 我的取码记录（最近 50 条） |
| POST | `/api/shared/waitlist` | 加入候补 `{accountId,startAt,slotCount}` |
| POST | `/api/shared/waitlist/:id/claim` | 确认候补（限 offer 有效期内） |
| DELETE | `/api/shared/waitlist/:id` | 取消候补 |
| POST | `/api/shared/incidents` | 提交事故申报 `{accountId,bookingId?,type,description,evidenceUrls?}` |

### 管理端

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/api/shared/admin/overview` | manage / review | 先 `sweep` 再返回概览：设置、账号（含归档）、统计、预约 200、候补、信用、事故、取码、协议签署 |
| POST | `/api/shared/admin/accounts` | `shared.manage` | 新建共享号（`imapPass` 加密保存） |
| PUT | `/api/shared/admin/accounts/:id` | `shared.manage` | 修改共享号（`imapPass` 留空表示不修改） |
| DELETE | `/api/shared/admin/accounts/:id` | `shared.manage` | 归档（有进行中预约时拒绝 `ACCOUNT_HAS_BOOKINGS`） |
| POST | `/api/shared/admin/accounts/:id/test` | `shared.manage` | 测试 IMAP 连接（失败 `502 IMAP_TEST_FAILED`） |
| PUT | `/api/shared/admin/settings` | `shared.manage` | 更新系统设置（写权限审计 `shared_settings_update`） |
| POST | `/api/shared/admin/bookings/:id/action` | `shared.manage` | 强制操作 `{action:'cancel'\|'done'\|'missed'}` |
| PUT | `/api/shared/admin/credit-events/:id/reverse` | `shared.review` | 撤销爽约处罚（退回贡献点 / 解除冻结） |
| PUT | `/api/shared/admin/incidents/:id` | `shared.review` | 处理事故申报 `{status,compensationAmount?,resolutionNote?}` |
| POST | `/api/shared/admin/sweep` | `shared.manage` | 手动执行一次超时扫描 |
| GET | `/api/shared/admin/bookings/:id/code-requests` | manage / review | 某预约的取码审计 |

## 九、数据表（迁移 `145_shared_accounts.js`）

`shared_accounts`、`shared_settings`、`shared_bookings`、`shared_waitlist`、`shared_code_requests`、`shared_agreements`、`shared_credit_events`、`shared_incidents`。
同迁移还完成：`notifications.type` CHECK 约束扩展（加入 `'system'`、`'shared'`）、权限注册表同步与系统角色模板权限补齐。

## 十、前端

- 用户页 `frontend/src/pages/SharedAccounts.jsx`（路由 `/shared-accounts`，导航「工具 → 共享号预约」，需 `shared.access`）：协议签署弹层、配额/余额统计、共享号卡片、3 天时段网格（点选开始时段 + 连续格数 → 预约 / 加入候补）、我的预约（签到 / 领取验证码 / 结束 / 取消）、候补确认、事故申报、信用与事故记录。顶部 hero 背景图 `frontend/public/images/shared-hero.jpg`（内联 `backgroundImage`，样式 `.page-banner.sa-banner` 含暗色渐变遮罩）；页面底部固定链接到 Wiki 教程页 `/wiki/shared-accounts-guide`（《公会共享号使用教程》，分类「网站教程」）。
- 管理面板 `frontend/src/components/SharedAccountsAdminPanel.jsx`（`/admin#shared`，页签「共享号管理」，侧栏分组「成员」）：概览统计 + 手动扫描、共享号台账（新建/编辑/归档/测试 IMAP）、系统设置表单、协议编辑（版本号 / 正文 / 恢复默认 / 预览生效文本）、预约记录及强制操作、候补队列、信用事件及撤销、事故申报处理、取码审计。
- 样式 `frontend/src/styles/shared-accounts.css`。

## 十一、部署与初始化

1. 本地与服务器都需要安装依赖：`npm install imapflow mailparser --save`（`package.json` / `package-lock.json` 已包含）。
2. 上传后端文件：`lib/shared-accounts.js`、`routes/shared.js`、`lib/permissions/registry.js`、`server.js`、`migrations/145_shared_accounts.js`、`package.json`、`package-lock.json`；前端上传 `dist/` 与 `dist-ssr/`。
3. 服务器执行迁移：`node migrations/run.js --backup`（应只应用 145）。
4. 重新生成静态页：`node scripts/prerender.js --clean`；重启：`pm2 restart xuanjian-guild --update-env`。
5. 在 `/admin#shared` 新建共享号并填写 IMAP 邮箱与应用密码，点「测试连接」确认可登录。
6. 冒烟：`/shared-accounts` 正常渲染、`/api/shared/overview` 携带用户令牌返回 200、无令牌 401、后台概览返回 200。

## 十二、已知限制

- 事故赔付只做记录与状态流转，不自动走支付通道；实际打款由管理员线下处理。
- 验证码邮件解析依赖发件人白名单与正则，若微软改版邮件模板可能需调整 `extractCode()`。
- 时段网格的时间一律按**北京时间（UTC+8）** 存储、比较与展示：`lib/shared-accounts.js` 的时间工具（`fmtLocal / nowLocalStr / parseLocal / startOfDay / toDateStamp`）用固定偏移换算，与服务器系统时区无关（香港节点为 UTC，页面仍显示北京时间）。可用环境变量 `SHARED_TZ_OFFSET_MINUTES`（默认 `480`）覆盖偏移，数据库里 `start_at / end_at / expires_at / created_at` 等均为北京时间字符串（`YYYY-MM-DD HH:MM:SS`）。
  - 页面上「今日」按北京时间自然日划分；服务器 UTC 18:00 即北京时间次日 00:00，每日免费时长随之重置。
