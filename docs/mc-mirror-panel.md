# MC 镜像同步面板（mirrorsync.xuanjian.top）

七牛原版镜像（`xuanjian-mc-mirror` 桶 / `mc-cdn.xuanjian.top` 域名）的同步与**版本管理**面板。

## 拓扑

```
浏览器 ──https──> Cloudflare ──http:80──> 4H8G 源站 nginx ──> 127.0.0.1:8790 (node)
                  (mirrorsync.xuanjian.top)                         /opt/mc-mirror-sync
```

| 项 | 值 |
|---|---|
| 主机 | `143.20.156.16`（北域-4H8G） |
| 目录 | `/opt/mc-mirror-sync`（`gui-server.js` / `sync-mc-mirror.js` / `make_manifest.js` / `bucket_stat.js`） |
| 服务 | `mc-mirror-gui.service`（`MC_GUI_PORT=8790`、`MC_GUI_BASE=/mc-mirror-sync`，日志 `/var/log/mc-mirror-gui.log`） |
| 域名 | <https://mirrorsync.xuanjian.top/mc-mirror-sync/>（Cloudflare 代理，源站只监听 80） |
| nginx | `/etc/nginx/sites-available/mirrorsync.xuanjian.top`（`location = /` 302 到面板，`/mc-mirror-sync/api/events` 单列关闭缓冲） |
| 访问令牌 | `/opt/mc-mirror-sync/token.txt`，用法 `?token=<TOKEN>` 换 cookie 登录 |
| 桶 / 域名 | `xuanjian-mc-mirror` / `https://mc-cdn.xuanjian.top` |

## 页面能力

1. **同步**：选版本（常用 / 全正式版 / 含快照 / 手输）→ 并发上传 → 实时进度、失败明细、日志流（SSE）。
2. **镜像版本管理（CDN）**：列出桶里已同步的每个版本（文件数、体积、最后更新时间、是否在清单里、是否 latest），可逐个**删除**或**重建版本清单**。

## 对象布局与删除语义

```
version/<id>/json            版本 JSON（启动器必需）
version/<id>/<client.jar>    客户端 jar
version/<id>/server          服务端 jar（服务端版本才有）
version/<id>/<logging.id>    日志配置
maven/<path>                 库文件（按坐标，跨版本共享）
assets/indexes/<id>.json     资源索引
assets/<sha1前两位>/<sha1>   资源对象（内容寻址，跨版本共享）
version_manifest.json        自定义启动器用的清单
mc/game/version_manifest_v2.json  标准客户端布局的清单
```

**删除一个版本 = 删除 `version/<id>/` 前缀的全部对象 + 重建两份清单 + 刷新清单 CDN 缓存。**

- `maven/` 与 `assets/` 是跨版本共享的内容寻址对象，**不随版本删除**（删了会打坏其它版本）；
- 命中 `latest.release` / `latest.snapshot` 的版本默认拒绝删除，需要显式勾选「允许删除 latest」；
- 七牛 `listPrefix` 有 1–3 秒延迟，删完刷新稍等即可看到列表更新。

## API（均需面板 cookie）

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/cdn/summary` | 版本列表 + 前缀体积统计 + latest + 清单版本数 |
| POST | `/api/cdn/manifest` | 按桶内现有版本重建两份清单并刷新缓存 |
| POST | `/api/cdn/delete` | body `{id, force}`；同步进行中返回 409 |

`delete` 成功返回：

```json
{"ok":true,"id":"26.4-pre-1","deleted":4,"bytes":106831855,
 "manifest":{"count":16,"bytes":4918,"latest":{"release":"26.4","snapshot":"26.4-pre-2"},
             "purge":{"ok":true,"status":200,"code":200}}}
```

## 常用运维

```bash
# 状态 / 重启 / 日志
systemctl status mc-mirror-gui
systemctl restart mc-mirror-gui
tail -f /var/log/mc-mirror-gui.log

# 本机核对汇总（带 token 换 cookie）
TOKEN=$(cat /opt/mc-mirror-sync/token.txt)
curl -s -c /tmp/c.jar "http://127.0.0.1:8790/mc-mirror-sync/api/login?token=$TOKEN"
curl -s -b /tmp/c.jar http://127.0.0.1:8790/mc-mirror-sync/api/cdn/summary | head -c 400

# 只重建清单（不动文件）
node /opt/mc-mirror-sync/make_manifest.js

# 桶体积统计
node /opt/mc-mirror-sync/bucket_stat.js

# nginx
nginx -t && systemctl reload nginx
```

## 部署与回滚

- 发布：把 `scripts/mc-mirror/gui-server.js` 覆盖到 `/opt/mc-mirror-sync/gui-server.js` → `node --check` → `systemctl restart mc-mirror-gui`；nginx 站点文件见上（一次性写入）。
- 回滚：`cp /root/gui-server.<TAG>.bak /opt/mc-mirror-sync/gui-server.js && systemctl restart mc-mirror-gui`。

## 坑

- 页面 HTML 与内联 `<script>` 都写在 `gui-server.js` 的模板字符串里：脚本里需要 `\n` 时必须写成 `\\n`，否则会被外层模板提前转义成真实换行，导致整段脚本语法错误（表现为表格一直「加载中」、按钮无响应）。
- 面板只监听 `127.0.0.1`，改动后务必确认 nginx 站点与 Cloudflare 代理仍指向 80 端口本机反代；源站不配置证书。
