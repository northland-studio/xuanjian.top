# 投影仓库（Projections）

投影（Minecraft `.litematic`）的发布、版本、截图、协作者与封面，参考公开投影仓库的形态做了升级。
数据库迁移：`migrations/144_projection_warehouse.js`（id `144`，name `projection-warehouse`）。

## 1. 数据模型

| 表 | 说明 |
|---|---|
| `projections` | 主表。新增列：`slug`（唯一，标题拼音生成，旧数据回填）、`cover_url`（封面图，可空）、`category_id`（分类）、`cover_notified_at`（缺图通知时间）、`updated_at` |
| `projection_categories` | 分类：建筑 / 红石 / 生存 / 机械 / 地图 / 其他（`sort_order` 排序，`slug` 唯一） |
| `projection_versions` | 版本历史：`projection_id`、`version`、`changelog`、`file_url`、`file_size`、`author_id`、`created_at`。最新一条即当前文件 |
| `projection_screenshots` | 截图列表：`projection_id`、`url`、`sort_order`、`created_at` |
| `projection_collaborators` | 协作者：`projection_id`、`user_id`、`created_at`（唯一约束） |
| `notifications` | 新增 `url` 列，通知点击可直达页面 |

迁移对 68 条旧投影生成唯一 slug（中文走 `pinyin-pro`，规则同 `lib/wiki.js` slugify：小写、非字母数字转 `-`、最长 80），并各自补一条 `v1.0` 版本记录。

## 2. 渲染与封面（本次修订）

- **上传投影时渲染/截图可选**：发布只需 `.litematic` 文件；封面可留空（列表与详情用 `/icon.png` 公会图标占位），也可以上传游戏内截图。
- **本机 GPU 渲染（补全数据）**：在详情页 / 编辑器里对已有投影点「渲染一张」——`LitematicViewer.renderSnapshot(preset, 1280, 720)` 用当前预览器的 WebGL 相机即时抓 `canvas.toBlob('image/png')` → `uploadImage` 得 URL → 写回 `cover_url` 或追加截图。服务器不参与渲染（4H8G 无 GPU）。
- **过大投影不渲染**：`RENDER_LIMITS = { maxFileBytes: 4MB, maxDim: 384, maxBlocks: 150000 }`，任一命中则渲染按钮禁用并提示原因（投影文件超过 4MB / 包围盒最长边 X 格（超过 384 格） / 方块数 X（超过 15 万）），改用游戏内截图或占位图。
- 缺封面的投影列表卡片显示占位，无数据时仍可正常打开与下载。

## 3. REST 接口（`routes/projections.js`，挂载 `/api/projections`）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| `GET` | `/categories` | 公开 | 分类列表 |
| `GET` | `/` | 公开 | 投影列表：`?q=` 标题/标签搜索、`?category=<slug或id>`、`?sort=`、`?page=`/`?limit=`；返回封面、slug、作者、下载量、最新版本 |
| `GET` | `/admin/stats` | `admin.enter` | 后台统计：总数、缺封面数、缺封面清单、通知发送情况 |
| `POST` | `/admin/notify-missing-covers` | `admin.enter` | 给缺封面投影的作者发站内通知（带编辑链接「/projections/<slug>」），按 `cover_notified_at` 去重，只发一次 |
| `GET` | `/:ref` | 可选登录 | 详情（`ref` 支持数字 id 或 slug）；含版本、截图、协作者、`isEditor`（作者/协作者/管理员）；仅登录可见本人草案 |
| `POST` | `/` | 登录 | 发布投影：`{ title, description, tags, fileUrl, fileSize, categoryId, coverUrl? }`，自动生成 slug + v1.0 版本 |
| `PATCH` | `/:ref` | 登录（作者/协作者/管理员） | 改元数据：`title/description/tags/categoryId/coverUrl`（`coverUrl:null` 清空） |
| `PUT` | `/:ref/screenshots` | 同上 | 覆盖式设置截图列表 `{ urls:[...] }`（上限 12） |
| `POST` | `/:ref/versions` | 同上 | 上传新版本：`{ version, changelog, fileUrl, fileSize }` |
| `DELETE` | `/:ref/versions/:vid` | 同上 | 删除某个历史版本（不能删到没有版本） |
| `POST` | `/:ref/collaborators` | 同上 | 按用户名/昵称加协作者 `{ username }` |
| `DELETE` | `/:ref/collaborators/:userId` | 同上 | 移除协作者 |
| `POST` | `/:ref/download/:vid?` | 公开 | 下载计数（总计 + 该版本），返回 `{ url }` 直链 |
| `DELETE` | `/:ref` | 作者/管理员 | 删除投影及其版本、截图、协作者 |

