/**
 * 验证「外会收紧」的权限计算结果（本地库，跑完自动还原，不留副作用）
 *
 * 断言：
 *  1. Level 0 guild   → 有 gis.submit / gis.access
 *  2. Level 0 external→ 无任何基础权限（GIS 归零），论坛/评论类不受影响（本来就不要权限）
 *  3. Level 1 external→ 与 Level 1 guild 权限完全一致（管理员不因来源掉权限）
 *  4. resolver 真实链路：改 account_origin 后 permissions 立刻变化（无缓存）
 */
const db = require('../database');
const registry = require('../lib/permissions/registry');
const resolver = require('../lib/permissions/resolver');

let pass = 0, fail = 0;
function ok(cond, msg) {
    if (cond) { pass++; console.log('  ✔ ' + msg); }
    else { fail++; console.log('  ✘ ' + msg); }
}

(async () => {
    console.log('== 1) 纯函数：basePermissionsOfLevel ==');
    const guild0 = registry.basePermissionsOfLevel(0, 'guild');
    const ext0 = registry.basePermissionsOfLevel(0, 'external');
    const guild1 = registry.basePermissionsOfLevel(1, 'guild');
    const ext1 = registry.basePermissionsOfLevel(1, 'external');

    ok(guild0.includes('gis.submit') && guild0.includes('gis.access'), 'guild LV0 含 gis.submit/gis.access');
    ok(ext0.length === 0, 'external LV0 基础权限为空集（实际 ' + JSON.stringify(ext0) + '）');
    ok(JSON.stringify(guild1) === JSON.stringify(ext1), 'external LV1 与 guild LV1 完全一致（' + guild1.length + ' 项）');
    ok(registry.basePermissionsOfLevel(2, 'external')[0] === '*', 'external LV2 仍是全量 *');

    console.log('== 2) 真实链路：resolver + 数据库 ==');
    const user = await db.get('SELECT id, username, level, account_origin FROM users ORDER BY (level = 0) DESC, id ASC LIMIT 1');
    if (!user) { console.log('  （库里没有用户，跳过真实链路测试）'); }
    else {
        const original = user.account_origin;
        try {
            await db.run(`UPDATE users SET account_origin = 'external' WHERE id = ?`, [user.id]);
            const extCtx = await resolver.resolveUser(user.id);
            await db.run(`UPDATE users SET account_origin = 'guild' WHERE id = ?`, [user.id]);
            const guildCtx = await resolver.resolveUser(user.id);

            ok(extCtx.origin === 'external', 'resolver 读到 origin=external');
            ok(!extCtx.permissionSet.has('gis.submit'), 'external 用户没有 gis.submit');
            ok(!extCtx.permissionSet.has('gis.access'), 'external 用户没有 gis.access');
            if (Number(user.level) === 0) {
                ok(guildCtx.permissionSet.has('gis.submit'), 'guild 同用户恢复后有 gis.submit');
                ok(extCtx.permissions.length < guildCtx.permissions.length, `external(${extCtx.permissions.length}) 权限数 < guild(${guildCtx.permissions.length})`);
                ok(!extCtx.permissions.includes('wiki.page.edit'), 'external 无 wiki.page.edit');
                ok(!extCtx.permissions.includes('content.daily.publish'), 'external 无 content.daily.publish（不能发日报）');
            } else {
                ok(extCtx.permissionSet.has('gis.submit'), `该样本是 LV${user.level}，external 仍保留管理权限（符合设计）`);
            }
            console.log(`  （样本：${user.username} LV${user.level}，原 origin=${original}）`);
        } finally {
            await db.run('UPDATE users SET account_origin = ? WHERE id = ?', [original || 'guild', user.id]);
            const back = await db.get('SELECT account_origin FROM users WHERE id = ?', [user.id]);
            ok(back.account_origin === (original || 'guild'), '测试后 origin 已还原');
        }
    }

    console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
    process.exit(fail ? 1 : 0);
})().catch(e => { console.error('测试异常:', e); process.exit(1); });
