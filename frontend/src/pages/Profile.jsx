import { useEffect, useState, useCallback, useRef } from 'react';
import { hasPermission } from '../components/permissions/usePermissions';
import { Link, useParams, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useServerData } from '../context/ServerDataContext';
import { useToast } from '../components/UI';
import { formatDate, fmtPoints } from '../utils';
import PostCard from '../components/PostCard';
import SkinViewer from '../components/SkinViewer';

export default function Profile() {
  const { username: paramUsername } = useParams();
  const navigate = useNavigate();
  const { user: me } = useAuth();
  const { showToast } = useToast();

  // SSR：服务端已预取这个成员的资料与最近发布（lib/prefetch/content.js 的 key = profileUser / profilePosts）。
  // 预取数据只对「当前 URL 的那个 username」有效：SPA 内部切到别人的主页时必须丢弃，
  // 否则会跳过请求、继续显示上一个人的资料（与 PostDetail.jsx 判断 postDetail.post.id 同理）。
  // 这里只读 context，不碰 window/document/localStorage，服务端与客户端首次渲染结果一致。
  const seededRaw = useServerData('profileUser');
  const seededUser = seededRaw && seededRaw.user && String(seededRaw.user.username) === String(paramUsername)
    ? seededRaw
    : null;
  const seededPosts = useServerData('profilePosts');
  const seededOk = !!seededUser;
  const profileSeeded = useRef(seededOk);          // 预取资料只在首屏消费一次
  // 已经拿到发帖列表的成员：预取的 username 直接记账，避免 hydrate 后再请求一次
  const postsLoadedFor = useRef(seededOk ? String(seededUser.user.username) : null);

  const [profile, setProfile] = useState(seededOk ? seededUser : null);
  const [posts, setPosts] = useState(seededOk && Array.isArray(seededPosts) ? seededPosts : []);
  const [loading, setLoading] = useState(!seededOk);
  const [notFound, setNotFound] = useState(false);
  const [followStatus, setFollowStatus] = useState({ following: false, followers: 0, followingCount: 0 });
  const [followBusy, setFollowBusy] = useState(false);
  const [generation, setGeneration] = useState(null);

  // 加载用户代系
  useEffect(() => {
    if (!profile) { setGeneration(null); return; }
    const uid = profile.user.id;
    if (!uid) return;
    api.get(`/api/generations/user/${uid}`)
      .then(d => setGeneration(d.generation || null))
      .catch(() => setGeneration(null));
  }, [profile]);

  const isSelf = !paramUsername || (me && me.username === paramUsername);

  const fetchProfile = useCallback(async () => {
    setLoading(true);
    try {
      if (isSelf) {
        if (!me) {
          navigate('/login?redirect=/profile');
          return;
        }
        const data = await api.get('/api/auth/me');
        setProfile({ user: data });
      } else {
        const data = await api.get(`/api/auth/user/${paramUsername}`);
        setProfile(data);
      }
    } catch (e) {
      if (e.status === 404) setNotFound(true);
    } finally {
      setLoading(false);
    }
  }, [isSelf, paramUsername, me, navigate]);

  useEffect(() => {
    // 首屏已由服务端预取：跳过这一次请求；之后（切换成员 / 自身主页 / 重新进入）照常拉取
    if (profileSeeded.current) { profileSeeded.current = false; return; }
    fetchProfile();
  }, [fetchProfile]);

  useEffect(() => {
    if (!profile) return;
    const username = String(profile.user.username);
    if (postsLoadedFor.current === username) return;   // 这个成员的发帖已由预取或上次请求拿到
    postsLoadedFor.current = username;
    api.get(`/api/posts?author=${username}&limit=5`)
      .then(data => setPosts(data.posts || []))
      .catch(() => {});
  }, [profile]);

  // 加载关注状态（含自己主页，展示粉丝量）
  useEffect(() => {
    if (!profile || !me) return;
    api.get(`/api/favorites/users/${profile.user.id}/status`)
      .then(d => setFollowStatus({ following: !!d.following, followers: d.followers || 0, followingCount: d.followingCount || 0 }))
      .catch(() => {});
  }, [profile, me]);

  const toggleFollow = async () => {
    if (!me) { navigate('/login?redirect=/profile'); return; }
    if (followBusy) return;
    setFollowBusy(true);
    try {
      const data = await api.post(`/api/favorites/users/${profile.user.id}`);
      setFollowStatus(s => ({ ...s, following: !!data.following, followers: Math.max(0, s.followers + (data.following ? 1 : -1)) }));
      showToast(data.following ? '关注成功' : '已取消关注', 'success');
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
    } finally {
      setFollowBusy(false);
    }
  };

  if (loading) return <div className="loading"><div className="spinner" />加载中...</div>;
  if (notFound || !profile) {
    return <div className="empty-state"><p>用户不存在</p></div>;
  }

  const u = profile.user;

  return (
    <div className="fade-in-up">
      {/* 用户信息卡 */}
      <div className="card" style={{ position: 'relative', overflow: 'hidden', padding: 0, border: 'none', boxShadow: 'var(--shadow-lg)' }}>
        {/* 封面：高度由 CSS .profile-cover 控制（桌面 240px / 移动端 180px） */}
        <div
          className="profile-cover"
          style={{
            backgroundImage: u.cover
              ? `url(${u.cover})`
              : 'linear-gradient(135deg, #004AAD 0%, #0066cc 100%)'
          }}
        />

        {/* 用户皮肤模型：独立浮层（absolute 定位，位置/尺寸由 CSS .profile-skin-float 控制：桌面骑跨封面底部、移动端移入封面内避让内容） */}
        {u.skin_path && (
          <div className="profile-skin-float">
            <SkinViewer skin={u.skin_path} width={248} height={165} autoRotate={false} animation="random" animationSpeed={0.6} zoom="auto" name={u.game_id || u.username} />
          </div>
        )}
        <div style={{ padding: '0 24px 24px', position: 'relative', zIndex: 1 }}>
          {/* 头像与昵称：骑跨封面与内容分界线（同加入模型前布局），zIndex 提升避免被封面遮挡 */}
          <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, marginTop: -48 }}>
            <img
              src={u.avatar || '/images/default-avatar.png'}
              alt="头像"
              style={{
                width: 96,
                height: 96,
                borderRadius: '50%',
                objectFit: 'cover',
                border: '4px solid var(--card)',
                boxShadow: 'var(--shadow)',
                flexShrink: 0
              }}
            />
            <div style={{ flex: 1, minWidth: 0, paddingBottom: 2 }}>
              <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <h1 style={{ fontSize: 24, fontWeight: 800 }}>{u.nickname || u.username}</h1>
                {u.title_name && (
                  <span className="badge" style={{ background: `${u.title_color || 'var(--primary)'}22`, color: u.title_color || 'var(--primary)' }}>
                    {u.title_name}
                  </span>
                )}
                {hasPermission(u, 'admin.enter') && <span className="badge badge-warning">管理员</span>}
                {generation && (
                  <span className="badge" style={{ background: `${generation.color || 'var(--primary)'}22`, color: generation.color || 'var(--primary)', border: `1px solid ${generation.color || 'var(--primary)'}44` }}>
                    {generation.name}代
                  </span>
                )}
              </div>
              <div className="text-secondary" style={{ fontSize: 13, marginTop: 2 }}>
                @{u.username} · 加入于 {formatDate(u.created_at, false)} · 粉丝 {followStatus.followers}
              </div>
              {/* 操作按钮并入昵称下方，右侧留空给皮肤模型浮层（避免被 canvas 遮挡） */}
              {isSelf ? (
                <div className="flex" style={{ gap: 8, marginTop: 8 }}>
                  {hasPermission(u, 'admin.enter') && (
                    <Link to="/admin" className="btn btn-primary btn-sm">管理后台</Link>
                  )}
                  <Link to="/settings" className="btn btn-secondary btn-sm">编辑资料</Link>
                </div>
              ) : (
                <div className="flex" style={{ gap: 8, marginTop: 8 }}>
                  <button className={`btn btn-sm ${followStatus.following ? 'btn-secondary' : 'btn-primary'}`} onClick={toggleFollow} disabled={followBusy}>
                    {followStatus.following ? '已关注' : '关注'}
                  </button>
                  <Link to={`/chat/${profile.user.id}`} className="btn btn-secondary btn-sm">私聊</Link>
                </div>
              )}
            </div>
          </div>

          {/* 统计 */}
          <div className="grid grid-4" style={{ gap: 12, marginTop: 20 }}>
            {[
              { label: '贡献点', value: fmtPoints(u.contribution ?? 0) },
              { label: '帖子', value: u.posts_count ?? 0 },
              { label: '评论', value: u.comments_count ?? 0 },
              { label: '获赞', value: u.likes_count ?? 0 }
            ].map(s => (
              <div key={s.label} className="card" style={{ padding: '14px 8px', textAlign: 'center' }}>
                <div style={{ fontSize: 24, fontWeight: 800, color: 'var(--primary)' }}>{s.value}</div>
                <div className="text-secondary" style={{ fontSize: 12 }}>{s.label}</div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* 个人快捷入口 */}
      {isSelf && (
        <div className="grid grid-4" style={{ gap: 12, margin: '16px 0' }}>
          {[
            { to: '/checkin', label: '每日签到', icon: 'M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z' },
            { to: '/claims', label: '贡献点申报', icon: 'M12 8c-1.657 0-3 .895-3 2s1.343 2 3 2 3 .895 3 2-1.343 2-3 2m0-8c1.11 0 2.08.402 2.599 1M12 8V7m0 1v8m0 0v1m0-1c-1.11 0-2.08-.402-2.599-1M21 12a9 9 0 11-18 0 9 9 0 0118 0z' },
            { to: '/inventory', label: '我的库存', icon: 'M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10M4 7v10l8 4' },
            { to: '/notifications', label: '我的通知', icon: 'M15 17h5l-1.405-1.405A2.032 2.032 0 0118 14.158V11a6.002 6.002 0 00-4-5.659V5a2 2 0 10-4 0v.341C7.67 6.165 6 8.388 6 11v3.159c0 .538-.214 1.055-.595 1.436L4 17h5m6 0v1a3 3 0 11-6 0v-1m6 0H9' }
          ].map(s => (
            <Link key={s.to} to={s.to} className="card card-hover" style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '14px 16px', textDecoration: 'none' }}>
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="var(--primary)" strokeWidth="1.8">
                <path strokeLinecap="round" strokeLinejoin="round" d={s.icon} />
              </svg>
              <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text)' }}>{s.label}</span>
            </Link>
          ))}
        </div>
      )}

      {/* 用户帖子 */}
      <div className="section-head" style={{ marginTop: 24, paddingTop: 4 }}>
        <h2 className="section-title">{isSelf ? '我的发布' : `${u.nickname || u.username} 的发布`}</h2>
      </div>
      {posts.length === 0 ? (
        <div className="empty-state"><p>暂无发布内容</p></div>
      ) : (
        <div className="flex-col" style={{ gap: 16 }}>
          {posts.map(p => <PostCard key={p.id} post={p} />)}
        </div>
      )}
    </div>
  );
}
