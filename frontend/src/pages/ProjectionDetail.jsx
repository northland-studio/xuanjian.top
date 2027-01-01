import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, uploadImage, uploadProjection, UPLOAD_LIMITS } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import LitematicViewer, { SNAPSHOT_PRESETS } from '../components/LitematicViewer';
import { formatDate, timeAgo } from '../utils';
import { formatBytes } from './Projections';
import '../styles/projections.css';

const PLACEHOLDER_COVER = '/icon.png';
const MAX_SCREENSHOTS = 12;
// 渲染上限：文件 > 4MB、包围盒最长边 > 384 格、方块总数 > 15 万 → 不渲染（过大投影本次不渲染，用游戏内截图）
const RENDER_LIMITS = { maxFileBytes: 4 * 1024 * 1024, maxDim: 384, maxBlocks: 150000 };

function renderBlockReason(p, info) {
  if (!p) return '';
  if (Number(p.file_size) > RENDER_LIMITS.maxFileBytes) return '投影文件超过 4MB';
  if (info && info.size) {
    const dim = Math.max(info.size.x || 0, info.size.y || 0, info.size.z || 0);
    if (dim > RENDER_LIMITS.maxDim) return `包围盒最长边 ${dim} 格（超过 ${RENDER_LIMITS.maxDim} 格）`;
  }
  if (info && info.blocks != null && info.blocks > RENDER_LIMITS.maxBlocks) return `方块数 ${Number(info.blocks).toLocaleString()}（超过 15 万）`;
  return '';
}

