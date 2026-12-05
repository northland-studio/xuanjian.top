/**
 * Wiki 知识库纯检索接口（Northland Pressroom 使用）
 *
 * 只返回检索片段，不生成回答、不带人设、不带会话——
 * 与 lib/rag/ask.js 的人格化问答（玄剑姬）严格分离：
 * 出版 Agent 自己判断、整理证据、写作、引用，这里只负责给证据。
 *
 * 复用 lib/rag/retriever.js（向量 + FTS + RRF 混合检索）。
 * 索引来源始终是「已发布的 Wiki 页面」，投稿（pressroom_submissions）不参与索引。
 */
const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const logger = require('../lib/logger');
const { authMiddleware } = require('../middleware/auth');
const { requireScope } = require('../middleware/scope');
const retriever = require('../lib/rag/retriever');

const SITE = (process.env.SITE_URL || 'https://xuanjian.top').replace(/\/+$/, '');

/** 检索会调用 embedding，有真实成本 → 单用户 30 次/分钟 */
const retrieveLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 30,
    standardHeaders: true,
    legacyHeaders: false,
    keyGenerator: (req) => 'u' + (req.userId || String(req.ip || 'unknown')),
    handler: (req, res) => {
        res.status(429).json({ error: '检索过于频繁，请稍后再试' });
    }
});

/**
 * POST /api/rag/retrieve
 * body: { query, topK? }
 */
router.post('/retrieve', authMiddleware, requireScope('rag:read'), retrieveLimiter, async (req, res) => {
    try {
        const body = req.body || {};
        const query = String(body.query || '').trim();
        if (!query) return res.status(400).json({ error: '缺少 query' });
        if (query.length > 1000) return res.status(400).json({ error: 'query 过长（上限 1000 字）' });

        const topK = Math.min(Math.max(Number(body.topK) || 8, 1), 20);
        const { final } = await retriever.retrieve(query, { finalChunkCount: topK });

        // 刻意不返回 diagnostics（向量命中明细、检索参数、embedding 消耗），避免暴露索引内部结构
        res.json({
            results: (final || []).map((c) => ({
                title: c.title || '',
                content: c.text || '',
                sourceUrl: `${SITE}/wiki/${c.slug}`,
                score: typeof c.rrfScore === 'number' ? c.rrfScore : null,
                headingPath: c.headingPath || [],
                sourceId: String(c.chunkId)
            })),
            query,
            topK
        });
    } catch (e) {
        logger.error('RAG retrieve 错误:', e);
        const msg = String(e && e.message || '');
        // 检索依赖 embedding 服务，余额/额度问题要给出可读原因而不是笼统 500
        if (/Insufficient Balance|额度|quota/i.test(msg)) {
            return res.status(503).json({ error: '检索服务暂时不可用：向量服务额度不足，请联系管理员' });
        }
        res.status(500).json({ error: '检索失败' });
    }
});

module.exports = router;
