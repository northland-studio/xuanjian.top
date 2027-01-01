/**
 * 投影仓库管理（后台 · 内容 → 投影管理）
 *
 * 后端：
 *   GET  /api/projections/admin/stats                  缺封面统计
 *   POST /api/projections/admin/notify-missing-covers  给缺封面投影作者发站内通知（按 cover_notified_at 去重；force=1 全部重发）
 * 权限：admin.enter
 * 说明：封面由作者在本机上传游戏内截图或在本机显卡渲染（详情页「渲染为封面」），过大投影不渲染；管理员只做统计与通知。
 */
import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';

export default function ProjectionAdminPanel({ showToast }) {
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [force, setForce] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const d = await api.get('/api/projections/admin/stats');
      setStats(d);
    } catch (e) {
      showToast(e.message || '加载投影统计失败', 'error');
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { load(); }, [load]);

  const notify = async () => {
    if (force) {
      if (!confirm('将对所有缺封面投影的作者重发通知（包括已通知过的）？')) return;
    } else if (!stats || stats.unnotified === 0) {
      showToast('没有需要通知的缺封面投影', 'info');
      return;
    }
    setSending(true);
    try {
      const d = await api.post('/api/projections/admin/notify-missing-covers', { force });
      showToast(`已通知 ${d.notified} 位作者${d.skipped ? `（跳过已通知 ${d.skipped} 条）` : ''}`, 'success');
      await load();
    } catch (e) {
      showToast(e.message || '发送通知失败', 'error');
    } finally {
      setSending(false);
    }
  };

  if (loading && !stats) return <div className="adm-card">加载中…</div>;

  const s = stats || { total: 0, withCover: 0, missingCover: 0, unnotified: 0, missing: [] };

  return (
    <div className="adm-page">
      <div className="adm-card">
        <div className="adm-card-head">
          <h3>投影仓库 · 缺封面统计</h3>
          <button className="btn btn-secondary btn-sm" type="button" onClick={load} disabled={loading}>
            {loading ? '刷新中…' : '刷新'}
          </button>
        </div>
        <div className="adm-stats">
          <div className="adm-stat"><span className="adm-stat-label">投影总数</span><b className="adm-stat-value">{s.total}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">已有封面</span><b className="adm-stat-value is-good">{s.withCover}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">缺封面</span><b className="adm-stat-value is-warn">{s.missingCover}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">未通知作者</span><b className="adm-stat-value">{s.unnotified}</b></div>
        </div>
        <div className="adm-actions" style={{ alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button className="btn btn-primary btn-sm" type="button" onClick={notify} disabled={sending || !s.missingCover}>
            {sending ? '发送中…' : `通知缺封面作者（${s.unnotified} 位）`}
          </button>
          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer' }}>
            <input type="checkbox" checked={force} onChange={e => setForce(e.target.checked)} />
            包含已通知过的（重发全部）
          </label>
          <span className="adm-hint">通知内容：提示作者上传游戏内截图或在本机渲染封面；带直达详情页链接</span>
        </div>
      </div>

      <div className="adm-card" style={{ marginTop: 16 }}>
        <div className="adm-card-head">
          <h3>缺封面的投影（{s.missing.length}）</h3>
          <span className="adm-hint">封面可选：本机渲染（文件 ≤ 4MB、最长边 ≤ 384 格、方块 ≤ 15 万）或游戏内截图</span>
        </div>
        {s.missing.length === 0 ? (
          <div className="adm-empty">所有投影都已有封面</div>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr><th>投影</th><th>作者</th><th>创建时间</th><th>通知状态</th><th>操作</th></tr>
              </thead>
              <tbody>
                {s.missing.map(m => (
                  <tr key={m.id}>
                    <td>
                      <Link to={`/projections/${m.slug || m.id}`} target="_blank" rel="noreferrer">{m.title}</Link>
                    </td>
                    <td>{m.authorNickname || m.authorUsername} <span className="text-secondary">@{m.authorUsername}</span></td>
                    <td style={{ whiteSpace: 'nowrap' }}>{m.createdAt || '—'}</td>
                    <td>
                      {m.notifiedAt
                        ? <span className="adm-pill is-good">已通知 {m.notifiedAt}</span>
                        : <span className="adm-pill is-warn">未通知</span>}
                    </td>
                    <td>
                      <Link className="btn btn-secondary btn-sm" to={`/projections/${m.slug || m.id}`} target="_blank" rel="noreferrer">打开详情</Link>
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
