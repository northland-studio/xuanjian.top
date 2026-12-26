import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api';
import { useToast } from './UI';
import { usePermissions } from './permissions/usePermissions';

/**
 * 后台「GIS 管理」（/admin#gis）
 *  - 统计条：GIS 服务器数 / 世界数 / 待审对象 / 数据库体积
 *  - 服务器：列表、上传策略（member / token / closed）、编辑（同 serverKey 再次提交即更新）、归档该服其它启用世界
 *  - 世界：列表（状态 / 当前 / 各维度区块 / 对象统计）、启用、设为当前、归档、编辑
 *  - 注册服务器 / 注册世界表单（客户端不能自建服务器或世界）
 *  - 审计日志（最近 50~500 条 gis_audit）
 *
 * 样式统一走 admin-ui.css 的 adm-* 体系，与 LiveAdminPanel 等后台面板一致。
 * 鉴权以服务端 requirePermission(gis.admin) 为准，前端仅做展示与禁用。
 */

const UPLOAD_POLICIES = [
    { value: 'member', label: 'member · 公会成员可上传' },
    { value: 'token', label: 'token · 需要上传令牌' },
    { value: 'closed', label: 'closed · 关闭上传' }
];
const STATUS_LABEL = { ACTIVE: '启用', ARCHIVED: '归档', SNAPSHOT: '快照' };
const EMPTY_SERVER = { serverKey: '', serverName: '', mcVersion: '', uploadPolicy: 'member', description: '' };
const EMPTY_WORLD = { worldKey: '', serverKey: '', serverName: '', mcVersion: '', status: 'ACTIVE', description: '' };

const fmtTime = (s) => (s ? String(s).replace('T', ' ').slice(0, 16) : '—');
const fmtSize = (n) => {
    const v = Number(n) || 0;
    if (v >= 1024 * 1024) return `${(v / 1024 / 1024).toFixed(1)} MB`;
    if (v >= 1024) return `${Math.round(v / 1024)} KB`;
    return `${v} B`;
};
const statusPillClass = (s) => (s === 'ACTIVE' ? 'is-good' : s === 'SNAPSHOT' ? 'is-warn' : 'is-bad');

