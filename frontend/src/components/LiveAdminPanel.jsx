import { useCallback, useEffect, useRef, useState } from 'react';
import { api, uploadImage } from '../api';
import { useToast } from './UI';
import { usePermissions } from './permissions/usePermissions';

/**
 * 后台「直播间管理」
 *  - 全局设置：总开关 / 试看 / 公会账号限制 / 默认转码档位 / 默认画质上限
 *  - 频道信息：标题、简介、封面、游客试看、分辨率与码率上限、转码档位
 *  - 推流信息：推流地址 + 推流密钥（显示/隐藏/复制/轮换）、开播/停播、在线人数、SRS 状态
 *  - 弹幕管理：最近消息删除、系统公告、在线观众禁言/解禁/踢出
 *
 * 样式统一走 admin-ui.css 的 adm-* 体系（与 OAuthAdminPanel / RagAdminPanel 等后台面板一致），
 * 不再使用直播间前台专用的 live-* 类。
 */
export default function LiveAdminPanel({ showToast }) {
    const toast = useToast().showToast || showToast;
    const { hasPermission } = usePermissions();
    const canManage = hasPermission('live.manage');
    const canModerate = hasPermission('live.chat.moderate');

    const [loading, setLoading] = useState(true);
    const [overview, setOverview] = useState(null);
    const [stream, setStream] = useState(null);
    const [settings, setSettings] = useState({});
    const [streamForm, setStreamForm] = useState({});
    const [saving, setSaving] = useState('');
    const [messages, setMessages] = useState([]);
    const [viewers, setViewers] = useState({ viewers: [], guests: 0, total: 0 });
    const [announce, setAnnounce] = useState('');
    const [banSeconds, setBanSeconds] = useState(300);
    const [revoke, setRevoke] = useState(false);
    const inflight = useRef(false);

    const loadOverview = useCallback(async () => {
        try {
            const r = await api.get('/api/live/admin/overview');
            setOverview(r);
            const s = r.streams && r.streams[0];
            if (s) {
                setStream(s);
                setStreamForm({
                    title: s.title || '', description: s.description || '', coverUrl: s.coverUrl || '',
                    allowGuest: !!s.allowGuest, guestSeconds: s.guestSeconds,
                    maxWidth: s.maxWidth, maxHeight: s.maxHeight, maxBitrate: s.maxBitrate,
                    transcodeLadder: s.transcodeLadder || ''
                });
            }
            setSettings(r.settings || {});
        } catch (e) {
            toast(e.message || '加载失败', 'error');
        } finally {
            setLoading(false);
        }
    }, [toast]);

    const loadMessages = useCallback(async () => {
        if (!stream) return;
        try {
            const r = await api.get(`/api/live/admin/messages?streamId=${stream.id}&limit=100`);
            setMessages(r.messages || []);
        } catch (e) { /* 忽略 */ }
    }, [stream]);

    const loadViewers = useCallback(async () => {
        if (!stream) return;
        try {
            const r = await api.get(`/api/live/admin/viewers?slug=${encodeURIComponent(stream.slug)}`);
            setViewers(r);
        } catch (e) { /* 忽略 */ }
    }, [stream]);

    useEffect(() => { loadOverview(); }, [loadOverview]);
    useEffect(() => {
        if (!stream) return;
        loadMessages();
        loadViewers();
        const t = setInterval(() => { loadViewers(); loadOverview(); }, 15000);
        return () => clearInterval(t);
    }, [stream && stream.id]);

    const post = async (label, url, body, okMsg) => {
        if (inflight.current) return;
        inflight.current = true;
        setSaving(label);
        try {
            const r = await api.post(url, body);
            if (okMsg) toast(okMsg, 'success');
            return r;
        } catch (e) {
            toast(e.message || '操作失败', 'error');
        } finally {
            inflight.current = false;
            setSaving('');
        }
    };

    if (loading) return <div className="adm-card">加载中…</div>;
    if (!stream) return <div className="adm-alert is-warn">还没有直播频道（请先在数据库执行迁移 141_live）</div>;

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

    const saveStream = async () => {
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

    const rotateKey = async () => {
        if (!window.confirm('轮换推流密钥后，旧密钥立即失效，OBS 需要重新填写。继续？')) return;
        const r = await post('rotate', `/api/live/admin/streams/${stream.id}/rotate-key`, {}, '推流密钥已轮换');
        if (r) loadOverview();
    };

    const toggleLive = async (on) => {
        const r = await post(on ? 'start' : 'stop', `/api/live/admin/streams/${stream.id}/${on ? 'start' : 'stop'}`, {}, on ? '已切到开播状态' : '已切到下播状态');
        if (r) loadOverview();
    };

    const deleteMessage = async (id) => {
        try {
            await api.delete(`/api/live/admin/messages/${id}`);
            loadMessages();
        } catch (e) { toast(e.message, 'error'); }
    };

    const sendAnnounce = async () => {
        const text = announce.trim();
        if (!text) return;
        try {
            await api.post('/api/live/admin/announce', { streamId: stream.id, content: text });
            setAnnounce('');
            loadMessages();
        } catch (e) { toast(e.message, 'error'); }
    };

    const banUser = async (userId, seconds) => {
        try {
            await api.post('/api/live/admin/ban', { streamId: stream.id, userId, seconds, reason: '管理员禁言' });
            toast(seconds > 0 ? `已禁言 ${seconds} 秒` : '已永久禁言', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const unbanUser = async (userId) => {
        try {
            await api.post('/api/live/admin/unban', { streamId: stream.id, userId });
            toast('已解除禁言', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const kickUser = async (userId) => {
        if (!window.confirm('把该观众踢出直播间？')) return;
        try {
            await api.post('/api/live/admin/kick', { streamId: stream.id, userId, reason: '管理员移出' });
            toast('已移出', 'success');
            loadViewers();
        } catch (e) { toast(e.message, 'error'); }
    };

    const uploadCover = async (file) => {
        if (!file) return;
        try {
            const url = await uploadImage(file);
            if (url) setStreamForm(f => ({ ...f, coverUrl: url }));
            toast('封面已上传', 'success');
        } catch (e) { toast(e.message || '上传失败', 'error'); }
    };

    const statusText = stream.status === 'live' ? '直播中' : (stream.status === 'offline' ? '已下播' : '未开播');
    const statusTone = stream.status === 'live' ? 'is-good' : (stream.status === 'offline' ? 'is-bad' : 'is-warn');
    const onlineCount = overview?.streams?.[0]?.online ?? 0;

    return (
        <div className="adm-page">
            {!canManage && <div className="adm-alert is-warn">当前账号只有弹幕管理权限，设置 / 推流区域只读。</div>}

            {/* ============ 状态概览 ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>直播间管理</h3>
                    <span className={`adm-pill ${statusTone}`}>{statusText}</span>
                </div>
                <ul className="adm-kv">
                    <li><span>频道</span><b>{stream.slug}</b></li>
                    <li><span>在线观众</span><b>{onlineCount} 人</b></li>
                    <li><span>SRS 推流服务</span><b>{overview?.srsOnline ? '在线' : '离线'}</b></li>
                </ul>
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

            {/* ============ 频道信息 ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>频道信息</h3>
                    <span className="adm-card-desc" style={{ margin: 0 }}>当前频道 <code className="adm-mono">{stream.slug}</code></span>
                </div>
                <div className="adm-form-grid">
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
                    </div>
                )}
            </div>

            {/* ============ 推流信息 ============ */}
            <div className="adm-card">
                <div className="adm-card-head">
                    <h3>推流信息（OBS / 推流软件）</h3>
                </div>
                <div className="adm-live-push">
                    <div className="adm-live-push-row">
                        <span className="adm-label">服务器</span>
                        <code className="adm-mono">rtmp://64.90.13.2/live</code>
                        <span className="adm-hint">（走主站 HK 中转：主站 0% 丢包，中转再进 SRS 同机房 1.3ms；直连 rtmp://live.xuanjian.top/live 在部分宽带（如移动国际出口）会 12% 丢包，不推荐）</span>
                    </div>
                    <div className="adm-live-push-row">
                        <span className="adm-label">串流密钥（OBS）</span>
                        <code className="adm-mono">{revoke ? `${stream.slug || 'main'}?key=${stream.streamKey}` : `${stream.slug || 'main'}?key=••••••••••••`}</code>
                        <button className="btn btn-ghost btn-sm" onClick={() => setRevoke(v => !v)}>{revoke ? '隐藏' : '显示'}</button>
                        <button className="btn btn-ghost btn-sm" onClick={() => { navigator.clipboard?.writeText(`${stream.slug || 'main'}?key=${stream.streamKey}`); toast('已复制', 'success'); }}>复制</button>
                        {canManage && <button className="btn btn-ghost btn-sm" onClick={rotateKey}>轮换密钥</button>}
                    </div>
                    <div className="adm-live-push-row">
                        <span className="adm-label">完整推流地址</span>
                        <code className="adm-mono">{`rtmp://64.90.13.2/live/${stream.slug || 'main'}?key=${revoke ? stream.streamKey : '••••'}`}</code>
                        <span className="adm-hint">（OBS：服务器填 rtmp://64.90.13.2/live，串流密钥填上一行「{stream.slug || 'main'}?key=密钥」整串，必须带 ?key=；ffmpeg 可直接用完整推流地址）</span>
                    </div>
                </div>

                <div className="adm-live-obs">
                    <strong>推荐 OBS 设置</strong>
                    <span>1080p / 30fps · 码率 ≤ {stream.maxBitrate}kbps · 关键帧间隔 2s · B 帧 2 · x264 veryfast（或硬件编码 NVENC/QSV）</span>
                    <span>超过上限（{stream.maxWidth}×{stream.maxHeight} / {stream.maxBitrate}kbps）会被服务端在开播后自动断流</span>
                </div>

                {canManage && (
                    <div className="adm-actions">
                        {stream.status !== 'live'
                            ? <button className="btn btn-primary btn-sm" disabled={saving === 'start'} onClick={() => toggleLive(true)}>手动置为开播</button>
                            : <button className="btn btn-danger btn-sm" disabled={saving === 'stop'} onClick={() => toggleLive(false)}>手动下播</button>}
                        <span className="adm-hint">推流软件连上会自动切到「直播中」；这里的手动按钮用于无推流时的占位/应急下播。</span>
                    </div>
                )}

                {stream.transcodeConf && (
                    <details className="adm-live-details">
                        <summary>生成的 SRS 转码配置片段（运维写入 4H8G 的 srs.conf 后生效）</summary>
                        <pre className="adm-pre">{stream.transcodeConf}</pre>
                    </details>
                )}
            </div>

            {/* ============ 弹幕管理 ============ */}
            {canModerate && (
                <div className="adm-card">
                    <div className="adm-card-head">
                        <h3>弹幕 / 聊天室管理</h3>
                    </div>
                    <div className="adm-live-toolbar">
                        <input className="adm-input adm-live-grow" value={announce} maxLength={200} placeholder="发送系统公告（会以系统消息飘过直播间）" onChange={e => setAnnounce(e.target.value)} />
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
