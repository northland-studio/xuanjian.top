# Northland Pressroom 接入说明

面向 **北域出版工坊（Northland Pressroom，桌面端）** 的官网接口约定。
本文件同时充当「改造完成记录」：Pressroom 需要的能力、官网对应端点、鉴权与返回结构。

> 定位：Pressroom 负责选题、编辑、排版、导出 PPTX；官网只负责**鉴权、素材与事实来源**。
> 官网不接出版流水线、不存出版物状态、不做 RAG 生成。

---

## 一、鉴权

| 项 | 值 |
|---|---|
| 授权端点 | `GET https://xuanjian.top/api/oauth/authorize` |
| 换令牌 | `POST https://xuanjian.top/api/oauth/token` |
| 客户端 | `client_id = northland-pressroom`（**公共客户端 / PKCE S256**，无 `client_secret`） |
| 回调 | `pressroom://oauth/callback`、`http://127.0.0.1:17666/oauth/callback`（全等匹配） |
| scopes | `read:user` `read:member` `submissions:read` `rag:read` `assets:read` `assets:write` `publication:read` `publication:write` |

**scope 校验规则**（`middleware/scope.js`）：

- 只对 OAuth 令牌（JWT 里 `typ === 'oauth_access'`）生效；
- 站内登录 JWT 不受 scope 限制；
- 缺 scope 返回 `403 {"error":"insufficient_scope","error_description":"缺少 scope：…"}`。

> 新增 scope 后，用户必须**重新授权**一次（旧令牌里的 scope 不会自动扩张）。

---

## 二、投稿中心

投稿是「周报素材」，**不进 Wiki、不进 RAG 索引、不对外公开**；不设审核流，提交即可被 Pressroom 读取，撤回也只是标记 `withdrawn`（不物理删除）。

| 端点 | 方法 | 鉴权 | 说明 |
|---|---|---|---|
| `/api/submissions` | POST | 登录 | 提交投稿（含图片/附件元数据） |
| `/api/submissions/mine` | GET | 登录 | 我自己的投稿 |
| `/api/submissions` | GET | `submissions:read` | 检索投稿（`q` `author` `from` `to` `status` `page` `limit` `sort`） |
| `/api/submissions/:id` | GET | `submissions:read` | 投稿详情 |
| `/api/submissions/:id` | DELETE | 登录 | 撤回（本人或管理员） |

**站内令牌的可见范围**：普通会员（`level < 1`）只能读到自己的投稿；管理员可读全部。
Pressroom 走 OAuth，不受此限制。

列表返回：

```json
{
  "items": [{
    "id": 12,
    "title": "紫雪城地铁二期通车记",
    "summary": "一句话摘要",
    "content": "Markdown 正文",
    "tags": "建筑,活动",
    "status": "submitted",
    "sourceUrl": "https://xuanjian.top/post/149",
    "author": { "id": 2, "username": "morzane", "nickname": "蓦然", "avatar": "https://…" },
    "files": [{ "kind": "image", "url": "https://cdn…", "name": "a.png", "mimeType": "image/png", "size": 1234, "width": null, "height": null }],
    "createdAt": "2026-12-06 10:00:00",
    "updatedAt": "2026-12-06 10:00:00"
  }],
  "page": 1, "limit": 20, "total": 1
}
```

提交成功返回 `201 {"id": 12}`；限制：标题 ≤120 字、正文 ≤20000 字、附件 ≤20 个、只接受 `http(s)` 地址。

---

## 三、Wiki 知识库纯检索

`POST /api/rag/retrieve`（`rag:read`，限流 30 次/分钟/用户）

```json
// 请求
{ "query": "贡献点怎么获得", "topK": 8 }

// 响应（只给证据，不给回答）
{
  "results": [{
    "title": "贡献点",
    "content": "片段正文…",
    "sourceUrl": "https://xuanjian.top/wiki/gong-xian-dian",
    "score": 0.0327,
    "headingPath": ["获取方式"],
    "sourceId": "7421"
  }],
  "query": "贡献点怎么获得",
  "topK": 8
}
```

- 复用官网混合检索（向量 + FTS + RRF），索引来源是**已发布的 Wiki 页面**；
- **不返回** diagnostics、不生成回答、不带人设——人格化问答（玄剑姬）走 `/api/faq/ask`，两者严格分离；
- 向量服务额度不足时返回 `503 {"error":"检索服务暂时不可用：向量服务额度不足…"}`。

---

## 四、素材上传

`POST /api/upload/pressroom-token`（`assets:write`）

```json
// 请求
{ "filename": "cover.png" }
// 响应
{ "uploadToken": "…", "key": "pressroom/<uuid>.png", "url": "https://cdn.xuanjian.top/pressroom/…", "domain": "https://cdn.xuanjian.top", "uploadUrl": "https://up-as0.qiniup.com", "maxSizeMB": 5 }
```

拿到凭证后直传七牛（`multipart/form-data`，字段名 `file`，附加 `token`），再把 `url` 写进投稿的 `files[]`。
图片 ≤5MB、文档 ≤20MB；扩展名白名单与站内一致（png/jpg/jpeg/webp/gif/pdf/doc/docx/xls/xlsx/txt）。

---

## 五、发布（零改造）

Pressroom 直接复用既有内容接口，官网不新增出版物表：

| 动作 | 端点 |
|---|---|
| 发布一期周报 | `POST /api/posts`（`type: "daily"`，正文=摘要，整版 PNG 放 `images[]`，期号写进 `title`） |
| 更新 | `PUT /api/posts/:id` |
| 下架 | `DELETE /api/posts/:id`（**物理删除**，慎用） |

副作用：`type='daily'` 会给全体用户发站内通知（`notifications`），与站内日报共用同一条链路。

---

## 六、边界（不要做的事）

- 不新建用户体系：身份一律走 OAuth + `read:user` / `read:member`；
- 投稿不进 Wiki、不进 RAG 索引（索引器只认 `status='published'` 的 Wiki 页面）；
- 公共客户端不发 `client_secret`，也不放宽 `redirect_uri` 全等匹配；
- `/api/rag/retrieve` 不得复用 `lib/rag/ask.js`（人格化问答）；
- 不物理删除投稿、不新建出版物表、不改 `migrations/run.js`。

---

## 七、改造完成记录（2026-12-06）

| 项 | 位置 |
|---|---|
| 新增 6 个 scope | `lib/oauth.js` |
| scope 中间件 | `middleware/scope.js`（`requireScope`），令牌 scope 由 `lib/permissions/auth-context.js` 挂到 `req.tokenScope` / `req.oauthClientId` / `req.tokenType` |
| 投稿中心 | `migrations/140_pressroom_submissions.js`（`pressroom_submissions`、`pressroom_submission_files`）、`routes/submissions.js` |
| 纯检索 | `routes/rag.js` |
| 素材上传 | `routes/upload.js`（`KINDS.pressroom`、`POST /pressroom-token`） |
| 挂载 | `server.js`（`/api/submissions`、`/api/rag`） |
| 前端投稿页 | `frontend/src/pages/Submissions.jsx`（导航：工具 → 投稿中心）、`frontend/src/api.js` 的 `uploadPressroomFile` |
| 客户端授权 | `oauth_clients.id = 7`（`client_id = northland-pressroom`），`allowed_scopes` 已扩展到上述 8 项 |

回归命令：

```bash
node scripts/gen-api-docs.js            # 重新生成 docs/API.md
node scripts/oauth-e2e.js "<管理员JWT>"  # OAuth 全链路回归
node scripts/_test_pressroom.js http://127.0.0.1:3200   # 投稿/检索/上传凭证 + scope 收口
```
