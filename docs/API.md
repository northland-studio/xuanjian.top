# 玄剑公会官网 API 参考

> 本文件由 `scripts/gen-api-docs.js` 从 `server.js` 与 `routes/*.js` 自动生成，
> 请勿手工编辑：改完接口后在仓库根目录执行 `node scripts/gen-api-docs.js` 重新生成。
>
> 生成时间：2026-12-05 16:36:48 UTC ｜ 共 51 个模块、567 个端点

## 通用约定

| 项 | 说明 |
|---|---|
| Base URL | `https://xuanjian.top`（本地开发为 `http://127.0.0.1:3000`） |
| 请求/响应格式 | JSON（`Content-Type: application/json`）；文件上传用 `multipart/form-data` |
| 时间格式 | 字符串 `YYYY-MM-DD HH:MM:SS`，**UTC+8 本地时间**（服务端 `getLocalTimestamp()`） |
| 错误格式 | `{ "error": "中文原因" }`；HTTP 400 参数错误 / 401 未认证 / 403 无权限 / 404 不存在 / 429 触发限流 / 500 服务端异常 |
| 限流 | 全站 `/api/` 前缀有 express-rate-limit；登录、验证码等接口另有更严格的独立限流 |
| 鉴权-JWT | 请求头 `Authorization: Bearer <token>`（登录接口返回），用于官网前端 |
| 鉴权-Server-Key | 请求头 `X-Server-Key: <key>`，取自后台「服务器密钥」（`mod_servers.server_key`），用于模组/插件等服务端调用 |
| 鉴权-玩家级 | 模组接口在 Server-Key 之外还要求 `uuid`（query/body/header `X-Player-Uuid`）且该角色已绑定官网账号 |

## 模块索引

| 挂载路径 | 路由文件 | 端点数 | 备注 |
|---|---|---|---|
| `/api/admin` | `routes/admin.js` | 13 | — |
| `/api/announcements` | `routes/announcement.js` | 2 | — |
| `/api/auth` | `routes/auth.js` | 13 | — |
| `/api/banners` | `routes/banners.js` | 5 | — |
| `/api/cdn` | `routes/cdn.js` | 4 | — |
| `/api/chat` | `routes/chat.js` | 23 | — |
| `/api/checkin` | `routes/checkin.js` | 8 | — |
| `/api/claims` | `routes/claims.js` | 4 | — |
| `/api/contributions/conversion` | `routes/contribution-conversion.js` | 7 | — |
| `/api/contributions` | `routes/contributions.js` | 5 | — |
| `/api/discipline` | `routes/discipline.js` | 5 | — |
| `/api/donation` | `routes/donation.js` | 10 | — |
| `/api/economics` | `routes/economics.js` | 2 | — |
| `/api/express-index` | `routes/express-index.js` | 12 | — |
| `/api/faq` | `routes/faq.js` | 21 | — |
| `/api/favorites` | `routes/favorites.js` | 7 | — |
| `/api/generations` | `routes/generations.js` | 6 | — |
| `/api/gis` | `routes/gis.js` | 63 | — |
| `/api/gmirs` | `routes/gmirs.js` | 5 | — |
| `/api/launcher-api` | `routes/launcher-api.js` | 4 | （挂载路径未在 server.js 找到，按文件名推测） |
| `/launcher` | `routes/launcher.js` | 1 | — |
| `/api/market` | `routes/market.js` | 59 | — |
| `/api/mc` | `routes/mc.js` | 3 | — |
| `/api/mod` | `routes/mod.js` | 25 | — |
| `/api/notifications` | `routes/notifications.js` | 4 | — |
| `/api/oauth` | `routes/oauth.js` | 15 | — |
| `/api/packs` | `routes/packs.js` | 16 | （挂载路径未在 server.js 找到，按文件名推测） |
| `/api/password` | `routes/password.js` | 3 | — |
| `/api/pay-confirm` | `routes/pay-confirm.js` | 5 | — |
| `/api/pay` | `routes/pay.js` | 26 | — |
| `/api/paygate` | `routes/paygate.js` | 9 | — |
| `/api/permissions` | `routes/permissions.js` | 18 | （挂载路径未在 server.js 找到，按文件名推测） |
| `/api/player-tasks` | `routes/player-tasks.js` | 6 | — |
| `/api/posts` | `routes/posts.js` | 9 | — |
| `/api/projections` | `routes/projections.js` | 14 | — |
| `/api/push` | `routes/push.js` | 4 | — |
| `/api/qqbot/pay` | `routes/qqbot-pay.js` | 10 | — |
| `/api/qqbot/rag` | `routes/qqbot-rag.js` | 2 | — |
| `/api/qqbot` | `routes/qqbot.js` | 7 | — |
| `/api/rag` | `routes/rag.js` | 1 | — |
| `/api/rankings` | `routes/rankings.js` | 6 | — |
| `/api/shared` | `routes/shared.js` | 25 | 公会共享号预约 / 取码 / 事故（见 SHARED_ACCOUNTS.md） |
| `/api/shop` | `routes/shop.js` | 13 | — |
| `/api/skins` | `routes/skins.js` | 4 | — |
| `/api/stock` | `routes/stock.js` | 14 | （未挂载） |
| `/api/submissions` | `routes/submissions.js` | 5 | — |
| `/api/tasks` | `routes/tasks.js` | 9 | — |
| `/api/team` | `routes/team.js` | 10 | — |
| `/api/titles` | `routes/titles.js` | 10 | — |
| `/api/updates` | `routes/updates.js` | 4 | — |
| `/api/upload` | `routes/upload.js` | 7 | — |
| `/api/wiki` | `routes/wiki.js` | 38 | — |

## /api/admin

文件：`routes/admin.js`（13 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/admin/announcements` | 公开 | 获取公告列表 |
| `POST` | `/api/admin/announcements` | 公开 | 创建公告 |
| `DELETE` | `/api/admin/announcements/:id` | 公开 | 删除公告 |
| `PUT` | `/api/admin/announcements/:id` | 公开 | 更新公告 |
| `GET` | `/api/admin/dashboard` | 公开 | 数据可视化看板（v2.2.0） |
| `GET` | `/api/admin/posts` | 公开 | 获取所有内容（管理员） |
| `PUT` | `/api/admin/posts/:id/pin` | 公开 | 置顶/取消置顶内容 |
| `GET` | `/api/admin/statistics` | 公开 | 获取统计数据 |
| `GET` | `/api/admin/theme` | 公开 | 获取主题设置 |
| `PUT` | `/api/admin/theme` | 公开 | 设置主题（管理员） |
| `GET` | `/api/admin/users` | 公开 | 获取所有用户（管理员） |
| `PUT` | `/api/admin/users/:id` | 公开 | 更新用户信息（管理员） |
| `PUT` | `/api/admin/users/:id/level` | 公开 | 设置用户等级（超级管理员） |

## /api/announcements

文件：`routes/announcement.js`（2 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/announcements/` | 公开 | 获取所有活跃公告 |
| `GET` | `/api/announcements/popup` | 公开 | 获取当前弹窗公告 |

## /api/auth

