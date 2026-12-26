// 审核队列批量通过（在 HK 服务器运行）：node scripts/gis-approve-queue.js [--yes]
require('dotenv').config();
const jwt = require('jsonwebtoken');
const BASE = 'https://xuanjian.top';
const db = require('../database');
const APPLY = process.argv.includes('--yes');

async function j(path, opts) {
    const r = await fetch(BASE + path, opts);
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 300); }
    return { status: r.status, body };
}

(async () => {
    const admin = await db.get("SELECT id, username, level, is_frozen FROM users WHERE level >= 2 ORDER BY level DESC, id ASC LIMIT 1")
        || await db.get("SELECT id, username, level, is_frozen FROM users WHERE level >= 1 ORDER BY level DESC, id ASC LIMIT 1");
    if (!admin) { console.log('no admin user'); process.exit(0); }
    const token = jwt.sign({ userId: admin.id, username: admin.username, level: admin.level }, process.env.JWT_SECRET, { expiresIn: '2h' });
    const H = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
    console.log('actor:', admin.id, admin.username, 'level', admin.level);

    const q = await j('/api/gis/review/queue?status=REVIEW&limit=500', { headers: H });
    console.log('queue status:', q.status, 'total:', q.body && q.body.total);
    const items = (q.body && q.body.items) || [];
    const byType = {};
    for (const it of items) byType[it.type] = (byType[it.type] || 0) + 1;
    console.log('byType:', JSON.stringify(byType));
    for (const it of items.slice(0, 60)) {
        console.log(' -', it.type, it.id, 'world', it.worldId, it.dimension, JSON.stringify(it.name || ''), 'status', it.status, 'rev', it.revision);
    }
    if (items.length > 60) console.log(' ... and', items.length - 60, 'more');
    if (!APPLY) { console.log('dry-run. add --yes to publish'); process.exit(0); }

    let ok = 0, fail = 0;
    for (const it of items) {
        const r = await j(`/api/gis/objects/${it.type}/${it.id}/publish`, { method: 'POST', headers: H, body: '{}' });
        if (r.status === 200 && r.body && r.body.ok) ok++;
        else { fail++; console.log('FAIL', it.type, it.id, r.status, JSON.stringify(r.body).slice(0, 200)); }
    }
    console.log('published ok:', ok, 'failed:', fail);

    const after = await j('/api/gis/review/queue?status=REVIEW&limit=500', { headers: H });
    console.log('queue after:', after.status, 'total:', after.body && after.body.total);
    process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
