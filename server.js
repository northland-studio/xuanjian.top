const express = require('express');
const path = require('path');
const helmet = require('helmet');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const logger = require('./lib/logger');
require('dotenv').config();

const authRoutes = require('./routes/auth');
const postRoutes = require('./routes/posts');
const adminRoutes = require('./routes/admin');
const uploadRoutes = require('./routes/upload');
const announcementRoutes = require('./routes/announcement');
const { router: notificationRoutes } = require('./routes/notifications');
// 股票模块已停用隐藏（保留代码，关闭挂载与价格更新任务）
// const stockRoutes = require('./routes/stock');
const checkinRoutes = require('./routes/checkin');
const titleRoutes = require('./routes/titles');
const passwordRoutes = require('./routes/password');
const claimRoutes = require('./routes/claims');
const shopRoutes = require('./routes/shop');
const rankingRoutes = require('./routes/rankings');
const oauthRoutes = require('./routes/oauth');
const cdnRoutes = require('./routes/cdn');
const expressIndexRoutes = require('./routes/express-index');
const bannerRoutes = require('./routes/banners');
const updateRoutes = require('./routes/updates');
const contributionRoutes = require('./routes/contributions');
const contributionConversionRoutes = require('./routes/contribution-conversion');
const taskRoutes = require('./routes/tasks');
const favoriteRoutes = require('./routes/favorites');
const skinRoutes = require('./routes/skins');
const playerTaskRoutes = require('./routes/player-tasks');
const disciplineRoutes = require('./routes/discipline');
const gmirsRoutes = require('./routes/gmirs');
const economicsRoutes = require('./routes/economics');
const modRoutes = require('./routes/mod');
const projectionRoutes = require('./routes/projections');
const teamRoutes = require('./routes/team');
const launcherRoutes = require('./routes/launcher');
const pushRoutes = require('./routes/push');
const generationRoutes = require('./routes/generations');
const qqbotRoutes = require('./routes/qqbot');
const qqbotPayRoutes = require('./routes/qqbot-pay');
const paygateRoutes = require('./routes/paygate');
const chatRoutes = require('./routes/chat');
const payConfirmRoutes = require('./routes/pay-confirm');
const payRoutes = require('./routes/pay');
const mcRoutes = require('./routes/mc');
const donationRoutes = require('./routes/donation');
const wikiRoutes = require('./routes/wiki');
const faqRoutes = require('./routes/faq');
const qqbotRagRoutes = require('./routes/qqbot-rag');
const db = require('./database');

const app = express();
const PORT = process.env.PORT || 3000;

// 记录全站页面浏览量（SPA 页面请求）
async function trackPageView() {
    try {
        await db.run(
            `INSERT INTO page_views (date, pv, updated_at) VALUES (DATE('now', 'localtime'), 1, ?)
             ON CONFLICT(date) DO UPDATE SET pv = pv + 1, updated_at = excluded.updated_at`,
            [db.getLocalTimestamp()]
        );
    } catch (e) {
        // 表不存在时静默忽略，不影响页面访问
    }
}

// 信任代理：仅信任本机 Nginx（loopback）。
// 之前设为 1 会连带信任客户端自带的 X-Forwarded-For，攻击者每次换一个伪造 IP
// 即可让限流计数清零（已实测 299 次/请求）。改成 loopback 后，express 只会采用
// 本机 Nginx 追加的那一跳真实地址。
app.set('trust proxy', 'loopback');