文件：`routes/auth.js`（13 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/auth/login` | 公开 | 用户登录 |
| `GET` | `/api/auth/me` | JWT 登录 | 获取当前用户信息 |
| `PUT` | `/api/auth/password` | JWT 登录 | 修改密码 |
| `PUT` | `/api/auth/profile` | JWT 登录 | 更新用户信息（昵称/头像/封面） |
| `GET` | `/api/auth/qq/bind` | 公开 | QQ绑定：已登录用户绑定QQ（跳转到心月互联授权页） / 支持 Authorization header 或 ?token= 查询参数（浏览器直接跳转场景） |
| `GET` | `/api/auth/qq/callback` | 公开 | QQ登录回调：换取用户信息并登录/注册 |
| `GET` | `/api/auth/qq/login` | 公开 | QQ登录：跳转到心月互联授权页 |
| `POST` | `/api/auth/register` | 公开 | 用户注册（已关闭：新用户必须通过QQ登录注册） |
| `POST` | `/api/auth/send-bind-code` | JWT 登录 | 发送邮箱绑定验证码 |
| `POST` | `/api/auth/send-code` | 公开 | 发送验证码 |
| `GET` | `/api/auth/user/:username` | 公开 | 通过用户名获取用户信息（公开资料，不含邮箱/等级等敏感字段） |
| `PUT` | `/api/auth/username` | JWT 登录 | 修改自定义ID（用户名） |
| `POST` | `/api/auth/verify-email` | JWT 登录 | 绑定/验证邮箱 |

## /api/banners

文件：`routes/banners.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/banners/` | 公开 | 获取启用的轮播图（公开） |
| `POST` | `/api/banners/` | 管理员（需 JWT） | 创建轮播图（管理员） |
| `DELETE` | `/api/banners/:id` | 管理员（需 JWT） | 删除轮播图（管理员） |
| `PUT` | `/api/banners/:id` | 管理员（需 JWT） | 更新轮播图（管理员） |
| `GET` | `/api/banners/all` | 管理员（需 JWT） | 获取全部轮播图（管理员） |

## /api/cdn

文件：`routes/cdn.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/cdn/info` | 公开 | — |
| `GET` | `/api/cdn/manifest` | 公开 | — |
| `GET` | `/api/cdn/sign` | 公开 | — |
| `POST` | `/api/cdn/sign` | 公开 | — |

## /api/chat

文件：`routes/chat.js`（23 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/chat/admin/bubbles` | 管理员（需 JWT） | ============ 管理端：气泡管理 ============ |
| `POST` | `/api/chat/admin/bubbles` | 管理员（需 JWT） | — |
| `DELETE` | `/api/chat/admin/bubbles/:id` | 管理员（需 JWT） | — |
| `PUT` | `/api/chat/admin/bubbles/:id` | 管理员（需 JWT） | — |
| `DELETE` | `/api/chat/admin/messages/:id` | 管理员（需 JWT） | 管理端：公屏消息删除（治理用） |
| `GET` | `/api/chat/admin/stickers` | 管理员（需 JWT） | 公共表情包管理列表 / 删除（管理员） |
| `POST` | `/api/chat/admin/stickers` | 管理员（需 JWT） | 全站公共表情包上传（管理员） |
| `DELETE` | `/api/chat/admin/stickers/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/chat/bubbles` | JWT 登录 | 气泡列表（标记是否已拥有） |
| `POST` | `/api/chat/bubbles/:id/buy` | JWT 登录 | 购买气泡 |
| `GET` | `/api/chat/bubbles/mine` | JWT 登录 | 已拥有的气泡 |
| `GET` | `/api/chat/dm/:id/messages` | JWT 登录 | 与某用户的私聊历史（走 REST，供独立私聊页使用） |
| `POST` | `/api/chat/dm/:id/read` | JWT 登录 | 标记与某用户的私聊为已读（WS 不可用时的兜底；会实时通知对方） |
| `GET` | `/api/chat/dm/conversations` | JWT 登录 | 我的会话列表 |
| `GET` | `/api/chat/dm/unread` | JWT 登录 | 我的私聊未读总数（供导航角标） |
| `GET` | `/api/chat/history/dm/:id` | JWT 登录 | 私聊历史 |
| `GET` | `/api/chat/history/public` | JWT 登录 | 公屏历史 |
| `GET` | `/api/chat/mentions` | JWT 登录 | @提及用户搜索（公屏 @ 选择器用） |
| `GET` | `/api/chat/online` | JWT 登录 | 在线人数 |
| `POST` | `/api/chat/stickers` | JWT 登录 | 上传表情包（压缩后存七牛） |
| `DELETE` | `/api/chat/stickers/:id` | JWT 登录 | 删除我的表情包（同时回收对象存储文件） |
| `GET` | `/api/chat/stickers/mine` | JWT 登录 | 我的表情包 + 全站公共表情包 |
| `POST` | `/api/chat/upload` | JWT 登录 | 上传聊天图片/语音（kind=voice 时走语音） |

## /api/checkin

文件：`routes/checkin.js`（8 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/checkin/buy-makeup-card` | JWT 登录 | — |
| `POST` | `/api/checkin/checkin` | JWT 登录 | — |
| `GET` | `/api/checkin/history` | JWT 登录 | — |
| `GET` | `/api/checkin/leaderboard` | 公开 | — |
| `POST` | `/api/checkin/makeup` | JWT 登录 | — |
| `GET` | `/api/checkin/rewards` | 公开 | — |
| `POST` | `/api/checkin/rewards` | 管理员（需 JWT） | — |
| `GET` | `/api/checkin/status` | JWT 登录 | — |

## /api/claims

文件：`routes/claims.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/claims/` | JWT 登录 | — |
| `POST` | `/api/claims/` | JWT 登录 | — |
| `GET` | `/api/claims/:id` | JWT 登录 | — |
| `PUT` | `/api/claims/:id/review` | 管理员（需 JWT） | — |

## /api/contributions/conversion

文件：`routes/contribution-conversion.js`（7 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `DELETE` | `/api/contributions/conversion/:id` | 公开 | — |
| `GET` | `/api/contributions/conversion/:id` | 公开 | — |
| `POST` | `/api/contributions/conversion/:id/apply` | 公开 | — |
| `POST` | `/api/contributions/conversion/:id/revert` | 公开 | — |
| `GET` | `/api/contributions/conversion/candidates` | 公开 | — |
| `GET` | `/api/contributions/conversion/list` | 公开 | — |
| `POST` | `/api/contributions/conversion/preview` | 公开 | — |

## /api/contributions

文件：`routes/contributions.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `PUT` | `/api/contributions/admin/:userId` | 公开 | 管理端：手动调整用户贡献点（正负均可，记 admin 流水） / 权限：economy.contribution_points.manage（Level 2 天然拥有；也可由「经济管理员」角色授予） / 审计：操作者 / 目标用户 / 金额 / 理由 / 调整前后余额 / 时间 —— 禁止直接改余额而不写账本 |
| `GET` | `/api/contributions/all-logs` | 公开 | 管理端：全部贡献点流水（可筛选用户/类型） |
| `GET` | `/api/contributions/all-transfers` | 公开 | 管理端：全部转账记录 |
| `GET` | `/api/contributions/logs` | 公开 | 我的贡献点流水 |
| `POST` | `/api/contributions/transfer` | 公开 | 贡献点互转 |

## /api/discipline

文件：`routes/discipline.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/discipline/` | 管理员（需 JWT） | ===== 管理员：新增处分 ===== |
| `POST` | `/api/discipline/:id/revoke` | 管理员（需 JWT） | ===== 管理员：撤销/解除处分 ===== |
| `GET` | `/api/discipline/list` | 管理员（需 JWT） | ===== 管理员：处分列表（可筛选） ===== |
| `GET` | `/api/discipline/query` | 公开 | ===== 面向用户：按用户名/昵称模糊查询处分记录（GDARS 前端，公开接口） ===== |
| `GET` | `/api/discipline/user/:userId` | 公开 | ===== 单个用户的处分记录（GMIRS 档案用，公开） ===== |

## /api/donation

文件：`routes/donation.js`（10 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/donation/admin/entry` | 管理员（需 JWT） | 新增账目 |
| `DELETE` | `/api/donation/admin/entry/:id` | 管理员（需 JWT） | 删除账目 |
| `PUT` | `/api/donation/admin/entry/:id` | 管理员（需 JWT） | 编辑账目 |
| `POST` | `/api/donation/admin/materials` | 管理员（需 JWT） | 上传材料 |
| `POST` | `/api/donation/admin/qr` | 管理员（需 JWT） | 上传/替换收款码 |
| `GET` | `/api/donation/admin/search-users` | 管理员（需 JWT） | 搜索成员（选捐赠人用） |
| `GET` | `/api/donation/donors` | 公开 | 捐赠者卡片 |
| `GET` | `/api/donation/export/xlsx` | 管理员（需 JWT） | ============ 导出 Excel ============ |
| `GET` | `/api/donation/ledger` | 登录可选 | 出入账明细 |
| `GET` | `/api/donation/summary` | 公开 | 公账汇总 + 收款码 |

## /api/economics

文件：`routes/economics.js`（2 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/economics/export` | JWT 登录 | 导出 xlsx：贡献点总览表 + 账户余额公示（支持自选时间段，缺省本周） / 安全约束：导出含全站成员余额明细，需登录后使用（看板本身仍可匿名查看） |
| `GET` | `/api/economics/overview` | 公开 | 经济观测总览 |

## /api/express-index

文件：`routes/express-index.js`（12 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/express-index/buy` | JWT 登录 | — |
| `GET` | `/api/express-index/history` | 公开 | — |
| `GET` | `/api/express-index/holdings` | JWT 登录 | — |
| `GET` | `/api/express-index/holdings/summary` | 管理员（需 JWT） | 概览：三只板块各自的持有人数 / 总股数 / 总市值（面板顶部小卡） |
| `GET` | `/api/express-index/quotes` | 公开 | — |
| `POST` | `/api/express-index/sell` | JWT 登录 | — |
| `GET` | `/api/express-index/settings` | 管理员（需 JWT） | — |
| `PUT` | `/api/express-index/settings` | 管理员（需 JWT） | — |
| `POST` | `/api/express-index/settle` | 管理员（需 JWT） | — |
| `GET` | `/api/express-index/settlements` | 公开 | — |
| `POST` | `/api/express-index/snapshot` | 管理员（需 JWT） | — |
| `GET` | `/api/express-index/stocks/:stockId/holdings` | 管理员（需 JWT） | 明细：某只板块的全部玩家持仓（按股数降序；page 默认 1，pageSize 默认 50、上限 200） |

## /api/faq

文件：`routes/faq.js`（21 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/faq/admin/audit` | 公开 | — |
| `GET` | `/api/faq/admin/config` | 公开 | — |
| `PUT` | `/api/faq/admin/config` | 公开 | — |
| `POST` | `/api/faq/admin/config/clear-secret` | 公开 | — |
| `GET` | `/api/faq/admin/feedback` | 公开 | — |
| `GET` | `/api/faq/admin/index` | 公开 | — |
| `POST` | `/api/faq/admin/index/:pageId/rebuild` | 公开 | — |
| `GET` | `/api/faq/admin/logs` | 公开 | — |
| `POST` | `/api/faq/admin/process-tasks` | 公开 | — |
| `POST` | `/api/faq/admin/rebuild` | 公开 | — |
| `GET` | `/api/faq/admin/rebuild/status` | 公开 | — |
| `POST` | `/api/faq/admin/reconcile` | 公开 | — |
| `POST` | `/api/faq/admin/retrieve` | 公开 | — |
| `GET` | `/api/faq/admin/status` | 公开 | — |
| `GET` | `/api/faq/admin/tasks` | 公开 | — |
| `POST` | `/api/faq/admin/tasks/:id/retry` | 公开 | — |
| `POST` | `/api/faq/admin/test/ask` | 公开 | — |
| `POST` | `/api/faq/admin/test/connectivity` | 公开 | — |
| `GET` | `/api/faq/admin/usage` | 公开 | — |
| `POST` | `/api/faq/ask` | 登录可选 | — |
| `POST` | `/api/faq/feedback` | 登录可选 | — |

