// 直播 WS 冒烟：node scripts/live-ws-smoke.js
require('dotenv').config();
const jwt = require('jsonwebtoken');
const WebSocket = require('ws');
const db = require('../database');

const URL = 'wss://xuanjian.top/api/live/ws?slug=main';

function open(token, label) {
    return new Promise((resolve) => {
        const ws = new WebSocket(token ? URL + '&token=' + encodeURIComponent(token) : URL);
        const events = [];
        ws.on('message', raw => {
            let m; try { m = JSON.parse(raw.toString()); } catch { return; }
            events.push(m.type);
            if (m.type === 'init') {
                console.log(`[${label}] init self=${JSON.stringify(m.self)} online=${m.online} history=${(m.history || []).length}`);
                resolve({ ws, events });
            }
            if (m.type === 'chat') console.log(`[${label}] chat <- ${m.message.nickname}: ${m.message.content}`);
            if (m.type === 'chat_error') console.log(`[${label}] chat_error: ${m.reason}`);
            if (m.type === 'system') console.log(`[${label}] system: ${m.content}`);
        });
        ws.on('open', () => { if (!token) console.log(`[${label}] open`); });
        ws.on('error', e => { console.log(`[${label}] error ${e.message}`); resolve({ ws, events }); });
        setTimeout(() => resolve({ ws, events }), 4000);
    });
}

(async () => {
    const admin = await db.get("SELECT id, username, level FROM users WHERE level >= 1 ORDER BY level DESC, id ASC LIMIT 1");
    const token = jwt.sign({ userId: admin.id, username: admin.username, level: admin.level }, process.env.JWT_SECRET, { expiresIn: '10m' });

    const g = await open(null, 'guest');
    const u = await open(token, 'admin');

    g.ws.send(JSON.stringify({ type: 'chat', content: '游客冒烟' }));
    await new Promise(r => setTimeout(r, 500));
    g.ws.send(JSON.stringify({ type: 'ping' }));
    await new Promise(r => setTimeout(r, 500));
    u.ws.send(JSON.stringify({ type: 'chat', content: 'WS冒烟测试 ' + Date.now() }));
    await new Promise(r => setTimeout(r, 1200));

    // 清理测试消息
    await db.run("DELETE FROM live_messages WHERE content LIKE 'WS冒烟测试 %'");
    console.log('done; events guest=', g.events.join(','), ' admin=', u.events.join(','));
    g.ws.close(); u.ws.close();
    process.exit(0);
})().catch(e => { console.error('ERR', e); process.exit(1); });
