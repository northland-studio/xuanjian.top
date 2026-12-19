// 线上直播间冒烟测试（在 HK 上用 node 运行）：node scripts/live-smoke.js
require('dotenv').config();
const jwt = require('jsonwebtoken');
const BASE = 'https://xuanjian.top';
const db = require('../database');

async function j(path, opts) {
    const r = await fetch(BASE + path, opts);
    const text = await r.text();
    let body; try { body = JSON.parse(text); } catch { body = text.slice(0, 200); }
    return { status: r.status, body };
}

(async () => {
    console.log('config:', JSON.stringify((await j('/api/live/config?slug=main')).body).slice(0, 200));

    const admin = await db.get("SELECT id, username, level, is_frozen FROM users WHERE level >= 1 ORDER BY level DESC, id ASC LIMIT 1");
    console.log('admin user:', admin);
    if (!admin) { console.log('no admin user'); process.exit(0); }
    const token = jwt.sign({ userId: admin.id, username: admin.username, level: admin.level }, process.env.JWT_SECRET, { expiresIn: '1h' });
    const H = { Authorization: 'Bearer ' + token };

    const ov = await j('/api/live/admin/overview', { headers: H });
    console.log('overview status:', ov.status, 'keys:', ov.body && Object.keys(ov.body));
    const streams = (ov.body && ov.body.streams) || [];
    const s = streams[0];
    console.log('stream:', s && { id: s.id, slug: s.slug, status: s.status, maxWidth: s.maxWidth, maxHeight: s.maxHeight, maxBitrate: s.maxBitrate, transcodeLadder: s.transcodeLadder, hasKey: !!s.streamKey });
    console.log('settings:', ov.body && ov.body.settings);
    console.log('srsOnline:', ov.body && ov.body.srsOnline);

    if (s) {
        // 改一下上限再改回
        const orig = { maxWidth: s.maxWidth, maxHeight: s.maxHeight, maxBitrate: s.maxBitrate };
        const put = await j('/api/live/admin/streams/' + s.id, {
            method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' },
            body: JSON.stringify({ maxWidth: 1920, maxHeight: 1080, maxBitrate: 8000 })
        });
        console.log('PUT limits:', put.status, JSON.stringify(put.body).slice(0, 160));
        const put2 = await j('/api/live/admin/streams/' + s.id, {
            method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' },
            body: JSON.stringify(orig)
        });
        console.log('PUT restore:', put2.status);
    }

    const viewers = await j('/api/live/admin/viewers?slug=main', { headers: H });
    console.log('viewers:', viewers.status, JSON.stringify(viewers.body).slice(0, 160));
    process.exit(0);
})().catch(e => { console.error('ERR', e); process.exit(1); });
