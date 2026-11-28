// 生产只读校验：外会（external）权限收紧是否按预期生效
require('dotenv').config({ quiet: true });
const reg = require('./lib/permissions/registry');
const res = require('./lib/permissions/resolver');
const db = require('./database');

(async () => {
    const guild0 = reg.basePermissionsOfLevel(0, 'guild');
    const ext0 = reg.basePermissionsOfLevel(0, 'external');
    console.log('guild LV0 基础:', JSON.stringify(guild0));
    console.log('ext   LV0 基础:', JSON.stringify(ext0));

    const lv0 = await db.all('SELECT id, username, account_origin FROM users WHERE COALESCE(level,0)=0 ORDER BY id LIMIT 3');
    for (const u of lv0) {
        const ctx = await res.resolveUser(u.id);
        console.log(`  样本 ${u.username} origin=${ctx.origin} 权限数=${ctx.permissions.length} gis.submit=${ctx.permissionSet.has('gis.submit')} wiki.page.edit=${ctx.permissionSet.has('wiki.page.edit')}`);
    }
    const rows = await db.all('SELECT account_origin, COUNT(*) c FROM users GROUP BY account_origin');
    console.log('origin 分布:', JSON.stringify(rows));
    const mig = await db.get('SELECT MAX(id) m FROM schema_migrations');
    console.log('迁移最新:', mig.m);
    process.exit(0);
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
