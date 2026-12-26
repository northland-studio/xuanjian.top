# 直播间与多路直播（LIVE）

> 代码：`lib/live.js`（数据 + 令牌 + 弹幕房间）、`routes/live.js`（REST + SRS 回调）、
> `frontend/src/pages/Live.jsx`（观看端）、`frontend/src/components/LiveAdminPanel.jsx`（后台）、
> `frontend/src/styles/live.css`、迁移 `migrations/141_live.js` / `migrations/142_live_multi.js`。

## 1. 架构一览

```
主播 OBS ──RTMP──► 64.90.13.2 nginx stream 中转 ──► 143.20.156.16:1935 SRS
                                                     │  HLS (:9080) → nginx https://live.xuanjian.top/live/<slug>.m3u8
                                                     │  on_publish / on_unpublish → HK 主站 /api/live/srs/*
观众浏览器 ◄─ HLS(带 token) ─ live.xuanjian.top …◄──┘
观众浏览器 ◄─ 弹幕 WS / 接口 ─ https://xuanjian.top /api/live/*
```

- **主站（HK，xuanjian.top）**：页面、播放令牌签发、弹幕 WebSocket、后台管理、SRS hook。
- **媒体机（4H8G）**：SRS 6.0-r4 推流/转封装，HLS 输出；`https://live.xuanjian.top` 前有 nginx：
  - `location ~ ^/live/` 走 `auth_request /_live_verify`（转发到 `https://xuanjian.top/api/live/verify`，带 `X-Original-URI`），校验通过才回源 SRS。
  - `location /srs-api/` 只给 HK 主站调用 SRS HTTP API（校验 `X-Live-Hook-Secret`）。
  - `127.0.0.1:9190` 把 SRS 的 `on_publish` / `on_unpublish` 回调加签名头后转发到主站。
- 承载结构：一个进程一张频道表，详见下节。

## 2. 概念模型（多路直播）

| 概念 | 表 | 说明 |
| --- | --- | --- |
| 频道 / 主播位 | `live_streams` | 一行 = 一个可推流的主播位。数量不限。`slug` 唯一（`main` 为历史默认频道，不能删）。字段：`title/description/cover_url/stream_key/status(idle|live|offline)/allow_guest/guest_seconds/owner_id/max_* /transcode_ladder …` |
| 赛事（多路聚合） | `live_events` | 一行 = 一场活动。`slug` 唯一，`title/description/cover_url/status(standby|live|ended)/primary_stream_id/started_at/ended_at` |
| 赛事挂载主播位 | `live_event_streams` | `event_id + stream_id`（唯一），`role_label`（如「上帝视角」「红队」）、`sort` 排序 |
| 弹幕 | `live_messages` | `event_id = 0` → 单频道聊天室（`stream_id` 有效）；`event_id > 0` → 赛事共享聊天室（此时 `stream_id = 0`） |
| 禁言 | `live_bans` | `event_id = 0` 按频道禁言；`> 0` 按赛事禁言 |

迁移 `142_live_multi.js` 建 `live_events` / `live_event_streams`，给 `live_messages`、`live_bans` 加 `event_id`（默认 0）+ 索引。
执行：`node migrations/run.js`（幂等，见 `migrations/run.js`）。

## 3. 播放令牌

`lib/live.js`：

- `signPlayToken({ userId, slug, slugs, eventId, guest, ttl })` → HMAC 令牌，payload 含 `u`（用户）、`s`（主 slug）、`ss`（允许的 slug 数组）、`ev`（赛事 id）、`g`（试看）、`e`（过期秒）。
- `verifyPlayToken(token)` / `tokenAllowsStream(payload, name)`：媒体文件名必须落在 `ss` 里，否则 403。
- `signTrialStart(startSec)` / `verifyTrialStart(v)`：游客试看起点签名（cookie），保证刷新不重置试看。
- `previewReadyAt(token)`：试看到期时间。

游客试看：`guest_preview !== '0'` 且主频道 `allow_guest` 且 `guest_seconds > 0`，令牌 TTL = 剩余试看秒数。
登录用户：令牌 6 小时，一个令牌覆盖赛事内全部主播位。后台亦可手动 `start`/`stop`，不影响令牌逻辑。

## 4. REST 接口（挂载在 `/api/live`）

