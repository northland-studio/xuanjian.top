import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useToast } from './UI';
import { usePermissions } from './permissions/usePermissions';
import { formatDate } from '../utils';
import '../styles/packs.css';

const STATUS_TEXT = {
  pending: '待审核',
  published: '已发布',
  rejected: '已驳回',
  archived: '已下架'
};

const STATUS_FILTERS = [
  { key: 'pending', label: '待审核' },
  { key: 'published', label: '已发布' },
  { key: 'rejected', label: '已驳回' },
  { key: 'all', label: '全部' }
];

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

/**
 * 后台「整合包」管理：审核整合包 / 审核版本 / 发布启动器清单
 */
export default function PackAdminPanel() {
  const { showToast } = useToast();
  const { hasPermission } = usePermissions();
  const canReview = hasPermission('packs.review') || hasPermission('packs.manage');
  const canManage = hasPermission('packs.manage');

  const [view, setView] = useState('packs');
  const [status, setStatus] = useState('pending');
  const [packs, setPacks] = useState([]);
  const [versions, setVersions] = useState([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(0);
  const [rejecting, setRejecting] = useState(0);
  const [note, setNote] = useState('');
  const [manifest, setManifest] = useState(null);
  const [publishing, setPublishing] = useState(false);

  const load = useCallback(async () => {
    if (!canReview && !canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      if (view === 'index') {
        const d = await api.get('/api/packs/admin/index/preview');
        setManifest(d?.manifest || null);
      } else {
        const qs = new URLSearchParams();
        qs.set('status', status);
        qs.set('version_status', status === 'all' ? 'all' : status);
        const d = await api.get(`/api/packs/admin/queue?${qs.toString()}`);
        setPacks(Array.isArray(d?.packs) ? d.packs : []);
        setVersions(Array.isArray(d?.versions) ? d.versions : []);
      }
    } catch (e) {
      showToast?.(e?.message || '加载失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [view, status, canReview, canManage, showToast]);

  useEffect(() => {
    load();
  }, [load]);

  const reviewPack = async (pack, action, reason = '') => {
    setBusy(pack.id);
    try {
      await api.post(`/api/packs/admin/${pack.id}/review`, { action, note: reason });
      showToast?.(action === 'approve' ? '已通过审核' : action === 'reject' ? '已驳回' : '已下架', 'success');
      setRejecting(0);
      setNote('');
      load();
    } catch (e) {
      showToast?.(e?.message || '操作失败', 'error');
    } finally {
      setBusy(0);
    }
  };

  const reviewVersion = async (v, action, reason = '') => {
    setBusy(v.id);
    try {
      await api.post(`/api/packs/admin/versions/${v.id}/review`, { action, note: reason });
      showToast?.(action === 'approve' ? '版本已通过' : '版本已驳回', 'success');
      setRejecting(0);
      setNote('');
      load();
    } catch (e) {
      showToast?.(e?.message || '操作失败', 'error');
    } finally {
      setBusy(0);
    }
  };

  const publishIndex = async () => {
    setPublishing(true);
    try {
      const r = await api.post('/api/packs/admin/index/publish', {});
      showToast?.(`已发布清单（${r?.count ?? 0} 个整合包）`, 'success');
      load();
    } catch (e) {
      showToast?.(e?.message || '发布失败', 'error');
    } finally {
      setPublishing(false);
    }
  };

  if (!canReview && !canManage) {
    return <div className="pk-empty">当前账号没有整合包审核权限。</div>;
  }

  return (
    <div>
      <div className="pk-tabs" style={{ marginBottom: 14 }}>
        <button type="button" className={view === 'packs' ? 'is-on' : ''} onClick={() => setView('packs')}>
          整合包审核
        </button>
        <button type="button" className={view === 'versions' ? 'is-on' : ''} onClick={() => setView('versions')}>
          版本审核
        </button>
        {canManage && (
          <button type="button" className={view === 'index' ? 'is-on' : ''} onClick={() => setView('index')}>
            启动器清单
          </button>
        )}
      </div>

      {view !== 'index' && (
        <div className="pk-admin-toolbar">
          {STATUS_FILTERS.map((f) => (
            <button
              key={f.key}
              type="button"
              className={'pk-chip' + (status === f.key ? ' is-on' : '')}
              onClick={() => setStatus(f.key)}
            >
              {f.label}
            </button>
          ))}
          <button type="button" className="pk-mini-btn" onClick={load}>
            刷新
          </button>
        </div>
      )}

      {loading ? (
        <div className="pk-empty">加载中…</div>
      ) : view === 'packs' ? (
        <table className="pk-admin-table">
          <thead>
            <tr>
              <th>整合包</th>
              <th>作者</th>
              <th>状态</th>
              <th>版本</th>
              <th>更新时间</th>
              <th style={{ width: 260 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {packs.length === 0 && (
              <tr>
                <td colSpan={6} className="pk-hint" style={{ padding: 24, textAlign: 'center' }}>
                  当前筛选下没有整合包。
                </td>
              </tr>
            )}
            {packs.map((p) => (
              <tr key={p.id}>
                <td>
                  <Link to={`/packs/${p.slug}`} style={{ fontWeight: 600 }}>
                    {p.name}
                  </Link>
                  <div className="pk-hint" style={{ marginTop: 2 }}>
                    {p.summary}
                  </div>
                </td>
                <td>{p.author?.nickname || p.author?.username || '—'}</td>
                <td>
                  <span className={'pk-status is-' + p.status}>{STATUS_TEXT[p.status] || p.status}</span>
                  {p.featured ? <span className="pk-badge is-featured" style={{ marginLeft: 6 }}>推荐</span> : null}
                </td>
                <td>{p.version_count || 0}</td>
                <td className="pk-hint">{p.updated_at ? formatDate(p.updated_at) : '—'}</td>
                <td>
                  {rejecting === p.id ? (
                    <div>
                      <textarea
                        className="form-textarea"
                        rows={2}
                        value={note}
                        onChange={(e) => setNote(e.target.value)}
                        placeholder="填写驳回原因（必填）"
                      />
                      <div className="pk-admin-actions" style={{ marginTop: 6 }}>
                        <button
                          type="button"
                          className="pk-mini-btn is-primary"
                          disabled={busy === p.id || !note.trim()}
                          onClick={() => reviewPack(p, 'reject', note.trim())}
                        >
                          确认驳回
                        </button>
                        <button type="button" className="pk-mini-btn" onClick={() => { setRejecting(0); setNote(''); }}>
                          取消
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="pk-admin-actions">
                      {p.status !== 'published' && (
                        <button
                          type="button"
                          className="pk-mini-btn is-primary"
                          disabled={busy === p.id}
                          onClick={() => reviewPack(p, 'approve')}
                        >
                          通过
                        </button>
                      )}
                      {p.status !== 'rejected' && (
                        <button
                          type="button"
                          className="pk-mini-btn"
                          disabled={busy === p.id}
                          onClick={() => { setRejecting(p.id); setNote(''); }}
                        >
                          驳回
                        </button>
                      )}
                      {p.status === 'published' && (
                        <button
                          type="button"
                          className="pk-mini-btn"
                          disabled={busy === p.id}
                          onClick={() => reviewPack(p, 'archive')}
                        >
                          下架
                        </button>
                      )}
                    </div>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : view === 'versions' ? (
        <table className="pk-admin-table">
          <thead>
            <tr>
              <th>整合包 / 版本</th>
              <th>上传者</th>
              <th>文件</th>
              <th>状态</th>
              <th>提交时间</th>
              <th style={{ width: 240 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {versions.length === 0 && (
              <tr>
                <td colSpan={6} className="pk-hint" style={{ padding: 24, textAlign: 'center' }}>
                  当前筛选下没有版本。
                </td>
              </tr>
            )}
            {versions.map((v) => (
              <tr key={v.id}>
                <td>
                  <Link to={`/packs/${v.pack_slug}`} style={{ fontWeight: 600 }}>
                    {v.pack_name}
                  </Link>
                  <div className="pk-hint" style={{ marginTop: 2 }}>
                    v{v.version}
                    {v.name ? ` · ${v.name}` : ''}
                  </div>
                </td>
                <td>{v.uploader?.nickname || v.uploader?.username || '—'}</td>
                <td className="pk-hint">
                  {v.file_name}
                  <br />
                  {formatBytes(v.file_size)}
                  {v.sha1 ? (
                    <>
                      <br />
                      SHA-1 {String(v.sha1).slice(0, 10)}…
                    </>
                  ) : null}
                </td>
                <td>
                  <span className={'pk-status is-' + v.status}>{STATUS_TEXT[v.status] || v.status}</span>
                </td>
                <td className="pk-hint">{formatDate(v.created_at)}</td>
                <td>
                  {v.status === 'pending' ? (
                    rejecting === v.id ? (
                      <div>
                        <textarea
                          className="form-textarea"
                          rows={2}
                          value={note}
                          onChange={(e) => setNote(e.target.value)}
                          placeholder="填写驳回原因（必填）"
                        />
                        <div className="pk-admin-actions" style={{ marginTop: 6 }}>
                          <button
                            type="button"
                            className="pk-mini-btn is-primary"
                            disabled={busy === v.id || !note.trim()}
                            onClick={() => reviewVersion(v, 'reject', note.trim())}
                          >
                            确认驳回
                          </button>
                          <button type="button" className="pk-mini-btn" onClick={() => { setRejecting(0); setNote(''); }}>
                            取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="pk-admin-actions">
                        <button
                          type="button"
                          className="pk-mini-btn is-primary"
                          disabled={busy === v.id}
                          onClick={() => reviewVersion(v, 'approve')}
                        >
                          通过
                        </button>
                        <button
                          type="button"
                          className="pk-mini-btn"
                          disabled={busy === v.id}
                          onClick={() => { setRejecting(v.id); setNote(''); }}
                        >
                          驳回
                        </button>
                      </div>
                    )
                  ) : (
                    <span className="pk-hint">已处理</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div>
          <div className="pk-alert is-info">
            发布后会把当前所有「已发布版本」写入 <code>mods/packs/index.json</code> 并刷新 CDN 缓存；
            PCL2 玄剑公会定制版默认从该清单读取整合包列表。
          </div>
          <div className="pk-admin-toolbar">
            <button type="button" className="pk-mini-btn" onClick={load}>
              重新预览
            </button>
            <button type="button" className="pk-mini-btn is-primary" disabled={publishing} onClick={publishIndex}>
              {publishing ? '发布中…' : '发布到 CDN'}
            </button>
          </div>
          {manifest ? (
            <pre className="pk-index-preview">{JSON.stringify(manifest, null, 2)}</pre>
          ) : (
            <div className="pk-empty">还没有可预览的清单。</div>
          )}
        </div>
      )}
    </div>
  );
}