export default function ProjectionDetail() {
  const { slug } = useParams();
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const viewerRef = useRef(null);
  const newFileRef = useRef(null);
  const coverFileRef = useRef(null);
  const shotFileRef = useRef(null);

  const [p, setP] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [info, setInfo] = useState(null);
  const [categories, setCategories] = useState([]);
  const [preset, setPreset] = useState('iso');
  const [rendering, setRendering] = useState(false);
  const [downloading, setDownloading] = useState(false);

  // 编辑状态
  const [editing, setEditing] = useState(false);
  const [eTitle, setETitle] = useState('');
  const [eDesc, setEDesc] = useState('');
  const [eTags, setETags] = useState('');
  const [eCat, setECat] = useState('');
  const [saving, setSaving] = useState(false);
  const [coverBusy, setCoverBusy] = useState(false);
  const [shotBusy, setShotBusy] = useState(false);

  // 新版本
  const [newFile, setNewFile] = useState(null);
  const [newVersion, setNewVersion] = useState('');
  const [newChangelog, setNewChangelog] = useState('');
  const [versionBusy, setVersionBusy] = useState(false);

  // 协作者
  const [collabName, setCollabName] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const d = await api.get(`/api/projections/${encodeURIComponent(slug)}`);
      setP(d.projection);
    } catch (e) {
      setError(e.message || '投影不存在');
      setP(null);
    } finally {
      setLoading(false);
    }
  }, [slug]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    api.get('/api/projections/categories').then(d => setCategories(d.categories || [])).catch(() => {});
  }, []);

  // 详情数据变化后同步编辑表单
  useEffect(() => {
    if (!p) return;
    setETitle(p.title || '');
    setEDesc(p.description || '');
    setETags((p.tags || []).join(', '));
    setECat(p.category_id ? String(p.category_id) : '');
  }, [p]);

  const isEditor = !!(p && p.isEditor);
  const latest = p && p.versions && p.versions[0] ? p.versions[0] : null;
  const fileUrl = latest ? latest.fileUrl : (p ? p.file_url : '');
  const tooLarge = renderBlockReason(p, info);

  const download = async (vid) => {
    if (!p) return;
    setDownloading(true);
    try {
      const d = await api.post(`/api/projections/${p.slug || p.id}/download${vid ? '/' + vid : ''}`, {});
      window.open(d.url, '_blank');
      load();
    } catch (e) {
      showToast(e.message || '下载失败', 'error');
    } finally {
      setDownloading(false);
    }
  };

  // 本机 GPU 渲染：用 lodestone 当前画布按预设机位输出 1280×720 PNG → 上传 → 保存
  const renderImage = async (target /* 'cover' | 'screenshot' */) => {
    if (!viewerRef.current) { showToast('3D 预览还未加载完成', 'error'); return; }
    if (tooLarge) { showToast(`该投影不渲染：${tooLarge}，请上传游戏内截图`, 'error'); return; }
    setRendering(true);
    try {
      const blob = await viewerRef.current.renderSnapshot(preset, 1280, 720);
      const file = new File([blob], `projection-${Date.now()}.png`, { type: 'image/png' });
      const url = await uploadImage(file);
      if (target === 'cover') {
        await api.patch(`/api/projections/${p.slug || p.id}`, { coverUrl: url });
        showToast('封面已更新', 'success');
      } else {
        const urls = (p.screenshots || []).map(s => s.url).concat(url);
        if (urls.length > MAX_SCREENSHOTS) { showToast(`截图最多 ${MAX_SCREENSHOTS} 张`, 'error'); return; }
        await api.put(`/api/projections/${p.slug || p.id}/screenshots`, { urls });
        showToast('截图已添加', 'success');
      }
      await load();
    } catch (e) {
      showToast(e.message || '渲染失败', 'error');
    } finally {
      setRendering(false);
    }
  };

  const saveMeta = async () => {
    if (!p) return;
    if (!eTitle.trim()) { showToast('标题不能为空', 'error'); return; }
    setSaving(true);
    try {
      await api.patch(`/api/projections/${p.slug || p.id}`, {
        title: eTitle.trim(),
        description: eDesc.trim(),
        tags: eTags.split(/[,，]/).map(t => t.trim()).filter(Boolean),
        categoryId: eCat ? Number(eCat) : null,
      });
      showToast('已保存', 'success');
      setEditing(false);
      await load();
    } catch (e) {
      showToast(e.message || '保存失败', 'error');
    } finally {
      setSaving(false);
    }
  };

  const uploadCoverFile = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > UPLOAD_LIMITS.maxSizeMB * 1024 * 1024) { showToast(`图片超过 ${UPLOAD_LIMITS.maxSizeMB}MB 限制`, 'error'); return; }
    setCoverBusy(true);
    try {
      const url = await uploadImage(f);
      await api.patch(`/api/projections/${p.slug || p.id}`, { coverUrl: url });
      showToast('封面已更新', 'success');
      await load();
    } catch (err) {
      showToast(err.message || '封面上传失败', 'error');
    } finally {
      setCoverBusy(false);
    }
  };

  const clearCover = async () => {
    setCoverBusy(true);
    try {
      await api.patch(`/api/projections/${p.slug || p.id}`, { coverUrl: null });
      showToast('已清除封面（列表将显示默认占位）', 'success');
      await load();
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
    } finally {
      setCoverBusy(false);
    }
  };

  const uploadScreenshot = async (e) => {
    const f = e.target.files?.[0];
    e.target.value = '';
    if (!f) return;
    if (f.size > UPLOAD_LIMITS.maxSizeMB * 1024 * 1024) { showToast(`图片超过 ${UPLOAD_LIMITS.maxSizeMB}MB 限制`, 'error'); return; }
    if ((p.screenshots || []).length >= MAX_SCREENSHOTS) { showToast(`截图最多 ${MAX_SCREENSHOTS} 张`, 'error'); return; }
    setShotBusy(true);
    try {
      const url = await uploadImage(f);
      const urls = (p.screenshots || []).map(s => s.url).concat(url);
      await api.put(`/api/projections/${p.slug || p.id}/screenshots`, { urls });
      showToast('截图已添加', 'success');
      await load();
    } catch (err) {
      showToast(err.message || '截图上传失败', 'error');
    } finally {
      setShotBusy(false);
    }
  };

  const removeScreenshot = async (url) => {
    if (!confirm('删除这张截图？')) return;
    setShotBusy(true);
    try {
      const urls = (p.screenshots || []).map(s => s.url).filter(u => u !== url);
      await api.put(`/api/projections/${p.slug || p.id}/screenshots`, { urls });
      await load();
    } catch (e) {
      showToast(e.message || '删除失败', 'error');
    } finally {
      setShotBusy(false);
    }
  };

  const setAsCoverFromShot = async (url) => {
    setCoverBusy(true);
    try {
      await api.patch(`/api/projections/${p.slug || p.id}`, { coverUrl: url });
      showToast('已设为封面', 'success');
      await load();
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
    } finally {
      setCoverBusy(false);
    }
  };

  const publishVersion = async () => {
    if (!newFile) { showToast('请选择 .litematic 投影文件', 'error'); return; }
    setVersionBusy(true);
    try {
      const url = await uploadProjection(newFile);
      await api.post(`/api/projections/${p.slug || p.id}/versions`, {
        fileUrl: url, fileSize: newFile.size,
        version: newVersion.trim() || undefined,
        changelog: newChangelog.trim(),
      });
      showToast('新版本已发布', 'success');
      setNewFile(null); setNewVersion(''); setNewChangelog('');
      if (newFileRef.current) newFileRef.current.value = '';
      await load();
    } catch (e) {
      showToast(e.message || '发布版本失败', 'error');
    } finally {
      setVersionBusy(false);
    }
  };

  const deleteVersion = async (v) => {
    if (!confirm(`删除版本 ${v.version}？`)) return;
    try {
      await api.delete(`/api/projections/${p.slug || p.id}/versions/${v.id}`);
      showToast('版本已删除', 'success');
      await load();
    } catch (e) {
      showToast(e.message || '删除失败', 'error');
    }
  };

  const addCollaborator = async () => {
    const name = collabName.trim();
    if (!name) return;
    try {
      await api.post(`/api/projections/${p.slug || p.id}/collaborators`, { username: name });
      setCollabName('');
      showToast('协作者已添加', 'success');
      await load();
    } catch (e) {
      showToast(e.message || '添加失败', 'error');
    }
  };

  const removeCollaborator = async (uid) => {
    try {
      await api.delete(`/api/projections/${p.slug || p.id}/collaborators/${uid}`);
      await load();
    } catch (e) {
      showToast(e.message || '移除失败', 'error');
    }
  };

  const removeProjection = async () => {
    if (!confirm(`确定删除投影「${p.title}」及其所有版本、截图吗？`)) return;
    try {
      await api.delete(`/api/projections/${p.slug || p.id}`);
      showToast('投影已删除', 'success');
      navigate('/projections');
    } catch (e) {
      showToast(e.message || '删除失败', 'error');
    }
  };

  if (loading && !p) {
    return <div className="loading"><div className="spinner" />加载中...</div>;
  }
  if (error || !p) {
    return (
      <div className="empty-state proj-empty">
        <p>{error || '投影不存在'}</p>
        <Link to="/projections" className="btn btn-primary" style={{ marginTop: 12 }}>返回投影仓库</Link>
      </div>
    );
  }

  const coverUrl = p.cover_url || '';
  const shots = p.screenshots || [];
  const mayEdit = isEditor || (user && user.id === p.author_id);

  return (
    <div className="fade-in-up proj-detail">
      <div className="proj-crumb">
        <Link to="/projections">投影仓库</Link><span>/</span><span>{p.title}</span>
      </div>

      <div className="proj-detail-top">
        <div className="proj-viewer-card">
          <LitematicViewer ref={viewerRef} url={fileUrl} height={420} onInfo={setInfo} />
          <div className="proj-render-bar">
            <div className="proj-presets">
              <span className="proj-render-label">渲染机位</span>
              {Object.keys(SNAPSHOT_PRESETS).map(k => (
                <button key={k} type="button" className={`proj-cat${preset === k ? ' is-active' : ''}`} onClick={() => setPreset(k)}>
                  {SNAPSHOT_PRESETS[k].label}
                </button>
              ))}
            </div>
            {isEditor ? (
              <div className="proj-render-actions">
                <button type="button" className="btn btn-primary btn-sm" disabled={rendering || !!tooLarge} onClick={() => renderImage('cover')}>
                  {rendering ? '渲染中...' : '渲染为封面'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" disabled={rendering || !!tooLarge || shots.length >= MAX_SCREENSHOTS} onClick={() => renderImage('screenshot')}>
                  添加为截图
                </button>
              </div>
            ) : (
              <span className="proj-hint">作者可在本页用本机显卡渲染封面</span>
            )}
          </div>
          {isEditor && tooLarge && (
            <div className="proj-render-note is-warn">该投影过大，本次不渲染（{tooLarge}）。请上传游戏内截图作为封面。</div>
          )}
          {isEditor && !tooLarge && (
            <div className="proj-render-note">渲染在本机显卡完成（1280×720 PNG），不占用服务器；文件 &gt; 4MB 或包围盒最长边 &gt; 384 格或方块 &gt; 15 万时不渲染。</div>
          )}
        </div>

        <aside className="card proj-info-card">
          <div className="proj-info-cover">
            {coverUrl
              ? <img src={coverUrl} alt={p.title} onError={e => { e.currentTarget.src = PLACEHOLDER_COVER; e.currentTarget.classList.add('is-placeholder'); }} />
              : <img src={PLACEHOLDER_COVER} alt="默认封面" className="is-placeholder" />}
            {p.category_name && <span className="proj-card-cat">{p.category_name}</span>}
          </div>
          <h1 className="proj-info-title">{p.title}</h1>
          <div className="proj-info-meta">
            <Link to={`/profile/${p.author_username}`}>{p.author_nickname || p.author_username}</Link>
            <span>·</span><span>{timeAgo(p.created_at)}</span>
          </div>
          <div className="proj-info-stats">
            <div><b>{formatBytes(p.file_size)}</b><span>文件大小</span></div>
            <div><b>{p.versions.length}</b><span>版本数</span></div>
            <div><b>{p.downloads}</b><span>下载次数</span></div>
          </div>
          {p.tags?.length > 0 && (
            <div className="proj-card-tags" style={{ marginBottom: 10 }}>
              {p.tags.map(t => <span key={t} className="proj-tag">{t}</span>)}
            </div>
          )}
          {p.description && <p className="proj-info-desc">{p.description}</p>}
          <div className="proj-info-actions">
            <button className="btn btn-primary" disabled={downloading} onClick={() => download(latest ? latest.id : 0)}>
              {downloading ? '准备中...' : '下载最新版本'}
            </button>
            {mayEdit && (
              <button className="btn btn-secondary" onClick={() => setEditing(s => !s)}>{editing ? '收起编辑' : '编辑信息'}</button>
            )}
            {mayEdit && (
              <button className="btn btn-secondary" onClick={removeProjection} style={{ color: 'var(--danger)' }}>删除投影</button>
            )}
          </div>
        </aside>
      </div>

      {editing && mayEdit && (
        <div className="card proj-panel">
          <h2>编辑投影信息</h2>
          <div className="proj-form-grid">
            <div className="form-group">
              <label className="form-label">标题</label>
              <input className="form-input" value={eTitle} onChange={e => setETitle(e.target.value)} maxLength={80} />
            </div>
            <div className="form-group">
              <label className="form-label">分类</label>
              <select className="form-input" value={eCat} onChange={e => setECat(e.target.value)}>
                <option value="">（不选分类）</option>
                {categories.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
              </select>
            </div>
          </div>
          <div className="form-group">
            <label className="form-label">描述</label>
            <textarea className="form-input" rows={3} value={eDesc} onChange={e => setEDesc(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">标签（逗号分隔）</label>
            <input className="form-input" value={eTags} onChange={e => setETags(e.target.value)} />
          </div>
          <div className="form-group">
            <label className="form-label">封面（游戏内截图，或 3D 预览渲染后点「渲染为封面」生成）</label>
            <div className="proj-cover-row">
              <div className="proj-cover-thumb">
                {coverUrl ? <img src={coverUrl} alt="封面" /> : <img src={PLACEHOLDER_COVER} alt="默认封面" className="is-placeholder" />}
              </div>
              <div className="proj-cover-actions">
                <input ref={coverFileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={uploadCoverFile} />
                <button type="button" className="btn btn-secondary btn-sm" onClick={() => coverFileRef.current.click()} disabled={coverBusy}>
                  {coverBusy ? '处理中...' : '上传游戏截图'}
                </button>
                {coverUrl && <button type="button" className="link-btn" onClick={clearCover} disabled={coverBusy}>清除封面</button>}
                <span className="proj-hint">也可在 3D 预览上方选择机位后点「渲染为封面」</span>
              </div>
            </div>
          </div>
          <div className="flex" style={{ justifyContent: 'flex-end', gap: 10 }}>
            <button className="btn btn-secondary" onClick={() => setEditing(false)}>取消</button>
            <button className="btn btn-primary" disabled={saving} onClick={saveMeta}>{saving ? '保存中...' : '保存修改'}</button>
          </div>
        </div>
      )}

      <div className="card proj-panel">
        <div className="proj-panel-head">
          <h2>截图（{shots.length}/{MAX_SCREENSHOTS}）</h2>
          {mayEdit && (
            <div>
              <input ref={shotFileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" hidden onChange={uploadScreenshot} />
              <button type="button" className="btn btn-secondary btn-sm" disabled={shotBusy || shots.length >= MAX_SCREENSHOTS} onClick={() => shotFileRef.current.click()}>
                {shotBusy ? '上传中...' : '上传截图'}
              </button>
            </div>
          )}
        </div>
        {shots.length === 0 ? (
          <div className="proj-empty-line">还没有截图{mayEdit ? '：上传游戏内截图，或在 3D 预览上方点「添加为截图」' : ''}</div>
        ) : (
          <div className="proj-shots">
            {shots.map(s => (
              <div key={s.id || s.url} className="proj-shot">
                <a href={s.url} target="_blank" rel="noreferrer"><img src={s.url} alt="投影截图" loading="lazy" /></a>
                {isEditor && (
                  <div className="proj-shot-ops">
                    <button type="button" onClick={() => setAsCoverFromShot(s.url)} disabled={coverBusy}>设为封面</button>
                    <button type="button" onClick={() => removeScreenshot(s.url)} disabled={shotBusy}>删除</button>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="card proj-panel">
        <h2>版本历史（{p.versions.length}）</h2>
        <div className="proj-versions">
          {p.versions.map(v => (
            <div key={v.id} className="proj-version">
              <div className="proj-version-main">
                <div className="proj-version-head">
                  <span className="proj-ver-badge">{v.version}</span>
                  <span className="proj-version-meta">{v.authorNickname} · {formatDate(v.createdAt)} · {formatBytes(v.fileSize)}</span>
                </div>
                {v.changelog && <p className="proj-version-log">{v.changelog}</p>}
              </div>
              <div className="proj-version-actions">
                <button className="btn btn-secondary btn-sm" onClick={() => download(v.id)}>下载</button>
                {mayEdit && p.versions.length > 1 && (
                  <button className="btn btn-secondary btn-sm" style={{ color: 'var(--danger)' }} onClick={() => deleteVersion(v)}>删除</button>
                )}
              </div>
            </div>
          ))}
        </div>
        {mayEdit && (
          <div className="proj-newver">
            <div className="proj-newver-title">发布新版本</div>
            <div className="proj-form-grid">
              <div className="form-group">
                <label className="form-label">版本号（可选，默认自动递增）</label>
                <input className="form-input" value={newVersion} onChange={e => setNewVersion(e.target.value)} placeholder="例如 v1.1" maxLength={20} />
              </div>
              <div className="form-group">
                <label className="form-label">变更说明（可选）</label>
                <input className="form-input" value={newChangelog} onChange={e => setNewChangelog(e.target.value)} placeholder="本次改了什么" maxLength={200} />
              </div>
            </div>
            <div className="flex" style={{ gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
              <input ref={newFileRef} type="file" accept=".litematic" hidden onChange={e => setNewFile(e.target.files?.[0] || null)} />
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => newFileRef.current.click()} disabled={versionBusy}>
                {newFile ? '重新选择文件' : '选择 .litematic 文件'}
              </button>
              {newFile && <span className="proj-hint">{newFile.name}（{formatBytes(newFile.size)}）</span>}
              <button type="button" className="btn btn-primary btn-sm" disabled={versionBusy || !newFile} onClick={publishVersion}>
                {versionBusy ? '发布中...' : '发布新版本'}
              </button>
            </div>
          </div>
        )}
      </div>

      <div className="card proj-panel">
        <h2>协作者（{p.collaborators.length}）</h2>
        {p.collaborators.length === 0 ? (
          <div className="proj-empty-line">暂无协作者</div>
        ) : (
          <div className="proj-collabs">
            {p.collaborators.map(c => (
              <span key={c.userId} className="proj-collab">
                {c.avatar && <img src={c.avatar} alt="" />}
                <Link to={`/profile/${c.username}`}>{c.nickname || c.username}</Link>
                {(user && user.id === p.author_id) || isEditor ? (
                  <button type="button" className="link-btn" onClick={() => removeCollaborator(c.userId)}>移除</button>
                ) : null}
              </span>
            ))}
          </div>
        )}
        {(user && user.id === p.author_id) && (
          <div className="flex" style={{ gap: 8, marginTop: 10 }}>
            <input className="form-input" style={{ maxWidth: 240 }} value={collabName} onChange={e => setCollabName(e.target.value)} placeholder="输入用户名添加协作者" />
            <button className="btn btn-secondary btn-sm" onClick={addCollaborator}>添加协作者</button>
          </div>
        )}
      </div>
    </div>
  );
}
