import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, uploadImage } from '../api';
import { useToast } from './UI';
import { usePermissions } from './permissions/usePermissions';

/**
 * 后台「直播间管理」
 *  - 概览：频道数 / 在线观众 / 赛事数 / SRS 状态
 *  - 频道池（主播位）：每个频道一条推流码，可新建 / 选择编辑 / 开播下播 / 轮换密钥 / 删除（main 保护）
 *  - 当前频道：标题、简介、封面、游客试看、分辨率与码率上限、转码档位；推流信息（服务器 + 串流密钥）
 *  - 赛事（多路直播）：把多个频道（主播位）聚合成一个页面 /live/e/<slug>，共享聊天室，可设主视角与视角名
 *  - 弹幕管理：按频道或赛事作用域，消息删除、系统公告、在线观众禁言/解禁/踢出
 *
 * 样式统一走 admin-ui.css 的 adm-* 体系，不使用直播间前台专用的 live-* 类（live.css 里只留 .adm-live-* 补充规则）。
 */
const RELAY_PUSH_SERVER = 'rtmp://64.90.13.2/live';
const DIRECT_PUSH_SERVER = 'rtmp://live.xuanjian.top/live';

const STREAM_STATUS_TEXT = { live: '直播中', offline: '已下播', idle: '未开播' };
const STREAM_STATUS_TONE = { live: 'is-good', offline: 'is-bad', idle: 'is-warn' };
const EVENT_STATUS_TEXT = { standby: '待开始', live: '进行中', ended: '已结束' };
const EVENT_STATUS_TONE = { standby: 'is-warn', live: 'is-good', ended: 'is-bad' };

function emptyEventForm() {
    return { slug: '', title: '', description: '', coverUrl: '', primaryStreamId: 0, members: {} };
}