// CORS配置
const corsOrigin = process.env.SITE_URL || 'https://xuanjian.top';
const corsOptions = {
    origin: (origin, callback) => {
        // Capacitor WebView 的 origin 为 https://localhost 或 capacitor://localhost
        if (!origin || origin === corsOrigin || origin.startsWith('https://localhost') || origin.startsWith('capacitor://')) {
            return callback(null, true);
        }
        return callback(null, false);
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: true
};
app.use(cors(corsOptions));

// 安全中间件
app.use(helmet({
    contentSecurityPolicy: {
        directives: {
            defaultSrc: ["'self'"],
            scriptSrc: ["'self'", "'unsafe-inline'", "'unsafe-eval'", "'unsafe-hashes'", "https://cdn.jsdelivr.net"],
            scriptSrcAttr: ["'unsafe-inline'"],
            styleSrc: ["'self'", "'unsafe-inline'", "https://cdn.jsdelivr.net"],
            imgSrc: ["'self'", "data:", "https:"],
            mediaSrc: ["'self'", "data:", "blob:", "https:"],
            connectSrc: ["'self'", "https://xuanjian.top", "https://cdn.jsdelivr.net", "https://up-as0.qiniup.com", "https://cdn.xuanjian.top", "https://live.xuanjian.top", "wss://live.xuanjian.top"],
            fontSrc: ["'self'", "https://cdn.jsdelivr.net"],
        }
    },
    crossOriginEmbedderPolicy: false,
    crossOriginOpenerPolicy: false,
    crossOriginResourcePolicy: false,
    originAgentCluster: false
}));


// 请求限制
const limiter = rateLimit({
    windowMs: 15 * 60 * 1000, // 15分钟
    max: 1200, // 每个IP限制1200个请求（普通浏览 + 站内轮询留足余量）
    standardHeaders: true,
    legacyHeaders: false,
    // 明确用「真实客户端 IP」计数：trust proxy=loopback 时 req.ip 取自本机 Nginx
    // 追加的最后一跳，客户端自造的 X-Forwarded-For 不再影响计数。
    keyGenerator: (req) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
    },
    // 皮肤查询接口有独立限流（按 gameId），且会被 XBed 服务端集中调用，
    // 若走全局 IP 限流会被误伤（同一出口 IP 300 次/15分钟）
    // GIS 地图读接口单独限流（瓦片渲染会并发拉取大量 chunk），见下方 gisMapLimiter
    skip: (req) => req.originalUrl.startsWith('/api/skins/lookup')
        || req.originalUrl.startsWith('/api/gis/map/'),
    message: { error: '请求过于频繁，请稍后再试' }
});
app.use('/api/', limiter);

// GIS 地图读接口专用限流：一屏瓦片约 20–60 个 /api/gis/map/chunks 请求，
// 拖动地图时会更密集，因此按分钟计并给到 1200 次，同时保留按 IP 的防刷能力。
const gisMapLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 1200,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => {
        const ip = req.ip || req.socket?.remoteAddress || 'unknown';
        return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
    },
    message: { error: '地图数据请求过于频繁，请稍后重试' }
});
app.use('/api/gis/map/', gisMapLimiter);

// 解析JSON请求体
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));

// 请求日志（写入控制台与 data/logs/ 文件）
app.use(logger.requestLogger);

// 静态文件服务 - 共享图片等资源（index关闭，避免抢占React入口）
app.use(express.static(path.join(__dirname, 'public'), {
    acceptRanges: false,
    etag: true,
    lastModified: true,
    maxAge: '1d',
    index: false
}));

// 上传文件服务 - 确保目录存在
const uploadsPath = path.join(__dirname, 'data', 'uploads');
if (!require('fs').existsSync(uploadsPath)) {
    require('fs').mkdirSync(uploadsPath, { recursive: true });
}
app.use('/uploads', express.static(uploadsPath));

// ============ 权限体系：经济资格中央闸门 ============
// 贡献点经济资格由角色决定；所有贡献点变更/读取入口在路由前统一校验，防止绕过前端直接调接口。
// 只拦截 lib/permissions/economy.js 规则表命中的路径，其余请求直接放行。
app.use('/api', require('./lib/permissions').economyGate);