## /api/favorites

文件：`routes/favorites.js`（7 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/favorites/feed` | JWT 登录 | 关注动态流：我关注的人发布的帖子 |
| `GET` | `/api/favorites/posts` | JWT 登录 | 我的收藏列表（含帖子信息） |
| `POST` | `/api/favorites/posts/:postId` | JWT 登录 | 收藏 / 取消收藏（toggle） |
| `GET` | `/api/favorites/posts/:postId/check` | JWT 登录 | 检查是否已收藏（帖子详情页用） |
| `GET` | `/api/favorites/users` | JWT 登录 | 我关注的人 |
| `POST` | `/api/favorites/users/:userId` | JWT 登录 | 关注 / 取关（toggle） |
| `GET` | `/api/favorites/users/:userId/status` | JWT 登录 | 查看某用户：我是否关注 + 粉丝/关注数（个人主页用） |

## /api/generations

文件：`routes/generations.js`（6 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/generations/` | 公开 | 获取所有代系配置（公开） |
| `POST` | `/api/generations/` | 管理员（需 JWT） | 管理员：新增代系 |
| `DELETE` | `/api/generations/:id` | 管理员（需 JWT） | 管理员：删除代系 |
| `PUT` | `/api/generations/:id` | 管理员（需 JWT） | 管理员：修改代系 |
| `GET` | `/api/generations/user/:userId` | 公开 | 获取某用户代系（公开，用于档案/主页展示） |
| `PUT` | `/api/generations/user/:userId` | 管理员（需 JWT） | 管理员：手动设置某用户代系（传 null/空 则清空恢复自动判定） |

## /api/gis

文件：`routes/gis.js`（63 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/gis/admin/audit` | 公开 | — |
| `GET` | `/api/gis/admin/servers` | 公开 | — |
| `POST` | `/api/gis/admin/servers` | 公开 | — |
| `POST` | `/api/gis/admin/servers/:serverKey/archive-worlds` | 公开 | — |
| `GET` | `/api/gis/admin/stats` | 公开 | — |
| `GET` | `/api/gis/admin/worlds` | 公开 | — |
| `POST` | `/api/gis/admin/worlds` | 公开 | — |
| `PUT` | `/api/gis/admin/worlds/:id` | 公开 | — |
| `GET` | `/api/gis/audit/me` | 公开 | — |
| `GET` | `/api/gis/client/bootstrap` | 公开 | 客户端引导只需要「提交数据」资格（gis.submit）：普通成员（Level 0 基础权限）即可启动采集/上传客户端， / 不需要 gis.access（那是对管理数据的访问）。 |
| `POST` | `/api/gis/client/chunks` | 公开 | — |
| `POST` | `/api/gis/client/chunks/plan` | 公开 | — |
| `GET` | `/api/gis/client/contract` | 公开 | — |
| `POST` | `/api/gis/client/resolve-world` | 公开 | — |
| `GET` | `/api/gis/client/sync` | 公开 | — |
| `GET` | `/api/gis/config` | 公开 | — |
| `POST` | `/api/gis/history/archive` | 公开 | — |
| `GET` | `/api/gis/history/at` | 公开 | — |
| `GET` | `/api/gis/history/diff` | 公开 | — |
| `GET` | `/api/gis/history/snapshots` | 公开 | — |
| `POST` | `/api/gis/history/snapshots` | 公开 | — |
| `GET` | `/api/gis/jobs` | 公开 | — |
| `GET` | `/api/gis/jobs/:id` | 公开 | — |
| `GET` | `/api/gis/map/chunks` | 公开 | — |
| `GET` | `/api/gis/map/index` | 公开 | — |
| `GET` | `/api/gis/map/palette` | 公开 | — |
| `GET` | `/api/gis/market/locations` | 公开 | — |
| `GET` | `/api/gis/market/locations/count` | 公开 | — |
| `GET` | `/api/gis/nearby` | 公开 | — |
| `GET` | `/api/gis/objects` | 公开 | — |
| `POST` | `/api/gis/objects/:type` | 公开 | — |
| `DELETE` | `/api/gis/objects/:type/:id` | 公开 | — |
| `GET` | `/api/gis/objects/:type/:id` | 公开 | — |
| `PUT` | `/api/gis/objects/:type/:id` | 公开 | — |
| `POST` | `/api/gis/objects/:type/:id/publish` | 公开 | — |
| `POST` | `/api/gis/objects/:type/:id/reject` | 公开 | — |
| `GET` | `/api/gis/objects/:type/:id/revisions` | 公开 | — |
| `GET` | `/api/gis/objects/:type/:id/revisions/:rev` | 公开 | — |
| `POST` | `/api/gis/objects/:type/:id/rollback` | 公开 | — |
| `POST` | `/api/gis/objects/:type/:id/submit` | 公开 | — |
| `POST` | `/api/gis/objects/:type/:id/wiki` | 公开 | — |
| `GET` | `/api/gis/place` | 公开 | — |
| `GET` | `/api/gis/places` | 公开 | — |
| `GET` | `/api/gis/places-refs` | 公开 | — |
| `POST` | `/api/gis/places-refs` | 公开 | — |
| `DELETE` | `/api/gis/places-refs/:externalSystem/:externalId` | 公开 | — |
| `GET` | `/api/gis/places/:kind/:refId` | 公开 | — |
| `GET` | `/api/gis/review/queue` | 公开 | — |
| `GET` | `/api/gis/search` | 公开 | — |
| `GET` | `/api/gis/servers` | 公开 | — |
| `GET` | `/api/gis/terrain/contours` | 公开 | — |
| `GET` | `/api/gis/terrain/missing` | 公开 | — |
| `GET` | `/api/gis/terrain/coverage` | 公开 | — |
| `GET` | `/api/gis/terrain/distribution` | 公开 | — |
| `GET` | `/api/gis/terrain/grid` | 公开 | — |
| `GET` | `/api/gis/terrain/height` | 公开 | — |
| `GET` | `/api/gis/terrain/hillshade` | 公开 | — |
| `POST` | `/api/gis/terrain/jobs` | 公开 | — |
| `GET` | `/api/gis/terrain/profile` | 公开 | — |
| `GET` | `/api/gis/terrain/slope` | 公开 | — |
| `GET` | `/api/gis/terrain/stats` | 公开 | — |
| `GET` | `/api/gis/wiki/:wikiPageId/objects` | 公开 | — |
| `GET` | `/api/gis/worlds` | 公开 | — |
| `GET` | `/api/gis/worlds/:id` | 公开 | — |

## /api/gmirs

文件：`routes/gmirs.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/gmirs/export` | 管理员（需 JWT） | ===== 一键导出所有成员档案（供前端批量生成 PDF/docx）===== / 安全约束：仅管理员可用（含邮箱/流水/处分的全量导出，不可匿名） |
| `GET` | `/api/gmirs/proxy-image` | 公开 | ===== 图片代理：将 CDN 头像转同源，绕过浏览器 CORS 限制（仅允许七牛 CDN） ===== |
| `GET` | `/api/gmirs/query` | 公开 | ===== 模糊查询成员（返回结果列表，供前端展示） ===== |
| `GET` | `/api/gmirs/user/:id` | JWT 登录 | ===== 单成员档案（贡献点明细分组 + 处分记录 + 防伪验证码） ===== / 安全约束：必须登录；非本人且非管理员只返回公开部分 / （昵称/头像/游戏ID/世代/余额总量），邮箱、贡献点明细、处分记录、防伪码不下发。 |
| `GET` | `/api/gmirs/verify` | 公开 | ===== 验证码查伪：校验某档案上的验证码是否真实有效 ===== |

## /api/launcher-api （挂载路径未在 server.js 找到，按文件名推测）

文件：`routes/launcher-api.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/launcher-api/ask` | JWT 登录 | — |
| `POST` | `/api/launcher-api/heartbeat` | JWT 登录 | — |
| `GET` | `/api/launcher-api/profile` | JWT 登录 | — |
| `GET` | `/api/launcher-api/sync` | JWT 登录 | — |

## /launcher

文件：`routes/launcher.js`（1 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/launcher/home.xaml` | 公开 | — |

