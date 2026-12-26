import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import Hls from 'hls.js';
import { api, apiBase, getToken } from '../api';
import { useAuth } from '../context/AuthContext';
import '../styles/live.css';

/**
 * 玄剑公会直播间
 *  - 单频道：/live（默认频道 main）
 *  - 多路直播（赛事）：/live/e/:slug —— 多个主播位（视角）聚合在同一页面，共享聊天室，点视角切换
 *  - 视频：HLS（hls.js），媒体流走 live.xuanjian.top（带签名 token；赛事令牌覆盖赛事全部视角）
 *  - 未登录：试看（默认 60s，服务端用签名 cookie 固定试看起点）
 *  - 弹幕：WebSocket /api/live/ws（?slug= 或 ?event=）
 */
const DEFAULT_SLUG = 'main';

function wsBase() {
    if (typeof window === 'undefined') return '';
    const base = apiBase || window.location.origin;
    const u = new URL(base, window.location.origin);
    return `${u.protocol === 'https:' ? 'wss' : 'ws'}://${u.host}`;
}

let danmakuSeq = 0;

/** 合并服务端推来的流信息，保留本地附带的 roleLabel/sort/streamId */
function mergeStream(local, remote) {
    const r = remote || {};
    const out = { ...local, ...r };
    out.roleLabel = (local && local.roleLabel) || r.roleLabel || '';
    out.sort = local && typeof local.sort === 'number' ? local.sort : (typeof r.sort === 'number' ? r.sort : 0);
    out.streamId = (local && local.streamId) || r.streamId || 0;
    return out;
}

function normalizeStreams(list) {
    return (Array.isArray(list) ? list : [])
        .filter(s => s && s.slug)
        .map(s => ({ streamId: s.streamId || 0, roleLabel: s.roleLabel || '', sort: typeof s.sort === 'number' ? s.sort : 0, ...s }));
}

