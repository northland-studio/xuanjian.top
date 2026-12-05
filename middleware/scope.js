/**
 * OAuth scope 校验中间件
 *
 * 站点现状：OAuth 的 access_token 与站内登录 JWT 共用同一个 JWT_SECRET，
 * 所以 OAuth 令牌能直接穿过所有 authMiddleware —— 但站点只在 /api/cdn/* 校验过 scope。
 * 对 Pressroom 这类第三方端口，必须按 scope 收口。
 *
 * 规则：
 *   - 仅对 OAuth 令牌（typ === 'oauth_access'）生效；
 *   - 站内登录 JWT 不受 scope 限制，保持既有行为（权限仍由 authMiddleware 的实时权限决定）；
 *   - 必须挂在 authMiddleware 之后。
 *
 * tokenScope 由 lib/permissions/auth-context.js 在 buildAuthContext 时写入，
 * 这里不重复验签。
 */
const { extractToken, verifyToken } = require('../lib/permissions/auth-context');

/** 解析 scope 字符串：支持空格 / 逗号 / '+' 分隔（RFC 6749 用空格） */
function parseScope(raw) {
    return String(raw || '')
        .split(/[\s,+]+/)
        .filter(Boolean);
}

/**
 * 要求令牌具备全部给定 scope。
 * @param {...string} scopes 需要的 scope 列表
 */
function requireScope(...scopes) {
    const required = scopes.filter(Boolean);
    return (req, res, next) => {
        // 站内令牌（含启动器用站内 JWT 的情况）不受 scope 约束
        if (req.tokenType && req.tokenType !== 'oauth') return next();

        // 兜底：authMiddleware 未写入（例如被跳过）时自行解析一次
        let scopeRaw = req.tokenScope;
        if (scopeRaw === undefined) {
            const decoded = verifyToken(extractToken(req));
            if (!decoded) return res.status(401).json({ error: '未登录或令牌无效' });
            if (decoded.typ !== 'oauth_access') return next();
            scopeRaw = decoded.scope || '';
            req.tokenType = 'oauth';
            req.tokenScope = scopeRaw;
            req.oauthClientId = decoded.client_id || null;
        }

        const granted = parseScope(scopeRaw);
        const missing = required.filter((s) => !granted.includes(s));
        if (missing.length) {
            return res.status(403).json({
                error: 'insufficient_scope',
                error_description: '缺少 scope：' + missing.join(' '),
                message: '缺少 scope：' + missing.join(' ')
            });
        }
        return next();
    };
}

/** 当前请求是否来自 OAuth 客户端（供路由做差异化处理） */
function isOAuthRequest(req) {
    return req && req.tokenType === 'oauth';
}

module.exports = { requireScope, parseScope, isOAuthRequest };