// API路由
app.use('/api/permissions', require('./routes/permissions'));
app.use('/api/auth', authRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/admin/push', require('./routes/admin-push'));
app.use('/api/admin', adminRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/announcements', announcementRoutes);
app.use('/api/notifications', notificationRoutes);
// 股票API已停用
// app.use('/api/stock', stockRoutes);
app.use('/api/checkin', checkinRoutes);
app.use('/api/titles', titleRoutes);
app.use('/api/password', passwordRoutes);
app.use('/api/claims', claimRoutes);
app.use('/api/shop', shopRoutes);
app.use('/api/rankings', rankingRoutes);
app.use('/api/oauth', oauthRoutes);
app.use('/api/cdn', cdnRoutes);
app.use('/api/express-index', expressIndexRoutes);
app.use('/api/banners', bannerRoutes);
app.use('/api/updates', updateRoutes);
app.use('/api/contributions', contributionRoutes);
app.use('/api/contributions/conversion', contributionConversionRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/favorites', favoriteRoutes);
app.use('/api/skins', skinRoutes);
app.use('/api/player-tasks', playerTaskRoutes);
app.use('/api/discipline', disciplineRoutes);
app.use('/api/gmirs', gmirsRoutes);
app.use('/api/packs', require('./routes/packs'));
app.use('/api/economics', economicsRoutes);
app.use('/api/mod', modRoutes);
app.use('/api/projections', projectionRoutes);
app.use('/api/team', teamRoutes);
app.use('/launcher', launcherRoutes);
app.use('/api/launcher', require('./routes/launcher-api'));
app.use('/api/push', pushRoutes);
app.use('/api/generations', generationRoutes);
app.use('/api/qqbot', qqbotRoutes);
// QQ 机器人扫码支付（复用 qqbot.js 的 X-Bot-Token 鉴权 + pay.js 的服务层，出码不扣款）
app.use('/api/qqbot/pay', qqbotPayRoutes);
app.use('/api/qqbot/rag', qqbotRagRoutes);
app.use('/api/paygate', paygateRoutes);
app.use('/api/chat', chatRoutes);
app.use('/api/pay-confirm', payConfirmRoutes);
// 贡献点扫码支付（收款码/付款码/缴费单，设计见 docs/PAY-QR-DESIGN.md）
app.use('/api/pay', payRoutes);
// Minecraft 服务器只读对接（115 状态查询，115 侧不部署任何进程）
app.use('/api/mc', mcRoutes);
app.use('/api/donation', donationRoutes);
app.use('/api/wiki', wikiRoutes);
app.use('/api/faq', faqRoutes);
// 「紫雪坊市公会集市」（贡献点集市：店铺/商品/订单/核销/收入分户账，设计见 docs/MARKET.md）
const marketRoutes = require('./routes/market');
app.use('/api/market', marketRoutes);
// 集市短链：/q/<code> → 店铺/商品/地图页（二维码扫出来的地址）
app.use('/q', marketRoutes.shortRouter);

// 玄剑 GIS（世界地理信息系统）：矢量按需加载、编辑审核、地形与历史，API 契约见 docs/gis-api.md
// 说明：GIS 路由不依赖前端构建产物，单独 mount，便于与站点其它模块解耦。
const gisRoutes = require('./routes/gis');
app.use('/api/gis', gisRoutes);

// 直播间（HK 侧）：页面/令牌/弹幕/后台管理；媒体流直连 4H8G 的 live.xuanjian.top
const liveRoutes = require('./routes/live');
app.use('/api/live', liveRoutes);

// 公会共享号预约系统（/api/shared）：时段预约、验证码代收、候补、信用与事故
const sharedRoutes = require('./routes/shared');
app.use('/api/shared', sharedRoutes);

// 投稿中心（Northland Pressroom 素材来源；与 wiki_submissions 独立，不进 RAG 索引）
const submissionRoutes = require('./routes/submissions');
app.use('/api/submissions', submissionRoutes);

// Wiki 知识库纯检索（只回片段，不生成回答；供出版 Agent 取证据）
const ragRetrieveRoutes = require('./routes/rag');
app.use('/api/rag', ragRetrieveRoutes);

// ============ React前端（frontend/dist）托管 ============
const frontendDist = path.join(__dirname, 'frontend', 'dist');
// 带版本hash的构建产物：长缓存
app.use('/assets', express.static(path.join(frontendDist, 'assets'), { maxAge: '30d', immutable: true }));
// React静态资源（不自动提供index.html，由SPA回退处理）
app.use(express.static(frontendDist, { index: false }));

// ============ SSR / SSG 渲染（lib/ssr.js）============
// 命中 SSG 路由发预渲染产物（无则现场渲染并落盘），命中 SSR 路由按请求渲染（进程内 60s 缓存）；
// 其余路由与 SPA_ONLY=1 时一律走下面的 SPA 回退，行为与改造前一致。
const ssr = require('./lib/ssr');
app.use(ssr.middleware());

// SPA回退：非API/上传请求统一返回React入口
app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) {
        return next();
    }
    // 记录页面浏览量（不阻塞响应）
    trackPageView();
    res.sendFile(path.join(frontendDist, 'index.html'));
});