### 4.1 观众/公开

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/config?slug=<slug>` 或 `?event=<eventSlug>` | 直播开关、试看开关、频道/赛事信息与视角列表 |
| GET | `/events?includeEnded=1` | 赛事列表（含在线人数、视角列表） |
| GET | `/event/:slug` | 单个赛事 |
| GET | `/stream/:slug` | 单个频道（含所属赛事 slug 列表） |
| POST | `/play-token` body `{ slug }` 或 `{ event }` | 签发播放令牌；返回 `urls`、`urlsBySlug`、`stream`、`streams`、`event` |
| GET | `/messages?slug=` 或 `?event=&limit=` | 最近弹幕（首屏） |
| GET | `/verify` | nginx `auth_request`：校验 `?token=` / `Authorization: Bearer` / `X-Original-URI` 中的 `?token=`，并校验 `/live/<name>.m3u8|flv` 的 name 在令牌 `ss` 内 |

### 4.2 主播

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/my-streams` | 我负责的频道与推流码（有 `live.broadcast` 权限看全部） |

### 4.3 管理（`live.manage` / `live.moderate`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| GET | `/admin/overview` | 全局设置、全部频道（含在线数、推流服务器、转码配置）、赛事（含在线数）、SRS 状态 |
| PUT | `/admin/settings` | 全局设置（`enabled/guest_preview/require_guild_origin/…`） |
| POST | `/admin/streams` | 新建频道 `{ slug, title }`（slug 校验 `/^[a-z0-9][a-z0-9_-]{1,31}$/`） |
| PUT | `/admin/streams/:id` | 修改频道 |
| DELETE | `/admin/streams/:id` | 删除频道（`main` 不可删；`live` 中不可删） |
| POST | `/admin/streams/:id/start` / `stop` | 手动开播/下播 |
| POST | `/admin/streams/:id/rotate-key` | 轮换推流密钥 |
| POST | `/admin/events` | 新建赛事 `{ slug, title, description, coverUrl, primaryStreamId, members:[{streamId, roleLabel, sort}] }`（slug 校验 `/^[a-z0-9][a-z0-9_-]{1,47}$/`） |
| PUT | `/admin/events/:id` | 修改赛事（同上 + `status`） |
| DELETE | `/admin/events/:id` | 删除赛事 |
| POST | `/admin/events/:id/start` / `end` | 赛事开始/结束 |
| GET | `/admin/messages?streamId=` 或 `?eventId=` | 弹幕列表（按作用域） |
| DELETE | `/admin/messages/:id` | 删除弹幕（软删除后广播） |
| GET | `/admin/viewers?slug=` 或 `?event=` | 当前在线观众 |
| POST | `/admin/announce` / `ban` / `unban` / `kick` | 系统公告 / 禁言 / 解禁 / 踢人，body 带 `{ streamId, eventId }` |

### 4.4 SRS 回调（内网 + `X-Live-Hook-Secret`）

| 方法 | 路径 | 说明 |
| --- | --- | --- |
| POST | `/srs/on_publish` | SRS 推流鉴权（校验 `stream=slug` + `param=?key=`），拒播返回非 0；启动分辨率超限监听 |
| POST | `/srs/on_unpublish` | 断流后收尾（状态置 idle、写入结束时间、系统消息） |

## 5. 弹幕 WebSocket

`server.js:299-300` → `require('./lib/live').initLiveWs(server)`，端点 `/api/live/ws`：

- 连接：`/api/live/ws?slug=<slug>`（单频道聊天室）或 `/api/live/ws?event=<eventSlug>`（赛事共享聊天室；登录后还需带 token 才会进入发言态）。
- 房间键：`streamRoom(streamId)` = `stream:<id>`；`eventRoom(eventId)` = `event:<id>`。

| 方向 | type | 说明 |
| --- | --- | --- |
| S→C | `init` | 首帧：模式（`mode: 'event'`）、赛事/频道信息、视角列表、在线数、最近弹幕、自身身份 |
| S→C | `online` | 在线人数变化 |
| S→C | `stream` | 某频道状态变化（`live`/`idle`、观众、标题） |
| S→C | `event-updated` | 赛事信息/挂载变化（后台改赛事后推给赛事房间） |
| S→C | `chat` | 新弹幕（`message: { id, userId, nickname, avatar, content, type }`） |
| S→C | `delete` | 弹幕被删（按 id） |
| S→C | `mute` / `unmute` / `kicked` | 禁言 / 解禁 / 被踢出 |
| S→C | `chat_error` | 发言被拒（未登录 / 被禁言 / 内容不合规） |
| S→C | `pong` | 心跳回应 |
| C→S | `ping` | 心跳 |
| C→S | `chat` | 发言 `{ content }`；需登录、未被禁言（`isMutedInRoom` 同时查频道与赛事两条禁言） |