export default function Live() {
    const { eventSlug = '' } = useParams();
    const [searchParams] = useSearchParams();
    const streamSlug = (searchParams.get('slug') || DEFAULT_SLUG).trim().toLowerCase() || DEFAULT_SLUG;
    const isEvent = !!eventSlug;
    const { user } = useAuth();

    const [cfg, setCfg] = useState(null);
    const [ev, setEv] = useState(null);
    const [streams, setStreams] = useState([]);
    const [activeSlug, setActiveSlug] = useState(DEFAULT_SLUG);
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
    const [activeEvents, setActiveEvents] = useState([]);

    const videoRef = useRef(null);
    const hlsRef = useRef(null);
    const wsRef = useRef(null);
    const chatRef = useRef(null);
    const deadlineRef = useRef(0);
    const streamsRef = useRef([]);
    const activeSlugRef = useRef(DEFAULT_SLUG);
    const playSeqRef = useRef(0);
    const msgIdRef = useRef(1);
    const selfRef = useRef(null);

    const active = useMemo(
        () => streams.find(s => s.slug === activeSlug) || streams[0] || null,
        [streams, activeSlug]
    );
    const streamLive = !!(active && active.status === 'live');
    const anyLive = streams.some(s => s.status === 'live');
    const pageTitle = isEvent
        ? ((ev && ev.title) || '多路直播')
        : ((active && active.title) || '玄剑公会直播间');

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

    /** 获取播放令牌并拉取指定视角（slug）的流 */
    const startPlayback = useCallback(async (slug) => {
        const targetSlug = slug || activeSlugRef.current || DEFAULT_SLUG;
        const st = (streamsRef.current.find(s => s.slug === targetSlug) || {}).status;
        if (st !== 'live') return;
        const seq = ++playSeqRef.current;
        try {
            const body = isEvent ? { event: eventSlug } : { slug: streamSlug };
            const r = await api.post('/api/live/play-token', body);
            if (seq !== playSeqRef.current) return;
            if (!r || !r.token) return;
            const url = (r.urlsBySlug && r.urlsBySlug[targetSlug] && r.urlsBySlug[targetSlug].hls)
                || (r.urls && r.urls.hls);
            if (!url) return;

            deadlineRef.current = r.expiresAt * 1000;
            if (r.guest) setPreviewLeft(Math.max(0, r.expiresAt - Math.floor(Date.now() / 1000)));
            else setPreviewLeft(null);

            // 用 play-token 返回的 streams 同步各视角的最新状态（赛事模式：令牌覆盖全部视角）
            if (Array.isArray(r.streams) && r.streams.length) {
                const map = new Map(r.streams.map(s => [s.slug, s]));
                let next = streamsRef.current.map(x => (map.has(x.slug) ? mergeStream(x, map.get(x.slug)) : x));
                if (!isEvent) next = normalizeStreams(r.streams.slice(0, 1));
                streamsRef.current = next;
                setStreams(next);
            }

            const video = videoRef.current;
            if (!video) return;
            destroyHls();

            if (Hls.isSupported()) {
                const hls = new Hls({
                    lowLatencyMode: false,
                    liveSyncDurationCount: 2,
                    manifestLoadingMaxRetry: 2,
                    manifestLoadingRetryDelay: 1500,
                    fragLoadingMaxRetry: 2,
                    xhrSetup: (xhr, reqUrl) => {
                        xhr.withCredentials = false;
                        // 每个分片/清单请求都带上播放令牌（live.xuanjian.top 的 nginx auth_request 按 ?token= 校验）
                        try {
                            const u = new URL(reqUrl, window.location.href);
                            u.searchParams.set('token', r.token);
                            xhr.open('GET', u.toString(), true);
                        } catch { /* 忽略 */ }
                    }
                });
                hlsRef.current = hls;
                hls.on(Hls.Events.ERROR, (_, data) => {
                    if (data && data.fatal) {
                        if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
                            setErrMsg('拉流失败，重试中…');
                            setTimeout(() => {
                                if (activeSlugRef.current === targetSlug) startPlayback(targetSlug);
                            }, 3000);
                        } else {
                            setErrMsg('播放异常，请刷新页面重试');
                        }
                        try { hls.destroy(); } catch { /* 忽略 */ }
                        hlsRef.current = null;
                    }
                });
                hls.loadSource(url);
                hls.attachMedia(video);
                hls.on(Hls.Events.MANIFEST_PARSED, () => {
                    setErrMsg('');
                    video.muted = true;
                    video.play().catch(() => { /* 自动播放被拦截时，用户点播放即可 */ });
                });
            } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
                video.src = url;
                video.muted = true;
                video.play().catch(() => { /* 忽略 */ });
            }
        } catch (e) {
            if (seq !== playSeqRef.current) return;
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
        }
    }, [isEvent, eventSlug, streamSlug, destroyHls]);

    /** 切换视角（赛事模式） */
    const switchTo = useCallback((slug) => {
        if (!slug || slug === activeSlugRef.current) return;
        activeSlugRef.current = slug;
        setActiveSlug(slug);
        setBlocked(null);
        setErrMsg('');
        const st = (streamsRef.current.find(s => s.slug === slug) || {}).status;
        if (st === 'live') startPlayback(slug);
        else { destroyHls(); setPreviewLeft(null); }
    }, [startPlayback, destroyHls]);

    /* ---------- 首次加载 / 切换赛事：配置 ---------- */
    useEffect(() => {
        let alive = true;
        setLoading(true);
        setCfg(null);
        setEv(null);
        setStreams([]);
        streamsRef.current = [];
        setActiveSlug(streamSlug);
        activeSlugRef.current = streamSlug;
        setBlocked(null);
        setErrMsg('');
        setMessages([]);
        setPreviewLeft(null);
        setActiveEvents([]);
        playSeqRef.current++;
        (async () => {
            try {
                const r = await api.get(isEvent
                    ? `/api/live/config?event=${encodeURIComponent(eventSlug)}`
                    : `/api/live/config?slug=${encodeURIComponent(streamSlug)}`);
                if (!alive) return;
                setCfg(r);
                setEv(r.event || null);
                const list = normalizeStreams(r.streams && r.streams.length ? r.streams : (r.stream ? [r.stream] : []));
                setStreams(list);
                streamsRef.current = list;
                const prim = isEvent
                    ? (list.find(s => r.event && s.streamId === r.event.primaryStreamId) || list[0])
                    : list[0];
                const slug0 = prim ? prim.slug : streamSlug;
                setActiveSlug(slug0);
                activeSlugRef.current = slug0;
                if (!isEvent && prim && prim.status === 'live') startPlayback(slug0);
            } catch (e) {
                setErrMsg(e.message || '加载直播间失败');
            } finally {
                if (alive) setLoading(false);
            }
        })();
        // 单频道模式：看看有没有正在进行的赛事（多路直播入口）
        if (!isEvent) {
            api.get('/api/live/events').then(r => {
                if (alive) setActiveEvents(Array.isArray(r && r.events) ? r.events : []);
            }).catch(() => { /* 忽略 */ });
        }
        return () => { alive = false; };
    }, [eventSlug, isEvent, streamSlug, startPlayback]);

    /* ---------- WebSocket ---------- */
    useEffect(() => {
        if (!cfg) return;
        let closed = false;
        let retry = null;

        const connect = () => {
            if (closed) return;
            const token = getToken() || '';
            const qs = isEvent ? `event=${encodeURIComponent(eventSlug)}` : `slug=${encodeURIComponent(streamSlug)}`;
            const url = `${wsBase()}/api/live/ws?${qs}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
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
                    if (m.mode === 'event' || m.event) {
                        setEv(m.event || null);
                        const list = normalizeStreams(m.streams || []);
                        setStreams(list);
                        streamsRef.current = list;
                        let cur = activeSlugRef.current;
                        if (!list.some(s => s.slug === cur)) {
                            const prim = list.find(s => m.event && s.streamId === m.event.primaryStreamId) || list[0];
                            cur = prim ? prim.slug : DEFAULT_SLUG;
                            activeSlugRef.current = cur;
                            setActiveSlug(cur);
                        }
                        const curStream = list.find(s => s.slug === cur);
                        if (curStream && curStream.status === 'live') startPlayback(cur);
                    } else if (m.stream) {
                        const list = normalizeStreams([m.stream]);
                        setStreams(list);
                        streamsRef.current = list;
                        if (m.stream.status === 'live') startPlayback(m.stream.slug || DEFAULT_SLUG);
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
                    if (!s.slug) return;
                    const prev = streamsRef.current;
                    const had = prev.some(x => x.slug === s.slug);
                    const next = had
                        ? prev.map(x => (x.slug === s.slug ? mergeStream(x, s) : x))
                        : [...prev, mergeStream({ streamId: 0, roleLabel: '', sort: prev.length }, s)];
                    streamsRef.current = next;
                    setStreams(next);
                    const cur = activeSlugRef.current;
                    if (s.slug === cur) {
                        if (s.status === 'live') {
                            setBlocked(null);
                            startPlayback(cur);
                        } else {
                            destroyHls();
                            setPreviewLeft(null);
                        }
                    } else if (s.status === 'live') {
                        // 当前视角没在直播、而别的视角开播了 → 自动切过去（观众不会停在黑屏）
                        const curLive = (next.find(x => x.slug === cur) || {}).status === 'live';
                        if (!curLive) {
                            activeSlugRef.current = s.slug;
                            setActiveSlug(s.slug);
                            setBlocked(null);
                            startPlayback(s.slug);
                        }
                    }
                }
            };
            ws.onclose = (ev) => {
                if (closed) return;
                setWsState('closed');
                if (ev && ev.code === 4004) {
                    setChatHint('直播间不存在');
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
    }, [cfg, eventSlug, isEvent, streamSlug, startPlayback, pushDanmaku, destroyHls]);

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

    const loginHref = useMemo(() => {
        const back = isEvent ? `/live/e/${eventSlug}` : (streamSlug === DEFAULT_SLUG ? '/live' : `/live?slug=${streamSlug}`);
        return `/login?redirect=${encodeURIComponent(back)}`;
    }, [isEvent, eventSlug, streamSlug]);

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

    if (isEvent && cfg && !ev) {
        return (
            <div className="live-page">
                <div className="live-offline-card">
                    <h1>直播活动不存在</h1>
                    <p>活动可能已下线，去看看其他直播吧。</p>
                    <Link to="/live" className="live-btn primary">返回直播间</Link>
                </div>
            </div>
        );
    }

    return (
        <div className="live-page">
            <div className="live-wrap">
                <div className="live-main">
                    {/* 单频道模式下，有进行中的多路直播时给个入口 */}
                    {!isEvent && activeEvents.length > 0 && (
                        <div className="live-event-links">
                            {activeEvents.map(e => (
                                <Link key={e.id} to={`/live/e/${e.slug}`} className="live-event-link">
                                    <span className="live-badge live">活动中</span>
                                    <span className="live-event-link-title">{e.title}</span>
                                    <span className="live-event-link-go">进入多路直播 →</span>
                                </Link>
                            ))}
                        </div>
                    )}

                    {/* 视频区 */}
                    <div className="live-screen">
                        <video ref={videoRef} className="live-video" playsInline controls={!blocked && streamLive}
                            poster={active && active.coverUrl ? active.coverUrl : (ev && ev.coverUrl ? ev.coverUrl : undefined)} />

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
                                <div className="live-curtain-title">{pageTitle}</div>
                                <div className="live-curtain-sub">
                                    {isEvent && anyLive
                                        ? '当前视角未开播 · 可在下方切换其他视角'
                                        : (isEvent && streams.length === 0
                                            ? '赛事尚未配置直播视角'
                                            : '直播还没开始 · 开播后自动播放')}
                                </div>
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
                                <span className="live-title">{pageTitle}</span>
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

                    {/* 多路视角切换条（赛事模式，≥2 个视角时显示） */}
                    {isEvent && streams.length > 1 && (
                        <div className="live-views" role="tablist" aria-label="直播视角">
                            {streams.map(s => (
                                <button key={s.slug}
                                    role="tab"
                                    aria-selected={s.slug === activeSlug}
                                    className={`live-view-chip ${s.slug === activeSlug ? 'is-active' : ''} ${s.status === 'live' ? 'is-live' : 'is-off'}`}
                                    onClick={() => switchTo(s.slug)}
                                    title={s.description || s.title || s.slug}>
                                    <span className="live-view-dot" />
                                    <span className="live-view-name">{s.roleLabel || s.title || s.slug}</span>
                                    <span className="live-view-state">{s.status === 'live' ? '直播中' : '未开播'}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    {(isEvent ? (ev && ev.description) : (active && active.description)) && (
                        <div className="live-desc">{isEvent ? ev.description : active.description}</div>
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
