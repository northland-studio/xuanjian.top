# 季节主题（节日主题）

官网每年按日期自动切换的 6 套节日主题：**南京大屠杀死难者国家公祭日、元旦、毛泽东同志诞辰、玄剑公会会庆日、春节、国庆节**。

## 设计思路

早期的国庆主题（commit `0b2e1b0`）是「预存产物切换」：把改好的 `dist` / `dist-ssr` 放到服务器 `themes/national-day/`，用 `scripts/theme-swap-national-day.sh` 整包替换。一次性主题可行，但一年要换 5 个、每个都要重新构建 + 整套产物切换，成本高、容易出错（还要考虑 SSG 重新预渲染）。

因此新方案改成 **运行期季节主题**：

- 只用纯函数按「当前日期」算出主题 id（`frontend/src/lib/seasons/`），写进 `<html data-season="...">`；
- 每个主题只提供：一份 CSS 变量覆盖（`--primary` / `--gradient` 等全站设计变量）+ 一个顶部横幅组件（`SeasonBanner`）；
- **不需要重新构建、不需要切产物**，到日期自动生效，跨零点自动切换（组件每 60s 复查一次）；
- 每个主题独立成模块 / 独立文件 / 独立 git commit，后续改主题互不影响。

## 生效规则（优先级从高到低）

| 顺序 | id | 主题 | 日期 | 横幅主色 |
|---|---|---|---|---|
| 1 | `memorial` | 南京大屠杀死难者国家公祭日 | 12/13 | 炭黑（全站降饱和灰调） |
| 2 | `newyear` | 元旦 | 12/31 – 1/1 | 红 → 金 |
| 3 | `mao` | 毛泽东同志诞辰 | 12/25 – 12/26 | 朱红 → 金 + 1950 年标准像 |
| 4 | `anniversary` | 玄剑公会会庆日 | 1/25 – 1/26（建会 2021-01-26） | 公会蓝 → 金 + 会徽 |
| 5 | `spring` | 春节 | 除夕 – 正月十五 | 中国红 → 金 |
| 6 | `nationalday` | 国庆节 | 10/1 – 10/7 | 国旗红 → 金 + 五星红旗 |

- 同一天命中多个时取**顺序靠前**的（例：2028 年正月初一 = 1/26，当天走会庆日 `anniversary`，1/27 起转 `spring`）。
- 春节按农历，需要查表：`frontend/src/lib/seasons/spring.js` 的 `CNY_TABLE` 覆盖 **2025–2040** 年份的「正月初一 月/日 + 生肖」，覆盖区间 = 正月初一前 1 天（除夕）到后 14 天（正月十五），共 16 天。
- 无任何命中 → 不写 `data-season`，即常规蓝白主题。

### 日期表来源与续期

`CNY_TABLE` 的日期依据中国科学院紫金山天文台《中国天文年历》公布的正月初一日期；生肖按农历年地支。**2040 年之后需要续表**：

1. 在 `frontend/src/lib/seasons/spring.js` 的 `CNY_TABLE` 增加新行：`2041: [1, 31, '鸡'],`（正月初一的公历月、日与生肖）；
2. 同步改 `frontend/index.html` 内联脚本里的 `var cny = {...}` 表（两边必须一致，校验脚本会比对）；
3. 跑 `node scripts/check-season-themes.mjs` 确认通过。

## 文件清单