## /api/market

文件：`routes/market.js`（59 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/market/admin/archives` | JWT 登录 | — |
| `GET` | `/api/market/admin/audit` | JWT 登录 | — |
| `POST` | `/api/market/admin/categories` | JWT 登录 | — |
| `DELETE` | `/api/market/admin/categories/:id` | JWT 登录 | — |
| `GET` | `/api/market/admin/config` | JWT 登录 | — |
| `PUT` | `/api/market/admin/config` | JWT 登录 | — |
| `POST` | `/api/market/admin/config/simulate` | JWT 登录 | — |
| `GET` | `/api/market/admin/disputes` | JWT 登录 | — |
| `POST` | `/api/market/admin/disputes/:id/resolve` | JWT 登录 | — |
| `GET` | `/api/market/admin/finance` | JWT 登录 | — |
| `POST` | `/api/market/admin/finance/adjust` | JWT 登录 | — |
| `POST` | `/api/market/admin/jobs/run` | JWT 登录 | — |
| `POST` | `/api/market/admin/notify/dispatch` | JWT 登录 | — |
| `GET` | `/api/market/admin/notify/events` | JWT 登录 | — |
| `GET` | `/api/market/admin/orders` | JWT 登录 | — |
| `POST` | `/api/market/admin/orders/:id/refund` | JWT 登录 | — |
| `GET` | `/api/market/admin/reconcile` | JWT 登录 | — |
| `GET` | `/api/market/admin/stores` | JWT 登录 | — |
| `POST` | `/api/market/admin/stores/:id/review` | JWT 登录 | — |
| `POST` | `/api/market/admin/stores/:id/status` | JWT 登录 | — |
| `GET` | `/api/market/config` | 公开 | — |
| `GET` | `/api/market/favorites` | JWT 登录 | — |
| `POST` | `/api/market/favorites` | JWT 登录 | — |
| `DELETE` | `/api/market/favorites/:type/:id` | JWT 登录 | — |
| `GET` | `/api/market/map` | 登录可选 | — |
| `GET` | `/api/market/map/art.png` | 公开 | — |
| `GET` | `/api/market/merchant/finance` | JWT 登录 | — |
| `DELETE` | `/api/market/merchant/locations/:id` | JWT 登录 | — |
| `PUT` | `/api/market/merchant/locations/:id` | JWT 登录 | — |
| `GET` | `/api/market/merchant/orders` | JWT 登录 | — |
| `POST` | `/api/market/merchant/orders/:id/deliver` | JWT 登录 | — |
| `GET` | `/api/market/merchant/products` | JWT 登录 | — |
| `POST` | `/api/market/merchant/products` | JWT 登录 | — |
| `DELETE` | `/api/market/merchant/products/:id` | JWT 登录 | — |
| `PUT` | `/api/market/merchant/products/:id` | JWT 登录 | — |
| `POST` | `/api/market/merchant/refunds/:id/:action` | JWT 登录 | — |
| `GET` | `/api/market/merchant/reviews` | JWT 登录 | — |
| `POST` | `/api/market/merchant/reviews/:id/reply` | JWT 登录 | — |
| `POST` | `/api/market/merchant/reviews/:id/status` | JWT 登录 | — |
| `GET` | `/api/market/merchant/stores` | JWT 登录 | — |
| `POST` | `/api/market/merchant/stores` | JWT 登录 | — |
| `PUT` | `/api/market/merchant/stores/:id` | JWT 登录 | — |
| `POST` | `/api/market/merchant/stores/:id/locations` | JWT 登录 | — |
| `POST` | `/api/market/merchant/stores/:id/renew` | JWT 登录 | — |
| `POST` | `/api/market/merchant/stores/:id/status` | JWT 登录 | — |
| `POST` | `/api/market/merchant/verify` | JWT 登录 | — |
| `GET` | `/api/market/orders` | JWT 登录 | — |
| `POST` | `/api/market/orders` | JWT 登录 | — |
| `GET` | `/api/market/orders/:id` | JWT 登录 | — |
| `POST` | `/api/market/orders/:id/cancel` | JWT 登录 | — |
| `POST` | `/api/market/orders/:id/confirm` | JWT 登录 | — |
| `POST` | `/api/market/orders/:id/dispute` | JWT 登录 | — |
| `POST` | `/api/market/orders/:id/refund` | JWT 登录 | — |
| `POST` | `/api/market/orders/:id/regen-code` | JWT 登录 | — |
| `GET` | `/api/market/products` | 登录可选 | — |
| `GET` | `/api/market/products/:id` | 登录可选 | — |
| `POST` | `/api/market/reviews` | JWT 登录 | — |
| `GET` | `/api/market/stores` | 登录可选 | — |
| `GET` | `/api/market/stores/:id` | 登录可选 | — |

## /api/mc

文件：`routes/mc.js`（3 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/mc/servers` | 公开 | 公开：只回 key/label（给首页/机器人做展示用） / 管理员：额外回 host/port（仅登录且 level>=1 才下发，避免公网直接拿到真实 IP/端口） |
| `GET` | `/api/mc/status` | 公开 | — |
| `GET` | `/api/mc/status-detail` | 管理员（需 JWT） | — |

## /api/mod

文件：`routes/mod.js`（25 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/mod/active-count` | JWT 登录 | 活跃总人数统计（官网看板用） |
| `GET` | `/api/mod/admin/claims` | 公开 | 新申报轮询（功能10：管理员提醒） / 两种调用通道： /  - 服务器模组：带 X-Server-Key，返回 claims + adminUuids（全部管理员已绑定的游戏角色） /  - 客户端模组（管理员玩家）：带 uuid，非管理员返回 403 |
| `GET` | `/api/mod/balance` | X-Server-Key（可选）+ uuid 已绑定 | 余额查询 |
| `GET` | `/api/mod/bind/confirm` | 公开 | 邮件确认链接（浏览器访问） |
| `POST` | `/api/mod/bind/request` | 公开 | 发起绑定：向官网账号邮箱发送确认邮件（公开：需邮箱确认后才生效） |
| `GET` | `/api/mod/bind/status` | 公开 | 查询绑定状态（公开：仅按 uuid 返回其绑定状态） |
| `POST` | `/api/mod/checkin` | X-Server-Key（可选）+ uuid 已绑定 | 签到（模组登录后自动调用，玩家级：uuid 须已绑定） |
| `GET` | `/api/mod/checkin/status` | X-Server-Key（可选）+ uuid 已绑定 | 签到状态（今日是否已签） |
| `POST` | `/api/mod/claims` | X-Server-Key（可选）+ uuid 已绑定 | 提交申报 |
| `POST` | `/api/mod/heartbeat` | 公开 | 活跃心跳上报（玩家级：仅记录已绑定官网账号的活跃 uuid，防伪造） |
| `GET` | `/api/mod/online` | 公开 | 查询在线玩家（仅返回已绑定官网账号的玄剑玩家，且记录在 TTL 内未过期） / serverIp 可选：带则查指定服务器，不带则查全网各服务器 |
| `POST` | `/api/mod/online/join` | X-Server-Key（可选）+ uuid 已绑定 | 客户端上线上报（玩家级：uuid 须已绑定；server 须匹配管理后台配置的白名单 server_ip） |
| `POST` | `/api/mod/online/leave` | X-Server-Key（可选）+ uuid 已绑定 | 客户端下线上报 |
| `POST` | `/api/mod/online/report` | 公开 | 服务端「整表上报」在线名单（mod 心跳定时调用）。 / 与玩家级 join/leave 的区别：这是**快照语义** —— 一次上报即代表该服务器当前的完整在线名单， / 因此先清空该服务器的在线记录再按 players 重建，避免玩家异常退出（没发 leave）导致幽灵在线。 / 需要 serverIp 命中管理后台的白名单（与 join/leave 同一套 matchWhiteList）。 / body: { serverIp: "1.2.3.4", players: [{ uuid, name }] } |
| `GET` | `/api/mod/profile` | X-Server-Key（可选）+ uuid 已绑定 | 模组 GUI 聚合档案（一次拿全，避免模组发多个请求） / 返回内容全部是该玩家自己的数据或站内本就公开的信息： / 昵称/头像/贡献点/等级/排名/称号/代系/今日签到/连续天数/未读通知/待审申报/任务统计/在线人数 |
| `GET` | `/api/mod/servers` | 管理员（需 JWT） | 服务器列表 |
| `POST` | `/api/mod/servers` | 管理员（需 JWT） | 新增服务器 |
| `DELETE` | `/api/mod/servers/:id` | 管理员（需 JWT） | 删除服务器 |
| `PUT` | `/api/mod/servers/:id` | 管理员（需 JWT） | 更新服务器（名称/IP） |
| `GET` | `/api/mod/tasks` | X-Server-Key（可选）+ uuid 已绑定 | 任务列表 |
| `POST` | `/api/mod/tasks/:id/claim` | X-Server-Key（可选）+ uuid 已绑定 | 接取任务 |
| `POST` | `/api/mod/tasks/:id/complete` | X-Server-Key（可选）+ uuid 已绑定 | 提交验证码完成任务 |
| `GET` | `/api/mod/tasks/my` | X-Server-Key（可选）+ uuid 已绑定 | 我的任务 |
| `POST` | `/api/mod/transfer` | X-Server-Key（可选）+ uuid 已绑定 | 转账（玩家级：fromUuid 须已绑定） |
| `GET` | `/api/mod/updates` | 公开 | 增量拉取日报/决策（公开：官网帖子本就公开） |

## /api/notifications

文件：`routes/notifications.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/notifications/` | JWT 登录 | 获取用户通知列表 |
| `DELETE` | `/api/notifications/:id` | JWT 登录 | 删除通知 |
| `PUT` | `/api/notifications/:id/read` | JWT 登录 | 标记通知为已读 |
| `PUT` | `/api/notifications/read-all` | JWT 登录 | 标记所有通知为已读 |

## /api/oauth

文件：`routes/oauth.js`（15 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/oauth/audit` | 公开 | — |
| `GET` | `/api/oauth/authorize` | 公开 | — |
| `POST` | `/api/oauth/authorize` | JWT 登录 | — |
| `GET` | `/api/oauth/clients` | 公开 | — |
| `POST` | `/api/oauth/clients` | 公开 | — |
| `DELETE` | `/api/oauth/clients/:id` | 公开 | — |
| `PUT` | `/api/oauth/clients/:id` | 公开 | — |
| `POST` | `/api/oauth/clients/:id/rotate-secret` | 公开 | — |
| `GET` | `/api/oauth/member` | 公开 | — |
| `GET` | `/api/oauth/mod-callback` | 公开 | GET /api/oauth/mod-callback / 公共客户端（玄剑地图模组、PCL2 定制版等）的固定回调页： / 浏览器完成授权后被重定向到这里，页面把 code / state 展示给用户复制回客户端。 / 只展示、不兑换令牌（PKCE code_verifier 只存在于客户端本地）。 |
| `POST` | `/api/oauth/revoke` | 公开 | — |
| `GET` | `/api/oauth/scopes` | 公开 | — |
| `POST` | `/api/oauth/token` | 公开 | — |
| `GET` | `/api/oauth/userinfo` | 公开 | — |
| `GET` | `/api/oauth/verify` | 公开 | 成员判定逻辑收敛到 lib/member.js（启动器门禁、CDN 鉴权共用同一口径） |