export default function LiveAdminPanel({ showToast }) {
    const toast = useToast().showToast || showToast;
    const { hasPermission } = usePermissions();
    const canManage = hasPermission('live.manage');
    const canModerate = hasPermission('live.chat.moderate');

    const [loading, setLoading] = useState(true);
    const [overview, setOverview] = useState(null);
    const [settings, setSettings] = useState({});
    const [selectedId, setSelectedId] = useState(0);
    const [streamForm, setStreamForm] = useState({});
    const [saving, setSaving] = useState('');
    const [revoke, setRevoke] = useState(false);
    const [newStream, setNewStream] = useState({ slug: '', title: '' });

    const [evForm, setEvForm] = useState(emptyEventForm());
    const [evEditId, setEvEditId] = useState(0);
    const [showEvForm, setShowEvForm] = useState(false);

    const [modKey, setModKey] = useState(''); // 'stream:<id>' | 'event:<id>'
    const [messages, setMessages] = useState([]);
    const [viewers, setViewers] = useState({ viewers: [], guests: 0, total: 0 });
    const [announce, setAnnounce] = useState('');
    const [banSeconds, setBanSeconds] = useState(300);
    const inflight = useRef(false);

    const streams = useMemo(() => (overview && overview.streams) || [], [overview]);
    const events = useMemo(() => (overview && overview.events) || [], [overview]);
    const stream = useMemo(
        () => streams.find(s => s.id === selectedId) || streams[0] || null,
        [streams, selectedId]
    );
    const totalOnline = useMemo(() => streams.reduce((n, s) => n + (s.online || 0), 0), [streams]);

    /** 弹幕管理作用域：选中的频道，或某个赛事（共享聊天室） */
    const mod = useMemo(() => {
        const [kind, idStr] = String(modKey || '').split(':');
        const id = Number(idStr) || 0;
        if (kind === 'event') {
            const e = events.find(x => x.id === id);
            if (e) {
                return {
                    kind: 'event', id: e.id, eventId: e.id, streamId: 0,
                    label: `赛事：${e.title || e.slug}`,
                    query: `eventId=${e.id}`,
                    viewersQuery: `event=${encodeURIComponent(e.slug)}`
                };
            }
        }
        if (stream) {
            return {
                kind: 'stream', id: stream.id, eventId: 0, streamId: stream.id,
                label: `频道：${stream.title || stream.slug}`,
                query: `streamId=${stream.id}`,
                viewersQuery: `slug=${encodeURIComponent(stream.slug)}`
            };
        }
        return null;
    }, [modKey, events, stream]);

    const loadOverview = useCallback(async () => {
        try {
            const r = await api.get('/api/live/admin/overview');
            setOverview(r);
            setSettings(r.settings || {});
            const list = r.streams || [];
            setSelectedId(prev => (prev && list.some(s => s.id === prev) ? prev : (list[0] ? list[0].id : 0)));
        } catch (e) {
            toast(e.message || '加载失败', 'error');
        } finally {
            setLoading(false);
        }
    }, [toast]);

    const loadMessages = useCallback(async () => {
        if (!mod) return;
        try {
            const r = await api.get(`/api/live/admin/messages?${mod.query}&limit=100`);
            setMessages(r.messages || []);
        } catch (e) { /* 忽略 */ }
    }, [mod]);

    const loadViewers = useCallback(async () => {
        if (!mod) return;
        try {
            const r = await api.get(`/api/live/admin/viewers?${mod.viewersQuery}`);
            setViewers(r);
        } catch (e) { /* 忽略 */ }
    }, [mod]);

    useEffect(() => { loadOverview(); }, [loadOverview]);

    // 切换「当前频道」时回填频道表单（只在换频道时回填，避免 15s 轮询把正在编辑的输入冲掉）
    useEffect(() => {
        if (!stream) return;
        setStreamForm({
            title: stream.title || '', description: stream.description || '', coverUrl: stream.coverUrl || '',
            allowGuest: !!stream.allowGuest, guestSeconds: stream.guestSeconds,
            maxWidth: stream.maxWidth, maxHeight: stream.maxHeight, maxBitrate: stream.maxBitrate,
            transcodeLadder: stream.transcodeLadder || ''
        });
        setRevoke(false);
    }, [stream && stream.id]);

    // 弹幕作用域失效（频道/赛事被删）→ 回退到当前频道
    useEffect(() => {
        if (!modKey) {
            if (selectedId) setModKey(`stream:${selectedId}`);
            return;
        }
        const [kind, idStr] = modKey.split(':');
        const id = Number(idStr) || 0;
        const ok = kind === 'event' ? events.some(e => e.id === id) : streams.some(s => s.id === id);
        if (!ok) setModKey(selectedId ? `stream:${selectedId}` : '');
    }, [streams, events, modKey, selectedId]);

    useEffect(() => {
        if (!mod) return;
        loadMessages();
        loadViewers();
        const t = setInterval(() => { loadViewers(); loadOverview(); }, 15000);
        return () => clearInterval(t);
    }, [mod && mod.kind, mod && mod.id]);

    const post = async (label, url, body, okMsg) => {
        if (inflight.current) return null;
        inflight.current = true;
        setSaving(label);
        try {
            const r = await api.post(url, body);
            if (okMsg) toast(okMsg, 'success');
            return r;
        } catch (e) {
            toast(e.message || '操作失败', 'error');
            return null;
        } finally {
            inflight.current = false;
            setSaving('');
        }
    };

    if (loading) return <div className="adm-card">加载中…</div>;

    /* ---------------- 全局设置 ---------------- */
    const saveSettings = async () => {
        setSaving('settings');
        try {
            const body = {
                enabled: settings.enabled === '1',
                guestPreview: settings.guest_preview === '1',
                guestSeconds: Number(settings.guest_seconds ?? 60),
                transcodeLadder: settings.transcode_ladder || '',
                maxWidth: Number(settings.max_width || 1920),
                maxHeight: Number(settings.max_height || 1080),
                maxBitrate: Number(settings.max_bitrate || 8000),
                requireGuildOrigin: settings.require_guild_origin === '1'
            };
            await api.put('/api/live/admin/settings', body);
            toast('全局设置已保存', 'success');
            loadOverview();
        } catch (e) { toast(e.message || '保存失败', 'error'); } finally { setSaving(''); }
    };

    /* ---------------- 频道池 ---------------- */
    const createStream = async () => {
        const slug = newStream.slug.trim().toLowerCase();
        if (!/^[a-z0-9][a-z0-9_-]{1,31}$/.test(slug)) {
            toast('频道标识需为 2–32 位小写字母/数字/下划线/连字符', 'error');
            return;
        }
        setSaving('newStream');
        try {
            const r = await api.post('/api/live/admin/streams', { slug, title: newStream.title.trim() || slug });
            toast('频道已创建', 'success');
            setNewStream({ slug: '', title: '' });
            if (r && r.stream) { setSelectedId(r.stream.id); setModKey(`stream:${r.stream.id}`); }
            await loadOverview();
        } catch (e) {
            toast(e.message || '创建失败', 'error');
        } finally {
            setSaving('');
        }
    };

    const removeStream = async (s) => {
        if (!window.confirm(`删除频道「${s.title || s.slug}」？该频道的推流码会立即失效，并从所有赛事中移除。`)) return;
        const r = await post('delStream', `/api/live/admin/streams/${s.id}`, {}, '频道已删除');
        if (r) {
            if (modKey === `stream:${s.id}`) setModKey('');
            await loadOverview();
        }
    };

    const saveStream = async () => {
        if (!stream) return;
        setSaving('stream');
        try {
            await api.put(`/api/live/admin/streams/${stream.id}`, {
                title: streamForm.title, description: streamForm.description, coverUrl: streamForm.coverUrl,
                allowGuest: !!streamForm.allowGuest, guestSeconds: Number(streamForm.guestSeconds || 0),
                maxWidth: Number(streamForm.maxWidth || 1920), maxHeight: Number(streamForm.maxHeight || 1080),
                maxBitrate: Number(streamForm.maxBitrate || 8000), transcodeLadder: streamForm.transcodeLadder || ''
            });
            toast('频道信息已保存', 'success');
            loadOverview();
        } catch (e) { toast(e.message || '保存失败', 'error'); } finally { setSaving(''); }
    };

    const rotateKey = async (s) => {
        if (!window.confirm(`轮换「${s.title || s.slug}」的推流密钥后，旧密钥立即失效，OBS 需要重新填写。继续？`)) return;
        const r = await post('rotate', `/api/live/admin/streams/${s.id}/rotate-key`, {}, '推流密钥已轮换');
        if (r) loadOverview();
    };

    const toggleLive = async (s, on) => {
        const r = await post(on ? 'start' : 'stop', `/api/live/admin/streams/${s.id}/${on ? 'start' : 'stop'}`, {}, on ? '已切到开播状态' : '已切到下播状态');
        if (r) loadOverview();
    };

    const uploadCover = async (file) => {
        if (!file) return;
        try {
            const url = await uploadImage(file);
            if (url) setStreamForm(f => ({ ...f, coverUrl: url }));
            toast('封面已上传', 'success');
        } catch (e) { toast(e.message || '上传失败', 'error'); }
    };

    /* ---------------- 赛事 ---------------- */
    const openNewEvent = () => {
        setEvEditId(0);
        setEvForm(emptyEventForm());
        setShowEvForm(true);
    };

    const openEditEvent = (ev) => {
        const members = {};
        (ev.streams || []).forEach(s => {
            members[s.streamId] = { checked: true, roleLabel: s.roleLabel || '', sort: Number(s.sort) || 0 };
        });
        setEvEditId(ev.id);
        setEvForm({
            slug: ev.slug || '', title: ev.title || '', description: ev.description || '',
            coverUrl: ev.coverUrl || '', primaryStreamId: ev.primaryStreamId || 0, members
        });
        setShowEvForm(true);
        if (typeof window !== 'undefined') window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const setMember = (sid, patch) => {
        setEvForm(f => ({
            ...f,
            members: { ...f.members, [sid]: { checked: false, roleLabel: '', sort: 0, ...(f.members[sid] || {}), ...patch } }
        }));
    };

    const saveEvent = async () => {
        const title = evForm.title.trim();
        if (!title) { toast('请填写赛事标题', 'error'); return; }
        const members = streams
            .filter(s => evForm.members[s.id] && evForm.members[s.id].checked)
            .map((s, i) => ({
                streamId: s.id,
                roleLabel: (evForm.members[s.id].roleLabel || '').trim(),
                sort: Number.isFinite(Number(evForm.members[s.id].sort)) ? Number(evForm.members[s.id].sort) : i
            }));
        const body = {
            title,
            description: evForm.description || '',
            coverUrl: evForm.coverUrl || '',
            primaryStreamId: Number(evForm.primaryStreamId) || null,
            members
        };
        setSaving('event');
        try {
            if (evEditId) {
                await api.put(`/api/live/admin/events/${evEditId}`, body);
                toast('赛事已保存', 'success');
            } else {
                const slug = evForm.slug.trim().toLowerCase();
                if (!/^[a-z0-9][a-z0-9_-]{1,47}$/.test(slug)) {
                    toast('赛事标识需为 2–48 位小写字母/数字/下划线/连字符', 'error');
                    setSaving('');
                    return;
                }
                await api.post('/api/live/admin/events', { ...body, slug });
                toast('赛事已创建', 'success');
            }
            setShowEvForm(false);
            setEvEditId(0);
            setEvForm(emptyEventForm());
            loadOverview();
        } catch (e) {
            toast(e.message || '保存失败', 'error');
        } finally {
            setSaving('');
        }
    };

    const removeEvent = async (ev) => {
        if (!window.confirm(`删除赛事「${ev.title || ev.slug}」？不会删除其下的频道，只会解散聚合页。`)) return;
        const r = await post('delEvent', `/api/live/admin/events/${ev.id}`, {}, '赛事已删除');
        if (r) {
            if (modKey === `event:${ev.id}`) setModKey('');
            if (evEditId === ev.id) { setShowEvForm(false); setEvEditId(0); }
            loadOverview();
        }
    };

    const eventStatus = async (ev, to) => {
        const r = await post(to === 'end' ? 'evEnd' : 'evStart', `/api/live/admin/events/${ev.id}/${to}`, {}, to === 'end' ? '赛事已结束' : '赛事已开始');
        if (r) loadOverview();
    };

    /* ---------------- 弹幕管理 ---------------- */
    const deleteMessage = async (id) => {
        try {
            await api.delete(`/api/live/admin/messages/${id}`);
            loadMessages();
        } catch (e) { toast(e.message, 'error'); }
    };

    const sendAnnounce = async () => {
        const text = announce.trim();
        if (!text || !mod) return;
        try {
            await api.post('/api/live/admin/announce', { streamId: mod.streamId, eventId: mod.eventId, content: text });
            setAnnounce('');
            loadMessages();
        } catch (e) { toast(e.message, 'error'); }
    };

    const banUser = async (userId, seconds) => {
        if (!mod) return;
        try {
            await api.post('/api/live/admin/ban', { streamId: mod.streamId, eventId: mod.eventId, userId, seconds, reason: '管理员禁言' });
            toast(seconds > 0 ? `已禁言 ${seconds} 秒` : '已永久禁言', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const unbanUser = async (userId) => {
        if (!mod) return;
        try {
            await api.post('/api/live/admin/unban', { streamId: mod.streamId, eventId: mod.eventId, userId });
            toast('已解除禁言', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const kickUser = async (userId) => {
        if (!mod) return;
        if (!window.confirm('把该观众踢出直播间？')) return;
        try {
            await api.post('/api/live/admin/kick', { streamId: mod.streamId, eventId: mod.eventId, userId, reason: '管理员移出' });
            toast('已移出', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const streamStatusText = (s) => STREAM_STATUS_TEXT[s.status] || s.status;
    const streamStatusTone = (s) => STREAM_STATUS_TONE[s.status] || '';
    const evStatusText = (e) => EVENT_STATUS_TEXT[e.status] || e.status;
    const evStatusTone = (e) => EVENT_STATUS_TONE[e.status] || '';

    const streamPushKey = (s) => `${s.slug}?key=${s.streamKey}`;
    const streamPushUrl = (s) => `${RELAY_PUSH_SERVER}/${streamPushKey(s)}`;
    const copyText = (text, msg) => {
        navigator.clipboard?.writeText(text);
        toast(msg || '已复制', 'success');
    };

    const memberIds = streams.filter(s => evForm.members[s.id] && evForm.members[s.id].checked).map(s => s.id);
    const primaryOptions = memberIds.length ? memberIds : streams.map(s => s.id);
    const streamById = {};
    streams.forEach(s => { streamById[s.id] = s; });

    return (
        <div className="adm-page">
            {!canManage && <div className="adm-alert is-warn">当前账号只有弹幕管理权限，设置 / 频道池 / 赛事区域只读。</div>}

            {/* ============ 概览 ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>直播间管理</h3>
                    <span className={`adm-pill ${overview?.srsOnline ? 'is-good' : 'is-bad'}`}>SRS {overview?.srsOnline ? '在线' : '离线'}</span>
                </div>
                <div className="adm-stats">
                    <div className="adm-stat"><span className="adm-stat-label">频道（主播位）</span><span className="adm-stat-value">{streams.length}</span></div>
                    <div className="adm-stat"><span className="adm-stat-label">在线观众（合计）</span><span className="adm-stat-value">{totalOnline}</span></div>
                    <div className="adm-stat"><span className="adm-stat-label">赛事（多路直播）</span><span className="adm-stat-value">{events.length}</span></div>
                    <div className="adm-stat"><span className="adm-stat-label">官网</span><span className="adm-stat-value"><a href="/live" target="_blank" rel="noreferrer">/live</a></span></div>
                </div>
            </div>

            {/* ============ 频道池（主播位） ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>频道池（主播位）</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>每个频道 = 一个推流位（一条 RTMP 推流码 + 一个 HLS 流）；赛事把它们聚合成多路直播页</span>
                </div>
                <div className="adm-table-wrap">
                    <table className="adm-table">
                        <thead>
                            <tr>
                                <th>频道</th>
                                <th>状态</th>
                                <th>在线</th>
                                <th>负责人</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            {streams.map(s => (
                                <tr key={s.id} style={s.id === (stream && stream.id) ? { background: 'rgba(0, 74, 173, .06)' } : undefined}>
                                    <td>
                                        <b>{s.title || s.slug}</b>
                                        <div><code className="adm-mono">/live?slug={s.slug}</code></div>
                                        <div className="adm-hint">推流密钥 {revoke && s.id === (stream && stream.id) ? s.streamKey : '••••••••'}</div>
                                    </td>
                                    <td><span className={`adm-pill ${streamStatusTone(s)}`}>{streamStatusText(s)}</span></td>
                                    <td>{s.online ?? 0}</td>
                                    <td>{s.ownerId ? `用户 #${s.ownerId}` : '—'}</td>
                                    <td>
                                        <div className="adm-actions" style={{ margin: 0 }}>
                                            <button className="btn btn-ghost btn-sm" disabled={s.id === (stream && stream.id)}
                                                onClick={() => { setSelectedId(s.id); setModKey(`stream:${s.id}`); }}>编辑</button>
                                            {canManage && (s.status !== 'live'
                                                ? <button className="btn btn-primary btn-sm" disabled={saving === 'start'} onClick={() => toggleLive(s, true)}>开播</button>
                                                : <button className="btn btn-danger btn-sm" disabled={saving === 'stop'} onClick={() => toggleLive(s, false)}>下播</button>)}
                                            {canManage && <button className="btn btn-ghost btn-sm" onClick={() => rotateKey(s)}>轮换密钥</button>}
                                            {canManage && s.slug !== 'main' && <button className="btn btn-danger btn-sm" onClick={() => removeStream(s)}>删除</button>}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                {canManage && (
                    <div className="adm-live-toolbar" style={{ marginTop: 12 }}>
                        <input className="adm-input" placeholder="频道标识（如 red / host2 / judge）" value={newStream.slug} maxLength={32}
                            onChange={e => setNewStream({ ...newStream, slug: e.target.value })} style={{ maxWidth: 260 }} />
                        <input className="adm-input adm-live-grow" placeholder="频道标题（可稍后改）" value={newStream.title} maxLength={80}
                            onChange={e => setNewStream({ ...newStream, title: e.target.value })} style={{ maxWidth: 320 }} />
                        <button className="btn btn-primary btn-sm" disabled={saving === 'newStream' || !newStream.slug.trim()} onClick={createStream}>
                            {saving === 'newStream' ? '创建中…' : '新建频道（主播位）'}
                        </button>
                    </div>
                )}
            </div>

            {/* ============ 全局设置 ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>全局设置</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>对所有直播间生效的默认值</span>
                </div>
                <div className="adm-form-grid">
                    <label className="adm-field"><span>直播间总开关</span>
                        <select className="adm-input" value={settings.enabled ?? '1'} disabled={!canManage} onChange={e => setSettings({ ...settings, enabled: e.target.value })}>
                            <option value="1">开启</option><option value="0">关闭（页面显示维护中）</option>
                        </select>
                    </label>
                    <label className="adm-field"><span>未登录试看</span>
                        <select className="adm-input" value={settings.guest_preview ?? '1'} disabled={!canManage} onChange={e => setSettings({ ...settings, guest_preview: e.target.value })}>
                            <option value="1">允许试看</option><option value="0">必须登录才能看</option>
                        </select>
                    </label>
                    <label className="adm-field"><span>未登录试看秒数</span>
                        <input className="adm-input" type="number" min="0" max="600" value={settings.guest_seconds ?? '60'} disabled={!canManage}
                            onChange={e => setSettings({ ...settings, guest_seconds: e.target.value })} />
                    </label>
                    <label className="adm-field"><span>只允许公会账号观看</span>
                        <select className="adm-input" value={settings.require_guild_origin ?? '0'} disabled={!canManage} onChange={e => setSettings({ ...settings, require_guild_origin: e.target.value })}>
                            <option value="0">不限制（外会登录账号可看）</option><option value="1">限制（外会账号按游客处理）</option>
                        </select>
                    </label>
                    <label className="adm-field"><span>默认转码档位</span>
                        <input className="adm-input" value={settings.transcode_ladder || ''} disabled={!canManage} placeholder="如 720p:2500,480p:1200"
                            onChange={e => setSettings({ ...settings, transcode_ladder: e.target.value })} />
                        <span className="adm-hint">留空 = 源画质直出（不转码）</span>
                    </label>
                    <label className="adm-field"><span>默认最大宽度</span>
                        <input className="adm-input" type="number" value={settings.max_width ?? '1920'} disabled={!canManage} onChange={e => setSettings({ ...settings, max_width: e.target.value })} />
                    </label>
                    <label className="adm-field"><span>默认最大高度</span>
                        <input className="adm-input" type="number" value={settings.max_height ?? '1080'} disabled={!canManage} onChange={e => setSettings({ ...settings, max_height: e.target.value })} />
                    </label>
                    <label className="adm-field"><span>默认最大码率（kbps）</span>
                        <input className="adm-input" type="number" value={settings.max_bitrate ?? '8000'} disabled={!canManage} onChange={e => setSettings({ ...settings, max_bitrate: e.target.value })} />
                    </label>
                </div>
                {canManage && (
                    <div className="adm-actions">
                        <button className="btn btn-primary btn-sm" disabled={saving === 'settings'} onClick={saveSettings}>{saving === 'settings' ? '保存中…' : '保存全局设置'}</button>
                    </div>
                )}
            </div>

            {/* ============ 当前频道信息 ============ */}
            {stream && (
                <div className="adm-card">
                    <div className="adm-card-head">
                        <h3>频道信息</h3>
                        <span className={`adm-pill ${streamStatusTone(stream)}`}>{streamStatusText(stream)} · {streamForm.title || stream.slug}</span>
                    </div>
                    <div className="adm-form-grid">
                        <label className="adm-field"><span>频道标识（不可改）</span>
                            <input className="adm-input" value={stream.slug} disabled />
                        </label>
                        <label className="adm-field"><span>直播标题</span>
                            <input className="adm-input" value={streamForm.title} disabled={!canManage} maxLength={80} onChange={e => setStreamForm({ ...streamForm, title: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>封面图地址</span>
                            <input className="adm-input" value={streamForm.coverUrl} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, coverUrl: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>简介</span>
                            <textarea className="adm-input" rows={2} value={streamForm.description} disabled={!canManage} maxLength={500} onChange={e => setStreamForm({ ...streamForm, description: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>未登录试看（本频道）</span>
                            <select className="adm-input" value={streamForm.allowGuest ? '1' : '0'} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, allowGuest: e.target.value === '1' })}>
                                <option value="1">允许</option><option value="0">不允许</option>
                            </select>
                        </label>
                        <label className="adm-field"><span>试看秒数（本频道）</span>
                            <input className="adm-input" type="number" min="0" max="600" value={streamForm.guestSeconds} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, guestSeconds: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>最大宽度</span>
                            <input className="adm-input" type="number" value={streamForm.maxWidth} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, maxWidth: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>最大高度</span>
                            <input className="adm-input" type="number" value={streamForm.maxHeight} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, maxHeight: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>最大码率（kbps）</span>
                            <input className="adm-input" type="number" value={streamForm.maxBitrate} disabled={!canManage} onChange={e => setStreamForm({ ...streamForm, maxBitrate: e.target.value })} />
                        </label>
                        <label className="adm-field"><span>转码档位（本频道）</span>
                            <input className="adm-input" value={streamForm.transcodeLadder} disabled={!canManage} placeholder="720p:2500,480p:1200"
                                onChange={e => setStreamForm({ ...streamForm, transcodeLadder: e.target.value })} />
                            <span className="adm-hint">留空 = 源画质直出</span>
                        </label>
                    </div>
                    {canManage && (
                        <div className="adm-actions">
                            <button className="btn btn-primary btn-sm" disabled={saving === 'stream'} onClick={saveStream}>{saving === 'stream' ? '保存中…' : '保存频道信息'}</button>
                            <label className="btn btn-ghost btn-sm adm-live-file-btn">上传封面
                                <input type="file" accept="image/*" hidden onChange={e => uploadCover(e.target.files?.[0])} />
                            </label>
                            {stream.status !== 'live'
                                ? <button className="btn btn-primary btn-sm" disabled={saving === 'start'} onClick={() => toggleLive(stream, true)}>手动置为开播</button>
                                : <button className="btn btn-danger btn-sm" disabled={saving === 'stop'} onClick={() => toggleLive(stream, false)}>手动下播</button>}
                        </div>
                    )}
                </div>
            )}

            {/* ============ 推流信息 ============ */}
            {stream && (
                <div className="adm-card">
                    <div className="adm-card-head">
                        <h3>推流信息（OBS / 推流软件）</h3>
                        <span className="adm-card-desc" style={{ margin: 0 }}>频道 <code className="adm-mono">{stream.slug}</code></span>
                    </div>
                    <div className="adm-live-push">
                        <div className="adm-live-push-row">
                            <span className="adm-label">服务器（推荐）</span>
                            <code className="adm-mono">{RELAY_PUSH_SERVER}</code>
                            <button className="btn btn-ghost btn-sm" onClick={() => copyText(RELAY_PUSH_SERVER, '已复制服务器地址')}>复制</button>
                            <span className="adm-hint">走主站 HK 中转（0% 丢包，同机房 1.3ms 进 SRS）；直连 <code className="adm-mono">{DIRECT_PUSH_SERVER}</code> 在移动宽带等线路可能丢包，不推荐</span>
                        </div>
                        <div className="adm-live-push-row">
                            <span className="adm-label">串流密钥（OBS）</span>
                            <code className="adm-mono">{revoke ? streamPushKey(stream) : `${stream.slug}?key=••••••••••••`}</code>
                            <button className="btn btn-ghost btn-sm" onClick={() => setRevoke(v => !v)}>{revoke ? '隐藏' : '显示'}</button>
                            <button className="btn btn-ghost btn-sm" onClick={() => copyText(streamPushKey(stream))}>复制</button>
                            {canManage && <button className="btn btn-ghost btn-sm" onClick={() => rotateKey(stream)}>轮换密钥</button>}
                        </div>
                        <div className="adm-live-push-row">
                            <span className="adm-label">完整推流地址</span>
                            <code className="adm-mono">{revoke ? streamPushUrl(stream) : `${RELAY_PUSH_SERVER}/${stream.slug}?key=••••`}</code>
                            <span className="adm-hint">（OBS：服务器填 {RELAY_PUSH_SERVER}，串流密钥填上一行「{stream.slug}?key=密钥」整串，必须带 ?key=；ffmpeg 可直接用完整推流地址）</span>
                        </div>
                        <div className="adm-live-push-row">
                            <span className="adm-label">观看地址</span>
                            <code className="adm-mono">{`https://xuanjian.top/live?slug=${stream.slug}`}</code>
                            <span className="adm-hint">（被赛事聚合时可同时从 `/live/e/赛事标识` 观看）</span>
                        </div>
                    </div>

                    <div className="adm-live-obs">
                        <strong>推荐 OBS 设置</strong>
                        <span>1080p / 30fps · 码率 ≤ {stream.maxBitrate}kbps · 关键帧间隔 2s · B 帧 2 · x264 veryfast（或硬件编码 NVENC/QSV）</span>
                        <span>超过上限（{stream.maxWidth}×{stream.maxHeight} / {stream.maxBitrate}kbps）会被服务端在开播后自动断流</span>
                    </div>

                    {stream.transcodeConf && (
                        <details className="adm-live-details">
                            <summary>生成的 SRS 转码配置片段（运维写入 4H8G 的 srs.conf 后生效）</summary>
                            <pre className="adm-pre">{stream.transcodeConf}</pre>
                        </details>
                    )}
                </div>
            )}

            {/* ============ 赛事（多路直播） ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>赛事（多路直播）</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>一个赛事 = `/live/e/&lt;slug&gt;` 聚合页：多个主播位（视角）同屏切换、共享聊天室</span>
                </div>

                <div className="adm-table-wrap">
                    <table className="adm-table">
                        <thead>
                            <tr>
                                <th>赛事</th>
                                <th>状态</th>
                                <th>视角（主播位）</th>
                                <th>在线</th>
                                <th>操作</th>
                            </tr>
                        </thead>
                        <tbody>
                            {events.length === 0 && (
                                <tr><td colSpan={5}><div className="adm-empty">还没有赛事。点下方「新建赛事」，把多个频道聚合成多路直播页。</div></td></tr>
                            )}
                            {events.map(ev => (
                                <tr key={ev.id}>
                                    <td>
                                        <b>{ev.title || ev.slug}</b>
                                        <div><code className="adm-mono">/live/e/{ev.slug}</code></div>
                                    </td>
                                    <td><span className={`adm-pill ${evStatusTone(ev)}`}>{evStatusText(ev)}</span></td>
                                    <td>
                                        {(ev.streams || []).length === 0 && <span className="adm-hint">未配置</span>}
                                        {(ev.streams || []).map(s => (
                                            <span key={s.streamId} className={`adm-pill ${STREAM_STATUS_TONE[s.status] || ''}`} style={{ margin: '2px 4px 2px 0' }}>
                                                {(s.roleLabel || s.title || s.slug)}{s.streamId === ev.primaryStreamId ? ' · 主视角' : ''}
                                                {s.status === 'live' ? ' ●' : ''}
                                            </span>
                                        ))}
                                    </td>
                                    <td>{ev.online ?? 0}</td>
                                    <td>
                                        <div className="adm-actions" style={{ margin: 0 }}>
                                            <a className="btn btn-ghost btn-sm" href={`/live/e/${ev.slug}`} target="_blank" rel="noreferrer">打开</a>
                                            <button className="btn btn-ghost btn-sm" onClick={() => copyText(`https://xuanjian.top/live/e/${ev.slug}`, '已复制赛事链接')}>复制链接</button>
                                            {canManage && <button className="btn btn-ghost btn-sm" onClick={() => openEditEvent(ev)}>编辑</button>}
                                            {canManage && ev.status !== 'live' && <button className="btn btn-primary btn-sm" disabled={saving === 'evStart'} onClick={() => eventStatus(ev, 'start')}>开始</button>}
                                            {canManage && ev.status !== 'ended' && <button className="btn btn-danger btn-sm" disabled={saving === 'evEnd'} onClick={() => eventStatus(ev, 'end')}>结束</button>}
                                            {canManage && <button className="btn btn-danger btn-sm" onClick={() => removeEvent(ev)}>删除</button>}
                                        </div>
                                    </td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>

                {canManage && (
                    <div className="adm-actions">
                        <button className="btn btn-primary btn-sm" onClick={openNewEvent}>+ 新建赛事</button>
                        {showEvForm && <span className="adm-hint">正在{evEditId ? `编辑赛事 #${evEditId}` : '新建赛事'}，在下方表单填写</span>}
                    </div>
                )}

                {canManage && showEvForm && (
                    <div className="adm-card" style={{ marginTop: 12, padding: 14, background: 'var(--input-bg)' }}>
                        <div className="adm-card-head">
                            <h3>{evEditId ? '编辑赛事' : '新建赛事'}</h3>
                            <button className="btn btn-ghost btn-sm" onClick={() => { setShowEvForm(false); setEvEditId(0); setEvForm(emptyEventForm()); }}>取消</button>
                        </div>
                        <div className="adm-form-grid">
                            <label className="adm-field"><span>赛事标识（URL 用）</span>
                                <input className="adm-input" value={evForm.slug} disabled={!!evEditId} placeholder="如 hunter-2027" maxLength={48}
                                    onChange={e => setEvForm({ ...evForm, slug: e.target.value })} />
                                <span className="adm-hint">页面地址：/live/e/&lt;赛事标识&gt;（创建后不可改）</span>
                            </label>
                            <label className="adm-field"><span>赛事标题</span>
                                <input className="adm-input" value={evForm.title} maxLength={120} placeholder="如 玄剑公会年度猎人游戏"
                                    onChange={e => setEvForm({ ...evForm, title: e.target.value })} />
                            </label>
                            <label className="adm-field"><span>封面图地址</span>
                                <input className="adm-input" value={evForm.coverUrl} onChange={e => setEvForm({ ...evForm, coverUrl: e.target.value })} />
                            </label>
                            <label className="adm-field"><span>赛事说明</span>
                                <textarea className="adm-input" rows={2} value={evForm.description} maxLength={500}
                                    onChange={e => setEvForm({ ...evForm, description: e.target.value })} />
                            </label>
                            <label className="adm-field"><span>主视角（默认播放）</span>
                                <select className="adm-input" value={evForm.primaryStreamId || 0}
                                    onChange={e => setEvForm({ ...evForm, primaryStreamId: Number(e.target.value) })}>
                                    <option value={0}>自动（第一个视角）</option>
                                    {primaryOptions.map(id => {
                                        const s = streamById[id];
                                        const m = evForm.members[id] || {};
                                        return <option key={id} value={id}>{(m.roleLabel || (s && (s.title || s.slug)) || ('#' + id))}</option>;
                                    })}
                                </select>
                            </label>
                        </div>

                        <h4 style={{ margin: '12px 0 6px' }}>视角（勾选要出现在赛事页的频道，并给它们取个视角名）</h4>
                        <div className="adm-live-list">
                            {streams.map(s => {
                                const m = evForm.members[s.id] || { checked: false, roleLabel: '', sort: 0 };
                                return (
                                    <div key={s.id} className="adm-live-viewer">
                                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, minWidth: 220 }}>
                                            <input type="checkbox" checked={!!m.checked} onChange={e => setMember(s.id, { checked: e.target.checked })} />
                                            <span className="adm-live-msg-user">{s.title || s.slug}</span>
                                            <code className="adm-mono">{s.slug}</code>
                                            <span className={`adm-pill ${streamStatusTone(s)}`}>{streamStatusText(s)}</span>
                                        </label>
                                        <input className="adm-input adm-live-grow" placeholder="视角名（如：主视角 / 红队 / 裁判）" value={m.roleLabel} maxLength={24}
                                            disabled={!m.checked} onChange={e => setMember(s.id, { roleLabel: e.target.value })} />
                                        <input className="adm-input" type="number" style={{ width: 84 }} title="排序（小的在前）" value={m.sort}
                                            disabled={!m.checked} onChange={e => setMember(s.id, { sort: e.target.value })} />
                                    </div>
                                );
                            })}
                        </div>

                        <div className="adm-actions">
                            <button className="btn btn-primary btn-sm" disabled={saving === 'event'} onClick={saveEvent}>
                                {saving === 'event' ? '保存中…' : (evEditId ? '保存赛事' : '创建赛事')}
                            </button>
                            <span className="adm-hint">创建后状态为「待开始」，观众即可打开链接（未开播的视角显示遮罩）；点「开始」后显示「进行中」。</span>
                        </div>
                    </div>
                )}
            </div>

            {/* ============ 弹幕管理 ============ */}
            {canModerate && (
                <div className="adm-card">
                    <div className="adm-card-head">
                        <h3>弹幕 / 聊天室管理</h3>
                        <select className="adm-input adm-live-select" style={{ maxWidth: 320 }} value={mod ? `${mod.kind}:${mod.id}` : ''}
                            onChange={e => { setModKey(e.target.value); setMessages([]); setViewers({ viewers: [], guests: 0, total: 0 }); }}>
                            {streams.map(s => <option key={`s${s.id}`} value={`stream:${s.id}`}>频道：{s.title || s.slug}{s.status === 'live' ? '（直播中）' : ''}</option>)}
                            {events.map(ev => <option key={`e${ev.id}`} value={`event:${ev.id}`}>赛事：{ev.title || ev.slug}（共享聊天室）</option>)}
                        </select>
                    </div>
                    <div className="adm-live-toolbar">
                        <input className="adm-input adm-live-grow" value={announce} maxLength={200} placeholder={`向「${mod ? mod.label : ''}」发送系统公告（会以系统消息飘过直播间）`} onChange={e => setAnnounce(e.target.value)} />
                        <button className="btn btn-primary btn-sm" onClick={sendAnnounce}>发送公告</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => { loadMessages(); loadViewers(); }}>刷新</button>
                    </div>

                    <div className="adm-live-cols">
                        <div>
                            <h4>最近消息（{messages.length}）</h4>
                            <div className="adm-live-list">
                                {messages.length === 0 && <div className="adm-empty">暂无消息</div>}
                                {messages.map(m => (
                                    <div key={m.id} className={`adm-live-msg ${m.type === 'system' ? 'is-system' : ''} ${m.status === 'deleted' ? 'is-deleted' : ''}`}>
                                        <span className="adm-live-msg-user">{m.nickname || ('用户' + m.userId)}</span>
                                        <span className="adm-live-msg-text">{m.content}</span>
                                        <span className="adm-live-msg-time">{m.createdAt}</span>
                                        {m.status === 'ok'
                                            ? <button className="btn btn-danger btn-sm" onClick={() => deleteMessage(m.id)}>删除</button>
                                            : <span className="adm-live-tag">已删除</span>}
                                    </div>
                                ))}
                            </div>
                        </div>
                        <div>
                            <h4>在线观众（{viewers.total}，游客 {viewers.guests}）</h4>
                            <div className="adm-live-list">
                                {viewers.viewers.length === 0 && <div className="adm-empty">当前没有登录观众在线</div>}
                                {viewers.viewers.map(v => (
                                    <div key={v.userId} className="adm-live-viewer">
                                        <span className="adm-live-msg-user">{v.nickname}{v.muted ? '（已禁言）' : ''}</span>
                                        <span className="adm-live-msg-time">{v.connectedAt}</span>
                                        <div className="adm-live-viewer-actions">
                                            {v.muted
                                                ? <button className="btn btn-ghost btn-sm" onClick={() => unbanUser(v.userId)}>解除禁言</button>
                                                : <>
                                                    <select className="adm-input adm-live-select" value={banSeconds} onChange={e => setBanSeconds(Number(e.target.value))}>
                                                        <option value={300}>5 分钟</option>
                                                        <option value={1800}>30 分钟</option>
                                                        <option value={86400}>1 天</option>
                                                        <option value={0}>永久</option>
                                                    </select>
                                                    <button className="btn btn-ghost btn-sm" onClick={() => banUser(v.userId, banSeconds)}>禁言</button>
                                                </>}
                                            <button className="btn btn-danger btn-sm" onClick={() => kickUser(v.userId)}>踢出</button>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
}
