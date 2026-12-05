/**
 * Pressroom 接入本地冒烟：投稿中心 / RAG 纯检索 / 素材上传凭证 / scope 收口
 * 用法：node scripts/_test_pressroom.js http://127.0.0.1:3201
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');

const BASE = process.argv[2] || 'http://127.0.0.1:3201';
const SECRET = process.env.JWT_SECRET;

if (!SECRET) {
    console.error('缺少 JWT_SECRET');
    process.exit(1);
}

function siteToken(userId, username, level) {
    return jwt.sign({ userId, username, level }, SECRET, { expiresIn: '2h' });
}

function oauthToken(userId, username, level, scope, clientId = 'northland-pressroom') {
    return jwt.sign({ typ: 'oauth_access', userId, username, level, client_id: clientId, scope }, SECRET, { expiresIn: '2h' });
}

async function call(method, path, token, body) {
    const res = await fetch(BASE + path, {
        method,
        headers: {
            'Content-Type': 'application/json',
            ...(token ? { Authorization: 'Bearer ' + token } : {})
        },
        body: body === undefined ? undefined : JSON.stringify(body)
    });
    let data = null;
    const text = await res.text();
    try { data = JSON.parse(text); } catch { data = text; }
    return { status: res.status, data };
}

let pass = 0;
let fail = 0;
function check(name, cond, extra) {
    if (cond) { pass += 1; console.log('  ✔ ' + name); }
    else { fail += 1; console.log('  ✘ ' + name + (extra ? ' → ' + JSON.stringify(extra).slice(0, 400) : '')); }
}

(async () => {
    const level0 = siteToken(1, 'xuanjian_guild', 0);
    const admin = siteToken(2, 'morzane', 2);
    const oauthFull = oauthToken(2, 'morzane', 2, 'read:user submissions:read rag:read assets:write');
    const oauthNoSub = oauthToken(2, 'morzane', 2, 'read:user');

    console.log('== 1. 匿名 / 越权');
    let r = await call('GET', '/api/submissions', null);
    check('匿名 GET /api/submissions → 401', r.status === 401, r);
    r = await call('POST', '/api/submissions', null, { title: 'x', content: 'y' });
    check('匿名 POST /api/submissions → 401', r.status === 401, r);

    console.log('== 2. 投稿写入与自读');
    r = await call('POST', '/api/submissions', level0, {
        title: '冒烟投稿 A',
        summary: '来自冒烟脚本',
        content: '## 小标题\n正文内容，用于验证投稿中心。',
        tags: '冒烟, 测试',
        sourceUrl: 'https://xuanjian.top/post/1',
        files: [{ kind: 'image', url: 'https://cdn.xuanjian.top/wiki/2/1795884312622-040cab1c.png', name: 'a.png', mimeType: 'image/png', size: 1234 }]
    });
    check('L0 站内令牌 POST → 201', r.status === 201 && r.data && r.data.id, r);
    const subId = r.data && r.data.id;

    r = await call('POST', '/api/submissions', level0, { title: '坏文件', content: 'x', files: [{ url: 'javascript:alert(1)' }] });
    check('非 http(s) 文件地址 → 400', r.status === 400, r);

    r = await call('POST', '/api/submissions', level0, { title: '', content: 'x' });
    check('缺标题 → 400', r.status === 400, r);

    r = await call('GET', '/api/submissions/mine?limit=5', level0);
    check('GET /mine 返回自己的投稿', r.status === 200 && (r.data.items || []).some((x) => x.id === subId), r);

    console.log('== 3. 列表的可见范围');
    r = await call('GET', '/api/submissions?limit=50', level0);
    const allSelf = r.status === 200 && (r.data.items || []).every((x) => x.author.id === 1);
    check('L0 站内令牌只能看到自己的（不串号）', r.status === 200 && allSelf, r.status);

    r = await call('GET', '/api/submissions?limit=50', oauthFull);
    check('OAuth submissions:read 可读列表', r.status === 200 && Array.isArray(r.data.items), r);

    r = await call('GET', '/api/submissions?limit=50', oauthNoSub);
    check('OAuth 无 submissions:read → 403 insufficient_scope', r.status === 403 && r.data && r.data.error === 'insufficient_scope', r);

    console.log('== 4. 详情与撤回');
    r = await call('GET', `/api/submissions/${subId}`, oauthFull);
    check('OAuth 读详情（含 files.author）', r.status === 200 && r.data.files && r.data.files.length === 1 && r.data.author && r.data.author.id === 1, r);

    r = await call('GET', `/api/submissions/${subId}`, admin);
    check('管理员站内令牌可读任意投稿', r.status === 200, r);

    r = await call('DELETE', `/api/submissions/${subId}`, level0);
    check('本人撤回 → ok', r.status === 200 && r.data.ok === true, r);

    r = await call('GET', `/api/submissions/${subId}`, oauthFull);
    check('撤回后 status=withdrawn', r.status === 200 && r.data.status === 'withdrawn', r);

    r = await call('GET', '/api/submissions/mine?limit=5', level0);
    check('撤回后不在 /mine 列表', r.status === 200 && !(r.data.items || []).some((x) => x.id === subId), r);

    console.log('== 5. RAG 纯检索');
    r = await call('POST', '/api/rag/retrieve', oauthNoSub, { query: '贡献点怎么获得' });
    check('无 rag:read → 403', r.status === 403 && r.data.error === 'insufficient_scope', r);

    r = await call('POST', '/api/rag/retrieve', oauthFull, { query: '贡献点怎么获得', topK: 3 });
    check('有 rag:read → 200（或 503 表示向量额度不足）', [200, 503].includes(r.status), r);
    if (r.status === 200) {
        check('返回 results 数组且不含 diagnostics', Array.isArray(r.data.results) && r.data.diagnostics === undefined, Object.keys(r.data));
    }

    r = await call('POST', '/api/rag/retrieve', oauthFull, { query: '' });
    check('空 query → 400', r.status === 400, r);

    console.log('== 6. 素材上传凭证');
    r = await call('POST', '/api/upload/pressroom-token', oauthNoSub, { filename: 'cover.png' });
    check('无 assets:write → 403', r.status === 403, r);

    r = await call('POST', '/api/upload/pressroom-token', oauthFull, { filename: 'cover.png' });
    check('有 assets:write → 200 且 key 落在 pressroom/', r.status === 200 && String(r.data.key || '').startsWith('pressroom/'), r);

    r = await call('POST', '/api/upload/pressroom-token', oauthFull, { filename: 'evil.exe' });
    check('不支持扩展名 → 400', r.status === 400, r);

    console.log(`\n结果：通过 ${pass} / 失败 ${fail}`);
    process.exit(fail ? 1 : 0);
})().catch((e) => {
    console.error('测试异常:', e);
    process.exit(1);
});