## /api/packs （挂载路径未在 server.js 找到，按文件名推测）

文件：`routes/packs.js`（16 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/packs/` | 登录可选 | — |
| `POST` | `/api/packs/` | 公开 | — |
| `DELETE` | `/api/packs/:id` | 公开 | — |
| `PUT` | `/api/packs/:id` | 公开 | — |
| `POST` | `/api/packs/:id/versions` | 公开 | — |
| `DELETE` | `/api/packs/:id/versions/:versionId` | 公开 | — |
| `GET` | `/api/packs/:slug` | 登录可选 | — |
| `POST` | `/api/packs/:slug/versions/:versionId/download` | 登录可选 | — |
| `POST` | `/api/packs/admin/:id/review` | 公开 | — |
| `GET` | `/api/packs/admin/index/preview` | 公开 | — |
| `POST` | `/api/packs/admin/index/publish` | 公开 | — |
| `GET` | `/api/packs/admin/queue` | 公开 | — |
| `POST` | `/api/packs/admin/versions/:versionId/review` | 公开 | — |
| `GET` | `/api/packs/facets` | 公开 | — |
| `GET` | `/api/packs/index.json` | 公开 | PCL 的默认清单地址仍指向 mc-cdn 的 mods/packs/index.json。 / 这个接口给出「同一份内容」，方便运营核对与一键发布。 / 格式兼容 ModPackList.vb：数组或 { packs: [...] } 都能解析，这里用后者。 |
| `GET` | `/api/packs/mine/list` | JWT 登录 | — |

## /api/password

文件：`routes/password.js`（3 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/password/forgot-password` | 公开 | — |
| `POST` | `/api/password/reset-password` | 公开 | — |
| `GET` | `/api/password/verify-reset-token/:token` | 公开 | — |

## /api/pay-confirm

文件：`routes/pay-confirm.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/pay-confirm/:token` | 公开 | 查询订单（公开，凭 token） |
| `POST` | `/api/pay-confirm/:token/confirm` | 登录可选 | 用户确认支付（公开，凭 token；公共单需登录后绑定当前用户） |
| `POST` | `/api/pay-confirm/admin/link` | 管理员（需 JWT） | 后台：生成缴费链接（管理员） |
| `GET` | `/api/pay-confirm/admin/orders` | 管理员（需 JWT） | 后台：缴费单列表 |
| `GET` | `/api/pay-confirm/admin/sites` | 管理员（需 JWT） | 后台：可选扣款主体列表（含「本站」虚拟项） |

## /api/pay

文件：`routes/pay.js`（26 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/pay/admin/approvals` | 管理员（需 JWT） | — |
| `POST` | `/api/pay/admin/approve/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/pay/admin/records` | 管理员（需 JWT） | — |
| `GET` | `/api/pay/admin/settings` | 管理员（需 JWT） | — |
| `PUT` | `/api/pay/admin/settings` | 管理员（需 JWT） | — |
| `GET` | `/api/pay/admin/summary` | 管理员（需 JWT） | — |
| `POST` | `/api/pay/charge` | JWT 登录 | 创建缴费单（管理员 / 认证成员，决策 1 + 2） / body: { title, amount?, deadline?, note?, targets?: [{userId?\|playerName?\|amount?}], openAll?: boolean, payeeType?: 'event'\|'system' } |
| `GET` | `/api/pay/charge/:token` | JWT 登录 | — |
| `POST` | `/api/pay/charge/:token/close` | JWT 登录 | — |
| `POST` | `/api/pay/charge/:token/pay` | JWT 登录 | — |
| `POST` | `/api/pay/charge/:token/targets` | JWT 登录 | 向已创建的缴费单逐个添加成员（创建者或管理员） / POST /api/pay/charge/:token/targets / body: { targets: [{ userId? \| qq? \| username? \| playerName?, amount? }] } |
| `DELETE` | `/api/pay/charge/:token/targets/:id` | JWT 登录 | — |
| `GET` | `/api/pay/charges` | JWT 登录 | — |
| `GET` | `/api/pay/intents/:token` | JWT 登录 | 扫码后读取付款信息（扫码 ≠ 授权，此处只读） / kind: receive / charge / payer_code 三类码统一入口，前端据此分流 |
| `POST` | `/api/pay/intents/:token/confirm` | JWT 登录 | 付款人本人确认支付（收款码主扫闭环） / body: { amount?: number, note?: string } —— 收款码未定金额时由付款方填写 |
| `POST` | `/api/pay/intents/:token/reject` | JWT 登录 | — |
| `GET` | `/api/pay/members` | JWT 登录 | 成员搜索（开缴费单时「搜索人员逐个加入」用；仅对可开单的人开放） / GET /api/pay/members?q=关键词&exclude=<intentToken> / 支持按 昵称/用户名 模糊匹配，也支持精确 QQ 号；不返回 QQ 号本身，只标记是否已绑定。 |
| `GET` | `/api/pay/payer-code/current` | JWT 登录 | 我的付款码（60 秒刷新，决策 2） / 剩余不足 10 秒时自动续期；返回 token + 剩余秒数 |
| `GET` | `/api/pay/payer-code/pending` | JWT 登录 | — |
| `GET` | `/api/pay/qr.png` | 公开 | 二维码图片（供网页与 QQ 机器人直接发图） / GET /api/pay/qr.png?text=<链接或 token>&size=320 / 公开只读、无鉴权：内容不含敏感信息（token 本身即需付款方本人登录确认才可能扣款）， / 但**只允许**编码本站 `/pay/...` 支付链接或纯 token，其它内容一律拒绝。 |
| `POST` | `/api/pay/receive-code` | JWT 登录 | 生成我的收款码（收款方出示，付款方扫码） / body: { amount?: number, note?: string } |
| `GET` | `/api/pay/records` | JWT 登录 | — |
| `GET` | `/api/pay/render/charge.png` | 公开 | 缴费单海报（公开只读，供 QQ 群机器人直接发图） / GET /api/pay/render/charge/<token>.png / GET /api/pay/render/charge.png?token=<token> / 只含标题/金额/截止/进度与二维码，不含名单姓名。 |
| `GET` | `/api/pay/render/charge/:token.png` | 公开 | — |
| `GET` | `/api/pay/render/summary.png` | 公开 | 财务对账海报（管理数据，必须签名链接） / GET /api/pay/render/summary.png?exp=<epoch>&sig=<hmac> / 机器人先调 GET /api/qqbot/pay/render-url?kind=summary 换短时效链接（QQ 取图不带请求头）。 |
| `POST` | `/api/pay/scan` | JWT 登录 | 收款方扫付款码并输入金额 → 生成「待付款方确认」的收款意图（反扫） / body: { code: '<token \| 链接 \| 整段二维码文本>', amount: number, note?: string } |

## /api/paygate

文件：`routes/paygate.js`（9 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/paygate/admin/logs` | 管理员（需 JWT） | 兑换关键日志（审计，pay_logs） |
| `GET` | `/api/paygate/admin/orders` | 管理员（需 JWT） | 订单列表（管理端，支持状态筛选） |
| `POST` | `/api/paygate/order/create` | 公开 | 外站发起兑换单（站点验签 + 幂等） |
| `POST` | `/api/paygate/order/execute` | 公开 | 外站确认执行（默认自动执行刚创建的单，可带 order_no） / 处理成功扣除/入账并异步回往外站 |
| `GET` | `/api/paygate/order/query` | 公开 | 外站查询订单状态 |
| `GET` | `/api/paygate/sites` | 管理员（需 JWT） | 站点列表 |
| `POST` | `/api/paygate/sites` | 管理员（需 JWT） | 新增站点（生成 api_key 与 secret） |
| `DELETE` | `/api/paygate/sites/:id` | 管理员（需 JWT） | 删除站点 |
| `PUT` | `/api/paygate/sites/:id` | 管理员（需 JWT） | 编辑站点 |

