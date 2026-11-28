// GIS 生产库现状统计（只读）
// 用法：node scripts/gis-db-stats.js
const db = require('../database');

(async () => {
    const one = async (sql, args = []) => (await db.get(sql, args)) || {};

    const tables = await db.all("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'gis_%' ORDER BY name");
    console.log('gis 表数:', tables.length);

    console.log('--- 世界 ---');
    const worlds = await db.all('SELECT id, world_key, server_key, status, is_current FROM gis_worlds ORDER BY id');
    worlds.forEach(w => console.log(`  #${w.id} ${w.world_key} (${w.server_key}) ${w.status} current=${w.is_current}`));

    console.log('--- 区块（按世界/维度）---');
    const dims = await db.all(`SELECT world_id, dimension, chunk_count, min_x, max_x, min_z, max_z, updated_at
                               FROM gis_world_dimensions ORDER BY chunk_count DESC`);
    dims.forEach(r => console.log(
        `  world=${r.world_id} ${r.dimension}: ${r.chunk_count} 区块, X ${Math.round(r.min_x)}~${Math.round(r.max_x)}, Z ${Math.round(r.min_z)}~${Math.round(r.max_z)}, 更新 ${r.updated_at}`
    ));

    console.log('--- 高程采样 ---');
    const el = await db.all(`SELECT world_id, dimension, COUNT(*) c, SUM(has_gaps) gaps
                             FROM gis_elevation_chunks GROUP BY world_id, dimension ORDER BY c DESC`);
    el.forEach(r => console.log(`  world=${r.world_id} ${r.dimension}: ${r.c} 块, 有缺口 ${r.gaps || 0}`));

    console.log('--- 地形缓存 ---');
    const cache = await db.all('SELECT kind, COUNT(*) c FROM gis_terrain_cache GROUP BY kind ORDER BY c DESC');
    cache.forEach(r => console.log(`  ${r.kind}: ${r.c}`));

    console.log('--- 对象 ---');
    try {
        const objs = await db.all("SELECT type, status, COUNT(*) c, COUNT(DISTINCT world_id) w FROM gis_objects GROUP BY type, status ORDER BY c DESC");
        objs.forEach(o => console.log(`  ${String(o.type).padEnd(10)} ${String(o.status).padEnd(10)} ${o.c}（world 数 ${o.w}）`));
    } catch (e) {
        console.log('  gis_objects: 不存在');
    }
    for (const t of ['gis_districts', 'gis_roads', 'gis_markers']) {
        const r = await one(`SELECT COUNT(*) c FROM ${t}`);
        console.log(`  ${t}: ${r.c}`);
    }

    console.log('--- 版本 / 发布 ---');
    for (const t of ['gis_revisions', 'gis_published', 'gis_snapshots', 'gis_snapshot_entries', 'gis_review_log', 'gis_audit', 'gis_jobs']) {
        try {
            const r = await one(`SELECT COUNT(*) c FROM ${t}`);
            console.log(`  ${t}: ${r.c}`);
        } catch (e) {
            console.log(`  ${t}: 不存在`);
        }
    }

    console.log('--- 地点引用 ---');
    try {
        const mc = await one('SELECT COUNT(*) c FROM market_store_locations');
        console.log('  market_store_locations:', mc.c);
    } catch (e) {
        console.log('  market_store_locations: n/a');
    }

    console.log('--- 最近审计（5 条）---');
    try {
        const audits = await db.all('SELECT action, target_type, created_at FROM gis_audit ORDER BY id DESC LIMIT 5');
        audits.forEach(a => console.log(`  ${a.created_at} ${a.action} ${a.target_type || ''}`));
    } catch (e) {
        console.log('  无审计表');
    }

    console.log('--- 数据库体积 ---');
    const pg = await one('PRAGMA page_count');
    const psz = await one('PRAGMA page_size');
    console.log('  guild.db ≈', (((pg.page_count || 0) * (psz.page_size || 0)) / 1048576).toFixed(1), 'MB');
    process.exit(0);
})().catch(e => { console.error('ERR', e); process.exit(1); });
