/**
 * 启动器 API 本地冒烟测试
 *
 * 用法：node scripts/test-launcher-api.js [baseUrl]
 * 依赖：data/test-launcher.db（迁移 128 已应用）、.env 中的 JWT_SECRET
 */
require('dotenv').config();
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3').verbose();

const BASE = process.argv[2] || 'http://127.0.0.1:3010';
const DB = process.env.DB_FILE || 'data/test-launcher.db';

function open() {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(DB, (err) => (err ? reject(err) : resolve(db)));
    });
}
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => (e ? rej(e) : res(r))));

async function call(path, opts = {}) {
    const t0 = Date.now();
    const r = await fetch(BASE + path, opts);
    const text = await r.text();
    let body;
    try { body = JSON.parse(text); } catch (e) { body = text.slice(0, 200); }
    return { status: r.status, ms: Date.now() - t0, body };
}

(async () => {
    const db = await open();
    const users = await all(db,
        `SELECT id, username, game_id, level, is_frozen FROM users
          WHERE is_frozen = 0 AND level >= 0 AND game_id IS NOT NULL AND TRIM(game_id) <> ''
          ORDER BY id LIMIT 1`);
    const nonMember = await all(db,
        `SELECT id, username FROM users
          WHERE TRIM(COALESCE(game_id,'')) = '' OR is_frozen = 1 OR level < 0
          ORDER BY id LIMIT 1`);
    db.close();

    if (!users.length) { console.log('没有可用成员账号'); process.exit(1); }
    const u = users[0];
    console.log(`成员账号: #${u.id} ${u.username} game_id=${u.game_id} level=${u.level}`);

    const token = jwt.sign(
        { typ: 'oauth_access', userId: u.id, username: u.username, level: u.level, client_id: 'pcl2-launcher', scope: ['read:user', 'read:member', 'cdn:read'] },
        process.env.JWT_SECRET,
        { expiresIn: '2h' }
    );
    const auth = { Authorization: 'Bearer ' + token };

    console.log('\n=== 1) 匿名访问是否被拒 ===');
    console.log('profile  ', JSON.stringify(await call('/api/launcher/profile')));
    console.log('sync     ', JSON.stringify(await call('/api/launcher/sync')));
    console.log('heartbeat', JSON.stringify(await call('/api/launcher/heartbeat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })));

    console.log('\n=== 2) profile ===');
    const prof = await call('/api/launcher/profile', { headers: auth });
    console.log(JSON.stringify(prof, null, 2));

    console.log('\n=== 3) heartbeat ×2（同 session 不应重置 started_at，换 session 应重置）===');
    const h1 = await call('/api/launcher/heartbeat', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: 'sess-aaa', version: '2.99.0-DLP-Beta v0.1', os: 'Windows 11' })
    });
    console.log('h1', JSON.stringify(h1.body));
    await new Promise((r) => setTimeout(r, 1200));
    const h2 = await call('/api/launcher/heartbeat', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: 'sess-aaa', version: '2.99.0-DLP-Beta v0.1', os: 'Windows 11' })
    });
    console.log('h2', JSON.stringify(h2.body));
    const h3 = await call('/api/launcher/heartbeat', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: 'sess-bbb', version: '2.99.0-DLP-Beta v0.1', os: 'Windows 11' })
    });
    console.log('h3', JSON.stringify(h3.body));

    console.log('\n=== 4) sync（首次 / 带 since）===');
    console.log('首次', JSON.stringify(await call('/api/launcher/sync', { headers: auth })));
    console.log('无新内容', JSON.stringify(await call('/api/launcher/sync?since=2099-01-01%2000:00:00', { headers: auth })));

    console.log('\n=== 5) 非成员 is_member 判定 ===');
    if (nonMember.length) {
        const nm = nonMember[0];
        const nmTok = jwt.sign({ typ: 'oauth_access', userId: nm.id, username: nm.username, level: 0, client_id: 'pcl2-launcher' },
            process.env.JWT_SECRET, { expiresIn: '1h' });
        const p = await call('/api/launcher/profile', { headers: { Authorization: 'Bearer ' + nmTok } });
        console.log(`#${nm.id} ${nm.username} →`, JSON.stringify(p.body.member));
    } else {
        console.log('库内无符合条件的非成员账号，跳过');
    }

    console.log('\n=== 6) ask（玄剑姬）===');
    const ask = await call('/api/launcher/ask', {
        method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
        body: JSON.stringify({ question: '玄剑公会的贡献点怎么获得？' })
    });
    console.log('status', ask.status, 'ms', ask.ms);
    const b = ask.body || {};
    console.log(JSON.stringify({
        ok: b.ok, error: b.error, abstained: b.abstained, cached: b.cached,
        answer: typeof b.answer === 'string' ? b.answer.slice(0, 120) : b.answer,
        sources: (b.sources || []).length
    }, null, 2));
})().catch((e) => { console.error('测试失败:', e); process.exit(1); });