系统消息：`systemMessage({ streamId, eventId, content, only })` 落库（`type='system'`）+ 广播。`only:true` 时 `streamId=0/eventId>0` 只进赛事房间。

## 6. 观看端 `/live`

- 路由（`frontend/src/App.jsx`）：
  - `/live` → 单频道（默认 `main`；`?slug=<slug>` 指定其它频道）
  - `/live/e/:eventSlug` → 多路直播（赛事）
- 单频道页若存在进行中的赛事，会显示「进入多路直播 →」链接（`GET /api/live/events`）。
- 播放：`startPlayback(slug)` 取 `/play-token`（`{ slug }` 或 `{ event }`），用 `r.urlsBySlug[slug].hls` 建 Hls.js，`xhrSetup` 给每个请求（含变体 m3u8、分片 `.ts`）追加 `?token=`。
- 多视角：赛事且有 ≥2 个视角时显示视角胶囊（roleLabel / 开播状态红点 / live 高亮），点击 `switchTo(slug)` 重取 token 切源；WS `stream` 事件里，当前视角 live → 自动播放；其它视角开播且当前视角未开播 → 自动切过去；当前视角断流 → 显示遮罩。
- 游客试看：倒计时到 0 销毁 Hls + 遮罩「试看已结束」；登录按钮回跳当前页。
- 弹幕：连 `/api/live/ws?event=` 或 `?slug=`，`init` 里拿到模式与视角列表；未登录输入提示「登录后才能发言」。

## 7. 后台 `/admin#live`（LiveAdminPanel，adm-* 统一风格）

1. **概览**：频道数 / 合计在线 / 赛事数 / 观看入口链接。
2. **频道池**：表列出全部频道（sparkline 状态、在线、负责人）；「编辑」为该频道当前操作对象；可开播/下播、轮换推流密钥、删除（`main` 不可删）；底部「新建频道」（slug + 标题）。
3. **全局设置**：直播开关、游客试看、试看秒数等，保存。
4. **当前频道信息**：标题、描述、试看开关/秒数、封面（上传）、手动开播/下播。
5. **推流信息**：
   - 服务器：`rtmp://64.90.13.2/live`（主站中转，国内线路最优；直连 `rtmp://live.xuanjian.top/live` 亦在 overview 返回）
   - OBS 串流密钥：`<slug>?key=<streamKey>`
   - 完整地址：`rtmp://64.90.13.2/live/<slug>?key=<streamKey>`
   - 观看地址：`https://xuanjian.top/live?slug=<slug>`
   - 转码配置（`transcodeConf`）折叠面板
6. **赛事**：表列赛事（标题 + slug、状态、视角数、在线人数、主视角、按钮：打开 / 复制链接 / 编辑 / 开始 / 结束 / 删除）；「新建赛事」按钮展开表单（slug、标题、封面、描述、主视角下拉、成员行：频道勾选 + 视角名 + 排序）。
7. **弹幕管理**：顶部选择作用域（某频道 / 某赛事），下方「消息（最近 50 条）」与「在线观众」两栏；观众可禁言（秒）或踢出；有公告输入框。

> 截图（线上）：`promo/shots/live-admin-*.png`（如有）、`live-page-playing5.png`、`live-page-trial-ended.png`。

## 8. 推流（OBS）

- 服务器：`rtmp://64.90.13.2/live`
- 串流密钥：`<slug>?key=<streamKey>`（**必须带 `?key=`**；把 slug 写进服务器路径会导致 SRS 解析成别的流名而拒播）
- 分辨率上限：`enforcePublishLimits` 推流 5s 后通过 SRS HTTP API 读取推流参数，超过频道设置上限即自动断流并发系统消息。
- 转码：`buildSrsTranscodeConf(stream)` 生成 SRS 转码配置（后台仅展示，未启用）。

## 9. 部署

改动文件（相对仓库根）：

