import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, uploadImage, uploadProjection, UPLOAD_LIMITS } from '../api';
import { useServerData } from '../context/ServerDataContext';
import { useToast } from '../components/UI';
import { requireLogin, timeAgo } from '../utils';
import '../styles/projections.css';

// 文件大小格式化
export function formatBytes(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const PLACEHOLDER_COVER = '/icon.png';

/**
 * 投影仓库：浏览 / 搜索 / 分类筛选 / 上传（封面可选：上传游戏内截图，或发布后在详情页用本机 GPU 渲染）
 */
export default function Projections() {
  const navigate = useNavigate();
  const { showToast } = useToast();
  const fileInput = useRef(null);
  const coverInput = useRef(null);

  // SSR/SSG：服务端预取了「无参数第一页」的投影列表
  const seeded = useServerData('projections');
  const seededOk = !!seeded;
  const seededUsed = useRef(seededOk);

  const [projections, setProjections] = useState(seededOk ? (seeded.projections || []) : []);
  const [total, setTotal] = useState(seededOk ? (seeded.total || 0) : 0);
  const [page, setPage] = useState(1);
  const [q, setQ] = useState('');
  const [search, setSearch] = useState('');
  const [category, setCategory] = useState('');
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(!seededOk);

  // 上传表单
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [desc, setDesc] = useState('');
  const [tags, setTags] = useState('');
  const [catId, setCatId] = useState('');
  const [version, setVersion] = useState('');
  const [changelog, setChangelog] = useState('');
  const [file, setFile] = useState(null);
  const [cover, setCover] = useState('');
  const [coverUploading, setCoverUploading] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [publishing, setPublishing] = useState(false);

  const load = useCallback((p, kw, cat) => {
    setLoading(true);
    const params = new URLSearchParams({ page: p, limit: 12 });
    if (kw) params.set('q', kw);
    if (cat) params.set('category', cat);
    api.get(`/api/projections?${params.toString()}`)
      .then(d => {
        setProjections(prev => (p > 1 ? [...prev, ...d.projections] : d.projections));
        setTotal(d.total);
      })
      .catch(() => showToast('投影列表加载失败', 'error'))
      .finally(() => setLoading(false));
  }, [showToast]);

  useEffect(() => {
    api.get('/api/projections/categories').then(d => setCategories(d.categories || [])).catch(() => {});
  }, []);

  useEffect(() => {
    if (seededUsed.current) { seededUsed.current = false; return; }
    load(1, '', '');
  }, [load]);

  const doSearch = (cat = category) => {
    setPage(1);
    setSearch(q.trim());
    load(1, q.trim(), cat);
  };

  const pickCategory = (slug) => {
    setCategory(slug);
    doSearch(slug);
  };

  const handleFile = (e) => {
    const f = e.target.files?.[0];
    if (f && !f.name.toLowerCase().endsWith('.litematic')) {
      showToast('仅支持 .litematic 投影文件', 'error');
      e.target.value = '';
      return;
    }
    setFile(f || null);
  };

  const handleCoverFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (!UPLOAD_LIMITS.exts.includes(String(f.name.split('.').pop() || '').toLowerCase())) {
      showToast('封面仅支持 png / jpg / webp / gif', 'error');
      return;
    }
    if (f.size > UPLOAD_LIMITS.maxSizeMB * 1024 * 1024) {
      showToast(`封面图片超过 ${UPLOAD_LIMITS.maxSizeMB}MB 限制`, 'error');
      return;
    }
    setCoverUploading(true);
    try {
      const url = await uploadImage(f);
      setCover(url);
      showToast('封面已上传', 'success');
    } catch (err) {
      showToast(err.message || '封面上传失败', 'error');
    } finally {
      setCoverUploading(false);
    }
  };

  const resetForm = () => {
    setTitle(''); setDesc(''); setTags(''); setCatId(''); setVersion(''); setChangelog('');
    setFile(null); setCover('');
  };

  const publish = async () => {
    if (!requireLogin(navigate)) return;
    if (!title.trim()) { showToast('请输入投影标题', 'error'); return; }
    if (!file) { showToast('请选择 .litematic 投影文件', 'error'); return; }
    setPublishing(true);
    try {
      setUploading(true);
      setUploadProgress(0);
      const url = await uploadProjection(file, p => setUploadProgress(p));
      setUploading(false);
      const d = await api.post('/api/projections', {
        title: title.trim(),
        description: desc.trim(),
        fileUrl: url,
        fileSize: file.size,
        tags: tags.split(/[,，]/).map(t => t.trim()).filter(Boolean).join(','),
        categoryId: catId ? Number(catId) : null,
        version: version.trim() || undefined,
        changelog: changelog.trim(),
        coverUrl: cover || undefined,
      });
      showToast('投影发布成功', 'success');
      resetForm();
      setShowForm(false);
      setPage(1);
      if (d && d.slug && cover) navigate(`/projections/${d.slug}`);
      else load(1, search, category);
    } catch (e) {
      showToast(e.message || '发布失败', 'error');
    } finally {
      setUploading(false);
      setPublishing(false);
    }
  };

  const download = async (p, e) => {
    if (e) e.stopPropagation();
    try {
      const d = await api.post(`/api/projections/${p.slug || p.id}/download`, {});
      window.open(d.url, '_blank');
    } catch (err) {
      showToast(err.message || '下载失败', 'error');
    }
  };

  return (
    <div className="fade-in-up proj-page">
      <div className="page-banner" style={{ backgroundImage: 'linear-gradient(rgba(0,0,0,0.45), rgba(0,0,0,0.45)), url(/2.png?v=20260806)' }}>
        <div className="page-banner-content">
          <h1>投影仓库</h1>
          <p>上传、分享与预览 Minecraft Litematica 投影文件 · 支持版本历史、封面与 3D 预览</p>
        </div>
      </div>

      <div className="card proj-toolbar">
        <div className="proj-search-row">
          <div className="proj-search">
            <input
              className="form-input"
              placeholder="搜索投影标题 / 标签 / 描述..."
              value={q}
              onChange={e => setQ(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && doSearch()}
            />
            <button className="btn btn-secondary" onClick={() => doSearch()}>搜索</button>
          </div>
          <button className="btn btn-primary" onClick={() => { if (!requireLogin(navigate, '请先登录后上传投影')) return; setShowForm(s => !s); }}>
            {showForm ? '收起上传' : '+ 上传投影'}
          </button>
        </div>

        {categories.length > 0 && (
          <div className="proj-cats">
            <button type="button" className={`proj-cat${category === '' ? ' is-active' : ''}`} onClick={() => pickCategory('')}>全部</button>
            {categories.map(c => (
              <button key={c.id} type="button" className={`proj-cat${category === c.slug ? ' is-active' : ''}`} onClick={() => pickCategory(c.slug)}>
                {c.name}<span className="proj-cat-n">{c.count}</span>
              </button>
            ))}
          </div>
        )}

        {showForm && (
          <div className="proj-form">
            <div className="proj-form-grid">
              <div className="form-group">
                <label className="form-label">投影标题 *</label>
                <input className="form-input" value={title} onChange={e => setTitle(e.target.value)} placeholder="例如：现代别墅 32×24" maxLength={60} />
              </div>
              <div className="form-group">
                <label className="form-label">分类</label>
                <select className="form-input" value={catId} onChange={e => setCatId(e.target.value)}>
                  <option value="">（不选分类）</option>
                  {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">描述</label>
              <textarea className="form-input" rows={3} value={desc} onChange={e => setDesc(e.target.value)} placeholder="建筑风格、需要的方块清单、使用建议等" />
            </div>
            <div className="form-group">
              <label className="form-label">标签（用逗号分隔）</label>
              <input className="form-input" value={tags} onChange={e => setTags(e.target.value)} placeholder="例如：建筑, 生存, 别墅" />
            </div>
            <div className="proj-form-grid">
              <div className="form-group">
                <label className="form-label">版本号（可选）</label>
                <input className="form-input" value={version} onChange={e => setVersion(e.target.value)} placeholder="默认 v1.0" maxLength={20} />
              </div>
              <div className="form-group">
                <label className="form-label">变更说明（可选）</label>
                <input className="form-input" value={changelog} onChange={e => setChangelog(e.target.value)} placeholder="例如：初版发布" maxLength={200} />
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">投影文件（.litematic，最大 20MB）*</label>
              <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input ref={fileInput} type="file" accept=".litematic" hidden onChange={handleFile} />
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileInput.current.click()} disabled={uploading}>
                  {uploading ? `上传中 ${uploadProgress}%` : (file ? '重新选择' : '选择文件')}
                </button>
                {file && (
                  <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                    {file.name}（{formatBytes(file.size)}）
                    <button type="button" className="link-btn" onClick={() => setFile(null)}>移除</button>
                  </span>
                )}
              </div>
            </div>
            <div className="form-group">
              <label className="form-label">封面（可选：上传游戏内截图；不传则用公会 logo 占位，发布后可在详情页用本机显卡渲染）</label>
              <div className="proj-cover-row">
                <div className="proj-cover-thumb">
                  {cover ? <img src={cover} alt="封面预览" /> : <img src={PLACEHOLDER_COVER} alt="默认封面" className="is-placeholder" />}
                </div>
                <div className="proj-cover-actions">
                  <input ref={coverInput} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={handleCoverFile} />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => coverInput.current.click()} disabled={coverUploading}>
                    {coverUploading ? '上传中...' : (cover ? '更换截图' : '上传游戏截图')}
                  </button>
                  {cover && <button type="button" className="link-btn" onClick={() => setCover('')}>清除封面</button>}
                  <span className="proj-hint">图片 ≤ {UPLOAD_LIMITS.maxSizeMB}MB；过大投影（文件 &gt; 4MB 或尺寸 &gt; 384 格或方块 &gt; 15 万）不做渲染，用游戏截图即可</span>
                </div>
              </div>
            </div>
            <div className="flex" style={{ gap: 10, justifyContent: 'flex-end' }}>
              <button className="btn btn-secondary" onClick={() => { setShowForm(false); resetForm(); }}>取消</button>
              <button className="btn btn-primary" disabled={publishing || uploading || coverUploading} onClick={publish}>
                {publishing ? '发布中...' : '发布投影'}
              </button>
            </div>
          </div>
        )}
      </div>

      {loading && projections.length === 0 ? (
        <div className="loading"><div className="spinner" />加载中...</div>
      ) : projections.length === 0 ? (
        <div className="empty-state"><p>{search ? '未找到相关投影' : '仓库还是空的，快来上传第一个投影吧'}</p></div>
      ) : (
        <>
          <div className="proj-grid">
            {projections.map(p => {
              const link = `/projections/${p.slug || p.id}`;
              const coverUrl = p.cover_url || '';
              return (
                <div key={p.id} className="proj-card" onClick={() => navigate(link)}>
                  <div className="proj-card-cover">
                    {coverUrl
                      ? <img src={coverUrl} alt={p.title} loading="lazy" onError={e => { e.currentTarget.classList.add('is-broken'); e.currentTarget.src = PLACEHOLDER_COVER; }} />
                      : <img src={PLACEHOLDER_COVER} alt="默认封面" className="is-placeholder" />}
                    {p.category_name && <span className="proj-card-cat">{p.category_name}</span>}
                    {p.latest_version && <span className="proj-card-ver">{p.latest_version}</span>}
                  </div>
                  <div className="proj-card-body">
                    <h3 className="proj-card-title">{p.title}</h3>
                    <div className="proj-card-meta">
                      <Link to={`/profile/${p.author_username}`} onClick={e => e.stopPropagation()}>{p.author_nickname || p.author_username}</Link>
                      <span>·</span><span>{timeAgo(p.created_at)}</span>
                    </div>
                    <p className="proj-card-desc">{p.description || '暂无说明'}</p>
                    {p.tags?.length > 0 && (
                      <div className="proj-card-tags">
                        {p.tags.slice(0, 4).map(t => <span key={t} className="proj-tag">{t}</span>)}
                      </div>
                    )}
                    <div className="proj-card-foot">
                      <span>{formatBytes(p.file_size)}</span>
                      <span>{p.version_count ? `${p.version_count} 个版本` : ''}</span>
                      <span>下载 {p.downloads}</span>
                    </div>
                    <div className="proj-card-actions">
                      <button className="btn btn-primary btn-sm" onClick={e => { e.stopPropagation(); navigate(link); }}>查看 / 3D 预览</button>
                      <button className="btn btn-secondary btn-sm" onClick={e => download(p, e)}>下载</button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
          {projections.length < total && (
            <div className="flex-center" style={{ marginTop: 20 }}>
              <button className="btn btn-secondary" disabled={loading} onClick={() => { const np = page + 1; setPage(np); load(np, search, category); }}>
                {loading ? '加载中...' : '加载更多'}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