| 文件 | 作用 |
|---|---|
| `frontend/src/lib/seasons/memorial.js` | 公祭日：规则 + 文案 |
| `frontend/src/lib/seasons/newyear.js` | 元旦 |
| `frontend/src/lib/seasons/mao.js` | 毛泽东同志诞辰 |
| `frontend/src/lib/seasons/anniversary.js` | 公会会庆日 |
| `frontend/src/lib/seasons/spring.js` | 春节（含 `CNY_TABLE` 日期表） |
| `frontend/src/lib/seasons/nationalday.js` | 国庆节：规则 + 文案（成立周年按 1949 起算） |
| `frontend/src/lib/seasons/index.js` | 主题引擎：`THEMES` 优先级、`resolveSeason`、`activeSeason`、`sampleSeason`、`upcomingSeasons` |
| `frontend/src/lib/season.js` | 历史入口，仅 `export * from './seasons/index.js'` |
| `frontend/src/components/SeasonBanner.jsx` | 顶部横幅 + 同步 `<html data-season>`（仅客户端渲染，避免 SSG hydration 冲突）；有彩蛋的主题显示「音效 开/关」按钮 |
| `frontend/src/components/SeasonEffects.jsx` | 季节彩蛋：全屏粒子画布（点击放鞭炮 / 落星 / 飘雪）、会徽旋转 toast、浮字、跨年倒计时、Konami 秘技、控制台签名；挂在 `Layout.jsx` |
| `frontend/src/lib/season-eggs.js` | 彩蛋登记表：`spring → firecracker`、`nationalday → stars`、`newyear → snow`、`anniversary → emblem`、`mao → slogan`（公祭日不登记）；附带 `EGG_LABELS` 文案表 |
| `frontend/src/lib/season-sfx.js` | 音效：全部用 Web Audio API 现场合成（鞭炮噪声 / 铃音 / 琶音 / 飘雪三点高音 / 钟声长音），`localStorage['season_sfx']='0'` 关闭 |
| `frontend/src/lib/console-signature.js` | DevTools 控制台签名（首次加载打印一次） |
| `frontend/src/styles/seasons.css` | 横幅基础样式（布局、字号、小屏适配、打印隐藏） |
| `frontend/src/styles/seasons/<id>.css` | 每个主题的变量覆盖（亮/暗两套）+ 横幅配色 |
| `frontend/public/themes/nationalday/flag.png` | 中华人民共和国国旗（按 GB 12982 规格脚本绘制，900×600，Red #EE1C25 / Yellow #FFFF00） |
| `frontend/public/themes/mao/mao-portrait.png` | 毛泽东 1950 年标准像（Wikimedia Commons，公有领域，摄影 Chen Zhengqing） |
| `frontend/public/themes/anniversary/emblem.png` | 公会会徽（`https://cdn.xuanjian.top/wiki/history/824031d14ec967cd.png`，本地化） |
| `frontend/index.html` | 首屏 inline 引导脚本：首帧前按日期（或 `?season=`）写 `data-season`，避免配色闪烁 |
| `scripts/check-season-themes.mjs` | 校验脚本（日期边界、优先级、素材、CSS、内联表一致性） |
| `docs/SEASONAL-THEMES.md` | 本文档 |

旧的国庆主题切换脚本（`scripts/theme-swap-national-day.sh`、`scripts/theme-rollback-national-day.sh`、`scripts/deploy-render-20261002.sh`）与服务器 `themes/national-day/` 仍保留（已被本次运行期 `nationalday` 主题取代，不需要再执行）。

## 如何使用

- **自动生效**：什么都不用做，打开网站即按当天日期命中主题。
- **强制预览**（调试 / 截图 / 验收）：在任意页面 URL 后加参数
  - `?season=memorial` / `?season=newyear` / `?season=mao` / `?season=anniversary` / `?season=spring` / `?season=nationalday`
  - `?season=off` 或 `?season=none` 临时关闭主题（即使当天命中节日）。
  - 预览参数会同时覆盖 `data-season`（首屏 inline 脚本已支持）和横幅文案（`activeSeason()` 用样例日期生成），无需改系统时间。
- **测试**：`node scripts/check-season-themes.mjs`（121 项断言：日期边界、优先级、春节跨年、素材、CSS 覆盖、`index.html` 内联规则一致性、预览参数、彩蛋登记与守卫）。
- **列出未来命中区间**：`node -e "import('./frontend/src/lib/season.js').then(m=>console.log(m.upcomingSeasons(new Date(),2)))"`。

## 彩蛋与音效

| 彩蛋 | 触发 | 表现 |
|---|---|---|
| 春节·鞭炮 | 点击页面（输入框除外） | 24 颗红金火花 + 三连「啪」声 |
| 国庆·落星 | 点击页面（输入框除外） | 12 颗红黄五角星带重力飘落 + 铃声 |
| 元旦·飘雪 | 点击页面（输入框除外） | 14 颗白雪细点缓缓下落 + 三点高音铃 |
| 元旦·跨年倒计时 | 12/31 23:59:15 起至跨年后 10 秒 | 右下角胶囊倒计时「距 YYYY 年还有 N 秒」，归零显示「新年快乐 · YYYY」并自动触发 7 发烟花 + 琶音 |
| 会庆·会徽旋转 | 点击顶部横幅会徽 | 会徽转一圈 + 底部 toast「玄剑公会成立于 2021-01-26 · 至今 N 天」+ 金色火花 + 铃音 |
| 毛泽东诞辰·浮字 | 点击页面（输入框除外） | 点击处上浮「为人民服务」金红浮字（1.8s 淡出）+ 低沉钟声（G3+D4 长音） |
| Konami 秘技 | 键盘 `↑↑↓↓←→←→BA`（任何页面） | 7 发全屏烟花 + 上行琶音和弦 |
| 控制台签名 | 任意页面首次加载 | DevTools Console 打印公会署名 + slogan |