## /api/permissions （挂载路径未在 server.js 找到，按文件名推测）

文件：`routes/permissions.js`（18 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/permissions/audit` | 公开 | — |
| `GET` | `/api/permissions/me` | JWT 登录 | — |
| `GET` | `/api/permissions/registry` | 公开 | — |
| `POST` | `/api/permissions/registry/sync` | 公开 | — |
| `GET` | `/api/permissions/roles` | 公开 | — |
| `POST` | `/api/permissions/roles` | 公开 | — |
| `GET` | `/api/permissions/roles/:id` | 公开 | — |
| `PUT` | `/api/permissions/roles/:id` | 公开 | — |
| `GET` | `/api/permissions/roles/:id/members` | 公开 | — |
| `POST` | `/api/permissions/roles/:id/members` | 公开 | — |
| `DELETE` | `/api/permissions/roles/:id/members/:userId` | 公开 | — |
| `PUT` | `/api/permissions/roles/:id/permissions` | 公开 | — |
| `POST` | `/api/permissions/roles/:id/status` | 公开 | — |
| `GET` | `/api/permissions/templates` | 公开 | — |
| `GET` | `/api/permissions/users/:id/permissions` | 公开 | — |
| `GET` | `/api/permissions/users/:id/roles` | 公开 | — |
| `PUT` | `/api/permissions/users/:id/roles` | 公开 | — |
| `GET` | `/api/permissions/users/search` | 公开 | — |

## /api/player-tasks

文件：`routes/player-tasks.js`（6 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/player-tasks/` | JWT 登录 | 任务列表（公开任务不含验证码；作者/管理员可见自己任务的 code） |
| `POST` | `/api/player-tasks/` | JWT 登录 | 发布玩家任务：校验贡献点足够 → 生成验证码 → 扣除贡献点 → 创建任务 |
| `POST` | `/api/player-tasks/:id/accept` | JWT 登录 | 接取任务（作者不可接取自己的任务；多人可接取，受 max_people 限制） |
| `POST` | `/api/player-tasks/:id/cancel` | JWT 登录 | 取消任务（发布者可取消待接取或进行中任务，退回贡献点） |
| `POST` | `/api/player-tasks/:id/complete` | JWT 登录 | 完成核实：接取者提交发布者提供的验证码 → 贡献点转账到账 |
| `GET` | `/api/player-tasks/mine` | JWT 登录 | 我的玩家任务：我发布的 + 我接取的（含 code、操作入口） |

## /api/posts

文件：`routes/posts.js`（9 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/posts/` | 公开 | — |
| `POST` | `/api/posts/` | JWT 登录 | — |
| `DELETE` | `/api/posts/:id` | JWT 登录 | — |
| `GET` | `/api/posts/:id` | 公开 | — |
| `PUT` | `/api/posts/:id` | JWT 登录 | — |
| `POST` | `/api/posts/:id/comments` | JWT 登录 | — |
| `POST` | `/api/posts/:id/like` | JWT 登录 | — |
| `DELETE` | `/api/posts/:postId/comments/:commentId` | JWT 登录 | — |
| `GET` | `/api/posts/public-stats` | 公开 | — |

## /api/projections

文件：`routes/projections.js`（14 个端点，详见 `docs/PROJECTIONS.md`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/projections/categories` | 公开 | 投影分类列表 |
| `GET` | `/api/projections/` | 公开 | 投影列表（标题/标签搜索、分类、排序、分页；含封面、slug、下载量） |
| `GET` | `/api/projections/admin/stats` | `admin.enter` | 后台统计（总数 / 缺封面 / 已通知） |
| `POST` | `/api/projections/admin/notify-missing-covers` | `admin.enter` | 通知缺封面投影作者（去重，只发一次） |
| `GET` | `/api/projections/:ref` | 可选登录 | 投影详情（`ref` 为 id 或 slug；含版本/截图/协作者/`isEditor`） |
| `POST` | `/api/projections/` | JWT 登录 | 发布投影（封面可选，自动生成 slug 与 v1.0 版本） |
| `PATCH` | `/api/projections/:ref` | 作者/协作者/管理员 | 修改元数据（标题/说明/标签/分类/封面） |
| `PUT` | `/api/projections/:ref/screenshots` | 作者/协作者/管理员 | 覆盖设置截图列表（≤12 张） |
| `POST` | `/api/projections/:ref/versions` | 作者/协作者/管理员 | 上传新版本（版本号 + 更新日志 + 文件） |
| `DELETE` | `/api/projections/:ref/versions/:vid` | 作者/协作者/管理员 | 删除历史版本 |
| `POST` | `/api/projections/:ref/collaborators` | 作者/协作者/管理员 | 添加协作者 |
| `DELETE` | `/api/projections/:ref/collaborators/:userId` | 作者/协作者/管理员 | 移除协作者 |
| `POST` | `/api/projections/:ref/download/:vid?` | 公开 | 下载计数并返回文件直链 |
| `DELETE` | `/api/projections/:ref` | 作者或管理员 | 删除投影及其版本、截图、协作者 |

## /api/push

文件：`routes/push.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/push/status` | JWT 登录 | 查询当前用户订阅状态 |
| `POST` | `/api/push/subscribe` | JWT 登录 | 保存订阅 |
| `POST` | `/api/push/unsubscribe` | JWT 登录 | 取消订阅 |
| `GET` | `/api/push/vapid-public-key` | 公开 | VAPID 公钥 |

文件：`routes/admin-push.js`（后台查看 WebPush 订阅）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/admin/push/subscriptions?search=&limit=&offset=` | `admin.users.view` | 按账号聚合的订阅列表（设备数、首次/最近订阅时间、设备主机与时间）；返回 `enabled`（VAPID 是否配置）与 `total`/`matched` 统计 |
| `DELETE` | `/api/admin/push/subscriptions/:id` | `admin.users.edit` | 移除某台设备的订阅记录 |

## /api/qqbot/pay

文件：`routes/qqbot-pay.js`（10 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/qqbot/pay/approve/:id` | 公开 | 群内审批（管理员绑定账号） / POST /api/qqbot/pay/approve/:id  body: { qq, action: 'approve' \| 'reject' } |
| `POST` | `/api/qqbot/pay/charge` | 公开 | 创建缴费单（仅管理员或认证成员；权限校验在 pay.createCharge 内统一实现） / body: { qq, title, amount?, targets?: (string\|{qq,playerName?})[], openAll?, deadline?, note?, payeeType? } |
| `GET` | `/api/qqbot/pay/charge-poster` | 公开 | 缴费单海报图信息（机器人发图用） / GET /api/qqbot/pay/charge-poster?token=<token> |
| `POST` | `/api/qqbot/pay/help-card` | 公开 | 上传/更新群指令帮助数据，返回可直接发群的图片地址 / POST /api/qqbot/pay/help-card / body: { title, subtitle, groups:[{ name, items:[{ name, aliases?, desc }] }] } / 同一份内容 hash 相同 → 地址不变，机器人可自行缓存。 |
| `GET` | `/api/qqbot/pay/help-card/:hash.png` | 公开 | — |
| `POST` | `/api/qqbot/pay/payer-code` | 公开 | 机器人代已绑定用户生成付款码（60 秒刷新） / body: { qq } |
| `GET` | `/api/qqbot/pay/pending-approvals` | 公开 | 待审批大额支付（机器人轮询播报用，只读） / GET /api/qqbot/pay/pending-approvals |
| `POST` | `/api/qqbot/pay/receive-code` | 公开 | 机器人代已绑定用户生成收款码 / body: { qq, amount?, note? } |
| `GET` | `/api/qqbot/pay/records` | 公开 | 查询某 QQ 的支付记录（仅限本人，只读） / GET /records?qq=...&limit=20 |
| `GET` | `/api/qqbot/pay/render-url` | 公开 | 渲染图片的签名短链接（QQ 取图不带请求头，所以不能直接用带鉴权的图片接口） / GET /api/qqbot/pay/render-url?kind=summary |