> 角色模型为单角色权限（见 `docs/PERMISSIONS.md`）：后台入口统一 `admin.enter`，不再使用 level 数字。

## 4. 前端

- 列表页 `frontend/src/pages/Projections.jsx`：卡片显示封面或 `/icon.png` 占位、分类筛选、搜索、排序；右上「发布投影」。
- 详情页 `frontend/src/pages/ProjectionDetail.jsx`（路由 `/projections/:slug`，同时兼容数字 id）：
  - 3D 预览（`LitematicViewer`）+ 视角预设；
  - 封面操作：上传封面、渲染一张（`renderSnapshot` 后 `uploadImage` → `PATCH coverUrl`）、清空封面，过大时按钮禁用并显示原因；
  - 截图墙：上传游戏内截图、渲染追加、删除（≤12 张）；
  - 编辑元数据（标题 / 说明 / 标签 / 分类）、发新版本（.litematic 上传 + 版本号 + 更新日志）、历史版本列表与删除、协作者增删；
  - 下载（按版本）。
- 后台「投影补图」`frontend/src/components/ProjectionAdminPanel.jsx`（`Admin.jsx` 新增标签，权限 `admin.enter`）：统计卡片（总数 / 缺封面 / 已通知）、缺封面列表（直达详情页补图）、「通知缺图作者」按钮。
- 通知中心 `frontend/src/pages/Notifications.jsx`：带 `url` 的通知可点击跳转。
- 样式：`frontend/src/styles/projections.css`。
- 预渲染列表数据：`lib/prefetch/content-list.js` 输出投影列表的封面/slug，供 SSG 首屏使用。

## 5. 权限

- 所有登录用户可发布投影；作者、协作者可编辑/发版本/加截图/加协作者；管理员可管理任意投影与后台统计、通知。
- 不新增权限节点，后台入口沿用 `admin.enter`。

## 6. 上传与限制

- `.litematic` 经 `POST /api/upload/projection-token` 取凭证后前端 XHR 直传，最大 **20 MB**（见 `docs/API.md`）。
- 封面/截图走 `POST /api/upload/image`（`uploadImage`），建议 ≤ 2 MB、PNG/JPG。
- 渲染阈值：文件 ≤ 4 MB、包围盒最长边 ≤ 384 格、方块数 ≤ 15 万；超出本次不渲染。

## 7. 部署（2027-01-02）

改动文件：

```
routes/projections.js
routes/notifications.js
lib/prefetch/content-list.js
migrations/144_projection_warehouse.js
frontend/dist/          （vite build）
frontend/dist-ssr/      （vite build --ssr）
```

步骤（HK `/var/www/xuanjian-guild`）：

1. 备份 DB（`sqlite3 .backup`）+ 备份被覆盖的旧文件；
2. `node --check` 每个后端文件；
3. `node migrations/run.js --backup`（本次只应用 144；幂等）；
4. 解包新的 `dist` 与 `dist-ssr`；
5. `node scripts/prerender.js --clean`（重新生成预渲染页面）；
6. `pm2 restart xuanjian-guild --update-env`；
7. 冒烟：`/projections`、`/api/projections`、`/api/projections/categories`、`/api/projections/1`、`/admin`、`/api/projections/admin/stats`（未登录 401）。

回滚：还原 `data/guild.db.bak-*` 与 `dist`/`dist-ssr` 备份，重跑 `pm2 restart`。

## 8. 验证清单

- 旧 68 条投影全部有 slug、可打开 `/projections/<slug>`、可下载、缺封面显示 `/icon.png`；
- 新发布：不传图可直接发布；传游戏内截图可设封面；点「渲染一张」生成封面并写回；
- 超阈值投影渲染按钮禁用且提示原因；
- 后台「投影补图」统计正确；「通知缺图作者」每人只收到 1 条、点击直达详情；
- `/api/projections/1/download` 计数自增；删除版本后最新版本切换正确。
