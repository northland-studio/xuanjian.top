import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, uploadImage, uploadProjection, getToken } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import TeamAdmin from '../components/TeamAdmin';
import ContributionConversionPanel from '../components/ContributionConversionPanel';
import ExpressIndexAdmin from '../components/ExpressIndexAdmin';
import OAuthAdminPanel from '../components/OAuthAdminPanel';
import PayAdminPanel from '../components/PayAdminPanel';
import TitleGrantPanel from '../components/TitleGrantPanel';
import WikiAdminPanel from '../components/WikiAdminPanel';
import MarketAdminPanel from '../components/MarketAdminPanel';
import RagAdminPanel from '../components/RagAdminPanel';
import PackAdminPanel from '../components/PackAdminPanel';
import SubmissionsAdminPanel from '../components/SubmissionsAdminPanel';
import LiveAdminPanel from '../components/LiveAdminPanel';
import GisAdminPanel from '../components/GisAdminPanel';
import ContributionAdjustPanel from '../components/ContributionAdjustPanel';
import PushAdminPanel from '../components/PushAdminPanel';
import ProjectionAdminPanel from '../components/ProjectionAdminPanel';
import SharedAccountsAdminPanel from '../components/SharedAccountsAdminPanel';
import { formatDate } from '../utils';
import PermissionCenter from '../components/permissions/PermissionCenter';
import UserPermissionTrace from '../components/permissions/UserPermissionTrace';
import { canEnterAdmin, canSeeAdminTab, hasPermission, isAdmin, isSuperAdmin } from '../components/permissions/usePermissions';

const TABS = [
  { key: 'dashboard', label: '数据看板' },
  { key: 'banners', label: '轮播图管理' },
  { key: 'users', label: '用户管理' },
  { key: 'push', label: 'WebPush 订阅' },
  { key: 'posts', label: '内容管理' },
  { key: 'wiki', label: 'Wiki 管理' },
  { key: 'announcements', label: '公告管理' },
  { key: 'shop', label: '商城管理' },
  { key: 'claims', label: '申报审核' },
  { key: 'tasks', label: '任务管理' },
  { key: 'logs', label: '贡献点日志' },
  { key: 'contrib', label: '贡献点调整' },
  { key: 'discipline', label: '处分管理' },
  { key: 'generations', label: '代系管理' },
  { key: 'grant', label: '头衔给予' },
  { key: 'verify', label: '核销商品' },
  { key: 'donation', label: '捐赠墙/公账' },
  { key: 'paygate', label: '支付对接/兑换' },
  { key: 'paylink', label: '缴费单/链接' },
  { key: 'pay', label: '支付管理' },
  { key: 'market', label: '集市管理' },
  { key: 'conv', label: '换服折算' },
  { key: 'express', label: '股市参数' },
  { key: 'oauth', label: 'OAuth 应用' },
  { key: 'rag', label: '玄剑姬 AI' },
  { key: 'bubbles', label: '聊天气泡' },
  { key: 'stickers', label: '公共表情包' },
  { key: 'mod', label: '模组管理' },
  { key: 'packs', label: '整合包管理' },
  { key: 'projections', label: '投影管理' },
  { key: 'shared', label: '共享号管理' },
  { key: 'submissions', label: '投稿管理' },
  { key: 'live', label: '直播间管理' },
  { key: 'gis', label: 'GIS 管理' },
  { key: 'team', label: '队伍配置' },
  { key: 'permissions', label: '权限中心' }
];

/** 侧边栏分组：把 18 个页面按职能归类，避免一排按钮挤成一团 */
const TAB_GROUPS = [
  { group: '概览', keys: ['dashboard'] },
  { group: '成员', keys: ['users', 'push', 'shared', 'discipline', 'generations', 'grant', 'team', 'permissions'] },
  { group: '内容', keys: ['posts', 'wiki', 'announcements', 'banners', 'packs', 'projections', 'submissions', 'live'] },
  { group: '地图', keys: ['gis'] },
  { group: '经济', keys: ['market', 'shop', 'logs', 'contrib', 'claims', 'tasks', 'verify', 'donation', 'conv', 'express', 'oauth'] },
  { group: '接入', keys: ['paygate', 'paylink', 'pay', 'mod'] },
  { group: '智能', keys: ['rag'] },
  { group: '聊天', keys: ['bubbles', 'stickers'] }
];

const TAB_LABELS = Object.fromEntries(TABS.map(t => [t.key, t.label]));
const ALL_TAB_KEYS = TABS.map(t => t.key);
const LAST_TAB_KEY = 'admin_last_tab';

const LEVEL_NAMES = { 0: '成员', 1: '管理员', 2: '超级管理员' };