## /api/qqbot/rag

文件：`routes/qqbot-rag.js`（2 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/qqbot/rag/ask` | 公开 | — |
| `GET` | `/api/qqbot/rag/health` | 公开 | — |

## /api/qqbot

文件：`routes/qqbot.js`（7 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/qqbot/bind` | 公开 | ===== 机器人：发起绑定（生成一次性码） ===== |
| `POST` | `/api/qqbot/confirm` | JWT 登录 | ===== 用户：确认绑定（登录态，输入一次性码） ===== |
| `POST` | `/api/qqbot/confirm-code` | 公开 | ===== 机器人：核销确认（管理员私聊操作，bot token） ===== |
| `GET` | `/api/qqbot/me` | JWT 登录 | ===== 用户：查询当前账号绑定状态（登录态） ===== |
| `POST` | `/api/qqbot/task-complete` | 公开 | ===== 机器人：玩家任务完成验证码（接取者私聊提交，bot token） ===== |
| `GET` | `/api/qqbot/user` | 公开 | ===== 机器人：按 QQ 查绑定用户（供 #查自己） ===== |
| `POST` | `/api/qqbot/verify-code` | 公开 | ===== 机器人：核销码验证（群内普通成员可查，bot token） ===== |

## /api/rag

文件：`routes/rag.js`（1 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/rag/retrieve` | JWT 登录 | POST /api/rag/retrieve / body: { query, topK? } |

## /api/rankings

文件：`routes/rankings.js`（6 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/rankings/checkin` | 公开 | — |
| `GET` | `/api/rankings/contribution` | 公开 | — |
| `GET` | `/api/rankings/online-time` | 公开 | 上线时长排行榜（模组采集的在线时长累计，online_time 表） |
| `GET` | `/api/rankings/posts-likes` | 公开 | — |
| `GET` | `/api/rankings/posts-views` | 公开 | — |
| `GET` | `/api/rankings/stock` | 公开 | — |

## /api/shared

文件：`routes/shared.js`（25 个端点），业务逻辑 `lib/shared-accounts.js`，数据表见 `migrations/145_shared_accounts.js`，完整说明见 [SHARED_ACCOUNTS.md](./SHARED_ACCOUNTS.md)。

全部端点要求 JWT 登录。

### 用户端（权限 `shared.access`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/shared/overview` | `shared.access` | 总览：设置、可用共享号、我的预约、协议状态、冻结、配额、候补、信用、事故、余额、服务器时间 |
| `GET` | `/api/shared/agreement` | `shared.access` | 当前协议版本与正文、是否已签 |
| `POST` | `/api/shared/agreement/sign` | `shared.access` | 签署当前版本协议 |
| `GET` | `/api/shared/calendar` | `shared.access` | 共享号时段网格（`accountId`、`days` ≤ 7、`from`） |
| `POST` | `/api/shared/bookings` | `shared.access` | 预约 `{accountId,startAt,slotCount}`（需已签协议、未冻结、配额内） |
| `POST` | `/api/shared/bookings/:id/cancel` | `shared.access` | 取消预约（开始前不足免费时限按爽约） |
| `POST` | `/api/shared/bookings/:id/checkin` | `shared.access` | 签到开始使用（开始前 `early_checkin_minutes` 内） |
| `POST` | `/api/shared/bookings/:id/end` | `shared.access` | 结束使用并释放剩余时段给候补 |
| `POST` | `/api/shared/bookings/:id/code` | `shared.access` | 经 IMAP 读取最新微软登录验证码（仅 active 预约，限频） |
| `GET` | `/api/shared/my/code-requests` | `shared.access` | 我的取码审计记录 |
| `POST` | `/api/shared/waitlist` | `shared.access` | 加入候补 `{accountId,startAt,slotCount}` |
| `POST` | `/api/shared/waitlist/:id/claim` | `shared.access` | 确认候补（offer 有效期内） |
| `DELETE` | `/api/shared/waitlist/:id` | `shared.access` | 取消候补 |
| `POST` | `/api/shared/incidents` | `shared.access` | 提交事故申报 |

### 管理端

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/shared/admin/overview` | `shared.manage` / `shared.review` | 先执行超时扫描，再返回设置、账号台账、统计、预约、候补、信用、事故、取码、协议；另含 `agreementPreviewText`（按当前设置替换占位符的生效协议正文）与 `agreementDefaultText`（内置默认正文） |
| `POST` | `/api/shared/admin/accounts` | `shared.manage` | 新建共享号（IMAP 密码 AES-256-GCM 加密存储） |
| `PUT` | `/api/shared/admin/accounts/:id` | `shared.manage` | 修改共享号（`imapPass` 留空不改密码） |
| `DELETE` | `/api/shared/admin/accounts/:id` | `shared.manage` | 归档共享号（有进行中预约返回 409） |
| `POST` | `/api/shared/admin/accounts/:id/test` | `shared.manage` | 测试 IMAP 连接（失败 502） |
| `PUT` | `/api/shared/admin/settings` | `shared.manage` | 更新系统设置（写审计 `shared_settings_update`）；含协议编辑字段 `agreement_version`（≤40 字，空回退 `v1`）与 `agreement_text`（≤30000 字，空 = 内置默认正文；正文支持占位符 `${cancel_free}` `${grace}` `${version}`）；以及 `remind_minutes`（0–120，默认 5，预约开始前提醒分钟数，0 关闭）、`end_remind_minutes`（0–120，默认 5，预约结束前「即将下线」提醒分钟数，0 关闭） |
| `POST` | `/api/shared/admin/bookings/:id/action` | `shared.manage` | 强制操作预约 `{action:'cancel'|'done'|'missed'}` |
| `PUT` | `/api/shared/admin/credit-events/:id/reverse` | `shared.review` | 撤销爽约处罚（退回贡献点 / 解除冻结） |
| `PUT` | `/api/shared/admin/incidents/:id` | `shared.review` | 处理事故申报（受理 / 赔付 / 驳回） |
| `POST` | `/api/shared/admin/sweep` | `shared.manage` | 手动执行一次超时扫描 |
| `GET` | `/api/shared/admin/bookings/:id/code-requests` | `shared.manage` / `shared.review` | 指定预约的取码审计 |

## /api/shop

文件：`routes/shop.js`（13 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/shop/admin/items` | 管理员（需 JWT） | 管理端：获取全部商品（含停用） |
| `GET` | `/api/shop/admin/sales` | 管理员（需 JWT） | 商品营业额统计（管理端）：总营业额 + 近7天每日 + 按商品聚合 |
| `POST` | `/api/shop/confirm` | 管理员（需 JWT） | — |
| `GET` | `/api/shop/items` | 公开 | — |
| `POST` | `/api/shop/items` | 管理员（需 JWT） | — |
| `DELETE` | `/api/shop/items/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/shop/items/:id` | 公开 | — |
| `PUT` | `/api/shop/items/:id` | 管理员（需 JWT） | — |
| `POST` | `/api/shop/items/:id/buy` | JWT 登录 | — |
| `GET` | `/api/shop/my-items` | JWT 登录 | — |
| `GET` | `/api/shop/my-permissions` | JWT 登录 | 我的有效权限（兑换的仓库/机器使用权限） |
| `GET` | `/api/shop/my-titles` | JWT 登录 | — |
| `POST` | `/api/shop/verify` | 管理员（需 JWT） | — |

## /api/skins

文件：`routes/skins.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `DELETE` | `/api/skins/` | JWT 登录 | 移除自己的皮肤（清空 skin_path 并删除文件） |
| `POST` | `/api/skins/` | JWT 登录 | 上传自己的皮肤 |
| `GET` | `/api/skins/lookup` | 公开 | — |
| `GET` | `/api/skins/random` | 公开 | 随机皮肤池：返回一个随机用户的皮肤及其名字（游戏ID 留空时用用户名） |

## /api/stock （未挂载）

文件：`routes/stock.js`（14 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/stock/portfolio` | JWT 登录 | — |
| `GET` | `/api/stock/stocks` | 公开 | — |
| `POST` | `/api/stock/stocks` | 管理员（需 JWT） | — |
| `DELETE` | `/api/stock/stocks/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/stock/stocks/:id` | 公开 | — |
| `PUT` | `/api/stock/stocks/:id` | 管理员（需 JWT） | — |
| `POST` | `/api/stock/stocks/:id/buy` | JWT 登录 | — |
| `GET` | `/api/stock/stocks/:id/history` | 公开 | — |
| `GET` | `/api/stock/stocks/:id/kline` | 公开 | 获取K线数据（OHLC） |
| `POST` | `/api/stock/stocks/:id/restore` | 管理员（需 JWT） | — |
| `POST` | `/api/stock/stocks/:id/sell` | JWT 登录 | — |
| `GET` | `/api/stock/stocks/all` | 管理员（需 JWT） | — |
| `GET` | `/api/stock/transactions` | JWT 登录 | — |
| `POST` | `/api/stock/trigger-update` | 管理员（需 JWT） | — |