- 音效全部由 `season-sfx.js` 用 Web Audio API 合成（噪声爆裂 / 正弦铃音 / 三角波琶音），首帧不加载任何音频文件；未点击前不会创建 `AudioContext`。
- 横幅日期左侧的「音效 开/关」按钮切换 `localStorage['season_sfx']`（仅对有彩蛋的主题显示）。关闭后粒子照常，只是静音。
- 安全/克制：粒子上限 220、每次点击去抖 110ms、`prefers-reduced-motion` 时不产生粒子与旋转（提示条/倒计时照常）、画布 `pointer-events:none` 不挡点击、输入框/下拉/可编辑区内的点击与按键不触发彩蛋。
- 公祭日**不登记任何彩蛋**（`season-eggs.js` 无 memorial 条目，校验脚本有断言）。
- 新增主题彩蛋：在 `season-eggs.js` 加映射，在 `SeasonEffects.jsx` 的 `onPointerDown` 里加一个分支（生成粒子 + 调 `season-sfx.js` 的播放函数）。

## 新增一个主题（步骤）

1. **规则模块**：新建 `frontend/src/lib/seasons/<id>.js`，默认导出一个对象：
   ```js
   export default {
     id: 'mytheme',
     meta: { label: '主题名', months: 'x/x–x/x' },
     match(date) { /* 返回 boolean */ },
     build(date) { /* 返回 { id, label, title, subtitle, dateText, image, imageAlt } */ },
     sample(year) { /* ?season=<id> 预览时的样例展示对象 */ }
   };
   ```
2. **注册**：在 `frontend/src/lib/seasons/index.js` 里 import 并按**优先级**插入 `THEMES` 数组；
3. **样式**：新建 `frontend/src/styles/seasons/<id>.css`，写 `html[data-season="<id>"]`（及 `html[data-theme="dark"][data-season="<id>"]`）的变量覆盖 + `.season-banner--<id>` 配色；在 `SeasonBanner.jsx` 里加一行 `import '../styles/seasons/<id>.css';`；
4. **素材**（可选）：图片放到 `frontend/public/themes/<id>/`，在 `build()` 里用 `/themes/<id>/xxx.png` 引用；
5. **首屏脚本**：在 `frontend/index.html` 的 inline 脚本里加同样的日期判断（分支 + 允许 `?season=<id>`），保证首帧不闪；
6. **测试**：在 `scripts/check-season-themes.mjs` 的日期边界、CSS、内联脚本几处补断言；
7. **提交**：主题单独一个 commit，标题 `feat(theme): <主题名>（<日期>）`。

> 注意：`frontend/package.json` 有 `"type": "module"`，所以 Node 可以直接 `import` 这些 `.js` 模块（校验脚本就是这样用的）。

## 部署

与平常前端发布一致（见 `scripts/deploy-live-20261218.ps1`）：

1. `cd frontend && npx vite build`（产出含 `dist/themes/*` 与新的 CSS/JS 指纹）；
2. 如需更新 SSG 静态页，再 `build:ssr`；
3. 打包 `dist.tgz` / `dist-ssr.tgz` → scp 到 HK → 解包替换 `frontend/dist`、`frontend/dist-ssr` → `node scripts/prerender.js --clean` → `pm2 restart xuanjian-guild --update-env`。

季节主题是**纯前端运行期逻辑**，服务端无改动、无迁移，无需重启后端也能生效（只要前端产物已更新）。

> SSG 静态页（`frontend/prerender/*.html`）是构建期生成的，HTML 里**不包含**横幅 DOM；横幅与 `data-season` 由 `index.html` 的 inline 脚本 + `SeasonBanner` 在客户端补上，因此旧的 SSG 页不用重新生成也能切主题。

## 验证 / 验收记录

- `node scripts/check-season-themes.mjs` → 100 通过 0 失败。
- 浏览器访问 `https://xuanjian.top/?season=memorial` 等 6 个参数即可分别预览（亮色 + 暗色各一次）；`?season=off` 回到常规主题。
- 横幅出现在导航栏正上方（不吸顶，随页面滚走），小屏隐藏日期列。

## 素材与版权说明

- `mao-portrait.png`：毛泽东 1950 年官方标准像（摄影 Chen Zhengqing，1950-11-10），Wikimedia Commons 标注 **Public domain**，已缩放为 420×567 PNG。
- `emblem.png`：玄剑公会会徽，来自公会自有 CDN `cdn.xuanjian.top`，已缩放为 256×256 PNG。
- `flag.png`：中华人民共和国国旗，按 GB 12982《国旗》规格（30×20 网格、大星中心 (5,5) 半径 3、四颗小星各有一角指向大星中心、红 #EE1C25 / 黄 #FFFF00）由脚本 `scripts/gen-nationalday-flag.py` 绘制，900×600 PNG。

## 相关历史提交

- `0b2e1b0`（国庆主题，旧方案，feature/national-day 分支）
- `c391c5c` / `7e79839` / `46c8378`（国庆主题切换 / 回滚脚本与保护）
- 本次季节主题：见 `git log --grep='feat(theme)'`