export default function Admin() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [tab, setTab] = useState(() => {
    // 优先级：URL hash > 上次访问 > 默认
    const h = window.location.hash.replace(/^#/, '');
    if (h) {
      if (h.includes('mod-servers') || h === 'mod') return 'mod';
      if (ALL_TAB_KEYS.includes(h)) return h;
      // 支持子页深链：#wiki/review → wiki 分组（子页由组件自己解析）
      const base = h.split('/')[0];
      if (ALL_TAB_KEYS.includes(base)) return base;
    }
    try {
      const last = localStorage.getItem(LAST_TAB_KEY);
      if (last && ALL_TAB_KEYS.includes(last)) return last;
    } catch { /* 私密模式忽略 */ }
    return 'dashboard';
  });
  const [filter, setFilter] = useState('');
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // 切换页面：同步 URL hash（支持 /admin#donation 深链与浏览器前进后退）+ 记住上次
  const selectTab = useCallback((key) => {
    setTab(key);
    setSidebarOpen(false);
    try { localStorage.setItem(LAST_TAB_KEY, key); } catch { /* 忽略 */ }
    if (window.location.hash !== `#${key}`) {
      window.history.replaceState(null, '', `#${key}`);
    }
  }, []);

  useEffect(() => {
    const onHash = () => {
      const h = window.location.hash.replace(/^#/, '');
      if (!h) return;
      if (ALL_TAB_KEYS.includes(h)) return setTab(h);
      const base = h.split('/')[0];
      if (ALL_TAB_KEYS.includes(base)) setTab(base);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // 后台入口：持有 admin.enter 权限（管理员 / 超管角色，或自定义角色授予）
  useEffect(() => {
    if (!user) { navigate('/login?redirect=/admin'); return; }
    if (!canEnterAdmin(user)) {
      showToast('没有管理权限', 'error');
      navigate('/');
    }
  }, [user, navigate, showToast]);

  // 权限门控：当前页签不可见时回退到第一个可见页签（前端只是体验，后端独立鉴权）
  useEffect(() => {
    if (!user || !canEnterAdmin(user)) return;
    if (!canSeeAdminTab(user, tab)) {
      const first = ALL_TAB_KEYS.find(k => canSeeAdminTab(user, k));
      if (first) selectTab(first);
    }
  }, [user, tab, selectTab]);

  if (!user || !canEnterAdmin(user)) {
    return <div className="loading"><div className="spinner" /></div>;
  }

  // 关键词过滤：命中标签或分组名即保留
  const kw = filter.trim().toLowerCase();
  const groups = TAB_GROUPS
    .map(g => ({
      ...g,
      items: g.keys
        .filter(k => canSeeAdminTab(user, k))
        .filter(k => !kw || TAB_LABELS[k].toLowerCase().includes(kw) || g.group.toLowerCase().includes(kw)),
    }))
    .filter(g => g.items.length > 0);
  const noMatch = kw && groups.length === 0;

  return (
    <div className="fade-in-up">
      <div className="page-banner" style={{ backgroundImage: 'linear-gradient(rgba(0,0,0,0.5), rgba(0,0,0,0.5)), url(/1.png?v=20260806)' }}>
        <div className="page-banner-content">
          <h1>管理后台</h1>
          <p>站点内容与配置管理</p>
        </div>
      </div>

      <div className="admin-layout">
        {/* 侧边栏 */}
        <aside className={`admin-side ${sidebarOpen ? 'open' : ''}`}>
          <div className="admin-side-search">
            <input
              className="input"
              placeholder="搜索功能，如「气泡」"
              value={filter}
              onChange={e => setFilter(e.target.value)}
            />
          </div>
          <nav className="admin-side-nav">
            {noMatch && <p className="admin-side-empty">没有匹配的功能</p>}
            {groups.map(g => (
              <div key={g.group} className="admin-side-group">
                <div className="admin-side-group-title">{g.group}</div>
                {g.items.map(k => (
                  <button
                    key={k}
                    className={`admin-side-item ${tab === k ? 'active' : ''}`}
                    onClick={() => selectTab(k)}
                  >
                    {TAB_LABELS[k]}
                  </button>
                ))}
              </div>
            ))}
          </nav>
        </aside>

        {/* 内容区 */}
        <div className="admin-content">
          <button className="admin-side-toggle btn btn-secondary btn-sm" onClick={() => setSidebarOpen(o => !o)}>
            {sidebarOpen ? '收起菜单' : '功能菜单'}
          </button>

          {tab === 'dashboard' && <Dashboard showToast={showToast} />}
          {tab === 'banners' && <BannerManager showToast={showToast} />}
          {tab === 'users' && <UserManager showToast={showToast} isSuper={isSuperAdmin(user)} />}
          {tab === 'push' && <PushAdminPanel showToast={showToast} />}
          {tab === 'posts' && <PostManager showToast={showToast} />}
          {tab === 'wiki' && <WikiAdminPanel />}
          {tab === 'announcements' && <AnnouncementManager showToast={showToast} />}
          {tab === 'shop' && <ShopManager showToast={showToast} />}
          {tab === 'claims' && <ClaimReview showToast={showToast} />}
          {tab === 'tasks' && <TaskManager showToast={showToast} />}
          {tab === 'logs' && <ContributionLogs showToast={showToast} />}
          {tab === 'contrib' && <ContributionAdjustPanel showToast={showToast} />}
          {tab === 'discipline' && <DisciplineManager showToast={showToast} />}
          {tab === 'generations' && <GenerationManager showToast={showToast} />}
          {tab === 'grant' && <TitleGrantPanel />}
          {tab === 'verify' && <VerifyManager showToast={showToast} />}
          {tab === 'donation' && <DonationManager showToast={showToast} />}
          {tab === 'paygate' && <PaygateManager showToast={showToast} />}
          {tab === 'paylink' && <PayLinkManager showToast={showToast} />}
          {tab === 'pay' && <PayAdminPanel />}
          {tab === 'market' && <MarketAdminPanel />}
        {tab === 'conv' && <ContributionConversionPanel showToast={showToast} isAdmin={isAdmin(user)} />}
        {tab === 'express' && <ExpressIndexAdmin showToast={showToast} />}
        {tab === 'oauth' && <OAuthAdminPanel showToast={showToast} isAdmin={isAdmin(user)} />}
          {tab === 'bubbles' && <BubbleManager showToast={showToast} />}
          {tab === 'stickers' && <StickerManager showToast={showToast} />}
          {tab === 'mod' && <ModServerManager showToast={showToast} />}
          {tab === 'packs' && <PackAdminPanel />}
          {tab === 'projections' && <ProjectionAdminPanel showToast={showToast} />}
        {tab === 'shared' && <SharedAccountsAdminPanel showToast={showToast} />}
          {tab === 'submissions' && <SubmissionsAdminPanel />}
          {tab === 'live' && <LiveAdminPanel showToast={showToast} />}
          {tab === 'gis' && <GisAdminPanel showToast={showToast} />}
          {tab === 'team' && <TeamAdmin showToast={showToast} />}
          {tab === 'rag' && <RagAdminPanel showToast={showToast} isSuper={isSuperAdmin(user)} />}
          {tab === 'permissions' && <PermissionCenter />}
        </div>
      </div>
    </div>
  );
}

/* ============ 轮播图管理 ============ */
function BannerManager({ showToast }) {
  const [banners, setBanners] = useState([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null=新增, {} 表示编辑中
  const [form, setForm] = useState({ title: '', subtitle: '', image: '', link: '', sort_order: 0, is_active: true });
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const fileInput = useRef(null);

  const fetchBanners = () => {
    setLoading(true);
    api.get('/api/banners/all')
      .then(data => setBanners(data.banners || []))
      .catch(() => setBanners([]))
      .finally(() => setLoading(false));
  };

  useEffect(fetchBanners, []);

  const startCreate = () => {
    setEditing({});
    setForm({ title: '', subtitle: '', image: '', link: '', sort_order: banners.length + 1, is_active: true });
  };

  const startEdit = (b) => {
    setEditing(b);
    setForm({ title: b.title || '', subtitle: b.subtitle || '', image: b.image || '', link: b.link || '', sort_order: b.sort_order || 0, is_active: !!b.is_active });
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress(0);
    try {
      const url = await uploadImage(file, p => setUploadProgress(p));
      setForm(f => ({ ...f, image: url }));
      showToast('图片上传成功', 'success');
    } catch (err) {
      showToast(err.message || '上传失败', 'error');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const save = async () => {
    if (!form.image) { showToast('请上传轮播图片', 'error'); return; }
    const body = { ...form, sort_order: parseInt(form.sort_order) || 0 };
    try {
      if (editing && editing.id) {
        await api.put(`/api/banners/${editing.id}`, body);
        showToast('轮播图更新成功', 'success');
      } else {
        await api.post('/api/banners', body);
        showToast('轮播图创建成功', 'success');
      }
      setEditing(null);
      fetchBanners();
    } catch (e) {
      showToast(e.message || '保存失败', 'error');
    }
  };

  const remove = async (id) => {
    if (!confirm('确定删除该轮播图？')) return;
    try {
      await api.delete(`/api/banners/${id}`);
      showToast('删除成功', 'success');
      fetchBanners();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  return (
    <div>
      <div className="flex-between mb-3">
        <p className="text-secondary" style={{ fontSize: 14 }}>首页轮播图配置，支持上传图片、填写标题与跳转链接</p>
        <button className="btn btn-primary btn-sm" onClick={startCreate}>+ 新增轮播图</button>
      </div>

      {/* 新增/编辑表单 */}
      {editing !== null && (
        <div className="card mb-4" style={{ padding: 24 }}>
          <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{editing.id ? '编辑轮播图' : '新增轮播图'}</h3>
          <div className="grid grid-2" style={{ gap: 16 }}>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">标题</label>
              <input className="form-input" value={form.title} onChange={e => setForm(f => ({ ...f, title: e.target.value }))} placeholder="轮播标题" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">副标题</label>
              <input className="form-input" value={form.subtitle} onChange={e => setForm(f => ({ ...f, subtitle: e.target.value }))} placeholder="一句话副标题" />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">跳转链接</label>
              <input className="form-input" value={form.link} onChange={e => setForm(f => ({ ...f, link: e.target.value }))} placeholder="/forum 或 https://..." />
            </div>
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">排序（数字越小越靠前）</label>
              <input type="number" className="form-input" value={form.sort_order} onChange={e => setForm(f => ({ ...f, sort_order: e.target.value }))} />
            </div>
          </div>
          <div className="form-group mt-4">
            <label className="form-label">轮播图片</label>
            <input ref={fileInput} type="file" accept="image/*" hidden onChange={handleUpload} />
            <div className="flex" style={{ gap: 12, alignItems: 'center' }}>
              {form.image ? (
                <img src={form.image} alt="预览" style={{ width: 160, height: 90, objectFit: 'cover', borderRadius: 10, border: '1px solid var(--border)' }} />
              ) : (
                <div className="flex-center" style={{ width: 160, height: 90, background: 'var(--input-bg)', borderRadius: 10, color: 'var(--text-secondary)', fontSize: 13 }}>暂无图片</div>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current.click()} disabled={uploading}>
                {uploading ? '上传中...' : (form.image ? '更换图片' : '上传图片')}
              </button>
              <label className="flex" style={{ gap: 6, alignItems: 'center', fontSize: 14, cursor: 'pointer', marginLeft: 8 }}>
                <input type="checkbox" checked={form.is_active} onChange={e => setForm(f => ({ ...f, is_active: e.target.checked }))} style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} />
                启用
              </label>
            </div>
            <p className="text-secondary" style={{ fontSize: 12, marginTop: 8 }}>也可以直接填写已有图片地址（如 /2.png、/3.png、/4.png、/7.png）</p>
          </div>
          <div className="flex" style={{ gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
            <button className="btn btn-secondary" onClick={() => setEditing(null)}>取消</button>
            <button className="btn btn-primary" onClick={save}>保存</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : banners.length === 0 ? (
        <div className="empty-state"><p>暂无轮播图</p></div>
      ) : (
        <div className="flex-col" style={{ gap: 12 }}>
          {banners.map(b => (
            <div key={b.id} className="card flex" style={{ padding: 14, gap: 16, alignItems: 'center' }}>
              <img src={b.image} alt={b.title} style={{ width: 120, height: 68, objectFit: 'cover', borderRadius: 8, flexShrink: 0 }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700 }}>{b.title || '(无标题)'}</span>
                  {b.is_active ? <span className="badge badge-success">启用</span> : <span className="badge badge-gray">停用</span>}
                  <span className="text-secondary" style={{ fontSize: 12 }}>排序 {b.sort_order}</span>
                </div>
                {b.subtitle && <div className="text-secondary" style={{ fontSize: 13, marginTop: 2 }}>{b.subtitle}</div>}
                {b.link && <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>链接：{b.link}</div>}
              </div>
              <div className="flex" style={{ gap: 8 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => startEdit(b)}>编辑</button>
                <button className="btn btn-danger btn-sm" onClick={() => remove(b.id)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 用户管理 ============ */
function UserManager({ showToast, isSuper }) {
  const [users, setUsers] = useState([]);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [generations, setGenerations] = useState([]);
  const [roles, setRoles] = useState([]);
  const [traceUserId, setTraceUserId] = useState(null);

  // 角色下拉：/api/permissions/roles（只读权限 admin.permissions.view 即可）
  useEffect(() => {
    api.get('/api/permissions/roles?status=ACTIVE&limit=100')
      .then(d => setRoles(Array.isArray(d.items) ? d.items : []))
      .catch(() => setRoles([]));
  }, []);

  const fetchUsers = (p, kw) => {
    setLoading(true);
    const params = new URLSearchParams({ page: p, limit: 20 });
    if (kw) params.set('search', kw);
    api.get(`/api/admin/users?${params}`)
      .then(data => { setUsers(data.users || []); setTotalPages(data.totalPages || 1); })
      .catch(() => {})
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchUsers(1, ''); }, []);

  // 加载代系列表（下拉选项）
  useEffect(() => {
    api.get('/api/generations')
      .then(d => setGenerations(d.generations || []))
      .catch(() => {});
  }, []);

  // 角色（单角色）：PUT /api/admin/users/:id/role { role_key }；传空表示清空角色
  const setRole = async (id, roleKey) => {
    const hit = roles.find(r => r.key === roleKey);
    const label = hit ? hit.name : (roleKey || '清空角色（成员）');
    if (!confirm(`确定将该用户的角色设为「${label}」？`)) { fetchUsers(page, search); return; }
    try {
      await api.put(`/api/admin/users/${id}/role`, { role_key: roleKey || null });
      showToast('角色已更新（权限实时生效）', 'success');
      fetchUsers(page, search);
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
      fetchUsers(page, search);
    }
  };

  // 账号来源：guild（公会成员，LV0 保留 GIS 基础权限）/ external（外会，LV0 无基础权限）
  const setOrigin = async (id, origin) => {
    const label = origin === 'external' ? '外会（仅论坛发帖/评论/看 Wiki）' : '公会成员（保留 GIS 基础权限）';
    if (!confirm(`确定把该账号设为「${label}」？`)) { fetchUsers(page, search); return; }
    try {
      await api.put(`/api/admin/users/${id}`, { account_origin: origin });
      showToast('账号来源已更新', 'success');
      fetchUsers(page, search);
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
      fetchUsers(page, search);
    }
  };

  const setGeneration = async (id, generation) => {    try {
      const val = generation || null; // 空值=恢复自动判定
      await api.put(`/api/generations/user/${id}`, { generation: val });
      showToast(val ? `已设为「${val}」` : '已恢复自动判定', 'success');
      fetchUsers(page, search);
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
    }
  };

  return (
    <div>
      <form className="flex" style={{ gap: 10, marginBottom: 16 }} onSubmit={e => { e.preventDefault(); setPage(1); fetchUsers(1, search.trim()); }}>
        <input className="form-input" placeholder="搜索用户名/昵称/邮箱" value={search} onChange={e => setSearch(e.target.value)} style={{ flex: 1 }} />
        <button className="btn btn-secondary" type="submit">搜索</button>
      </form>
      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {users.map(u => (
            <div key={u.id} className="flex" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', gap: 12, alignItems: 'center' }}>
              <img src={u.avatar || '/images/default-avatar.png'} alt="" style={{ width: 36, height: 36, borderRadius: '50%', objectFit: 'cover' }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{u.nickname || u.username}</span>
                <span className="text-secondary ml-2" style={{ fontSize: 12 }}>@{u.username}</span>
                <span className="badge ml-2" style={{ background: 'rgba(0,74,173,0.12)', color: 'var(--primary)', fontSize: 11 }}>{u.role_name || LEVEL_NAMES[u.level] || '成员'}</span>
                {u.account_origin === 'external' && (
                  <span className="badge ml-2" style={{ background: 'rgba(255,145,0,0.15)', color: '#b26a00', fontSize: 11 }}>外会</span>
                )}
              </div>
              <div className="text-secondary" style={{ fontSize: 12 }}>{u.email || '未绑定邮箱'}</div>
              <button className="btn btn-secondary btn-sm" onClick={() => setTraceUserId(u.id)}>权限溯源</button>
              <select
                className="form-select"
                style={{ width: 96, padding: '6px 8px' }}
                value={u.account_origin || 'guild'}
                title="账号来源：公会成员保留 LV0 的 GIS 基础权限；外会无任何基础权限（仅论坛发帖/评论/看 Wiki）"
                onChange={e => setOrigin(u.id, e.target.value)}
              >
                <option value="guild">公会成员</option>
                <option value="external">外会</option>
              </select>
              {isSuper && (
                <select
                  className="form-select"
                  style={{ width: 150, padding: '6px 8px' }}
                  value={u.role_key || ''}
                  title="用户角色（单角色：一个用户同一时间只属于一个角色）"
                  onChange={e => setRole(u.id, e.target.value)}
                >
                  <option value="">（无角色 · 成员）</option>
                  {roles.map(r => <option key={r.id} value={r.key}>{r.name}</option>)}
                </select>
              )}
              <select
                className="form-select"
                style={{ width: 130, padding: '6px 8px' }}
                value={u.generation || ''}
                onChange={e => setGeneration(u.id, e.target.value)}
              >
                <option value="">自动（{u.generation_display || '未分代'}）</option>
                {generations.map(g => <option key={g.id} value={g.name}>{g.name}</option>)}
              </select>
            </div>
          ))}
        </div>
      )}
      {totalPages > 1 && (
        <div className="flex-center" style={{ gap: 12, marginTop: 16 }}>
          <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => { setPage(page - 1); fetchUsers(page - 1, search); }}>上一页</button>
          <span className="text-secondary" style={{ fontSize: 14 }}>{page}/{totalPages}</span>
          <button className="btn btn-secondary btn-sm" disabled={page >= totalPages} onClick={() => { setPage(page + 1); fetchUsers(page + 1, search); }}>下一页</button>
        </div>
      )}
      {traceUserId && (
        <UserPermissionTrace userId={traceUserId} onClose={() => setTraceUserId(null)} showToast={showToast} />
      )}
    </div>
  );
}

/* ============ 内容管理 ============ */
function PostManager({ showToast }) {
  const [posts, setPosts] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchPosts = () => {
    setLoading(true);
    api.get('/api/admin/posts?limit=50')
      .then(data => setPosts(data.posts || []))
      .catch(() => setPosts([]))
      .finally(() => setLoading(false));
  };

  useEffect(fetchPosts, []);

  const togglePin = async (id, isPinned) => {
    try {
      await api.put(`/api/admin/posts/${id}/pin`, { is_pinned: isPinned ? 0 : 1 });
      showToast(isPinned ? '已取消置顶' : '已置顶', 'success');
      fetchPosts();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  const remove = async (id) => {
    if (!confirm('确定删除该内容？')) return;
    try {
      await api.delete(`/api/posts/${id}`);
      showToast('删除成功', 'success');
      fetchPosts();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  return (
    <div>
      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : posts.length === 0 ? (
        <div className="empty-state"><p>暂无内容</p></div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {posts.map(p => (
            <div key={p.id} className="flex" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', gap: 12, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <span style={{ fontWeight: 600 }}>{p.is_pinned === 1 ? '📌 ' : ''}{p.title}</span>
                <span className="badge ml-2" style={{ fontSize: 11, background: 'rgba(0,74,173,0.12)', color: 'var(--primary)' }}>{p.type}</span>
                <div className="text-secondary" style={{ fontSize: 12 }}>{p.nickname || p.username} · {formatDate(p.created_at)} · {p.views} 浏览</div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={() => togglePin(p.id, p.is_pinned)}>{p.is_pinned === 1 ? '取消置顶' : '置顶'}</button>
              <button className="btn btn-danger btn-sm" onClick={() => remove(p.id)}>删除</button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 公告管理 ============ */
function AnnouncementManager({ showToast }) {
  const [announcements, setAnnouncements] = useState([]);
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [isPopup, setIsPopup] = useState(false);
  const [isActive, setIsActive] = useState(true);
  const [editing, setEditing] = useState(null); // null=新增, {} = 编辑中
  const [loading, setLoading] = useState(true);

  const fetchList = () => {
    setLoading(true);
    api.get('/api/admin/announcements')
      .then(data => setAnnouncements(Array.isArray(data) ? data : (data.announcements || [])))
      .catch(() => setAnnouncements([]))
      .finally(() => setLoading(false));
  };

  useEffect(fetchList, []);

  const resetForm = () => {
    setTitle('');
    setContent('');
    setIsPopup(false);
    setIsActive(true);
    setEditing(null);
  };

  const startEdit = (a) => {
    setEditing(a);
    setTitle(a.title || '');
    setContent(a.content || '');
    setIsPopup(!!a.is_popup);
    setIsActive(!!a.is_active);
  };

  const save = async () => {
    if (!title.trim() || !content.trim()) { showToast('标题和内容不能为空', 'error'); return; }
    const body = { title: title.trim(), content: content.trim(), isPopup, isActive };
    try {
      if (editing && editing.id) {
        await api.put(`/api/admin/announcements/${editing.id}`, body);
        showToast('公告更新成功', 'success');
      } else {
        await api.post('/api/admin/announcements', body);
        showToast('公告发布成功', 'success');
      }
      resetForm();
      fetchList();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  const remove = async (id) => {
    if (!confirm('确定删除该公告？')) return;
    try {
      await api.delete(`/api/admin/announcements/${id}`);
      showToast('删除成功', 'success');
      fetchList();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  return (
    <div className="grid grid-2" style={{ gap: 16, alignItems: 'start' }}>
      <div className="card" style={{ padding: 24 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{editing ? '编辑公告' : '发布公告'}</h3>
        <div className="form-group">
          <label className="form-label">标题</label>
          <input className="form-input" value={title} onChange={e => setTitle(e.target.value)} placeholder="公告标题" />
        </div>
        <div className="form-group">
          <label className="form-label">内容</label>
          <textarea className="form-textarea" value={content} onChange={e => setContent(e.target.value)} placeholder="公告内容（支持多行文本）" style={{ minHeight: 140 }} />
        </div>
        <div className="flex" style={{ gap: 16, marginBottom: 16 }}>
          <label className="flex" style={{ gap: 6, alignItems: 'center', fontSize: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={isPopup} onChange={e => setIsPopup(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} />
            设为弹窗公告
          </label>
          <label className="flex" style={{ gap: 6, alignItems: 'center', fontSize: 14, cursor: 'pointer' }}>
            <input type="checkbox" checked={isActive} onChange={e => setIsActive(e.target.checked)} style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} />
            立即启用
          </label>
        </div>
        <div className="flex" style={{ gap: 10 }}>
          <button className="btn btn-primary btn-block" onClick={save}>{editing ? '保存修改' : '发布公告'}</button>
          {editing && <button className="btn btn-secondary" onClick={resetForm}>取消</button>}
        </div>
      </div>
      <div className="card" style={{ padding: 24 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>已发布公告</h3>
        {loading ? (
          <div className="loading" style={{ padding: 20 }}><div className="spinner" /></div>
        ) : announcements.length === 0 ? (
          <div className="empty-state" style={{ padding: 20 }}><p>暂无公告</p></div>
        ) : (
          <div className="flex-col" style={{ gap: 10 }}>
            {announcements.map(a => (
              <div key={a.id} className="card" style={{ padding: 14, background: 'var(--input-bg)' }}>
                <div className="flex-between mb-1">
                  <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700 }}>{a.title}</span>
                    {a.is_popup ? <span className="badge badge-success">弹窗</span> : <span className="badge badge-gray">普通</span>}
                    {a.is_active ? <span className="badge badge-success">启用</span> : <span className="badge badge-gray">停用</span>}
                  </div>
                  <div className="flex" style={{ gap: 6 }}>
                    <button className="link-btn" onClick={() => startEdit(a)}>编辑</button>
                    <button className="link-btn" style={{ color: 'var(--danger)' }} onClick={() => remove(a.id)}>删除</button>
                  </div>
                </div>
                <div className="text-secondary" style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{a.content}</div>
                <div className="text-secondary" style={{ fontSize: 12, marginTop: 6 }}>{formatDate(a.created_at)}</div>
              </div>
            ))}
          </div>
        )}

        {/* 弹窗历史 */}
        {announcements.some(a => a.is_popup) && (
          <div style={{ marginTop: 24 }}>
            <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>弹窗历史</h3>
            <div className="flex-col" style={{ gap: 10 }}>
              {announcements.filter(a => a.is_popup).map(a => (
                <div key={a.id} className="card" style={{ padding: 14, borderLeft: '3px solid var(--primary)', background: 'var(--input-bg)' }}>
                  <div className="flex-between mb-1">
                    <span style={{ fontWeight: 700 }}>{a.title}</span>
                    <span className="flex" style={{ gap: 6, alignItems: 'center' }}>
                      {a.is_active ? <span className="badge badge-success">启用中</span> : <span className="badge badge-gray">已停用</span>}
                      <span className="text-secondary" style={{ fontSize: 12 }}>发布于 {formatDate(a.created_at)}</span>
                    </span>
                  </div>
                  <div className="text-secondary" style={{ fontSize: 13, lineHeight: 1.6, whiteSpace: 'pre-wrap', wordBreak: 'break-word' }}>{a.content}</div>
                  {a.updated_at && a.updated_at !== a.created_at && (
                    <div className="text-secondary" style={{ fontSize: 12, marginTop: 6 }}>最近修改 {formatDate(a.updated_at)}</div>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/* ============ 商城管理 ============ */
const ITEM_TYPES = [
  { value: 'other', label: '物品' },
  { value: 'title', label: '称号' },
  { value: 'permission', label: '使用权限' }
];

const EMPTY_ITEM = { name: '', description: '', type: 'other', ref_id: '', price: '', image: '', stock: -1, duration_days: '', is_active: true };

function ShopManager({ showToast }) {
  const [items, setItems] = useState([]);
  const [sales, setSales] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(null); // null=列表，{} = 新增
  const [form, setForm] = useState(EMPTY_ITEM);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const [titleOptions, setTitleOptions] = useState([]);   // 称号类型商品要选择的已有称号
  const fileInput = useRef(null);

  const fetchItems = () => {
    setLoading(true);
    Promise.all([
      api.get('/api/shop/admin/items'),
      api.get('/api/shop/admin/sales').catch(() => null),
      api.get('/api/titles/all').then(d => d.titles || []).catch(() => [])
    ]).then(([d, s, t]) => {
      setItems(d.items || []);
      setSales(s);
      setTitleOptions(t);
    }).catch(() => setItems([]))
      .finally(() => setLoading(false));
  };

  useEffect(fetchItems, []);

  const startCreate = () => {
    setEditing({});
    setForm(EMPTY_ITEM);
  };

  const startEdit = (item) => {
    setEditing(item);
    setForm({
      name: item.name || '',
      description: item.description || '',
      type: item.type || 'other',
      ref_id: item.ref_id || '',
      price: item.price ?? '',
      image: item.image || '',
      stock: item.stock ?? -1,
      duration_days: item.duration_days ?? '',
      is_active: !!item.is_active
    });
  };

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress(0);
    try {
      const url = await uploadImage(file, p => setUploadProgress(p));
      setForm(f => ({ ...f, image: url }));
      showToast('图片上传成功', 'success');
    } catch (err) {
      showToast(err.message || '上传失败', 'error');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const save = async () => {
    if (!form.name.trim()) { showToast('请填写商品名称', 'error'); return; }
    if (form.price === '' || Number(form.price) < 0) { showToast('请填写有效价格', 'error'); return; }
    const body = {
      name: form.name.trim(),
      description: form.description,
      type: form.type,
      ref_id: form.type === 'title' && form.ref_id ? parseInt(form.ref_id) : null,
      price: Number(form.price),
      image: form.image,
      stock: form.stock === '' ? -1 : parseInt(form.stock),
      duration_days: form.duration_days === '' ? 0 : parseInt(form.duration_days),
      is_active: form.is_active
    };
    try {
      if (editing && editing.id) {
        await api.put(`/api/shop/items/${editing.id}`, body);
        showToast('商品更新成功', 'success');
      } else {
        await api.post('/api/shop/items', body);
        showToast('商品创建成功', 'success');
      }
      setEditing(null);
      fetchItems();
    } catch (e) {
      showToast(e.message || '保存失败', 'error');
    }
  };

  const remove = async (id) => {
    if (!confirm('确定删除该商品？')) return;
    try {
      await api.delete(`/api/shop/items/${id}`);
      showToast('删除成功', 'success');
      fetchItems();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  if (editing !== null) {
    return (
      <div className="card" style={{ padding: 24 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{editing.id ? '编辑商品' : '新增商品'}</h3>
        <div className="grid grid-2" style={{ gap: 16 }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">名称</label>
            <input className="form-input" value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))} placeholder="商品名称" />
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">类型</label>
            <select className="form-select" value={form.type} onChange={e => setForm(f => ({ ...f, type: e.target.value }))}>
              {ITEM_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          {form.type === 'title' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">已有称号</label>
              <select
                className="form-select"
                value={form.ref_id || ''}
                onChange={e => {
                  const v = e.target.value;
                  const picked = titleOptions.find(t => String(t.id) === String(v));
                  setForm(f => picked
                    ? { ...f, ref_id: v, name: picked.name, description: picked.description || f.description, price: picked.price ?? f.price }
                    : { ...f, ref_id: '' });
                }}
              >
                <option value="">＋ 新建称号（用下面的名称/描述/价格创建）</option>
                {titleOptions.map(t => (
                  <option key={t.id} value={t.id}>
                    #{t.id} {t.name}{t.price ? ` · ${t.price} 点` : ''}{t.in_shop ? '' : '（未在售）'}
                  </option>
                ))}
              </select>
              <p className="text-secondary" style={{ fontSize: 12, marginTop: 4 }}>
                选已有称号＝改名/改价并重新上架；留空＝按下面的名称、描述、价格新建一个称号。商城的「称号」页直接读称号表，所以添加后立刻可见。
              </p>
            </div>
          )}
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">价格（贡献点）</label>
            <input type="number" className="form-input" value={form.price} onChange={e => setForm(f => ({ ...f, price: e.target.value }))} placeholder="0"  step="0.01"/>
          </div>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">库存（-1 为不限量）</label>
            <input type="number" className="form-input" value={form.stock} onChange={e => setForm(f => ({ ...f, stock: e.target.value }))} />
          </div>
          {form.type === 'permission' && (
            <div className="form-group" style={{ marginBottom: 0 }}>
              <label className="form-label">有效期（天数）</label>
              <input type="number" className="form-input" value={form.duration_days} onChange={e => setForm(f => ({ ...f, duration_days: e.target.value }))} placeholder="例如：30" min="1" />
              <p className="text-secondary" style={{ fontSize: 12, marginTop: 4 }}>权限类商品兑换后立即生效，到期自动失效；留空或 0 表示长期有效</p>
            </div>
          )}
        </div>
        <div className="form-group mt-4">
          <label className="form-label">描述</label>
          <textarea className="form-textarea" value={form.description} onChange={e => setForm(f => ({ ...f, description: e.target.value }))} placeholder="商品描述" style={{ minHeight: 80 }} />
        </div>
        <div className="form-group mt-4">
          <label className="form-label">商品图片</label>
          <input ref={fileInput} type="file" accept="image/*" hidden onChange={handleUpload} />
          <div className="flex" style={{ gap: 12, alignItems: 'center' }}>
            {form.image ? (
              <img src={form.image} alt="预览" style={{ width: 120, height: 80, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
            ) : (
              <div className="flex-center" style={{ width: 120, height: 80, background: 'var(--input-bg)', borderRadius: 8, color: 'var(--text-secondary)', fontSize: 12 }}>暂无图片</div>
            )}
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current.click()} disabled={uploading}>
              {uploading ? (uploadProgress !== null ? `上传中 ${uploadProgress}%` : '上传中...') : (form.image ? '更换图片' : '上传图片')}
            </button>
            <label className="flex" style={{ gap: 6, alignItems: 'center', fontSize: 14, cursor: 'pointer', marginLeft: 8 }}>
              <input type="checkbox" checked={form.is_active} onChange={e => setForm(f => ({ ...f, is_active: e.target.checked }))} style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} />
              上架
            </label>
          </div>
        </div>
        <div className="flex" style={{ gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-secondary" onClick={() => setEditing(null)}>取消</button>
          <button className="btn btn-primary" onClick={save}>保存</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      {/* 商品营业额 */}
      {sales && (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <h3 style={{ fontSize: 15, fontWeight: 700, marginBottom: 12 }}>商品营业额</h3>
          <div className="grid grid-3" style={{ gap: 10, marginBottom: 14 }}>
            <div style={{ background: 'var(--input-bg)', borderRadius: 10, padding: '12px 14px' }}>
              <div className="text-secondary" style={{ fontSize: 12 }}>累计营业额</div>
              <div style={{ fontSize: 20, fontWeight: 800, color: 'var(--warning)', marginTop: 2 }}>{fmtPoints(sales.total?.revenue || 0)} <span style={{ fontSize: 12, fontWeight: 400 }}>贡献点</span></div>
            </div>
            <div style={{ background: 'var(--input-bg)', borderRadius: 10, padding: '12px 14px' }}>
              <div className="text-secondary" style={{ fontSize: 12 }}>交易笔数</div>
              <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{sales.total?.transactions || 0}</div>
            </div>
            <div style={{ background: 'var(--input-bg)', borderRadius: 10, padding: '12px 14px' }}>
              <div className="text-secondary" style={{ fontSize: 12 }}>近7天营业额</div>
              <div style={{ fontSize: 20, fontWeight: 800, marginTop: 2 }}>{fmtPoints((sales.daily || []).reduce((s, d) => s + (d.revenue || 0), 0))}</div>
            </div>
          </div>
          {(sales.daily || []).length > 0 && (
            <div className="flex" style={{ gap: 10, flexWrap: 'wrap', marginBottom: 14 }}>
              {sales.daily.map(d => (
                <span key={d.d} className="badge" style={{ fontSize: 12, background: 'rgba(0,74,173,0.1)', color: 'var(--text)' }}>
                  {d.d.slice(5)}：{fmtPoints(d.revenue)} 点
                </span>
              ))}
            </div>
          )}
          {(sales.byItem || []).length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <div className="text-secondary" style={{ fontSize: 12, fontWeight: 600 }}>按商品（累计）</div>
              {sales.byItem.map((b, i) => (
                <div key={i} className="flex-between" style={{ padding: '7px 10px', background: 'var(--input-bg)', borderRadius: 8, fontSize: 13 }}>
                  <span style={{ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.item_name}</span>
                  <span style={{ flexShrink: 0 }}>售出 {b.sold} 件 · <b style={{ color: 'var(--warning)' }}>{fmtPoints(b.revenue)}</b> 点</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      <div className="flex-between mb-3">
        <p className="text-secondary" style={{ fontSize: 14 }}>管理商城商品：上架/下架、库存与价格调整</p>
        <button className="btn btn-primary btn-sm" onClick={startCreate}>+ 新增商品</button>
      </div>
      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : items.length === 0 ? (
        <div className="empty-state"><p>暂无商品</p></div>
      ) : (
        <div className="flex-col" style={{ gap: 10 }}>
          {items.map(item => (
            <div key={item.id} className="card flex" style={{ padding: 14, gap: 14, alignItems: 'center' }}>
              {item.image ? (
                <img src={item.image} alt={item.name} style={{ width: 72, height: 48, objectFit: 'cover', borderRadius: 8, flexShrink: 0 }} />
              ) : (
                <div className="flex-center" style={{ width: 72, height: 48, background: 'var(--input-bg)', borderRadius: 8, fontSize: 20, flexShrink: 0 }}>📦</div>
              )}
              <div style={{ flex: 1, minWidth: 0 }}>
                <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontWeight: 700 }}>{item.name}</span>
                  <span className="badge" style={{ fontSize: 11, background: 'rgba(0,74,173,0.12)', color: 'var(--primary)' }}>{ITEM_TYPES.find(t => t.value === item.type)?.label || item.type}</span>
                  {item.is_active ? <span className="badge badge-success">上架</span> : <span className="badge badge-gray">下架</span>}
                </div>
                <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>
                  {fmtPoints(item.price)} 贡献点 · {item.stock === -1 ? '不限量' : `库存 ${item.stock}`}
                  {item.type === 'permission' ? ` · 有效期 ${item.duration_days || 0} 天` : ''}
                  {item.type === 'title' && item.ref_id ? ` · 称号：${titleOptions.find(t => t.id === item.ref_id)?.name || '#' + item.ref_id}` : item.ref_id ? ` · 关联ID ${item.ref_id}` : ''}
                </div>
                {item.description && <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>{item.description}</div>}
              </div>
              <div className="flex" style={{ gap: 8 }}>
                <button className="btn btn-secondary btn-sm" onClick={() => startEdit(item)}>编辑</button>
                <button className="btn btn-danger btn-sm" onClick={() => remove(item.id)}>删除</button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 申报审核 ============ */
const CLAIM_STATUS = {
  pending: { label: '待审核', color: '#f59e0b' },
  approved: { label: '已通过', color: '#10b981' },
  rejected: { label: '已拒绝', color: '#ef4444' }
};

function ClaimReview({ showToast }) {
  const [status, setStatus] = useState('pending');
  const [claims, setClaims] = useState([]);
  const [notes, setNotes] = useState({});
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(null);

  const fetchClaims = (s) => {
    setLoading(true);
    api.get(`/api/claims?status=${s}&limit=50`)
      .then(data => setClaims(data.claims || []))
      .catch(() => setClaims([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchClaims(status); }, [status]);

  const review = async (id, result) => {
    if (!confirm(`确定${result === 'approved' ? '通过' : '拒绝'}该申报？`)) return;
    setSubmitting(id);
    try {
      await api.put(`/api/claims/${id}/review`, { status: result, reviewNote: (notes[id] || '').trim() });
      showToast('审核完成', 'success');
      fetchClaims(status);
    } catch (e) {
      showToast(e.message || '审核失败', 'error');
    } finally {
      setSubmitting(null);
    }
  };

  return (
    <div>
      <div className="flex" style={{ gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        {Object.entries(CLAIM_STATUS).map(([k, v]) => (
          <button key={k} className={`btn ${status === k ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setStatus(k)}>{v.label}</button>
        ))}
      </div>

      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : claims.length === 0 ? (
        <div className="empty-state"><p>暂无{CLAIM_STATUS[status].label}的申报</p></div>
      ) : (
        <div className="flex-col" style={{ gap: 12 }}>
          {claims.map(c => (
            <div key={c.id} className="card" style={{ padding: 18 }}>
              <div className="flex-between mb-2" style={{ flexWrap: 'wrap', gap: 8 }}>
                <div className="flex" style={{ gap: 10, alignItems: 'center' }}>
                  <img src={c.avatar || '/images/default-avatar.png'} alt="" style={{ width: 34, height: 34, borderRadius: '50%', objectFit: 'cover' }} />
                  <div>
                    <span style={{ fontWeight: 600 }}>{c.nickname || c.username}</span>
                    <span className="text-secondary ml-1" style={{ fontSize: 12 }}>@{c.username}</span>
                  </div>
                  <span className="badge" style={{ fontSize: 12, background: `${CLAIM_STATUS[c.status]?.color || '#888'}1a`, color: CLAIM_STATUS[c.status]?.color || '#888' }}>
                    {CLAIM_STATUS[c.status]?.label || c.status}
                  </span>
                </div>
                <div className="flex" style={{ gap: 14, alignItems: 'center' }}>
                  <span style={{ fontSize: 18, fontWeight: 800, color: '#f59e0b' }}>+{fmtPoints(c.amount)} <span style={{ fontSize: 12, fontWeight: 400 }}>贡献点</span></span>
                  <span className="text-secondary" style={{ fontSize: 12 }}>{formatDate(c.created_at)}</span>
                </div>
              </div>

              <p className="text-secondary" style={{ fontSize: 14, lineHeight: 1.6, marginBottom: 12 }}>{c.reason}</p>

              {c.evidenceImages && c.evidenceImages.length > 0 && (
                <div className="flex" style={{ gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
                  {c.evidenceImages.map((img, i) => (
                    <img key={i} src={img} alt="证据" style={{ width: 90, height: 68, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)', cursor: 'zoom-in' }} onClick={() => window.open(img, '_blank')} />
                  ))}
                </div>
              )}

              {c.review_note && (
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 10, background: 'var(--input-bg)', padding: '8px 12px', borderRadius: 8 }}>
                  审核备注：{c.review_note}
                </div>
              )}

              {status === 'pending' && (
                <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <input
                    className="form-input"
                    placeholder="审核备注（可选）"
                    value={notes[c.id] || ''}
                    onChange={e => setNotes(n => ({ ...n, [c.id]: e.target.value }))}
                    style={{ flex: 1, minWidth: 160 }}
                  />
                  <button className="btn btn-success btn-sm" style={{ background: '#10b981' }} disabled={submitting === c.id} onClick={() => review(c.id, 'approved')}>
                    通过
                  </button>
                  <button className="btn btn-danger btn-sm" disabled={submitting === c.id} onClick={() => review(c.id, 'rejected')}>
                    拒绝
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 数据看板 ============ */
function Dashboard({ showToast }) {
  const [data, setData] = useState(null);

  useEffect(() => {
    api.get('/api/admin/dashboard')
      .then(setData)
      .catch(() => showToast('看板数据加载失败', 'error'));
  }, [showToast]);

  if (!data) return <div className="loading"><div className="spinner" />加载中...</div>;

  const maxFlow = Math.max(...data.contributionFlow.map(d => Math.abs(d.amount)), 1);
  const maxUsers = Math.max(...data.userGrowth.map(d => d.count), 1);
  const maxViews = Math.max(...data.viewsTrend.map(d => d.pv), 1);
  const TYPE_NAMES = { claim: '申报', task: '任务', transfer_in: '转入', transfer_out: '转出', purchase: '消费', reward: '签到', admin: '管理调整', exchange: '外站兑换', payment: '缴费单', donation: '捐赠奖励', bubble: '聊天气泡' };

  // 补全近7天浏览量（无访问的天补 0）
  const viewsByDate = {};
  (data.viewsTrend || []).forEach(d => { viewsByDate[d.date] = d.pv; });
  const viewsTrend7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    const pad = n => String(n).padStart(2, '0');
    const key = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
    return { date: key, pv: viewsByDate[key] || 0 };
  });

  return (
    <div>
      <div className="grid grid-4" style={{ gap: 12, marginBottom: 20 }}>
        <div className="card" style={{ padding: 20 }}>
          <div className="text-secondary" style={{ fontSize: 13 }}>贡献点总量</div>
          <div style={{ fontSize: 28, fontWeight: 800, color: 'var(--primary)', marginTop: 4 }}>{data.totalContribution}</div>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <div className="text-secondary" style={{ fontSize: 13 }}>今日签到</div>
          <div style={{ fontSize: 28, fontWeight: 800, color: '#10b981', marginTop: 4 }}>{data.todayCheckins}</div>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <div className="text-secondary" style={{ fontSize: 13 }}>今日浏览量</div>
          <div style={{ fontSize: 28, fontWeight: 800, color: '#8b5cf6', marginTop: 4 }}>{data.todayViews ?? 0}</div>
          <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>累计 {data.totalViews ?? 0}</div>
        </div>
        <div className="card" style={{ padding: 20 }}>
          <div className="text-secondary" style={{ fontSize: 13 }}>贡献点流动类型</div>
          <div style={{ fontSize: 13, marginTop: 8, maxHeight: 90, overflowY: 'auto' }}>
            {data.contributionByType.map(t => (
              <div key={t.type} className="flex" style={{ justifyContent: 'space-between', padding: '2px 0' }}>
                <span>{TYPE_NAMES[t.type] || t.type}</span>
                <b>{t.amount > 0 ? '+' : ''}{fmtPoints(t.amount)}</b>
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-2" style={{ gap: 12, marginBottom: 20 }}>
        <div className="card" style={{ padding: 20 }}>
          <h4 style={{ marginBottom: 12, fontSize: 15 }}>近7天贡献点流动</h4>
          {data.contributionFlow.length === 0 ? <p className="text-secondary" style={{ fontSize: 13 }}>暂无数据</p> : (
            <div className="flex" style={{ alignItems: 'flex-end', gap: 8, height: 120 }}>
              {data.contributionFlow.map(d => (
                <div key={d.date} style={{ flex: 1, textAlign: 'center' }}>
                  <div style={{ fontSize: 11, color: d.amount >= 0 ? '#10b981' : '#ef4444', marginBottom: 4 }}>{d.amount > 0 ? '+' : ''}{fmtPoints(d.amount)}</div>
                  <div style={{ height: Math.max(4, Math.abs(d.amount) / maxFlow * 80), background: d.amount >= 0 ? 'var(--primary)' : '#ef4444', borderRadius: '4px 4px 0 0' }} />
                  <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 4 }}>{d.date.slice(5)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="card" style={{ padding: 20 }}>
          <h4 style={{ marginBottom: 12, fontSize: 15 }}>近7天新增用户</h4>
          {data.userGrowth.length === 0 ? <p className="text-secondary" style={{ fontSize: 13 }}>暂无数据</p> : (
            <div className="flex" style={{ alignItems: 'flex-end', gap: 8, height: 120 }}>
              {data.userGrowth.map(d => (
                <div key={d.date} style={{ flex: 1, textAlign: 'center' }}>
                  <div style={{ fontSize: 11, color: 'var(--primary)', marginBottom: 4 }}>{d.count}</div>
                  <div style={{ height: Math.max(4, d.count / maxUsers * 80), background: 'var(--primary)', borderRadius: '4px 4px 0 0' }} />
                  <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 4 }}>{d.date.slice(5)}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <div className="card" style={{ padding: 20, marginBottom: 20 }}>
        <h4 style={{ marginBottom: 12, fontSize: 15 }}>近7天全站浏览量</h4>
        <div className="flex" style={{ alignItems: 'flex-end', gap: 8, height: 120 }}>
          {viewsTrend7.map(d => (
            <div key={d.date} style={{ flex: 1, textAlign: 'center' }}>
              <div style={{ fontSize: 11, color: '#8b5cf6', marginBottom: 4 }}>{d.pv}</div>
              <div style={{ height: Math.max(4, d.pv / maxViews * 80), background: '#8b5cf6', borderRadius: '4px 4px 0 0', opacity: d.pv ? 1 : 0.25 }} />
              <div style={{ fontSize: 10, color: 'var(--text-secondary)', marginTop: 4 }}>{d.date.slice(5)}</div>
            </div>
          ))}
        </div>
      </div>

      <div className="card" style={{ padding: 20 }}>
        <h4 style={{ marginBottom: 12, fontSize: 15 }}>贡献点排行 Top 8</h4>
        <div className="grid grid-4" style={{ gap: 10 }}>
          {data.topContributors.map((u, i) => (
            <div key={u.id} className="flex" style={{ gap: 10, alignItems: 'center', padding: '10px 12px', background: 'var(--input-bg)', borderRadius: 10 }}>
              <span style={{ fontWeight: 800, color: i < 3 ? '#f59e0b' : 'var(--text-secondary)' }}>{i + 1}</span>
              <img src={u.avatar || '/images/default-avatar.png'} alt="" style={{ width: 28, height: 28, borderRadius: '50%', objectFit: 'cover' }} />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{u.nickname || u.username}</div>
              </div>
              <b style={{ fontSize: 13, color: 'var(--primary)' }}>{fmtPoints(u.contribution)}</b>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/* ============ 贡献点日志 ============ */
const LOG_TYPE_NAMES = { claim: '申报', task: '任务', transfer_in: '转入', transfer_out: '转出', purchase: '商城消费', reward: '签到奖励', admin: '管理调整', exchange: '外站兑换', payment: '缴费单', donation: '捐赠奖励', bubble: '聊天气泡' };

function ContributionLogs({ showToast }) {
  const [logs, setLogs] = useState([]);
  const [type, setType] = useState('');
  const [loading, setLoading] = useState(true);

  const fetchLogs = (t) => {
    setLoading(true);
    const q = t ? `?type=${t}` : '';
    api.get(`/api/contributions/all-logs${q}`)
      .then(d => setLogs(d.logs || []))
      .catch(() => showToast('日志加载失败', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchLogs(''); }, []);

  return (
    <div>
      <div className="flex" style={{ gap: 10, marginBottom: 16 }}>
        <select className="form-select" style={{ width: 160 }} value={type} onChange={e => { setType(e.target.value); fetchLogs(e.target.value); }}>
          <option value="">全部类型</option>
          {Object.entries(LOG_TYPE_NAMES).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <span className="text-secondary" style={{ fontSize: 13, alignSelf: 'center' }}>共 {logs.length} 条</span>
      </div>
      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : logs.length === 0 ? (
        <div className="empty-state"><p>暂无流水记录</p></div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {logs.map(l => (
            <div key={l.id} className="flex" style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', gap: 12, alignItems: 'center' }}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 14, fontWeight: 600 }}>{l.nickname || l.username}</div>
                <div className="text-secondary" style={{ fontSize: 12 }}>{formatDate(l.created_at, false)}</div>
              </div>
              <span className="badge badge-gray" style={{ fontSize: 11 }}>{LOG_TYPE_NAMES[l.type] || l.type}</span>
              <b style={{ fontSize: 14, color: l.amount >= 0 ? '#10b981' : '#ef4444' }}>{l.amount >= 0 ? '+' : ''}{fmtPoints(l.amount)}</b>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 处分管理 ============ */
const DISCIPLINE_LEVELS = [
  { value: 1, label: '① 全会通报批评' },
  { value: 2, label: '② 全会通报批评+扣除贡献点' },
  { value: 3, label: '③ 开除会籍（冻结账号）' }
];

function DisciplineManager({ showToast }) {
  const [actions, setActions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState('active');

  // 新增处分表单
  const [searchUser, setSearchUser] = useState('');
  const [userResults, setUserResults] = useState([]);
  const [searching, setSearching] = useState(false);
  const [selectedUser, setSelectedUser] = useState(null);
  const [level, setLevel] = useState(1);
  const [reason, setReason] = useState('');
  const [extraPenalty, setExtraPenalty] = useState('');
  const [deductPoints, setDeductPoints] = useState('');
  const [saving, setSaving] = useState(false);

  const loadActions = (f) => {
    setLoading(true);
    const q = f ? `?status=${f}` : '';
    api.get(`/api/discipline/list${q}`)
      .then(d => setActions(d.actions || []))
      .catch(() => setActions([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => { loadActions(filter); }, [filter]);

  const doSearchUsers = async (kw) => {
    const q = (kw || '').trim();
    if (!q) { setUserResults([]); return; }
    setSearching(true);
    try {
      const d = await api.get(`/api/admin/users?search=${encodeURIComponent(q)}&limit=10`);
      setUserResults(d.users || []);
    } catch (e) {
      setUserResults([]);
    } finally {
      setSearching(false);
    }
  };

  const pickUser = (u) => {
    setSelectedUser(u);
    setUserResults([]);
    setSearchUser(u.nickname || u.username);
  };

  const resetForm = () => {
    setSearchUser(''); setUserResults([]); setSelectedUser(null);
    setLevel(1); setReason(''); setExtraPenalty(''); setDeductPoints('');
  };

  const submit = async () => {
    if (!selectedUser) { showToast('请先选择处分对象', 'error'); return; }
    if (!reason.trim() || reason.trim().length < 2) { showToast('请填写处分理由（至少2个字符）', 'error'); return; }
    if (level === 2 && (!(Number(deductPoints) >= 1))) { showToast('级别②必须填写扣除贡献点数量（≥1）', 'error'); return; }
    setSaving(true);
    try {
      await api.post('/api/discipline', {
        userId: selectedUser.id,
        level: Number(level),
        reason: reason.trim(),
        extra_penalty: extraPenalty.trim(),
        deduct_points: Number(deductPoints) || 0
      });
      showToast('处分已记录', 'success');
      resetForm();
      loadActions(filter);
    } catch (e) {
      showToast(e.message || '处分失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const revoke = async (a) => {
    const tip = a.level === 3
      ? '撤销该处分将解除账号冻结；若扣点将返还贡献点。确定撤销？'
      : '撤销该处分；若扣点将返还贡献点。确定撤销？';
    if (!confirm(tip)) return;
    try {
      await api.post(`/api/discipline/${a.id}/revoke`, { reason: '' });
      showToast('处分已撤销', 'success');
      loadActions(filter);
    } catch (e) {
      showToast(e.message || '撤销失败', 'error');
    }
  };

  const LEVEL_BADGE = {
    1: { text: '通报批评', color: 'var(--warning)' },
    2: { text: '通报+扣点', color: 'var(--danger)' },
    3: { text: '开除(冻结)', color: 'var(--danger)' }
  };

  return (
    <div>
      {/* 新增处分 */}
      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 14 }}>对成员作出处分</h3>
        <div className="grid grid-2" style={{ gap: 14 }}>
          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">处分对象（搜索用户名/昵称）</label>
            <div className="flex" style={{ gap: 8 }}>
              <input
                className="form-input"
                placeholder="输入成员用户名/昵称搜索"
                value={searchUser}
                onChange={e => { setSearchUser(e.target.value); setSelectedUser(null); doSearchUsers(e.target.value); }}
                style={{ flex: 1 }}
              />
              <button className="btn btn-secondary btn-sm" onClick={() => doSearchUsers(searchUser)} disabled={searching}>
                {searching ? '搜索...' : '搜索'}
              </button>
            </div>
            {userResults.length > 0 && (
              <div style={{ marginTop: 8, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', maxHeight: 200, overflowY: 'auto' }}>
                {userResults.map(u => (
                  <button key={u.id} type="button" onClick={() => pickUser(u)} className="flex"
                    style={{ width: '100%', padding: '8px 12px', border: 'none', background: selectedUser?.id === u.id ? 'var(--primary-soft)' : 'transparent', gap: 10, alignItems: 'center', cursor: 'pointer', borderBottom: '1px solid var(--border)', fontSize: 14, textAlign: 'left' }}>
                    <img src={u.avatar || '/images/default-avatar.png'} alt="" style={{ width: 26, height: 26, borderRadius: '50%', objectFit: 'cover' }} />
                    <span>{u.nickname || u.username}</span>
                    <span className="text-secondary" style={{ fontSize: 12 }}>@{u.username} · {fmtLevel(u.level)}</span>
                  </button>
                ))}
              </div>
            )}
            {selectedUser && (
              <div className="text-secondary" style={{ fontSize: 13, marginTop: 8, background: 'var(--input-bg)', padding: '8px 12px', borderRadius: 8 }}>
                已选：<b>{selectedUser.nickname || selectedUser.username}</b>（@{selectedUser.username}）· ID {selectedUser.id} · 贡献点 {fmtPoints(selectedUser.contribution)}
                {selectedUser.is_frozen === 1 && <span className="badge" style={{ marginLeft: 8, background: 'rgba(220,53,69,0.15)', color: 'var(--danger)' }}>已冻结</span>}
              </div>
            )}
          </div>

          <div className="form-group" style={{ marginBottom: 0 }}>
            <label className="form-label">处分级别</label>
            <select className="form-select" value={level} onChange={e => setLevel(Number(e.target.value))}>
              {DISCIPLINE_LEVELS.map(l => <option key={l.value} value={l.value}>{l.label}</option>)}
            </select>
            {level === 2 && (
              <div className="form-group" style={{ marginTop: 10, marginBottom: 0 }}>
                <label className="form-label">扣除贡献点数量（≥1）*</label>
                <input type="number" className="form-input" min="1" placeholder="例如：50" value={deductPoints} onChange={e => setDeductPoints(e.target.value)}  step="0.01"/>
              </div>
            )}
            {level === 3 && (
              <div className="form-group" style={{ marginTop: 10, marginBottom: 0 }}>
                <label className="form-label">附加扣除贡献点（可选，默认0）</label>
                <input type="number" className="form-input" min="0" placeholder="0" value={deductPoints} onChange={e => setDeductPoints(e.target.value)}  step="0.01"/>
              </div>
            )}
          </div>

          <div className="form-group" style={{ marginBottom: 0, gridColumn: 'span 2' }}>
            <label className="form-label">处分理由 *</label>
            <textarea className="form-textarea" placeholder="填写处分事实与依据" value={reason} onChange={e => setReason(e.target.value)} style={{ minHeight: 76 }} />
          </div>

          <div className="form-group" style={{ marginBottom: 0, gridColumn: 'span 2' }}>
            <label className="form-label">附加惩罚（可选，文本描述）</label>
            <input className="form-input" placeholder="如：禁言7天、撤销称号等" value={extraPenalty} onChange={e => setExtraPenalty(e.target.value)} />
          </div>
        </div>
        <div className="flex" style={{ gap: 10, justifyContent: 'flex-end', marginTop: 16 }}>
          <button className="btn btn-secondary" onClick={resetForm}>清空</button>
          <button className="btn btn-danger" style={{ background: 'var(--danger)' }} disabled={saving} onClick={submit}>
            {saving ? '提交中...' : '作出处分'}
          </button>
        </div>
      </div>

      {/* 处分列表 */}
      <div className="flex" style={{ gap: 10, marginBottom: 16 }}>
        {[{ k: 'active', l: '生效中' }, { k: 'revoked', l: '已撤销' }, { k: '', l: '全部' }].map(f => (
          <button key={f.k} className={`btn ${filter === f.k ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setFilter(f.k)}>{f.l}</button>
        ))}
      </div>

      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : actions.length === 0 ? (
        <div className="empty-state"><p>暂无处分记录</p></div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {actions.map(a => {
            const badge = LEVEL_BADGE[a.level] || { text: a.level_text || '未知', color: 'var(--text-secondary)' };
            return (
              <div key={a.id} className="flex" style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', gap: 12, alignItems: 'center', flexWrap: 'wrap', opacity: a.is_active ? 1 : 0.7 }}>
                <div style={{ flex: 1, minWidth: 200 }}>
                  <div className="flex" style={{ gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                    <span style={{ fontWeight: 700 }}>{a.nickname || a.username}</span>
                    <span className="badge" style={{ background: `${badge.color}1a`, color: badge.color }}>{a.level_text || badge.text}</span>
                    {a.is_active
                      ? <span className="badge badge-danger" style={{ background: 'rgba(220,53,69,0.15)', color: 'var(--danger)' }}>生效中</span>
                      : <span className="badge badge-info" style={{ background: 'rgba(23,162,184,0.15)', color: 'var(--info)' }}>已撤销</span>}
                    {a.is_frozen === 1 && <span className="badge" style={{ background: 'rgba(220,53,69,0.15)', color: 'var(--danger)' }}>冻结</span>}
                  </div>
                  <div className="text-secondary" style={{ fontSize: 13, marginTop: 4 }}>
                    理由：{a.reason || '—'}{a.extra_penalty ? ` · 附加：${a.extra_penalty}` : ''}
                  </div>
                  <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>
                    处分人：{a.admin_name || '系统'} · {formatDate(a.created_at, false)}
                    {a.deduct_points > 0 && ` · 扣 ${a.deduct_points} 点`}
                    {a.revoked_at && ` · 撤销：${formatDate(a.revoked_at, false)}`}
                  </div>
                </div>
                {a.is_active && (
                  <button className="btn btn-secondary btn-sm" style={{ color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => revoke(a)}>撤销/解除</button>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

// 辅工具：等级中文与贡献点格式化（与上方其他组件一致）
function fmtLevel(level) {
  return LEVEL_NAMES[level] || '成员';
}
function fmtPoints(n) {
  if (n === null || n === undefined) return '0.00';
  return Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/* ============ 任务管理 ============ */
function TaskManager({ showToast }) {
  const [tasks, setTasks] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState({ title: '', description: '', image: '', projection: '', reward: '', maxPeople: -1, stockId: '' });
  const [createdCode, setCreatedCode] = useState('');
  const [expanded, setExpanded] = useState(null);
  const [claims, setClaims] = useState([]);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(null);
  const fileInput = useRef(null);
  const projInput = useRef(null);

  const handleUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploading(true);
    setUploadProgress(0);
    try {
      const url = await uploadImage(file, p => setUploadProgress(p));
      setForm(f => ({ ...f, image: url }));
      showToast('图片上传成功', 'success');
    } catch (err) {
      showToast(err.message || '上传失败', 'error');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const handleProjUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.litematic')) {
      showToast('仅支持 .litematic 投影文件', 'error');
      e.target.value = '';
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    try {
      const url = await uploadProjection(file, p => setUploadProgress(p));
      setForm(f => ({ ...f, projection: url }));
      showToast('投影上传成功', 'success');
    } catch (err) {
      showToast(err.message || '上传失败', 'error');
    } finally {
      setUploading(false);
      setUploadProgress(null);
      e.target.value = '';
    }
  };

  const fetchTasks = () => {
    setLoading(true);
    api.get('/api/tasks/admin/list')
      .then(d => setTasks(d.tasks || []))
      .catch(() => showToast('任务加载失败', 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(fetchTasks, []);

  const createTask = async () => {
    if (!form.title.trim() || !form.reward) { showToast('请填写标题与奖励', 'error'); return; }
    try {
      const d = await api.post('/api/tasks', { ...form, reward: parseInt(form.reward), stock_id: form.stockId || null });
      showToast('任务创建成功', 'success');
      setCreatedCode(d.code);
      setForm({ title: '', description: '', image: '', projection: '', reward: '', maxPeople: -1 });
      setShowForm(false);
      fetchTasks();
    } catch (e) {
      showToast(e.message || '创建失败', 'error');
    }
  };

  const toggleActive = async (t) => {
    try {
      await api.put(`/api/tasks/${t.id}`, { title: t.title, description: t.description, image: t.image, projection: t.projection, reward: t.reward, isActive: t.is_active ? 0 : 1 });
      showToast(t.is_active ? '已下线' : '已上线', 'success');
      fetchTasks();
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  const loadClaims = async (taskId) => {
    if (expanded === taskId) { setExpanded(null); return; }
    try {
      const d = await api.get(`/api/tasks/${taskId}/claims`);
      setClaims(d.claims || []);
      setExpanded(taskId);
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  return (
    <div>
      <div className="flex" style={{ gap: 10, marginBottom: 16 }}>
        <button className="btn btn-primary" onClick={() => setShowForm(!showForm)}>{showForm ? '收起表单' : '创建任务'}</button>
        {createdCode && (
          <div className="flex" style={{ gap: 8, alignItems: 'center' }}>
            <span className="text-secondary" style={{ fontSize: 13 }}>完成验证码（仅管理员可见，请发给完成任务者）：</span>
            <code style={{ background: '#fff3cd', padding: '4px 10px', borderRadius: 6, fontSize: 14, fontWeight: 700, color: '#b45309' }}>{createdCode}</code>
            <button className="btn btn-secondary btn-sm" onClick={() => setCreatedCode('')}>关闭</button>
          </div>
        )}
      </div>

      {showForm && (
        <div className="card" style={{ padding: 20, marginBottom: 16 }}>
          <h4 style={{ marginBottom: 12 }}>创建任务</h4>
          <div style={{ display: 'grid', gap: 10 }}>
            <input className="form-input" placeholder="任务标题 *" value={form.title} onChange={e => setForm({ ...form, title: e.target.value })} />
            <textarea className="form-input" rows={2} placeholder="任务说明" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} />
            <div className="flex" style={{ gap: 12, alignItems: 'center' }}>
              <input ref={fileInput} type="file" accept="image/*" hidden onChange={handleUpload} />
              {form.image ? (
                <img src={form.image} alt="任务配图" style={{ width: 96, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
              ) : (
                <div className="flex-center" style={{ width: 96, height: 64, background: 'var(--input-bg)', borderRadius: 8, color: 'var(--text-secondary)', fontSize: 12 }}>任务配图</div>
              )}
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current.click()} disabled={uploading}>
                {uploading ? (uploadProgress !== null ? `上传中 ${uploadProgress}%` : '上传中...') : (form.image ? '更换图片' : '上传图片')}
              </button>
              {form.image && <button type="button" className="link-btn" onClick={() => setForm(f => ({ ...f, image: '' }))}>移除</button>}
            </div>
            <div className="flex" style={{ gap: 12, alignItems: 'center' }}>
              <input ref={projInput} type="file" accept=".litematic" hidden onChange={handleProjUpload} />
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => projInput.current.click()} disabled={uploading}>
                {uploading ? (uploadProgress !== null ? `上传中 ${uploadProgress}%` : '上传中...') : (form.projection ? '更换投影' : '上传投影(.litematic)')}
              </button>
              {form.projection && <button type="button" className="link-btn" onClick={() => setForm(f => ({ ...f, projection: '' }))}>移除投影</button>}
              {form.projection && <span className="text-secondary" style={{ fontSize: 12 }}>已上传投影文件</span>}
            </div>
            <input className="form-input" type="number" placeholder="贡献点奖励 *" value={form.reward} onChange={e => setForm({ ...form, reward: e.target.value })}  step="0.01"/>
            <label className="form-label" style={{ marginTop: 10 }}>所属板块（可选）</label>
            <select className="form-input" value={form.stockId || ''}
                onChange={e => setForm({ ...form, stockId: e.target.value })}>
                <option value="">不绑定（不触发股价结算）</option>
                <option value="15">玄剑重工</option>
                <option value="16">玄剑建工</option>
                <option value="17">玄剑人力</option>
            </select>
            <p className="text-secondary" style={{ fontSize: 12, marginTop: 4 }}>绑定后，该任务全部领取者完成时按哲指数公式结算对应板块股价。</p>
            <div className="flex" style={{ gap: 12, alignItems: 'center' }}>
              <input className="form-input" type="number" placeholder="可接取人数（-1 无限 / 1及以上限量）" value={form.maxPeople} onChange={e => setForm({ ...form, maxPeople: e.target.value })} />
              <span className="text-secondary" style={{ fontSize: 12, whiteSpace: 'nowrap' }}>{form.maxPeople === -1 ? '无限人数' : `限量 ${form.maxPeople} 人`}</span>
            </div>
          </div>
          <div className="flex" style={{ gap: 10, marginTop: 12, justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => setShowForm(false)}>取消</button>
            <button className="btn btn-primary" onClick={createTask}>创建</button>
          </div>
        </div>
      )}

      {loading ? (
        <div className="loading"><div className="spinner" /></div>
      ) : tasks.length === 0 ? (
        <div className="empty-state"><p>暂无任务</p></div>
      ) : (
        <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
          {tasks.map(t => (
            <div key={t.id} style={{ borderBottom: '1px solid var(--border)' }}>
              <div className="flex" style={{ padding: '14px 16px', gap: 12, alignItems: 'center' }}>
                {t.image && <img src={t.image} alt="" style={{ width: 48, height: 48, borderRadius: 8, objectFit: 'cover' }} />}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600 }}>{t.title} {!t.is_active && <span className="badge badge-gray" style={{ fontSize: 10 }}>已下线</span>}</div>
                  <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>
                    奖励 {fmtPoints(t.reward)} · 领取 {t.claim_count}/{t.max_people === -1 ? '∞' : t.max_people} · 完成 {t.completed_count} · 验证码 <code style={{ background: 'var(--input-bg)', padding: '1px 5px', borderRadius: 4, fontSize: 11 }}>{t.code}</code>
                  </div>
                </div>
                <button className="btn btn-secondary btn-sm" onClick={() => loadClaims(t.id)}>{expanded === t.id ? '收起' : '领取记录'}</button>
                <button className="btn btn-secondary btn-sm" onClick={() => toggleActive(t)}>{t.is_active ? '下线' : '上线'}</button>
              </div>
              {expanded === t.id && (
                <div style={{ padding: '0 16px 14px 16px' }}>
                  {claims.length === 0 ? <p className="text-secondary" style={{ fontSize: 13 }}>暂无成员接取</p> : (
                    claims.map(c => (
                      <div key={c.id} className="flex" style={{ padding: '8px 12px', background: 'var(--input-bg)', borderRadius: 8, marginBottom: 6, gap: 10, alignItems: 'center' }}>
                        <div style={{ flex: 1, fontSize: 13 }}>{c.nickname || c.username} <span className="text-secondary" style={{ fontSize: 11 }}>@{c.username}</span></div>
                        {c.status === 'completed' ? (
                          <span className="badge badge-success" style={{ fontSize: 11 }}>已完成 {c.completed_at ? formatDate(c.completed_at, false) : ''}</span>
                        ) : (
                          <span className="badge badge-gray" style={{ fontSize: 11 }}>进行中</span>
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/* ============ 核销商品 ============ */
function VerifyManager({ showToast }) {
  const [code, setCode] = useState('');
  const [result, setResult] = useState(null);
  const [already, setAlready] = useState(false);
  const [verifiedAt, setVerifiedAt] = useState(null);
  const [qty, setQty] = useState(1);
  const [total, setTotal] = useState(1);
  const [error, setError] = useState('');
  const [checking, setChecking] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const verify = async () => {
    if (!code.trim()) { showToast('请输入核销码', 'error'); return; }
    setChecking(true);
    setError('');
    setResult(null);
    setAlready(false);
    setVerifiedAt(null);
    setQty(1);
    setTotal(1);
    try {
      const d = await api.post('/api/shop/verify', { code: code.trim() });
      setResult(d.item);
      setAlready(!!d.already);
      setVerifiedAt(d.verifiedAt || null);
      setQty(d.quantity || 1);
      setTotal(d.total || 1);
    } catch (e) {
      setError(e.message);
      showToast(e.message, 'error');
    } finally {
      setChecking(false);
    }
  };

  const handleConfirm = async () => {
    if (!window.confirm(already ? '该核销码已核销，仍要确认？' : '确认核销此商品？')) return;
    setConfirming(true);
    try {
      const d = await api.post('/api/shop/confirm', { code: code.trim() });
      showToast(`${d.message}（${d.itemName}）${d.quantity ? ` ×${d.quantity}` : ''}`, 'success');
      setResult(null);
      setAlready(false);
      setCode('');
    } catch (e) {
      setError(e.message);
      showToast(e.message, 'error');
    } finally {
      setConfirming(false);
    }
  };

  return (
    <div>
      <div className="card" style={{ padding: 20, maxWidth: 520, marginBottom: 16 }}>
        <h4 style={{ marginBottom: 6 }}>核销商品</h4>
        <p className="text-secondary" style={{ fontSize: 13, marginBottom: 14 }}>输入成员提供的核销码，验证后确认核销（用于线下交付凭证）</p>
        <div className="flex" style={{ gap: 10 }}>
          <input
            className="form-input"
            placeholder="请输入核销码"
            value={code}
            onChange={e => { setCode(e.target.value); setResult(null); setError(''); }}
            style={{ flex: 1 }}
            onKeyDown={e => e.key === 'Enter' && verify()}
          />
          <button className="btn btn-primary" disabled={checking} onClick={verify}>{checking ? '验证中...' : '验证'}</button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ padding: 20, maxWidth: 520, background: 'rgba(239,68,68,0.06)', borderColor: 'rgba(239,68,68,0.3)' }}>
          <div style={{ color: '#ef4444', fontSize: 14, fontWeight: 600 }}>✗ {error}</div>
        </div>
      )}

      {result && (
        <div className="card" style={{ padding: 20, maxWidth: 520 }}>
          <h4 style={{ color: already ? '#f59e0b' : '#10b981', marginBottom: 12 }}>
            {already ? '⚠ 该核销码已核销' : '✓ 核销码有效'}
          </h4>
          {already && verifiedAt && (
            <div className="text-secondary" style={{ fontSize: 13, marginBottom: 10 }}>核销时间：{formatDate(verifiedAt, false)}</div>
          )}
          {total > 1 && (
            <div className="text-secondary" style={{ fontSize: 13, marginBottom: 10 }}>
              同批次共 <b>{total}</b> 件{already ? '（已全部核销）' : `（剩余 ${qty} 件待核销，核销一次整批完成）`}
            </div>
          )}
          <div style={{ fontSize: 14, lineHeight: 2 }}>
            <div><span className="text-secondary">商品：</span><b>{result.name}</b></div>
            <div><span className="text-secondary">类型：</span>{result.type === 'title' ? '称号' : '其他'}</div>
            <div><span className="text-secondary">购买人：</span>{result.buyer}</div>
            <div><span className="text-secondary">购买时间：</span>{formatDate(result.purchasedAt, false)}</div>
            {result.description && <div><span className="text-secondary">说明：</span>{result.description}</div>}
          </div>
          <div className="flex" style={{ gap: 10, marginTop: 16, justifyContent: 'flex-end' }}>
            <button className="btn btn-secondary" onClick={() => setResult(null)}>取消</button>
            <button className="btn btn-success" style={{ background: '#10b981' }} disabled={confirming} onClick={handleConfirm}>
              {confirming ? '核销中...' : '确认核销'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* ============ 模组管理 ============ */
function ModServerManager({ showToast }) {
  const [servers, setServers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [serverIp, setServerIp] = useState('');
  const [saving, setSaving] = useState(false);

  const load = async () => {
    try {
      const d = await api.get('/api/mod/servers');
      setServers(d.servers || []);
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { load(); }, []);

  const addServer = async () => {
    if (!name.trim()) { showToast('请输入服务器名称', 'error'); return; }
    setSaving(true);
    try {
      const d = await api.post('/api/mod/servers', { name: name.trim(), serverIp: serverIp.trim() });
      showToast('服务器添加成功', 'success');
      // 新密钥仅显示一次
      showToast(`服务器密钥：${d.serverKey}`, 'success');
      setName(''); setServerIp('');
      await load();
    } catch (e) {
      showToast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  };

  const updateServer = async (id, field, value) => {
    const target = servers.find(s => s.id === id);
    const next = { ...target, [field]: value };
    try {
      await api.put(`/api/mod/servers/${id}`, { name: next.name, serverIp: next.server_ip });
      setServers(servers.map(s => s.id === id ? { ...s, [field]: value } : s));
      showToast('更新成功', 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  const removeServer = async (id) => {
    if (!confirm('确认删除该服务器？删除后模组将无法上报与提醒')) return;
    try {
      await api.delete(`/api/mod/servers/${id}`);
      setServers(servers.filter(s => s.id !== id));
      showToast('删除成功', 'success');
    } catch (e) {
      showToast(e.message, 'error');
    }
  };

  if (loading) return <div className="loading"><div className="spinner" /></div>;

  return (
    <div>
      <div className="card" style={{ padding: 20, marginBottom: 16 }}>
        <h4 style={{ marginBottom: 6 }}>添加游戏服务器</h4>
        <p className="text-secondary" style={{ fontSize: 13, marginBottom: 14 }}>
          注册公会游戏服务器：模组填入生成的密钥后即可上报在线玩家、接收申报审核提醒
        </p>
        <div className="flex" style={{ gap: 10, flexWrap: 'wrap' }}>
          <input className="form-input" placeholder="服务器名称（如：玄剑主服）" value={name}
            onChange={e => setName(e.target.value)} style={{ flex: 1, minWidth: 180 }} />
          <input className="form-input" placeholder="公网IP（可选）" value={serverIp}
            onChange={e => setServerIp(e.target.value)} style={{ flex: 1, minWidth: 180 }} />
          <button className="btn btn-primary" disabled={saving} onClick={addServer}>
            {saving ? '添加中...' : '添加服务器'}
          </button>
        </div>
      </div>

      <div className="card" style={{ padding: 8 }}>
        {servers.length === 0 && (
          <div className="empty-state"><p>尚未注册任何服务器</p></div>
        )}
        {servers.map((s, i) => (
          <div key={s.id} className="flex-between" style={{
            padding: '14px 16px',
            borderBottom: i < servers.length - 1 ? '1px solid var(--border)' : 'none',
            gap: 12,
            flexWrap: 'wrap'
          }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div style={{ fontWeight: 700, fontSize: 14 }}>
                {s.name}
                <span className="text-secondary" style={{ fontWeight: 400, fontSize: 12, marginLeft: 8 }}>
                  密钥：<code style={{ fontSize: 11 }}>{s.server_key}</code>
                </span>
              </div>
              <div className="text-secondary" style={{ fontSize: 12, marginTop: 4 }}>
                服务器IP：
                <input
                  className="input-inline"
                  style={{ width: 180 }}
                  value={s.server_ip}
                  onChange={e => updateServer(s.id, 'server_ip', e.target.value)}
                  onBlur={e => updateServer(s.id, 'server_ip', e.target.value)}
                />
                <span style={{ marginLeft: 12 }}>
                  最后在线：{s.last_seen_at ? formatDate(s.last_seen_at, true) : '从未'}
                </span>
              </div>
            </div>
            <button className="btn btn-danger btn-sm" style={{ background: 'transparent', color: 'var(--danger)', borderColor: 'var(--danger)' }} onClick={() => removeServer(s.id)}>
              删除
            </button>
          </div>
        ))}
      </div>
    </div>
  );
}

/* ============ 代系管理 ============ */
function GenerationManager({ showToast }) {
  const [generations, setGenerations] = useState([]);
  const [loading, setLoading] = useState(true);
  // 新增/编辑表单
  const [form, setForm] = useState({ name: '', start_date: '', end_date: '', color: '#004AAD', sort_order: 0 });
  const [editingId, setEditingId] = useState(null);

  const fetchList = () => {
    setLoading(true);
    api.get('/api/generations')
      .then(d => setGenerations(d.generations || []))
      .catch(() => setGenerations([]))
      .finally(() => setLoading(false));
  };
  useEffect(fetchList, []);

  const saveGen = async () => {
    if (!form.name.trim()) { showToast('代系名称不能为空', 'error'); return; }
    try {
      const body = { ...form, name: form.name.trim(), start_date: form.start_date || null, end_date: form.end_date || null, sort_order: parseInt(form.sort_order) || 0 };
      if (editingId) {
        await api.put(`/api/generations/${editingId}`, body);
        showToast('代系已更新', 'success');
      } else {
        await api.post('/api/generations', body);
        showToast('代系已创建', 'success');
      }
      setForm({ name: '', start_date: '', end_date: '', color: '#004AAD', sort_order: 0 });
      setEditingId(null);
      fetchList();
    } catch (e) { showToast(e.message || '保存失败', 'error'); }
  };

  const startEdit = (g) => {
    setEditingId(g.id);
    setForm({ name: g.name, start_date: (g.start_date || '').slice(0, 10), end_date: (g.end_date || '').slice(0, 10), color: g.color || '#004AAD', sort_order: g.sort_order });
  };

  const removeGen = async (id) => {
    if (!confirm('确定删除该代系？')) return;
    try {
      await api.delete(`/api/generations/${id}`);
      showToast('代系已删除', 'success');
      fetchList();
    } catch (e) { showToast(e.message, 'error'); }
  };

  return (
    <div>
      <div className="card" style={{ padding: 24, marginBottom: 20 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 16 }}>{editingId ? '编辑代系' : '新增代系'}</h3>
        <div className="grid grid-2" style={{ gap: 14 }}>
          <div className="form-group">
            <label className="form-label">代系名称</label>
            <input className="form-input" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="如：元老代 / 第二期" />
          </div>
          <div className="form-group">
            <label className="form-label">排序（小在前）</label>
            <input className="form-input" type="number" value={form.sort_order} onChange={e => setForm({ ...form, sort_order: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">起始日期（含）</label>
            <input className="form-input" type="date" value={form.start_date} onChange={e => setForm({ ...form, start_date: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">结束日期（含，留空=至今）</label>
            <input className="form-input" type="date" value={form.end_date} onChange={e => setForm({ ...form, end_date: e.target.value })} />
          </div>
          <div className="form-group">
            <label className="form-label">颜色</label>
            <input className="form-input" type="color" value={form.color} onChange={e => setForm({ ...form, color: e.target.value })} style={{ height: 40, padding: 2 }} />
          </div>
        </div>
        <div className="flex" style={{ gap: 10, marginTop: 8 }}>
          <button className="btn btn-primary" onClick={saveGen}>{editingId ? '保存修改' : '新增代系'}</button>
          {editingId && <button className="btn btn-secondary" onClick={() => { setEditingId(null); setForm({ name: '', start_date: '', end_date: '', color: '#004AAD', sort_order: 0 }); }}>取消</button>}
        </div>
      </div>

      <div className="card" style={{ padding: 24, marginBottom: 20 }}>
        <h3 style={{ fontSize: 16, fontWeight: 700, marginBottom: 12 }}>代系区间配置</h3>
        {loading ? <div className="loading" style={{ padding: 20 }}><div className="spinner" /></div> : generations.length === 0 ? (
          <div className="empty-state" style={{ padding: 20 }}><p>暂无代系配置</p></div>
        ) : (
          <div className="flex-col" style={{ gap: 8 }}>
            {generations.map(g => (
              <div key={g.id} className="flex-between" style={{ padding: '10px 14px', background: 'var(--input-bg)', borderRadius: 8, alignItems: 'center' }}>
                <div className="flex" style={{ gap: 10, alignItems: 'center' }}>
                  <span style={{ width: 14, height: 14, borderRadius: '50%', background: g.color || '#004AAD', flexShrink: 0 }} />
                  <span style={{ fontWeight: 600 }}>{g.name}</span>
                  <span className="text-secondary" style={{ fontSize: 12 }}>{g.start_date || '—'} ~ {g.end_date || '至今'}</span>
                </div>
                <div className="flex" style={{ gap: 6 }}>
                  <button className="link-btn" onClick={() => startEdit(g)}>编辑</button>
                  <button className="link-btn" style={{ color: 'var(--danger)' }} onClick={() => removeGen(g.id)}>删除</button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ============ 支付对接 / 外站兑换 ============
function PaygateManager({ showToast }) {
  const [view, setView] = useState('sites');
  const [sites, setSites] = useState([]);
  const [orders, setOrders] = useState([]);
  const [logs, setLogs] = useState([]);
  const [filter, setFilter] = useState('');
  const [form, setForm] = useState({ name: '', site_url: '', callback_url: '', enabled: true });
  const [showForm, setShowForm] = useState(false);
  const [createdCred, setCreatedCred] = useState(null);
  const [saving, setSaving] = useState(false);

  const loadSites = () => api.get('/api/paygate/sites').then(d => setSites(d.sites || [])).catch(() => {});
  const loadOrders = () => api.get(`/api/paygate/admin/orders${filter ? `?status=${filter}` : ''}`).then(d => setOrders(d.orders || [])).catch(() => {});
  const loadLogs = () => api.get('/api/paygate/admin/logs').then(d => setLogs(d.logs || [])).catch(() => {});

  useEffect(() => {
    if (view === 'sites') loadSites(); else if (view === 'orders') loadOrders(); else loadLogs();
  }, [view, filter]);

  const createSite = async () => {
    if (!form.name.trim()) { showToast('请填写站点名称', 'error'); return; }
    setSaving(true);
    try {
      const d = await api.post('/api/paygate/sites', { ...form, enabled: form.enabled });
      showToast('站点创建成功', 'success');
      setCreatedCred({ ...d, name: form.name });
      setForm({ name: '', site_url: '', callback_url: '', enabled: true });
      setShowForm(false);
      loadSites();
    } catch (e) { showToast(e.message || '创建失败', 'error'); } finally { setSaving(false); }
  };
  const toggleSite = async (s) => {
    try {
      await api.put(`/api/paygate/sites/${s.id}`, { name: s.name, site_url: s.site_url, callback_url: s.callback_url, enabled: !s.enabled });
      showToast(s.enabled ? '已停用' : '已启用', 'success'); loadSites();
    } catch (e) { showToast(e.message, 'error'); }
  };

  const stColor = { pending: 'badge-warning', success: 'badge-success', fail: 'badge-danger', expired: 'badge-gray' };

  return (
    <div>
      <div className="flex" style={{ gap: 10, marginBottom: 16, flexWrap: 'wrap' }}>
        <button className={`btn ${view === 'sites' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('sites')}>外站管理</button>
        <button className={`btn ${view === 'orders' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('orders')}>兑换订单</button>
        <button className={`btn ${view === 'logs' ? 'btn-primary' : 'btn-secondary'}`} onClick={() => setView('logs')}>回调/审计日志</button>
        <span style={{ flex: 1 }} />
        {view === 'orders' && (
          <select className="form-select" style={{ width: 160 }} value={filter} onChange={e => setFilter(e.target.value)}>
            <option value="">全部状态</option><option value="pending">待处理</option><option value="success">成功</option>
            <option value="fail">失败</option><option value="expired">过期</option>
          </select>
        )}
        {view === 'sites' && <button className="btn btn-primary" onClick={() => setShowForm(!showForm)}>{showForm ? '收起' : '+ 新增外站'}</button>}
      </div>

      {createdCred && (
        <div className="card" style={{ padding: 16, marginBottom: 16, borderLeft: '4px solid #f59e0b' }}>
          <div style={{ fontWeight: 700, marginBottom: 8 }}>外站凭证（仅此一次显示）</div>
          <div style={{ fontSize: 13 }}>站点：{createdCred.name}</div>
          <div style={{ fontSize: 13 }}>API Key：<code>{createdCred.api_key}</code></div>
          <div style={{ fontSize: 13 }}>HMAC Secret：<code>{createdCred.hmac_secret}</code></div>
          <button className="link-btn" style={{ marginTop: 8 }} onClick={() => setCreatedCred(null)}>收起来</button>
        </div>
      )}

      {view === 'sites' && (
        <>
          {showForm && (
            <div className="card" style={{ padding: 20, marginBottom: 16 }}>
              <h4 style={{ marginBottom: 12 }}>新增对接外站</h4>
              <div style={{ display: 'grid', gap: 10 }}>
                <input className="form-input" placeholder="站点名称 *（例：某某社区积分站）" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} />
                <input className="form-input" placeholder="站点地址（可选）" value={form.site_url} onChange={e => setForm({ ...form, site_url: e.target.value })} />
                <input className="form-input" placeholder="支付结果回调 URL（外站接收通知地址）" value={form.callback_url} onChange={e => setForm({ ...form, callback_url: e.target.value })} />
                <label className="flex" style={{ gap: 8, alignItems: 'center' }}>
                  <input type="checkbox" checked={form.enabled} onChange={e => setForm({ ...form, enabled: e.target.checked })} style={{ accentColor: 'var(--primary)', width: 16, height: 16 }} /> 启用该外站对接
                </label>
              </div>
              <div className="flex" style={{ gap: 10, marginTop: 12, justifyContent: 'flex-end' }}>
                <button className="btn btn-secondary" onClick={() => setShowForm(false)}>取消</button>
                <button className="btn btn-primary" disabled={saving} onClick={createSite}>{saving ? '创建中...' : '创建'}</button>
              </div>
            </div>
          )}
          {sites.length === 0 ? <div className="empty-state"><p>暂无对接外站</p></div> : (
            <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
              {sites.map(s => (
                <div key={s.id} className="flex" style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1, minWidth: 200 }}>
                    <div style={{ fontWeight: 600 }}>{s.name} {!s.enabled && <span className="badge badge-gray" style={{ fontSize: 10 }}>已停用</span>}</div>
                    <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>{s.site_url || '未填站点地址'} · 回调：{s.callback_url || '未填'}</div>
                    <div className="text-secondary" style={{ fontSize: 12 }}>API Key：<code>{s.api_key}</code></div>
                  </div>
                  <span className={`badge ${s.enabled ? 'badge-success' : 'badge-gray'}`}>{s.enabled ? '启用中' : '已停用'}</span>
                  <button className="btn btn-secondary btn-sm" onClick={() => toggleSite(s)}>{s.enabled ? '停用' : '启用'}</button>
                </div>
              ))}
            </div>
          )}
        </>
      )}

      {view === 'orders' && (
        orders.length === 0 ? <div className="empty-state"><p>暂无兑换订单</p></div> : (
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {orders.map(o => (
              <div key={o.id} style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
                <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontWeight: 600 }}>{o.site_name || '外站#' + o.site_id} · 单号 {o.order_no}</div>
                    <div className="text-secondary" style={{ fontSize: 12, marginTop: 2 }}>
                      方向：{o.direction === 'out' ? '贡献点支出(兑换外站积分)' : '外部入账'} · 金额：{o.amount} · 用户：{o.username || o.user_id || '—'}
                    </div>
                    <div className="text-secondary" style={{ fontSize: 12 }}>站方单号：{o.site_order_no || '—'} · 创建 {o.created_at}{o.handled_at ? ` · 处理 ${o.handled_at}` : ''}</div>
                  </div>
                  <div className="text-right"><span className={`badge ${stColor[o.status] || 'badge-gray'}`}>{o.status}</span>
                    <div className="text-secondary" style={{ fontSize: 11, marginTop: 2 }}>回调 {o.notify_count} 次{o.notified ? ' ✓' : ''}</div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )
      )}

      {view === 'logs' && (
        logs.length === 0 ? <div className="empty-state"><p>暂无兑换审计日志</p></div> : (
          <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
            {logs.map(l => (
              <div key={l.id} style={{ padding: '10px 16px', borderBottom: '1px solid var(--border)' }}>
                <div style={{ fontSize: 13 }}><code>{l.order_no || '—'}</code> · <b>{l.action}</b></div>
                <div className="text-secondary" style={{ fontSize: 12 }}>{l.created_at}</div>
                {l.detail && <div className="text-secondary" style={{ fontSize: 12, wordBreak: 'break-all' }}>{l.detail}</div>}
              </div>
            ))}
          </div>
        )
      )}
    </div>
  );
}

// ============ 缴费单 / 缴费链接管理 ============
function PayLinkManager({ showToast }) {
  const [userQuery, setUserQuery] = useState('');
  const [amount, setAmount] = useState(10);
  const [direction, setDirection] = useState('out');
  const [subject, setSubject] = useState('缴费单');
  const [siteId, setSiteId] = useState('self');
  const [sites, setSites] = useState([]);
  const [isPublic, setIsPublic] = useState(false);
  const [busy, setBusy] = useState(false);
  const [link, setLink] = useState('');
  const [orders, setOrders] = useState([]);
  const [loading, setLoading] = useState(true);

  const load = () => {
    setLoading(true);
    api.get('/api/pay-confirm/admin/orders')
      .then(d => setOrders(d.orders || []))
      .catch(e => showToast && showToast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  useEffect(() => {
    api.get('/api/pay-confirm/admin/sites')
      .then(d => setSites(d.sites || []))
      .catch(() => {});
  }, []);

  const gen = async () => {
    if (!isPublic && !userQuery.trim()) return showToast && showToast('请输入用户名或昵称，或勾选公共缴费单', 'error');
    setBusy(true);
    try {
      const d = await api.post('/api/pay-confirm/admin/link', {
        username: userQuery.trim(),
        amount: Number(amount),
        direction,
        subject,
        site_id: siteId,
        is_public: isPublic,
      });
      setLink(d.link);
      showToast && showToast('缴费链接已生成', 'success');
      load();
    } catch (e) {
      showToast && showToast(e.message || '生成失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const copy = (text) => {
    navigator.clipboard.writeText(text)
      .then(() => showToast && showToast('链接已复制', 'success'))
      .catch(() => prompt('复制链接：', text));
  };

  const dirText = (d) => (d === 'out' ? '扣贡献点' : '加贡献点');
  const statusText = (s) => ({ pending: '待支付', awaiting_confirm: '待确认', success: '已完成', fail: '已失败' }[s] || s);

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>生成缴费链接</h3>
        <p className="text-secondary" style={{ fontSize: 13 }}>
          生成后把链接发给用户，用户打开页面点「确认支付」才会真正变动贡献点。
          公共缴费单不绑定具体用户，任何登录用户打开链接即可为自己缴费。
        </p>
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>扣款主体</div>
            <select className="input" style={{ width: 160 }} value={siteId} onChange={e => setSiteId(e.target.value)}>
              <option value="self">本站（官网自营）</option>
              {sites.filter(s => s.name !== '官网自营').map(s => (
                <option key={s.id} value={s.id}>{s.name}{s.enabled ? '' : '（已停用）'}</option>
              ))}
            </select>
          </div>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>用户名 / 昵称</div>
            <input className="input" style={{ width: 160 }} value={userQuery} onChange={e => setUserQuery(e.target.value)}
              disabled={isPublic} placeholder={isPublic ? '（公共单，无需指定）' : '如 morzane'} />
          </div>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>金额（贡献点）</div>
            <input className="input" style={{ width: 110 }} type="number" min="1" value={amount} onChange={e => setAmount(e.target.value)}  step="0.01"/>
          </div>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>方向</div>
            <select className="input" style={{ width: 130 }} value={direction} onChange={e => setDirection(e.target.value)}>
              <option value="out">扣除贡献点</option>
              <option value="in">增加贡献点</option>
            </select>
          </div>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>项目说明</div>
            <input className="input" style={{ width: 160 }} value={subject} onChange={e => setSubject(e.target.value)} placeholder="如 服务器续费" />
          </div>
          <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, paddingBottom: 8, cursor: 'pointer' }}>
            <input type="checkbox" checked={isPublic} onChange={e => setIsPublic(e.target.checked)} /> 公共缴费单
          </label>
          <button className="btn btn-primary" disabled={busy} onClick={gen}>{busy ? '生成中…' : '生成缴费链接'}</button>
        </div>

        {link && (
          <div style={{ marginTop: 14, padding: 12, background: 'var(--bg-secondary, #f6f9ff)', borderRadius: 10 }}>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 6 }}>缴费链接（可发给用户）</div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <code style={{ fontSize: 12, wordBreak: 'break-all', flex: 1 }}>{link}</code>
              <button className="btn btn-secondary" onClick={() => copy(link)}>复制</button>
              <a className="btn btn-secondary" href={link} target="_blank" rel="noreferrer">打开</a>
            </div>
          </div>
        )}
      </div>

      <div className="card">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
          <h3 style={{ margin: 0 }}>缴费单列表</h3>
          <button className="btn btn-secondary" onClick={load}>刷新</button>
        </div>
        {loading ? <p className="text-secondary">加载中…</p> : orders.length === 0 ? (
          <p className="text-secondary">暂无缴费单</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%', fontSize: 13 }}>
              <thead>
                <tr>
                  <th>订单号</th><th>用户</th><th>金额</th><th>方向</th><th>项目</th><th>主体</th><th>状态</th><th>创建时间</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {orders.map(o => (
                  <tr key={o.id}>
                    <td><code style={{ fontSize: 11 }}>{o.order_no}</code></td>
                    <td>{o.is_public ? <span className="text-secondary">公共单</span> : (o.nickname || o.username || o.user_id)}</td>
                    <td>{o.amount}</td>
                    <td>{dirText(o.direction)}</td>
                    <td>{o.subject || '-'}</td>
                    <td>{o.site_name || '-'}</td>
                    <td>{statusText(o.status)}</td>
                    <td className="text-secondary" style={{ fontSize: 12 }}>{o.created_at}</td>
                    <td>
                      {o.link ? (
                        <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => copy(o.link)}>复制链接</button>
                      ) : <span className="text-secondary">-</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

// ============ 聊天气泡管理 ============
function BubbleManager({ showToast }) {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [edit, setEdit] = useState(null);
  const blank = { name: '', bg_color: '#e8f0fe', text_color: '#1a3d7c', border_color: '', price: 0, is_active: true, sort_order: 0 };

  const load = () => {
    setLoading(true);
    api.get('/api/chat/admin/bubbles')
      .then(d => setList(d.bubbles || []))
      .catch(e => showToast && showToast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const save = async () => {
    try {
      if (edit.id) await api.put(`/api/chat/admin/bubbles/${edit.id}`, edit);
      else await api.post('/api/chat/admin/bubbles', edit);
      showToast && showToast('已保存', 'success');
      setEdit(null); load();
    } catch (e) { showToast && showToast(e.message || '保存失败', 'error'); }
  };

  const del = async (id) => {
    if (!confirm('确认删除该气泡？')) return;
    try { await api.delete(`/api/chat/admin/bubbles/${id}`); showToast && showToast('已删除', 'success'); load(); }
    catch (e) { showToast && showToast(e.message || '删除失败', 'error'); }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3 style={{ margin: 0 }}>聊天气泡</h3>
          <button className="btn btn-primary" onClick={() => setEdit({ ...blank })}>新增气泡</button>
        </div>
        <p className="text-secondary" style={{ fontSize: 13, marginBottom: 0 }}>用户用贡献点购买后在聊天中显示对应颜色气泡。</p>
      </div>

      {edit && (
        <div className="card" style={{ marginBottom: 16 }}>
          <h4 style={{ marginTop: 0 }}>{edit.id ? `编辑气泡 #${edit.id}` : '新增气泡'}</h4>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>名称</div>
              <input className="input" style={{ width: 140 }} value={edit.name} onChange={e => setEdit({ ...edit, name: e.target.value })} />
            </div>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>背景色</div>
              <input type="color" value={edit.bg_color} onChange={e => setEdit({ ...edit, bg_color: e.target.value })} />
            </div>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>文字色</div>
              <input type="color" value={edit.text_color} onChange={e => setEdit({ ...edit, text_color: e.target.value })} />
            </div>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>边框色</div>
              <input type="color" value={edit.border_color || '#ffffff'} onChange={e => setEdit({ ...edit, border_color: e.target.value })} />
            </div>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>价格（贡献点）</div>
              <input className="input" style={{ width: 110 }} type="number" min="0" value={edit.price} onChange={e => setEdit({ ...edit, price: e.target.value })}  step="0.01"/>
            </div>
            <div>
              <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>排序</div>
              <input className="input" style={{ width: 80 }} type="number" value={edit.sort_order} onChange={e => setEdit({ ...edit, sort_order: e.target.value })} />
            </div>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
              <input type="checkbox" checked={!!edit.is_active} onChange={e => setEdit({ ...edit, is_active: e.target.checked })} /> 上架
            </label>
          </div>
          <div style={{ marginTop: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
            <div style={{ padding: '6px 12px', borderRadius: 12, background: edit.bg_color, color: edit.text_color, border: edit.border_color ? `1px solid ${edit.border_color}` : 'none' }}>
              预览：{edit.name || '气泡'}
            </div>
            <button className="btn btn-primary" onClick={save}>保存</button>
            <button className="btn btn-secondary" onClick={() => setEdit(null)}>取消</button>
          </div>
        </div>
      )}

      <div className="card">
        {loading ? <p className="text-secondary">加载中…</p> : (
          <table className="table" style={{ width: '100%', fontSize: 13 }}>
            <thead><tr><th>ID</th><th>预览</th><th>名称</th><th>价格</th><th>排序</th><th>状态</th><th>操作</th></tr></thead>
            <tbody>
              {list.map(b => (
                <tr key={b.id}>
                  <td>{b.id}</td>
                  <td><span style={{ padding: '3px 10px', borderRadius: 12, background: b.bg_color, color: b.text_color, border: b.border_color ? `1px solid ${b.border_color}` : 'none' }}>{b.name}</span></td>
                  <td>{b.name}</td>
                  <td>{b.price}</td>
                  <td>{b.sort_order}</td>
                  <td>{b.is_active ? '上架' : '下架'}</td>
                  <td style={{ display: 'flex', gap: 6 }}>
                    <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => setEdit({ ...b })}>编辑</button>
                    <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => del(b.id)}>删除</button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

/* ============ 公共表情包管理 ============ */
function StickerManager({ showToast }) {
  const [list, setList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const fileRef = useRef(null);

  const load = () => {
    setLoading(true);
    api.get('/api/chat/admin/stickers')
      .then(d => setList(d.stickers || []))
      .catch(e => showToast && showToast(e.message, 'error'))
      .finally(() => setLoading(false));
  };
  useEffect(() => { load(); }, []);

  const upload = async (file) => {
    if (!file) return;
    if (!file.type.startsWith('image/')) return showToast && showToast('只能上传图片', 'error');
    if (file.size > 2 * 1024 * 1024) return showToast && showToast('图片不能超过 2MB', 'error');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('name', name);
      const token = getToken();
      const res = await fetch('/api/chat/admin/stickers', {
        method: 'POST',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        body: fd,
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || '上传失败');
      showToast && showToast('已上传', 'success');
      setName('');
      if (fileRef.current) fileRef.current.value = '';
      load();
    } catch (e) {
      showToast && showToast(e.message || '上传失败', 'error');
    } finally { setBusy(false); }
  };

  const del = async (id) => {
    if (!confirm('确认删除该表情包？')) return;
    try { await api.delete(`/api/chat/admin/stickers/${id}`); showToast && showToast('已删除', 'success'); load(); }
    catch (e) { showToast && showToast(e.message || '删除失败', 'error'); }
  };

  return (
    <div>
      <div className="card" style={{ marginBottom: 16 }}>
        <h3 style={{ marginTop: 0 }}>公共表情包</h3>
        <p className="text-secondary" style={{ fontSize: 13 }}>
          全站公共表情包，所有用户聊天时均可使用。上传的图片会自动压缩（最长边 240px，保留透明通道）。
        </p>
        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }}>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>名称（可选）</div>
            <input className="input" style={{ width: 160 }} value={name} onChange={e => setName(e.target.value)} placeholder="如：点赞" />
          </div>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>图片（≤2MB）</div>
            <input ref={fileRef} type="file" accept="image/*" disabled={busy}
              onChange={e => upload(e.target.files && e.target.files[0])} />
          </div>
          {busy && <span className="text-secondary" style={{ fontSize: 13 }}>上传中…</span>}
        </div>
      </div>

      <div className="card">
        {loading ? <p className="text-secondary">加载中…</p> : list.length === 0 ? (
          <p className="text-secondary">暂无公共表情包。</p>
        ) : (
          <div style={{ display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            {list.map(s => (
              <div key={s.id} style={{ width: 96, textAlign: 'center' }}>
                <img src={s.url} alt={s.name || ''} style={{ width: 88, height: 88, objectFit: 'contain', background: 'rgba(0,0,0,.15)', borderRadius: 8 }} />
                <div className="text-secondary" style={{ fontSize: 12, margin: '4px 0' }}>{s.name || `#${s.id}`}</div>
                <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => del(s.id)}>删除</button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/* ============ 捐赠墙 / 公账管理 ============ */
const EMPTY_DONATION_FORM = {
  direction: 'in',
  userId: null,
  userLabel: '',
  amount: '',
  ratio: '',
  purpose: '',
  note: '',
  occurredOn: new Date().toISOString().slice(0, 10),
  isPublic: true,
  materials: [],
};

function DonationManager({ showToast }) {
  const [summary, setSummary] = useState(null);
  const [qrUrl, setQrUrl] = useState('');
  const [list, setList] = useState([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [direction, setDirection] = useState('');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);

  const [form, setForm] = useState({ ...EMPTY_DONATION_FORM });
  const [editingId, setEditingId] = useState(null);

  const [searchQ, setSearchQ] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const qrRef = useRef(null);
  const matRef = useRef(null);

  const PAGE_SIZE = 20;
  const isIn = form.direction === 'in';
  const previewPoints = isIn
    ? Math.round((Number(form.amount) || 0) * (Number(form.ratio) || 0) * 100) / 100
    : 0;

  const loadSummary = () => {
    api.get('/api/donation/summary')
      .then(d => { setSummary(d.summary); setQrUrl(d.qrUrl || ''); })
      .catch(e => showToast(e.message, 'error'));
  };

  const loadList = (p = page, dir = direction) => {
    setLoading(true);
    const q = [`page=${p}`, `limit=${PAGE_SIZE}`];
    if (dir) q.push(`direction=${dir}`);
    api.get(`/api/donation/ledger?${q.join('&')}`)
      .then(d => { setList(d.list || []); setTotal(d.total || 0); })
      .catch(e => showToast(e.message, 'error'))
      .finally(() => setLoading(false));
  };

  useEffect(() => { loadSummary(); loadList(1, ''); }, []);

  const resetForm = () => {
    setForm({ ...EMPTY_DONATION_FORM });
    setEditingId(null);
    setSearchQ('');
    setSearchResults([]);
  };

  // ---- 成员搜索 ----
  const doSearch = async () => {
    const q = searchQ.trim();
    if (!q) return;
    setSearching(true);
    try {
      const d = await api.get(`/api/donation/admin/search-users?q=${encodeURIComponent(q)}`);
      setSearchResults(d.users || []);
      if (!d.users?.length) showToast('没有匹配的成员', 'error');
    } catch (e) {
      showToast(e.message || '搜索失败', 'error');
    } finally {
      setSearching(false);
    }
  };

  // ---- 材料上传 ----
  const onPickMaterials = async (e) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!files.length) return;
    for (const f of files) {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      if (!isPdf && !f.type.startsWith('image/')) {
        showToast(`不支持的文件类型：${f.name}`, 'error');
        return;
      }
      if (!isPdf && f.size > 5 * 1024 * 1024) { showToast(`图片不能超过 5MB：${f.name}`, 'error'); return; }
      if (isPdf && f.size > 20 * 1024 * 1024) { showToast(`PDF 不能超过 20MB：${f.name}`, 'error'); return; }
    }
    setBusy(true);
    try {
      const fd = new FormData();
      files.forEach(f => fd.append('files', f));
      const token = getToken();
      const res = await fetch('/api/donation/admin/materials', {
        method: 'POST',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        body: fd,
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || '上传失败');
      setForm(prev => ({ ...prev, materials: [...prev.materials, ...(j.materials || [])] }));
      showToast(`已上传 ${j.materials?.length || 0} 份材料`, 'success');
    } catch (e2) {
      showToast(e2.message || '上传失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const removeMaterial = (idx) => {
    setForm(prev => ({ ...prev, materials: prev.materials.filter((_, i) => i !== idx) }));
  };

  // ---- 收款码 ----
  const onPickQr = async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) return showToast('收款码必须是图片', 'error');
    setBusy(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const token = getToken();
      const res = await fetch('/api/donation/admin/qr', {
        method: 'POST',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
        body: fd,
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || '上传失败');
      setQrUrl(j.qrUrl);
      showToast('收款码已更新', 'success');
    } catch (e2) {
      showToast(e2.message || '上传失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  // ---- 提交账目 ----
  const submit = async () => {
    if (!(Number(form.amount) > 0)) return showToast('金额必须大于 0', 'error');
    if (isIn && !form.userId) return showToast('请先搜索并选择捐赠成员', 'error');
    if (!isIn && !form.purpose.trim()) return showToast('请填写支出用处', 'error');
    setBusy(true);
    try {
      const payload = {
        direction: form.direction,
        userId: form.userId,
        amount: Number(form.amount),
        ratio: Number(form.ratio) || 0,
        purpose: form.purpose.trim(),
        note: form.note.trim(),
        occurredOn: form.occurredOn,
        isPublic: form.isPublic,
        materialsJson: JSON.stringify(form.materials),
      };
      if (editingId) {
        await api.put(`/api/donation/admin/entry/${editingId}`, payload);
        showToast('账目已更新', 'success');
      } else {
        await api.post('/api/donation/admin/entry', payload);
        showToast('账目已新增', 'success');
      }
      resetForm();
      loadSummary();
      loadList(page, direction);
    } catch (e) {
      showToast(e.message || '保存失败', 'error');
    } finally {
      setBusy(false);
    }
  };

  const startEdit = (row) => {
    setEditingId(row.id);
    setForm({
      direction: row.direction,
      userId: row.donor?.id || null,
      userLabel: row.donor ? (row.donor.nickname || row.donor.username) : '',
      amount: String(row.amount),
      ratio: String(row.ratio || ''),
      purpose: row.purpose || '',
      note: row.note || '',
      occurredOn: row.occurredOn,
      isPublic: !row.anonymous,
      materials: row.materials || [],
    });
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const remove = async (id) => {
    if (!confirm('确认删除该账目？若为入账，已发放的贡献点会被自动扣回。')) return;
    try {
      await api.delete(`/api/donation/admin/entry/${id}`);
      showToast('已删除（贡献点已回滚）', 'success');
      if (editingId === id) resetForm();
      loadSummary();
      loadList(page, direction);
    } catch (e) {
      showToast(e.message || '删除失败', 'error');
    }
  };

  const statusText = (row) => (row.direction === 'in'
    ? (row.anonymous ? '匿名' : (row.donor?.nickname || '-'))
    : (row.purpose || '-'));

  return (
    <div>
      {/* 公账概览 + 收款码 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="flex-between" style={{ flexWrap: 'wrap', gap: 12 }}>
          <h3 style={{ margin: 0 }}>公账概览</h3>
          <div className="flex" style={{ gap: 8, alignItems: 'center' }}>
            <input ref={qrRef} type="file" accept="image/*" style={{ display: 'none' }} onChange={onPickQr} />
            <button className="btn btn-secondary" disabled={busy} onClick={() => qrRef.current && qrRef.current.click()}>
              {qrUrl ? '替换收款码' : '上传收款码'}
            </button>
          </div>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 10, marginTop: 14 }}>
          {[
            { label: '累计收入(元)', value: summary?.income, color: 'var(--success)' },
            { label: '累计支出(元)', value: summary?.expense, color: 'var(--danger)' },
            { label: '公账余额(元)', value: summary?.balance, color: 'var(--primary)' },
            { label: '入账笔数', value: summary?.inCount, color: 'var(--text)' },
            { label: '支出笔数', value: summary?.outCount, color: 'var(--text)' },
            { label: '累计发放贡献点', value: summary?.pointsTotal, color: 'var(--warning)' },
          ].map(s => (
            <div key={s.label} style={{ background: 'var(--input-bg)', borderRadius: 10, padding: '10px 12px' }}>
              <div className="text-secondary" style={{ fontSize: 12 }}>{s.label}</div>
              <div style={{ fontSize: 18, fontWeight: 700, marginTop: 2, color: s.color }}>{s.value ?? 0}</div>
            </div>
          ))}
        </div>
        {qrUrl && (
          <div style={{ marginTop: 12 }}>
            <img src={qrUrl} alt="收款码" style={{ width: 96, borderRadius: 8, border: '1px solid var(--border)' }} />
          </div>
        )}
      </div>

      {/* 新增 / 编辑账目 */}
      <div className="card" style={{ marginBottom: 16 }}>
        <div className="flex-between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
          <h3 style={{ margin: 0 }}>{editingId ? `编辑账目 #${editingId}` : '新增账目'}</h3>
          {editingId && <button className="btn btn-secondary btn-sm" onClick={resetForm}>取消编辑</button>}
        </div>

        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>类型</div>
            <select className="input" style={{ width: 120 }} value={form.direction}
              disabled={!!editingId}
              onChange={e => setForm({ ...form, direction: e.target.value })}>
              <option value="in">入账（捐赠）</option>
              <option value="out">支出</option>
            </select>
          </div>

          {isIn ? (
            <>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>捐赠成员</div>
                <div className="flex" style={{ gap: 6 }}>
                  <input className="input" style={{ width: 170 }} value={searchQ} placeholder="用户名 / 昵称 / ID"
                    onChange={e => setSearchQ(e.target.value)}
                    onKeyDown={e => { if (e.key === 'Enter') doSearch(); }} />
                  <button className="btn btn-secondary" disabled={searching} onClick={doSearch}>{searching ? '搜索中' : '搜索'}</button>
                </div>
              </div>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>已选成员</div>
                <div className="input" style={{ width: 150, display: 'flex', alignItems: 'center', minHeight: 38 }}>
                  {form.userId ? (form.userLabel || `#${form.userId}`) : <span className="text-secondary">未选择</span>}
                </div>
              </div>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>金额（元）</div>
                <input className="input" style={{ width: 110 }} type="number" step="0.01" min="0" value={form.amount}
                  onChange={e => setForm({ ...form, amount: e.target.value })} />
              </div>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>比例（点/元）</div>
                <input className="input" style={{ width: 110 }} type="number" step="0.01" min="0" value={form.ratio}
                  onChange={e => setForm({ ...form, ratio: e.target.value })} />
              </div>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>发放贡献点</div>
                <div className="input" style={{ width: 110, display: 'flex', alignItems: 'center', minHeight: 38, fontWeight: 700, color: 'var(--warning)' }}>
                  {previewPoints}
                </div>
              </div>
            </>
          ) : (
            <>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>用处</div>
                <input className="input" style={{ width: 220 }} value={form.purpose} placeholder="如 服务器续费"
                  onChange={e => setForm({ ...form, purpose: e.target.value })} />
              </div>
              <div>
                <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>金额（元）</div>
                <input className="input" style={{ width: 110 }} type="number" step="0.01" min="0" value={form.amount}
                  onChange={e => setForm({ ...form, amount: e.target.value })} />
              </div>
            </>
          )}

          <div>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>日期</div>
            <input className="input" style={{ width: 150 }} type="date" value={form.occurredOn}
              onChange={e => setForm({ ...form, occurredOn: e.target.value })} />
          </div>
          <div style={{ flex: 1, minWidth: 160 }}>
            <div className="text-secondary" style={{ fontSize: 12, marginBottom: 4 }}>备注</div>
            <input className="input" style={{ width: '100%' }} value={form.note} placeholder="可选"
              onChange={e => setForm({ ...form, note: e.target.value })} />
          </div>
          {isIn && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, paddingBottom: 10, cursor: 'pointer' }}>
              <input type="checkbox" checked={form.isPublic} onChange={e => setForm({ ...form, isPublic: e.target.checked })} />
              公开展示捐赠者
            </label>
          )}
        </div>

        {searchResults.length > 0 && (
          <div className="card" style={{ marginTop: 10, padding: 8, maxHeight: 180, overflowY: 'auto' }}>
            {searchResults.map(u => (
              <button key={u.id} className="admin-side-item" style={{ color: 'var(--text)' }}
                onClick={() => {
                  setForm(prev => ({ ...prev, userId: u.id, userLabel: u.nickname || u.username }));
                  setSearchResults([]);
                  setSearchQ('');
                }}>
                {u.nickname || u.username} <span className="text-secondary" style={{ fontSize: 12 }}>@{u.username} · 余额 {u.contribution}</span>
              </button>
            ))}
          </div>
        )}

        {/* 材料 */}
        <div style={{ marginTop: 12 }}>
          <div className="flex" style={{ gap: 8, alignItems: 'center', marginBottom: 6, flexWrap: 'wrap' }}>
            <span className="text-secondary" style={{ fontSize: 12 }}>凭证材料（图片 ≤5MB / PDF ≤20MB，数量不限）</span>
            <input ref={matRef} type="file" multiple accept="image/*,application/pdf" style={{ display: 'none' }} onChange={onPickMaterials} />
            <button className="btn btn-secondary btn-sm" disabled={busy} onClick={() => matRef.current && matRef.current.click()}>+ 添加材料</button>
          </div>
          {form.materials.length > 0 && (
            <div className="flex" style={{ gap: 8, flexWrap: 'wrap' }}>
              {form.materials.map((m, i) => (
                <div key={i} style={{ position: 'relative' }}>
                  {m.type === 'image'
                    ? <img src={m.url} alt={m.name} style={{ width: 64, height: 64, objectFit: 'cover', borderRadius: 8, border: '1px solid var(--border)' }} />
                    : <div style={{ width: 64, height: 64, borderRadius: 8, border: '1px solid var(--border)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11 }}>PDF</div>}
                  <button onClick={() => removeMaterial(i)} title="移除"
                    style={{ position: 'absolute', top: -6, right: -6, width: 18, height: 18, borderRadius: '50%', border: 'none', background: 'var(--danger)', color: '#fff', cursor: 'pointer', fontSize: 11, lineHeight: 1 }}>×</button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div style={{ marginTop: 14 }}>
          <button className="btn btn-primary" disabled={busy} onClick={submit}>
            {busy ? '保存中…' : (editingId ? '保存修改' : (isIn ? '记一笔入账' : '记一笔支出'))}
          </button>
        </div>
      </div>

      {/* 明细 */}
      <div className="card">
        <div className="flex-between" style={{ marginBottom: 10, flexWrap: 'wrap', gap: 10 }}>
          <h3 style={{ margin: 0 }}>出入账明细（共 {total} 条）</h3>
          <div className="flex" style={{ gap: 6 }}>
            {[['', '全部'], ['in', '入账'], ['out', '支出']].map(([v, label]) => (
              <button key={v || 'all'} className={`btn btn-sm ${direction === v ? 'btn-primary' : 'btn-secondary'}`}
                onClick={() => { setDirection(v); setPage(1); loadList(1, v); }}>{label}</button>
            ))}
            <button className="btn btn-secondary btn-sm" onClick={() => loadList(page, direction)}>刷新</button>
          </div>
        </div>

        {loading ? <p className="text-secondary">加载中…</p> : list.length === 0 ? (
          <p className="text-secondary">暂无记录</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table className="table" style={{ width: '100%', fontSize: 13 }}>
              <thead>
                <tr>
                  <th>日期</th><th>类型</th><th>捐赠人 / 用处</th><th>金额</th>
                  <th>比例</th><th>贡献点</th><th>备注</th><th>材料</th><th>操作</th>
                </tr>
              </thead>
              <tbody>
                {list.map(r => (
                  <tr key={r.id}>
                    <td className="text-secondary" style={{ fontSize: 12 }}>{r.occurredOn}</td>
                    <td>
                      <span className="badge" style={{
                        background: r.direction === 'in' ? 'rgba(16,185,129,.15)' : 'rgba(239,68,68,.15)',
                        color: r.direction === 'in' ? 'var(--success)' : 'var(--danger)',
                      }}>{r.direction === 'in' ? '入账' : '支出'}</span>
                    </td>
                    <td>{statusText(r)}</td>
                    <td style={{ fontWeight: 700, color: r.direction === 'in' ? 'var(--success)' : 'var(--danger)' }}>
                      {r.direction === 'in' ? '+' : '-'}{r.amount}
                    </td>
                    <td className="text-secondary">{r.direction === 'in' ? (r.ratio || 0) : '—'}</td>
                    <td className="text-secondary">{r.direction === 'in' ? r.points : '—'}</td>
                    <td className="text-secondary" style={{ fontSize: 12, maxWidth: 180 }}>{r.note || '—'}</td>
                    <td>{r.materials?.length || 0}</td>
                    <td style={{ display: 'flex', gap: 6 }}>
                      <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => startEdit(r)}>编辑</button>
                      <button className="btn btn-secondary" style={{ padding: '2px 8px', fontSize: 12 }} onClick={() => remove(r.id)}>删除</button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {Math.ceil(total / PAGE_SIZE) > 1 && (
          <div className="flex" style={{ gap: 8, justifyContent: 'center', marginTop: 14, alignItems: 'center' }}>
            <button className="btn btn-secondary btn-sm" disabled={page <= 1} onClick={() => { setPage(page - 1); loadList(page - 1, direction); }}>上一页</button>
            <span className="text-secondary" style={{ fontSize: 13 }}>第 {page} / {Math.ceil(total / PAGE_SIZE)} 页</span>
            <button className="btn btn-secondary btn-sm" disabled={page >= Math.ceil(total / PAGE_SIZE)} onClick={() => { setPage(page + 1); loadList(page + 1, direction); }}>下一页</button>
          </div>
        )}
      </div>
    </div>
  );
}