## /api/submissions

文件：`routes/submissions.js`（5 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/submissions/` | JWT 登录 | — |
| `POST` | `/api/submissions/` | JWT 登录 | — |
| `DELETE` | `/api/submissions/:id` | JWT 登录 | — |
| `GET` | `/api/submissions/:id` | JWT 登录 | — |
| `GET` | `/api/submissions/mine` | JWT 登录 | — |

## /api/tasks

文件：`routes/tasks.js`（9 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/tasks/` | JWT 登录 | 任务列表（普通用户看不到 code；1/2 级可见 code 以便核验） |
| `POST` | `/api/tasks/` | 管理员（需 JWT） | 创建任务（生成完成验证码，仅 1/2 级可见） |
| `GET` | `/api/tasks/:id` | JWT 登录 | 任务详情 |
| `PUT` | `/api/tasks/:id` | 管理员（需 JWT） | 管理端：编辑任务（标题/描述/奖励/上下线/人数限制） |
| `POST` | `/api/tasks/:id/claim` | JWT 登录 | 接取任务 |
| `GET` | `/api/tasks/:id/claims` | 管理员（需 JWT） | 管理端：任务领取/完成记录 |
| `POST` | `/api/tasks/:id/complete` | JWT 登录 | 提交完成验证码 → 完成任务并发放贡献点 |
| `GET` | `/api/tasks/admin/list` | 管理员（需 JWT） | 管理端：全部任务（含停用，1/2 级可见 code） |
| `GET` | `/api/tasks/my/all` | JWT 登录 | 我接取的任务 |

## /api/team

文件：`routes/team.js`（10 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/team/configs` | 管理员（需 JWT） | — |
| `POST` | `/api/team/configs` | 管理员（需 JWT） | — |
| `DELETE` | `/api/team/configs/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/team/configs/:id` | 管理员（需 JWT） | — |
| `PUT` | `/api/team/configs/:id` | 管理员（需 JWT） | — |
| `GET` | `/api/team/export/:id` | X-Server-Key | — |
| `POST` | `/api/team/import` | X-Server-Key | — |
| `GET` | `/api/team/list` | X-Server-Key | — |
| `GET` | `/api/team/public` | 公开 | — |
| `GET` | `/api/team/public/:id` | 公开 | — |

## /api/titles

文件：`routes/titles.js`（10 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/titles/` | 公开 | — |
| `POST` | `/api/titles/` | 管理员（需 JWT） | — |
| `DELETE` | `/api/titles/:id` | 管理员（需 JWT） | — |
| `PUT` | `/api/titles/:id` | 管理员（需 JWT） | — |
| `POST` | `/api/titles/:id/buy` | JWT 登录 | — |
| `GET` | `/api/titles/all` | 管理员（需 JWT） | — |
| `PUT` | `/api/titles/equip` | JWT 登录 | — |
| `POST` | `/api/titles/grant` | 管理员（需 JWT） | 管理员：头衔给予 —— 把指定头衔直接放进该玩家的仓库（我的库存 → 我的称号） / POST /api/titles/grant   body: { userId, titleId } / 与购买的差别：不扣贡献点、不需要玩家已拥有；发完给玩家一条站内通知。 |
| `GET` | `/api/titles/my` | JWT 登录 | — |
| `GET` | `/api/titles/user/:userId` | 管理员（需 JWT） | 管理员：查看某个玩家已拥有的头衔（头衔给予面板用，避免重复发放） / GET /api/titles/user/:userId |

## /api/updates

文件：`routes/updates.js`（4 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/updates/android/latest.json` | 公开 | Android 更新元数据 |
| `GET` | `/api/updates/files/*` | 公开 | 更新文件下载（302 到 CDN），支持多级路径如 android/xuanjian-guild-1.0.0.apk |
| `GET` | `/api/updates/latest.yml` | 公开 | Electron 更新清单：把文件 URL 改写为 CDN 完整地址 |
| `GET` | `/api/updates/release-notes.json` | 公开 | 更新公告 |

## /api/upload

文件：`routes/upload.js`（7 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `POST` | `/api/upload/image` | JWT 登录 | 上传图片 |
| `POST` | `/api/upload/images` | JWT 登录 | 上传多张图片 |
| `DELETE` | `/api/upload/object` | JWT 登录 | 删除已上传对象（仅自己目录；管理员可删任意合法前缀） / body: { key } |
| `POST` | `/api/upload/pack-token` | 公开 | 生成整合包（.mrpack）上传凭证（前端 XHR 直传，最大 512MB） / 只有具备 packs.upload 的账号能拿到凭证；对象 Key 固定落在 packs/ 前缀， / 服务端在挂载版本时会再校验一次前缀，避免把任意 CDN 对象挂成整合包。 |
| `POST` | `/api/upload/pressroom-token` | JWT 登录 | 生成 Pressroom 素材上传凭证（图片/文档，最大 20MB） / 供北域出版工坊（Northland Pressroom）直接上传素材，需要 assets:write； / 站内登录令牌不受 scope 限制，保持既有行为。 |
| `POST` | `/api/upload/projection-token` | JWT 登录 | 生成投影文件（.litematic）上传凭证（前端 XHR 直传，最大 20MB） |
| `POST` | `/api/upload/token` | JWT 登录 | 生成七牛直传凭证（前端 XHR 直传，带进度回调） / body: { kind, filename } |

## /api/wiki

文件：`routes/wiki.js`（38 个端点）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/api/wiki/` | 登录可选 | — |
| `POST` | `/api/wiki/` | JWT 登录 | — |
| `DELETE` | `/api/wiki/:id` | 公开 | — |
| `PUT` | `/api/wiki/:id` | JWT 登录 | — |
| `POST` | `/api/wiki/:id/archive` | 公开 | — |
| `POST` | `/api/wiki/:id/publish` | 公开 | — |
| `POST` | `/api/wiki/:id/restore` | 公开 | — |
| `POST` | `/api/wiki/:id/revisions/:revisionId/restore` | 公开 | — |
| `GET` | `/api/wiki/:slug` | 登录可选 | — |
| `GET` | `/api/wiki/:slug/history` | 登录可选 | — |
| `GET` | `/api/wiki/:slug/history/:revisionId` | 登录可选 | — |
| `GET` | `/api/wiki/:slug/related` | 登录可选 | — |
| `GET` | `/api/wiki/resolve` | 登录可选 | — |
| `GET` | `/api/wiki/admin/pages` | 公开 | — |
| `GET` | `/api/wiki/admin/revisions` | 公开 | — |
| `GET` | `/api/wiki/card/:slug.png` | 公开 | GET /api/wiki/card/:slug.png / 公开只读（内容本就是已发布的公开词条，QQ 取图不带请求头，与 #help 卡片一致）。 / 只出已发布页；按 slug+updated_at 内存缓存；1 分钟 60 次限流。 |
| `GET` | `/api/wiki/categories` | 登录可选 | — |
| `POST` | `/api/wiki/categories` | 公开 | — |
| `DELETE` | `/api/wiki/categories/:id` | 公开 | — |
| `PUT` | `/api/wiki/categories/:id` | 公开 | — |
| `GET` | `/api/wiki/categories/:slug` | 登录可选 | — |
| `DELETE` | `/api/wiki/comments/:id` | JWT 登录 | — |
| `GET` | `/api/wiki/id/:id` | JWT 登录 | — |
| `GET` | `/api/wiki/pages/:id/comments` | 登录可选 | — |
| `POST` | `/api/wiki/pages/:id/comments` | JWT 登录 | — |
| `POST` | `/api/wiki/preview` | JWT 登录 | — |
| `GET` | `/api/wiki/review-config` | 公开 | — |
| `PUT` | `/api/wiki/review-config` | 公开 | — |
| `POST` | `/api/wiki/review-config/test` | 公开 | — |
| `GET` | `/api/wiki/search` | 登录可选 | — |
| `GET` | `/api/wiki/slug-suggest` | 公开 | — |
| `GET` | `/api/wiki/stats` | 公开 | — |
| `GET` | `/api/wiki/submissions` | 公开 | — |
| `GET` | `/api/wiki/submissions/:id` | 公开 | — |
| `POST` | `/api/wiki/submissions/:id/approve` | 公开 | — |
| `POST` | `/api/wiki/submissions/:id/reject` | 公开 | — |
| `POST` | `/api/wiki/submissions/:id/reward` | 公开 | — |
| `GET` | `/api/wiki/submissions/mine` | JWT 登录 | — |
| `GET` | `/api/wiki/submissions/pending-count` | 公开 | — |