app.use((req, res) => {
    res.status(404).json({ error: '请求的资源不存在' });
});

// 错误处理
app.use((err, req, res, next) => {
    logger.error('服务器错误', { url: req.originalUrl, message: err.message, stack: err.stack });
    res.status(500).json({ error: '服务器内部错误' });
});

// 启动服务器
const server = app.listen(PORT, () => {
    console.log(`=================================`);
    console.log(`玄剑公会官网服务器已启动`);
    console.log(`访问地址: http://localhost:${PORT}`);
    console.log(`=================================`);
});

// WebSocket 实时通知
const { initRealtime } = require('./lib/realtime');
initRealtime(server);

// 直播间弹幕/聊天室 WebSocket（/api/live/ws）
require('./lib/live').initLiveWs(server);

// 共享号预约自动判定（超时未签到→爽约、超时使用→结束、候补 offer 过期顺位）
try { require('./lib/shared-accounts').startScheduler(60000); } catch (e) { console.warn('shared scheduler start failed', e.message); }

// 玄剑 GIS 异步任务（地形重计算/快照）轮询启动；失败不影响站点启动
require('./lib/gis').startJobs();

// SSR/SSG 预热：提前加载服务端渲染产物，避免首个请求变慢（失败自动退回纯 SPA）
ssr.warmup().then(r => {
    if (r.enabled) {
        const list = (r.routes || []).filter(x => (x.ssg || []).length || (x.ssr || []).length)
            .map(x => `${x.name}(SSG ${x.ssg.length}/SSR ${x.ssr.length})`).join('、');
        logger.info(`SSR/SSG 已启用：${list || '无路由'}`);
    } else {
        logger.info(`SSR/SSG 未启用（${r.reason || '未知原因'}），全部走纯 SPA`);
    }
}).catch(e => logger.error('SSR 预热失败:', e.message));

// 聊天媒体清理（数据库 + 对象存储双删），每小时执行一次
//  - 私聊图片/语音：CHAT_DM_MEDIA_RETENTION_DAYS（默认 3 天）到期整条删除
//  - 公屏图片/语音：CHAT_PUBLIC_MEDIA_RETENTION_DAYS（默认 30 天）到期只回收文件、消息保留
try {
    const chatLib = require('./lib/chat');
    const runChatCleanup = () => {
        chatLib.cleanupExpired()
            .then(r => {
                if (chatLib.cleanupIsEmpty(r)) return;
                logger.info(
                    `聊天媒体清理完成: 私聊删除 ${r.dmDeleted} 条 / 公屏回收 ${r.mediaStripped} 条 / ` +
                    `对象存储删除 ${r.objectsDeleted} 个（不存在 ${r.objectsMissing}，失败 ${r.objectsFailed}）`
                );
            })
            .catch(e => logger.error('聊天清理失败:', e.message));
    };
    setTimeout(runChatCleanup, 60 * 1000);
    setInterval(runChatCleanup, 60 * 60 * 1000);
} catch (e) {
    logger.error('聊天清理任务注册失败:', e.message);
}

// 集市定时任务（续费/宽限期/到期订单/自动确认收货/提醒），默认每 10 分钟一轮；表不存在时自动跳过
try {
    require('./lib/market-jobs').startScheduler();
} catch (e) {
    logger.error('集市定时任务注册失败:', e.message);
}

// ===== 玄剑姬 RAG 运行时：加载 sqlite-vec、启动索引 worker、注册日志清理 =====
// RAG_DISABLE_WORKER=1 用于测试/脚本环境，避免后台任务干扰
try {
    const ragRuntime = require('./lib/rag/runtime');
    ragRuntime.start();
} catch (e) {
    logger.error('RAG 运行时启动失败: ' + e.message);
}

module.exports = app;
