import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import Hls from 'hls.js';
import { api, apiBase, getToken } from '../api';
import { useAuth } from '../context/AuthContext';
import '../styles/live.css';

/**
 * 玄剑公会直播间
 *  - 视频：HLS（hls.js），媒体流直连 4H8G 的 live.xuanjian.top（带签名 token）
 *  - 未登录：试看（默认 60s，按 IP 限制一次，试看结束遮罩提示登录）
 *  - 弹幕：WebSocket /api/live/ws；聊天室 + 弹幕飘过
 */
const SLUG = 'main';

function wsBase() {
    if (typeof window === 'undefined') return '';
    const base = apiBase || window.location.origin;
    const u = new URL(base, window.location.origin);
    return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`;
}

let danmakuSeq = 0;

export default function Live() {
    const { user } = useAuth();
    const navigate = useNavigate();

    const [cfg, setCfg] = useState(null);
    const [stream, setStream] = useState(null);
    const [online, setOnline] = useState(0);
    const [messages, setMessages] = useState([]);
    const [danmakus, setDanmakus] = useState([]);
    const [wsState, setWsState] = useState('connecting');
    const [self, setSelf] = useState(null);
    const [input, setInput] = useState('');
    const [chatHint, setChatHint] = useState('');
    const [blocked, setBlocked] = useState(null); // { title, message }
    const [previewLeft, setPreviewLeft] = useState(null);
    const [loading, setLoading] = useState(true);
    const [muted, setMuted] = useState(true);
    const [errMsg, setErrMsg] = useState('');

    const videoRef = useRef(null);
    const hlsRef = useRef(null);
    const wsRef = useRef(null);
    const chatRef = useRef(null);
    const deadlineRef = useRef(0);
    const streamStatusRef = useRef('idle');
    const tokenBusyRef = useRef(false);
    const msgIdRef = useRef(1);
    const selfRef = useRef(null);

    const pushDanmaku = useCallback((text, kind) => {
        const lanes = 8;
        const d = {
            id: ++danmakuSeq,
            text,
            top: 4 + Math.floor(Math.random() * lanes) * 11,
            duration: 7 + Math.random() * 4,
            kind: kind || 'chat'
        };
        setDanmakus(list => [...list.slice(-40), d]);
        setTimeout(() => {
            setDanmakus(list => list.filter(x => x.id !== d.id));
        }, (d.duration + 1) * 1000);
    }, []);

    const destroyHls = useCallback(() => {
        if (hlsRef.current) {
            try { hlsRef.current.destroy(); } catch { /* 忽略 */ }
            hlsRef.current = null;
        }
        const v = videoRef.current;
        if (v) {
            try { v.pause(); } catch { /* 忽略 */ }
            v.removeAttribute('src');
            try { v.load(); } catch { /* 忽略 */ }
        }
    }, []);

    /** 获取播放令牌并拉流 */
    const startPlayback = useCallback(async () => {
        if (tokenBusyRef.current) return;
        tokenBusyRef.current = true;
        try {
            if (streamStatusRef.current !== 'live') return;
            const r = await api.post('/api/live/play-token', { slug: SLUG });
            if (!r || !r.token || !r.urls || !r.urls.hls) return;
            deadlineRef.current = r.expiresAt * 1000;
            if (r.guest) setPreviewLeft(Math.max(0, r.expiresAt - Math.floor(Date.now() / 1000)));
            else setPreviewLeft(null);

            const video = videoRef.current;
            if (!video) return;
            destroyHls();

            const src = r.urls.hls;
            if (Hls.isSupported()) {
                const hls = new Hls({
                    lowLatencyMode: false,
                    liveSyncDurationCount: 2,
                    manifestLoadingMaxRetry: 2,
                    manifestLoadingRetryDelay: 1500,
                    fragLoadingMaxRetry: 2,
                    xhrSetup: (xhr, url) => {
                        xhr.withCredentials = false;
                        // 每个分片/清单请求都带上播放令牌（live.xuanjian.top 的 nginx auth_request 按 ?token= 校验）
                        try {
                            const u = new URL(url, window.location.href);
                            u.searchParams.set('token', r.token);
                            xhr.open('GET', u.toString(), true);
                        } catch { /* 忽略 */ }
                    }
                });
                hlsRef.current = hls;
                hls.on(Hls.Events.ERROR, (_, data) => {
                    if (data && data.fatal) {
                        // 401/403（如令牌过期）：销毁，稍后按状态重试
                        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                            setErrMsg('拉流失败，重试中…');
                            setTimeout(() => { if (streamStatusRef.current === 'live') startPlayback(); }, 3000);
                        } else {
                            setErrMsg('播放异常，请刷新页面重试');
                        }
                        try { hls.destroy(); } catch { /* 忽略 */ }
                        hlsRef.current = null;
                    }
                });
                hls.loadSource(src);
                hls.attachMedia(video);
                hls.on(Hls.Events.MANIFEST_PARSED, () => {
                    setErrMsg('');
                    video.muted = true;
                    video.play().catch(() => { /* 自动播放被拦截时，用户点播放即可 */ });
                });
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                video.src = src;
                video.muted = true;
                video.play().catch(() => { /* 忽略 */ });
            }
        } catch (e) {
            const code = e && e.status;
            if (code === 401) {
                setBlocked({ title: '登录后观看直播', message: e.message || '登录账号后即可观看完整直播。' });
                destroyHls();
            } else if (code === 429 || (e && e.data && /PREVIEW/.test(e.data.error || ''))) {
                setBlocked({ title: '试看已结束', message: e.message || '试看时间已用完，登录账号观看完整直播。' });
                destroyHls();
            } else if (code === 403) {
                setBlocked({ title: '直播间暂未开放', message: e.message || '请稍后再来。' });
            } else {
                setErrMsg(e.message || '拉流失败');
            }
        } finally {
            tokenBusyRef.current = false;
        }
    }, [destroyHls]);

    /* ---------- 首次加载：配置 + 弹幕 WS ---------- */
    useEffect(() => {
        let alive = true;
        (async () => {
            try {
                const r = await api.get(`/api/live/config?slug=${SLUG}`);
                if (!alive) return;
                setCfg(r);
                setStream(r.stream);
                streamStatusRef.current = r.stream ? r.stream.status : 'idle';
            } catch (e) {
                setErrMsg(e.message || '加载直播间失败');
            } finally {
                if (alive) setLoading(false);
            }
        })();
        return () => { alive = false; };
    }, []);

    /* ---------- WebSocket ---------- */
    useEffect(() => {
        if (!cfg) return;
        let closed = false;
        let retry = null;

        const connect = () => {
            if (closed) return;
            const token = getToken() || '';
            const url = `${wsBase()}/api/live/ws?slug=${SLUG}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
            let ws;
            try { ws = new WebSocket(url); } catch { setWsState('error'); return; }
            wsRef.current = ws;
            setWsState('connecting');

            ws.onopen = () => setWsState('open');
            ws.onmessage = (ev) => {
                let m;
                try { m = JSON.parse(ev.data); } catch { return; }
                if (!m || !m.type) return;
                if (m.type === 'init') {
                    selfRef.current = m.self || null;
                    setSelf(m.self || null);
                    setOnline(Number(m.online) || 0);
                    const hist = (m.history || []).map(x => ({ ...x, localId: 'h' + (x.id || msgIdRef.current++) }));
                    setMessages(hist.slice(-200));
                    if (m.stream) {
                        setStream(m.stream);
                        streamStatusRef.current = m.stream.status || 'idle';
                        if (m.stream.status === 'live') startPlayback();
                    }
                } else if (m.type === 'online') {
                    setOnline(Number(m.count) || 0);
                } else if (m.type === 'chat') {
                    const msg = m.message || {};
                    setMessages(list => [...list.slice(-199), { ...msg, localId: (msg.id || 'x') + '_' + msgIdRef.current++ }]);
                    pushDanmaku(msg.content || '', msg.type === 'system' ? 'system' : 'chat');
                } else if (m.type === 'system') {
                    setMessages(list => [...list.slice(-199), {
                        localId: 's' + msgIdRef.current++, userId: 0, nickname: '系统',
                        content: m.content || '', type: 'system', createdAt: ''
                    }]);
                    pushDanmaku(m.content || '', 'system');
                } else if (m.type === 'delete') {
                    setMessages(list => list.map(x => (x.id === m.id ? { ...x, deleted: true } : x)));
                } else if (m.type === 'mute') {
                    if (selfRef.current && m.userId === selfRef.current.id) setSelf(s => ({ ...s, muted: true }));
                } else if (m.type === 'unmute') {
                    if (selfRef.current && m.userId === selfRef.current.id) setSelf(s => ({ ...s, muted: false }));
                } else if (m.type === 'kicked') {
                    setChatHint(m.reason || '你已被移出直播间');
                    setBlocked({ title: '你已被移出直播间', message: m.reason || '请遵守直播间秩序，稍后再来。' });
                    destroyHls();
                } else if (m.type === 'chat_error') {
                    setChatHint(m.reason || '发送失败');
                } else if (m.type === 'stream') {
                    const s = m.stream || {};
                    setStream(s);
                    const st = s.status || 'idle';
                    streamStatusRef.current = st;
                    if (st === 'live') {
                        setBlocked(null);
                        startPlayback();
                    } else {
                        destroyHls();
                        setPreviewLeft(null);
                    }
                }
            };
            ws.onclose = (ev) => {
                if (closed) return;
                setWsState('closed');
                if (ev && ev.code === 4004) {
                    setChatHint('你已被移出直播间');
                    return;
                }
                retry = setTimeout(connect, 3000);
            };
            ws.onerror = () => { try { ws.close(); } catch { /* 忽略 */ } };
        };
        connect();

        return () => {
            closed = true;
            if (retry) clearTimeout(retry);
            try { wsRef.current && wsRef.current.close(); } catch { /* 忽略 */ }
        };
    }, [cfg, startPlayback, pushDanmaku, destroyHls]);

    /* ---------- 试看倒计时 ---------- */
    useEffect(() => {
        if (previewLeft === null) return;
        const t = setInterval(() => {
            const left = Math.ceil((deadlineRef.current - Date.now()) / 1000);
            if (left <= 0) {
                setPreviewLeft(0);
                destroyHls();
                setBlocked({
                    title: '试看已结束',
                    message: '登录账号后观看完整直播。',
                });
                clearInterval(t);
            } else {
                setPreviewLeft(left);
            }
        }, 1000);
        return () => clearInterval(t);
    }, [previewLeft === null, destroyHls]);

    /* ---------- 自动滚动聊天 ---------- */
    useEffect(() => {
        const el = chatRef.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [messages]);

    useEffect(() => () => destroyHls(), [destroyHls]);

    const sendChat = () => {
        const text = input.trim();
        if (!text) return;
        if (!user) { setChatHint('登录后才能发言'); return; }
        const ws = wsRef.current;
        if (!ws || ws.readyState !== WebSocket.OPEN) { setChatHint('聊天室连接中，请稍候'); return; }
        ws.send(JSON.stringify({ type: 'chat', content: text }));
        setInput('');
        setChatHint('');
    };

    const streamLive = stream && stream.status === 'live';
    const loginHref = useMemo(() => `/login?redirect=${encodeURIComponent('/live')}`, []);

    if (loading) {
        return <div className="live-page"><div className="live-loading"><div className="spinner" /></div></div>;
    }

    if (cfg && cfg.enabled === false) {
        return (
            <div className="live-page">
                <div className="live-offline-card">
                    <h1>直播间维护中</h1>
                    <p>主播正在调试设备，稍后再来。</p>
                    <Link to="/" className="live-btn primary">返回首页</Link>
                </div>
            </div>
        );
    }

    return (
        <div className="live-page">
            <div className="live-wrap">
                <div className="live-main">
                    {/* 视频区 */}
                    <div className="live-screen">
                        <video ref={videoRef} className="live-video" playsInline controls={!blocked && streamLive}
                            poster={stream && stream.coverUrl ? stream.coverUrl : undefined} />

                        {/* 弹幕层 */}
                        {streamLive && !blocked && (
                            <div className="live-danmaku-layer" aria-hidden="true">
                                {danmakus.map(d => (
                                    <span key={d.id} className={`live-danmaku ${d.kind === 'system' ? 'system' : ''}`}
                                        style={{ top: `${d.top}%`, animationDuration: `${d.duration}s` }}>
                                        {d.text}
                                    </span>
                                ))}
                            </div>
                        )}

                        {/* 未开播 / 遮罩 */}
                        {!streamLive && !blocked && (
                            <div className="live-curtain">
                                <div className="live-curtain-title">{stream && stream.title ? stream.title : '玄剑公会直播间'}</div>
                                <div className="live-curtain-sub">直播还没开始 · 开播后自动播放</div>
                            </div>
                        )}
                        {blocked && (
                            <div className="live-curtain strong">
                                <div className="live-curtain-title">{blocked.title}</div>
                                <div className="live-curtain-sub">{blocked.message}</div>
                                {(!user) && <Link to={loginHref} className="live-btn primary">登录观看</Link>}
                                {user && <button className="live-btn" onClick={() => window.location.reload()}>刷新页面</button>}
                            </div>
                        )}

                        {/* 试看倒计时 */}
                        {streamLive && previewLeft !== null && !blocked && (
                            <div className="live-preview-chip">未登录试看 · 剩余 {previewLeft}s</div>
                        )}

                        {errMsg && <div className="live-err">{errMsg}</div>}

                        {/* 控制条 */}
                        <div className="live-bar">
                            <div className="live-bar-left">
                                {streamLive
                                    ? <span className="live-badge live">直播中</span>
                                    : <span className="live-badge idle">未开播</span>}
                                <span className="live-title">{stream && stream.title ? stream.title : '玄剑公会直播间'}</span>
                            </div>
                            <div className="live-bar-right">
                                <span className="live-online">在线 {online}</span>
                                <button className="live-btn small" onClick={() => {
                                    const v = videoRef.current;
                                    if (!v) return;
                                    v.muted = !v.muted;
                                    setMuted(v.muted);
                                    if (!v.muted) v.play().catch(() => { /* 忽略 */ });
                                }}>{muted ? '开声音' : '静音'}</button>
                            </div>
                        </div>
                    </div>

                    {stream && stream.description && (
                        <div className="live-desc">{stream.description}</div>
                    )}
                </div>

                {/* 右侧聊天室 */}
                <aside className="live-chat">
                    <div className="live-chat-head">
                        聊天室 · 在线 {online}
                        <span className={`live-dot ${wsState === 'open' ? 'ok' : ''}`} title={wsState} />
                    </div>
                    <div className="live-chat-list" ref={chatRef}>
                        {messages.length === 0 && <div className="live-empty">还没有人说话，来打个招呼吧</div>}
                        {messages.map(m => (
                            <div key={m.localId || m.id} className={`live-chat-item ${m.type === 'system' ? 'system' : ''} ${m.deleted ? 'deleted' : ''}`}>
                                {m.type === 'system'
                                    ? <span className="live-chat-text">{m.deleted ? '（该消息已被删除）' : m.content}</span>
                                    : <>
                                        <span className="live-chat-user">{m.nickname || ('用户' + m.userId)}</span>
                                        <span className="live-chat-text">{m.deleted ? '（该消息已被删除）' : m.content}</span>
                                    </>}
                            </div>
                        ))}
                    </div>
                    <div className="live-chat-input-row">
                        {user ? (
                            <>
                                <input className="live-chat-input" value={input} maxLength={120}
                                    placeholder={self && self.muted ? '你已被禁言' : '说点什么…（弹幕形式飘过）'}
                                    disabled={!!(self && self.muted)}
                                    onChange={e => { setInput(e.target.value); if (chatHint) setChatHint(''); }}
                                    onKeyDown={e => { if (e.key === 'Enter') sendChat(); }} />
                                <button className="live-btn primary" onClick={sendChat} disabled={!!(self && self.muted)}>发送</button>
                            </>
                        ) : (
                            <Link to={loginHref} className="live-btn primary live-login-btn">登录后发言</Link>
                        )}
                    </div>
                    {chatHint && <div className="live-chat-hint">{chatHint}</div>}
                </aside>
            </div>
        </div>
    );
}