```
lib/live.js            # 多路：令牌 ss、事件 CRUD、房间键、systemMessage、isMutedInRoom
routes/live.js         # /events /event /stream /play-token(多路) /verify(ss) /admin/(events|streams|messages|viewers|ban|unban|kick|announce 作用域)
migrations/142_live_multi.js
frontend/src/App.jsx                  # 新增 /live/e/:eventSlug 路由
frontend/src/pages/Live.jsx           # 多路观看端
frontend/src/components/LiveAdminPanel.jsx  # 频道池 + 赛事 + 弹幕作用域
frontend/src/styles/live.css
docs/LIVE.md
```

部署脚本：`scripts/deploy-live-multi-20261227.ps1`（打包 dist/dist-ssr + 后端文件 → scp HK）与 `scripts/deploy-live-multi-remote-20261227.sh`（HK 上备份 → 拷贝 → `node --check` → `node migrations/run.js` → 解包 dist → `node scripts/prerender.js --clean` → `pm2 restart xuanjian-guild --update-env` → 验证）。SRS/nginx（4H8G 与 HK 中转）本次**无改动**。

## 10. 验证清单

- `node --check lib/live.js routes/live.js` 通过；`npx vite build` / `npx vite build --ssr` 通过。
- 迁移 142 在 HK 生产库执行（`--backup` 备份，幂等）。
- 线上端点：`/api/live/config?slug=main`、`/api/live/events`、`/api/live/config?event=<slug>`、`/api/live/play-token`（频道/赛事）、`/api/live/verify` 覆盖 `ss` 与否 200/403；`/api/live/admin/events` CRUD；WS `?event=` 的 `init`/`stream`/`chat`/`online`。
- 前端：`/live?slug=<新频道>`、`/live/e/<赛事 slug>` 多视角切换、后台赛事表单创建/编辑/开始结束。

## 11. 已知限制与后续

- 无服务端录像/回放（SRS DVR 未开）；4H8G 磁盘余量小（`/` 仅剩约 2.5G）。
- 同一时刻只挂载「一个 HLS 视角」在 `<video>` 里播放，未做多路同屏布局（可后续做宫格）。
- 赛事聊天室是单一聊天室（不按视角分房）。
- 推流端多路时每个主播位独立 OBS 推流（slug 不同）。

## 12. 上线记录（2026-12-27，迁移 142）

- 部署脚本：`scripts/deploy-live-multi-20261227.ps1` → HK `/root/deploy-20261227-livemulti/deploy.sh`。
- 迁移：`[142] live_multi`（73ms）；`live_events` / `live_event_streams` 建表，`live_messages` / `live_bans` 加 `event_id`；表清单 `live_bans live_event_streams live_events live_messages live_settings live_streams`。
- 前端产物入口 `assets/index-RYJCeRLn.js`，SSG 117 页，`/live`、`/admin`、`/api/live/config?slug=main`、`/api/live/events`、`/api/live/stream/main` 均 200。
- 生产冒烟（33 项全过）：频道池 CRUD（`smoke-cam-a/b`，重复 slug 409 SLUG_TAKEN）、赛事创建（两视角 + 主视角兜底）、`/api/live/config?event=` 返回视角与 roleLabel、`/api/live/play-token`（登录 6h 令牌 `urlsBySlug` 覆盖两视角；游客试看 200 guest）、`/api/live/verify` 对事件令牌：`smoke-cam-a`/`smoke-cam-b` 200、`main` 403 STREAM_NOT_ALLOWED、`/api/live/event/:slug`、`/api/live/events`、`/api/live/messages?event=|?slug=`、`/api/live/my-streams`、管理端事件 start/end、频道 start/stop、rotate-key（24 hex）、`/api/live/admin/messages?eventId=`、`/api/live/admin/viewers?event=`，WS `?event=` → `init`（`mode=event`，2 视角）→ `online` → `chat` 广播回环成功。
- 浏览器验收（截图 `promo/shots/`）：`live-multi-event.png`（`/live/e/browser-test`：标题「猎人游戏测试赛」、未开播遮罩「直播还没开始·开播后自动播放」、视角胶囊「上帝视角 / 选手视角」、聊天室在线 1）；`live-admin-multi.png`（后台直播间管理：频道 3、赛事 1、频道池表含「上帝视角 / 选手视角」）；`live-admin-events.png`（赛事表两视角胶囊「上帝视角 · 主视角」「选手视角」+ 操作按钮）；`live-admin-event-form.png`（编辑赛事表单：标识、标题、封面、说明、主视角、视角勾选 + roleLabel 输入）。
- 冒烟结束已清理测试频道/赛事/弹幕，`live_events` 0 行、`live_streams` 仅 `main`(idle)。