export default function GisAdminPanel({ showToast }) {
    const toast = useToast().showToast || showToast;
    const { hasPermission } = usePermissions();
    const canAdmin = hasPermission('gis.admin');

    const [loading, setLoading] = useState(true);
    const [busy, setBusy] = useState('');
    const [error, setError] = useState('');
    const [stats, setStats] = useState(null);
    const [servers, setServers] = useState([]);
    const [worlds, setWorlds] = useState([]);
    const [audit, setAudit] = useState([]);
    const [auditLimit, setAuditLimit] = useState(100);
    const [filterStatus, setFilterStatus] = useState('');
    const [filterServer, setFilterServer] = useState('');
    const [serverForm, setServerForm] = useState(EMPTY_SERVER);
    const [worldForm, setWorldForm] = useState(EMPTY_WORLD);
    const serverFormRef = useRef(null);
    const worldFormRef = useRef(null);

    const loadAll = useCallback(async () => {
        setError('');
        try {
            const [st, sv, wl] = await Promise.all([
                api.get('/api/gis/admin/stats'),
                api.get('/api/gis/admin/servers'),
                api.get('/api/gis/admin/worlds')
            ]);
            setStats(st || null);
            setServers((sv && sv.servers) || []);
            setWorlds((wl && wl.worlds) || []);
        } catch (e) {
            setError(e.message || '加载 GIS 管理数据失败');
        } finally {
            setLoading(false);
        }
    }, []);

    const loadAudit = useCallback(async (lim) => {
        try {
            const r = await api.get(`/api/gis/admin/audit?limit=${Number(lim) || 100}`);
            setAudit((r && r.items) || []);
        } catch (e) { /* 审计日志失败不打断主界面 */ }
    }, []);

    useEffect(() => { loadAll(); }, [loadAll]);
    useEffect(() => { loadAudit(auditLimit); }, [auditLimit, loadAudit]);

    const refresh = async () => {
        setBusy('refresh');
        await Promise.all([loadAll(), loadAudit(auditLimit)]);
        setBusy('');
    };

    const statByWorld = useMemo(() => {
        const map = {};
        for (const w of (stats && stats.worlds) || []) map[w.worldId] = w;
        return map;
    }, [stats]);

    const worldCountByServer = useMemo(() => {
        const map = {};
        for (const w of worlds) {
            const k = w.serverKey || '';
            if (!map[k]) map[k] = { active: 0, total: 0 };
            map[k].total += 1;
            if (w.status === 'ACTIVE') map[k].active += 1;
        }
        return map;
    }, [worlds]);

    const visibleWorlds = useMemo(() => worlds.filter((w) => (
        (!filterStatus || w.status === filterStatus) && (!filterServer || w.serverKey === filterServer)
    )), [worlds, filterStatus, filterServer]);

    /* ---------------- 写操作 ---------------- */

    const saveServer = async () => {
        const form = { ...serverForm, serverKey: serverForm.serverKey.trim() };
        if (!form.serverKey) { toast('serverKey 必填（如 yl）', 'error'); return; }
        setBusy('server');
        try {
            await api.post('/api/gis/admin/servers', form);
            toast(`服务器 ${form.serverKey} 已保存`, 'success');
            setServerForm(EMPTY_SERVER);
            await loadAll();
        } catch (e) {
            toast(e.message || '保存服务器失败', 'error');
        } finally { setBusy(''); }
    };

    const saveWorld = async () => {
        const form = { ...worldForm, worldKey: worldForm.worldKey.trim(), serverKey: worldForm.serverKey.trim() };
        if (!form.worldKey) { toast('worldKey 必填（如 yl-main）', 'error'); return; }
        if (!form.serverKey) { toast('请选择所属服务器', 'error'); return; }
        setBusy('world');
        try {
            await api.post('/api/gis/admin/worlds', form);
            toast(`世界 ${form.worldKey} 已保存`, 'success');
            setWorldForm(EMPTY_WORLD);
            await loadAll();
        } catch (e) {
            toast(e.message || '保存世界失败', 'error');
        } finally { setBusy(''); }
    };

    const patchWorld = async (w, patch, okMsg) => {
        setBusy(`w-${w.id}`);
        try {
            await api.put(`/api/gis/admin/worlds/${w.id}`, patch);
            toast(okMsg || `世界 ${w.worldKey} 已更新`, 'success');
            await loadAll();
        } catch (e) {
            toast(e.message || '更新世界失败', 'error');
        } finally { setBusy(''); }
    };

    const archiveServerWorlds = async (srv) => {
        const key = srv.server_key;
        const mine = worlds.filter((w) => w.serverKey === key && w.status === 'ACTIVE');
        const keep = mine.find((w) => w.isCurrent) || mine[0] || null;
        const n = mine.filter((w) => !keep || w.id !== keep.id).length;
        if (!n) { toast('该服务器没有可归档的其他启用世界', 'info'); return; }
        const ok = window.confirm(
            `将归档服务器「${srv.server_name || key}」除「${keep ? keep.worldKey : '（无）'}」之外的 ${n} 个启用世界。\n只改状态为 ARCHIVED，不删除任何 GIS 数据。确认继续？`
        );
        if (!ok) return;
        setBusy(`a-${key}`);
        try {
            const r = await api.post(`/api/gis/admin/servers/${encodeURIComponent(key)}/archive-worlds`, { keepWorldId: keep ? keep.id : 0 });
            toast(`已归档 ${((r && r.archived) || []).length} 个世界`, 'success');
            await loadAll();
        } catch (e) {
            toast(e.message || '归档失败', 'error');
        } finally { setBusy(''); }
    };

    /* ---------------- 编辑回填 ---------------- */

    const editServerIntoForm = (s) => {
        setServerForm({
            serverKey: s.server_key || '',
            serverName: s.server_name || '',
            mcVersion: s.mc_version || '',
            uploadPolicy: s.upload_policy || 'member',
            description: s.description || ''
        });
        if (serverFormRef.current && serverFormRef.current.scrollIntoView) {
            serverFormRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    };

    const editWorldIntoForm = (w) => {
        setWorldForm({
            worldKey: w.worldKey || '',
            serverKey: w.serverKey || '',
            serverName: w.serverName || '',
            mcVersion: w.mcVersion || '',
            status: w.status || 'ACTIVE',
            description: w.description || ''
        });
        if (worldFormRef.current && worldFormRef.current.scrollIntoView) {
            worldFormRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    };

    const onWorldServerPick = (key) => {
        const s = servers.find((x) => x.server_key === key);
        setWorldForm((f) => ({
            ...f,
            serverKey: key,
            serverName: s ? (s.server_name || key) : f.serverName,
            mcVersion: s && s.mc_version ? s.mc_version : f.mcVersion
        }));
    };

    if (loading) return <div className="adm-card">正在加载 GIS 管理数据…</div>;

    const reviewCount = (stats && stats.reviewPending) || 0;
    const activeWorlds = worlds.filter((w) => w.status === 'ACTIVE').length;

    return (
        <div className="adm-page">
            <div className="adm-card">
                <div className="adm-card-head">
                    <div>
                        <h3>GIS 管理</h3>
                        <div className="adm-card-desc">地图服务器与世界注册、状态切换（启用 / 当前 / 归档）、上传策略与审计日志。</div>
                    </div>
                    <div className="adm-actions" style={{ marginTop: 0 }}>
                        <button className="btn btn-secondary btn-sm" disabled={busy === 'refresh'} onClick={refresh}>
                            {busy === 'refresh' ? '刷新中…' : '刷新数据'}
                        </button>
                    </div>
                </div>
                {!canAdmin && <div className="adm-alert is-warn">当前账号缺少 <code>gis.admin</code> 权限，以下内容只读，写操作会被服务端拒绝。</div>}
                {error && <div className="adm-alert is-bad">{error}</div>}
                <div className="adm-stats">
                    <div className="adm-stat">
                        <div className="adm-stat-label">GIS 服务器</div>
                        <div className="adm-stat-value">{servers.length}</div>
                    </div>
                    <div className="adm-stat">
                        <div className="adm-stat-label">GIS 世界（启用 / 全部）</div>
                        <div className="adm-stat-value">{activeWorlds} / {worlds.length}</div>
                    </div>
                    <div className="adm-stat">
                        <div className="adm-stat-label">待审对象</div>
                        <div className={`adm-stat-value ${reviewCount > 0 ? 'is-warn' : ''}`}>{reviewCount}</div>
                    </div>
                    <div className="adm-stat">
                        <div className="adm-stat-label">数据库体积</div>
                        <div className="adm-stat-value">{fmtSize(stats && stats.dbSize)}</div>
                    </div>
                </div>
                <div className="adm-hint">
                    操作步骤：① 注册服务器（serverKey，如 <code>yl</code>，上传策略默认 member）→ ② 注册世界（worldKey 全局唯一，如 <code>yl-main</code>，绑定到服务器）→
                    ③ 对真实服务器启用该世界并「设为当前」；客户端 bootstrap 只会拿到 ACTIVE 世界。
                    归档只改状态、不删数据；多个服务器可以各自有独立的「当前」世界，同时接入 GIS。
                </div>
            </div>

            {/* 服务器 */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>GIS 服务器</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>{servers.length} 台</span>
                </div>
                {servers.length === 0 ? (
                    <div className="adm-empty">还没有注册任何 GIS 服务器，请在下方表单注册。</div>
                ) : (
                    <div className="adm-table-wrap">
                        <table className="adm-table">
                            <thead>
                                <tr>
                                    <th>服务器</th>
                                    <th>MC 版本</th>
                                    <th>上传策略</th>
                                    <th>世界（启用 / 全部）</th>
                                    <th>说明</th>
                                    <th style={{ width: 180 }}>操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                {servers.map((s) => {
                                    const cnt = worldCountByServer[s.server_key] || { active: 0, total: 0 };
                                    const policy = s.upload_policy || 'member';
                                    return (
                                        <tr key={s.server_key}>
                                            <td>
                                                <div><b>{s.server_name || s.server_key}</b></div>
                                                <div className="adm-mono adm-sub">{s.server_key}</div>
                                            </td>
                                            <td>{s.mc_version || '—'}</td>
                                            <td>
                                                <span className={`adm-pill ${policy === 'closed' ? 'is-bad' : policy === 'token' ? 'is-warn' : 'is-good'}`}>{policy}</span>
                                            </td>
                                            <td>{cnt.active} / {cnt.total}</td>
                                            <td>{s.description || '—'}</td>
                                            <td>
                                                <div className="adm-actions" style={{ marginTop: 0, gap: 6 }}>
                                                    <button className="btn btn-ghost btn-sm" disabled={!canAdmin || !!busy} onClick={() => editServerIntoForm(s)}>编辑</button>
                                                    <button className="btn btn-ghost btn-sm" disabled={!canAdmin || !!busy || cnt.active <= 1} title="保留当前启用世界，把该服其余启用世界改为归档" onClick={() => archiveServerWorlds(s)}>
                                                        {busy === `a-${s.server_key}` ? '归档中…' : '归档旧世界'}
                                                    </button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* 世界 */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>GIS 世界</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>显示 {visibleWorlds.length} / {worlds.length} 个</span>
                </div>
                <div className="adm-toolbar">
                    <div className="adm-toolbar-left">
                        <label className="adm-field" style={{ margin: 0 }}>
                            <span>状态筛选</span>
                            <select className="adm-input" value={filterStatus} onChange={(e) => setFilterStatus(e.target.value)}>
                                <option value="">全部状态</option>
                                <option value="ACTIVE">ACTIVE · 启用</option>
                                <option value="ARCHIVED">ARCHIVED · 归档</option>
                                <option value="SNAPSHOT">SNAPSHOT · 快照</option>
                            </select>
                        </label>
                        <label className="adm-field" style={{ margin: 0 }}>
                            <span>服务器筛选</span>
                            <select className="adm-input" value={filterServer} onChange={(e) => setFilterServer(e.target.value)}>
                                <option value="">全部服务器</option>
                                {servers.map((s) => (
                                    <option key={s.server_key} value={s.server_key}>{s.server_name || s.server_key}（{s.server_key}）</option>
                                ))}
                            </select>
                        </label>
                    </div>
                </div>
                {visibleWorlds.length === 0 ? (
                    <div className="adm-empty">没有符合条件的世界。</div>
                ) : (
                    <div className="adm-table-wrap">
                        <table className="adm-table">
                            <thead>
                                <tr>
                                    <th>世界</th>
                                    <th>服务器</th>
                                    <th>状态</th>
                                    <th>维度区块（地形点）</th>
                                    <th>地图对象</th>
                                    <th>操作</th>
                                </tr>
                            </thead>
                            <tbody>
                                {visibleWorlds.map((w) => {
                                    const st = statByWorld[w.id] || {};
                                    const objTotal = ['district', 'road', 'marker'].reduce((n, t) => n + ((st[t] && st[t].total) || 0), 0);
                                    const objReview = ['district', 'road', 'marker'].reduce((n, t) => n + ((st[t] && st[t].review) || 0), 0);
                                    const dims = (w.dimensions || []).map((d) => `${d.dimension}:${d.chunkCount}`).join(' / ');
                                    const chunkTotal = (w.dimensions || []).reduce((n, d) => n + (Number(d.chunkCount) || 0), 0);
                                    return (
                                        <tr key={w.id}>
                                            <td>
                                                <div>
                                                    <b>{w.worldKey}</b>
                                                    {w.isCurrent && <span className="adm-pill is-good" style={{ marginLeft: 6 }}>当前</span>}
                                                </div>
                                                {w.description && <div className="adm-sub">{w.description}</div>}
                                            </td>
                                            <td>
                                                <div>{w.serverName || w.serverKey}</div>
                                                <div className="adm-mono adm-sub">{w.serverKey} · v{w.mcVersion || '?'}</div>
                                            </td>
                                            <td>
                                                <span className={`adm-pill ${statusPillClass(w.status)}`}>{STATUS_LABEL[w.status] || w.status}</span>
                                            </td>
                                            <td>
                                                <div>{dims || '—'}</div>
                                                <div className="adm-sub">地形点 {st.elevationChunks || 0} · 区块 {chunkTotal}</div>
                                            </td>
                                            <td>
                                                <div>总 {objTotal}</div>
                                                <div className={`adm-sub ${objReview > 0 ? 'adm-warn' : ''}`}>待审 {objReview}</div>
                                            </td>
                                            <td>
                                                <div className="adm-actions" style={{ marginTop: 0, gap: 6, flexWrap: 'wrap' }}>
                                                    {w.status !== 'ACTIVE' && (
                                                        <button className="btn btn-secondary btn-sm" disabled={!canAdmin || !!busy} onClick={() => patchWorld(w, { status: 'ACTIVE' }, `世界 ${w.worldKey} 已启用`)}>启用</button>
                                                    )}
                                                    {!w.isCurrent && (
                                                        <button className="btn btn-ghost btn-sm" disabled={!canAdmin || !!busy} onClick={() => patchWorld(w, { isCurrent: true }, `世界 ${w.worldKey} 已设为当前`)}>设为当前</button>
                                                    )}
                                                    {w.status === 'ACTIVE' && (
                                                        <button className="btn btn-ghost btn-sm" disabled={!canAdmin || !!busy} onClick={() => patchWorld(w, { status: 'ARCHIVED' }, `世界 ${w.worldKey} 已归档`)}>归档</button>
                                                    )}
                                                    <button className="btn btn-ghost btn-sm" disabled={!canAdmin || !!busy} onClick={() => editWorldIntoForm(w)}>编辑</button>
                                                </div>
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>

            {/* 注册 / 编辑表单 */}
            <div className="adm-grid">
                <div className="adm-card" ref={serverFormRef}>
                    <div className="adm-card-head">
                        <h3>注册 / 更新服务器</h3>
                        <span className="adm-card-desc" style={{ margin: 0 }}>serverKey 已存在时即更新该服务器</span>
                    </div>
                    <div className="adm-form-grid">
                        <label className="adm-field">
                            <span>serverKey *</span>
                            <input className="adm-input" value={serverForm.serverKey} maxLength={40} disabled={!canAdmin}
                                placeholder="如 yl" onChange={(e) => setServerForm({ ...serverForm, serverKey: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>服务器名称</span>
                            <input className="adm-input" value={serverForm.serverName} maxLength={60} disabled={!canAdmin}
                                placeholder="如 玄剑一组" onChange={(e) => setServerForm({ ...serverForm, serverName: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>MC 版本</span>
                            <input className="adm-input" value={serverForm.mcVersion} maxLength={20} disabled={!canAdmin}
                                placeholder="如 1.21.11" onChange={(e) => setServerForm({ ...serverForm, mcVersion: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>上传策略</span>
                            <select className="adm-input" value={serverForm.uploadPolicy} disabled={!canAdmin}
                                onChange={(e) => setServerForm({ ...serverForm, uploadPolicy: e.target.value })}>
                                {UPLOAD_POLICIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
                            </select>
                        </label>
                        <label className="adm-field" style={{ gridColumn: '1 / -1' }}>
                            <span>说明</span>
                            <textarea className="adm-input" rows={2} value={serverForm.description} maxLength={500} disabled={!canAdmin}
                                placeholder="可选：服务器用途、负责人等" onChange={(e) => setServerForm({ ...serverForm, description: e.target.value })} />
                        </label>
                    </div>
                    <div className="adm-actions">
                        <button className="btn btn-primary btn-sm" disabled={!canAdmin || busy === 'server'} onClick={saveServer}>
                            {busy === 'server' ? '保存中…' : '保存服务器'}
                        </button>
                        <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => setServerForm(EMPTY_SERVER)}>清空</button>
                    </div>
                </div>

                <div className="adm-card" ref={worldFormRef}>
                    <div className="adm-card-head">
                        <h3>注册 / 更新世界</h3>
                        <span className="adm-card-desc" style={{ margin: 0 }}>worldKey 全局唯一，客户端不能自建世界</span>
                    </div>
                    <div className="adm-form-grid">
                        <label className="adm-field">
                            <span>worldKey *</span>
                            <input className="adm-input" value={worldForm.worldKey} maxLength={64} disabled={!canAdmin}
                                placeholder="如 yl-main" onChange={(e) => setWorldForm({ ...worldForm, worldKey: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>所属服务器 *</span>
                            <select className="adm-input" value={worldForm.serverKey} disabled={!canAdmin}
                                onChange={(e) => onWorldServerPick(e.target.value)}>
                                <option value="">请选择服务器</option>
                                {servers.map((s) => (
                                    <option key={s.server_key} value={s.server_key}>{s.server_name || s.server_key}（{s.server_key}）</option>
                                ))}
                            </select>
                        </label>
                        <label className="adm-field">
                            <span>服务器名称</span>
                            <input className="adm-input" value={worldForm.serverName} maxLength={60} disabled={!canAdmin}
                                placeholder="默认取服务器名称" onChange={(e) => setWorldForm({ ...worldForm, serverName: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>MC 版本</span>
                            <input className="adm-input" value={worldForm.mcVersion} maxLength={20} disabled={!canAdmin}
                                placeholder="默认取服务器版本" onChange={(e) => setWorldForm({ ...worldForm, mcVersion: e.target.value })} />
                        </label>
                        <label className="adm-field">
                            <span>状态</span>
                            <select className="adm-input" value={worldForm.status} disabled={!canAdmin}
                                onChange={(e) => setWorldForm({ ...worldForm, status: e.target.value })}>
                                <option value="ACTIVE">ACTIVE · 启用</option>
                                <option value="ARCHIVED">ARCHIVED · 归档</option>
                                <option value="SNAPSHOT">SNAPSHOT · 快照</option>
                            </select>
                        </label>
                        <label className="adm-field">
                            <span>说明</span>
                            <input className="adm-input" value={worldForm.description} maxLength={500} disabled={!canAdmin}
                                placeholder="可选说明" onChange={(e) => setWorldForm({ ...worldForm, description: e.target.value })} />
                        </label>
                    </div>
                    <div className="adm-actions">
                        <button className="btn btn-primary btn-sm" disabled={!canAdmin || busy === 'world'} onClick={saveWorld}>
                            {busy === 'world' ? '保存中…' : '保存世界'}
                        </button>
                        <button className="btn btn-ghost btn-sm" disabled={!!busy} onClick={() => setWorldForm(EMPTY_WORLD)}>清空</button>
                    </div>
                    <div className="adm-hint">已注册服务器：{servers.map((s) => s.server_key).join('、') || '无'}。上传策略默认 member；改为 closed 会立刻拒绝该服所有上传（历史数据保留）。</div>
                </div>
            </div>

            {/* 审计日志 */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>GIS 审计日志</h3>
                    <div className="adm-actions" style={{ marginTop: 0 }}>
                        <select className="adm-input" style={{ width: 140 }} value={auditLimit} onChange={(e) => setAuditLimit(Number(e.target.value))}>
                            <option value={50}>最近 50 条</option>
                            <option value={100}>最近 100 条</option>
                            <option value={200}>最近 200 条</option>
                            <option value={500}>最近 500 条</option>
                        </select>
                        <button className="btn btn-ghost btn-sm" onClick={() => loadAudit(auditLimit)}>刷新日志</button>
                    </div>
                </div>
                {audit.length === 0 ? (
                    <div className="adm-empty">暂无审计记录。</div>
                ) : (
                    <div className="adm-table-wrap">
                        <table className="adm-table">
                            <thead>
                                <tr>
                                    <th style={{ width: 140 }}>时间</th>
                                    <th style={{ width: 140 }}>事件</th>
                                    <th style={{ width: 80 }}>操作人</th>
                                    <th style={{ width: 70 }}>世界</th>
                                    <th>对象</th>
                                    <th>IP</th>
                                    <th>详情</th>
                                </tr>
                            </thead>
                            <tbody>
                                {audit.map((it) => {
                                    let detail = '';
                                    if (it.detail) {
                                        detail = typeof it.detail === 'string' ? it.detail : JSON.stringify(it.detail);
                                    }
                                    return (
                                        <tr key={it.id}>
                                            <td className="adm-mono" style={{ whiteSpace: 'nowrap' }}>{fmtTime(it.created_at)}</td>
                                            <td><span className="adm-mono">{it.event}</span></td>
                                            <td>{it.actor_id || '—'}</td>
                                            <td>{it.world_id || '—'}</td>
                                            <td className="adm-mono">{it.object_type ? `${it.object_type}:${it.object_id ?? ''}` : '—'}</td>
                                            <td className="adm-mono">{it.ip || '—'}</td>
                                            <td><span className="adm-mono" title={detail}>{detail.length > 80 ? `${detail.slice(0, 80)}…` : detail || '—'}</span></td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </div>
        </div>
    );
}
