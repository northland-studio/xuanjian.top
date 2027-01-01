/**
 * 贡献点人工调整（后台 · 经济 → 贡献点调整）
 *
 * 后端：PUT /api/contributions/admin/:userId
 * 权限：economy.contribution_points.adjust 或 economy.contribution_points.manage（默认仅超级管理员）
 * 规则：数量为数字、最多两位小数、不得为 0；理由必填（写入 contribution_logs type='admin'，含调整前后余额）；
 *       调整后余额不得为负；系统账号（level<0）不可调整。
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

function fmt(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '0';
  return (Math.round(v * 100) / 100).toFixed(2).replace(/\.00$/, '');
}

export default function ContributionAdjustPanel({ showToast }) {
  const [keyword, setKeyword] = useState('');
  const [users, setUsers] = useState([]);
  const [searching, setSearching] = useState(false);
  const [target, setTarget] = useState(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [recent, setRecent] = useState([]);
  const [recentLoading, setRecentLoading] = useState(false);
  const timer = useRef(null);

  const loadRecent = () => {
    setRecentLoading(true);
    api.get('/api/contributions/all-logs?type=admin&limit=10')
      .then(d => setRecent(d.logs || []))
      .catch(() => setRecent([]))
      .finally(() => setRecentLoading(false));
  };

  useEffect(() => { loadRecent(); }, []);

  // 搜索用户（300ms 去抖）
  useEffect(() => {
    const kw = keyword.trim();
    if (!kw) { setUsers([]); return undefined; }
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setSearching(true);
      api.get(`/api/admin/users?search=${encodeURIComponent(kw)}&limit=10`)
        .then(d => setUsers(d.users || []))
        .catch(() => setUsers([]))
        .finally(() => setSearching(false));
    }, 300);
    return () => clearTimeout(timer.current);
  }, [keyword]);

  const submit = async (e) => {
    e.preventDefault();
    if (!target) { showToast('请先搜索并选择要调整的用户', 'error'); return; }
    if (!amount.trim()) { showToast('请填写调整数量（正数增加 / 负数扣减）', 'error'); return; }
    if (!reason.trim()) { showToast('请填写调整理由（写入贡献点流水）', 'error'); return; }
    setSubmitting(true);
    try {
      const d = await api.put(`/api/contributions/admin/${target.id}`, { amount: amount.trim(), reason: reason.trim() });
      setResult({ ...d, username: target.username, nickname: target.nickname });
      showToast(`已调整 ${target.nickname || target.username} 贡献点 ${Number(d.amount) > 0 ? '+' : ''}${fmt(d.amount)}`, 'success');
      setAmount('');
      setReason('');
      loadRecent();
    } catch (err) {
      showToast(err.message || '调整失败', 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="adm-page">
      <div className="adm-card">
        <div className="adm-card-head">
          <h3>贡献点人工调整</h3>
          <span className="adm-hint">数量支持两位小数 · 理由必填 · 每次调整写入流水并保留调整前后余额</span>
        </div>
        <form onSubmit={submit} style={{ display: 'grid', gap: 12 }}>
          <div className="adm-field">
            <span>选择用户</span>
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <input
                className="adm-input"
                style={{ flex: '1 1 220px' }}
                placeholder="搜索用户名 / 昵称 / 邮箱"
                value={keyword}
                onChange={ev => { setKeyword(ev.target.value); setTarget(null); }}
              />
              {target && (
                <span className="adm-pill is-good">
                  已选：{target.nickname || target.username}（@{target.username} · 当前 {fmt(target.contribution)}）
                </span>
              )}
            </div>
            {keyword.trim() && !target && (
              <div className="adm-list" style={{ marginTop: 6, maxHeight: 200, overflow: 'auto', border: '1px solid var(--border)', borderRadius: 8 }}>
                {searching && <div className="adm-empty">搜索中…</div>}
                {!searching && users.length === 0 && <div className="adm-empty">没有匹配的用户</div>}
                {users.map(u => (
                  <button
                    type="button"
                    key={u.id}
                    className="adm-list-item"
                    style={{ display: 'flex', justifyContent: 'space-between', width: '100%', padding: '8px 10px', background: 'transparent', border: 0, borderBottom: '1px solid var(--border)', cursor: 'pointer', textAlign: 'left' }}
                    onClick={() => { setTarget(u); setKeyword(''); }}
                  >
                    <span>{u.nickname || u.username} <span className="text-secondary">@{u.username}</span></span>
                    <span className="text-secondary">贡献点 {fmt(u.contribution)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="adm-form-grid">
            <label className="adm-field">
              <span>调整数量（正数增加 / 负数扣减，最多两位小数）</span>
              <input
                className="adm-input"
                inputMode="decimal"
                placeholder="如 12.5 或 -3.25"
                value={amount}
                onChange={ev => setAmount(ev.target.value)}
              />
            </label>
            <label className="adm-field">
              <span>调整理由（必填）</span>
              <input
                className="adm-input"
                placeholder="如：活动奖励 / 误操作回滚"
                value={reason}
                onChange={ev => setReason(ev.target.value)}
              />
            </label>
          </div>

          <div className="adm-actions">
            <button className="btn btn-primary btn-sm" type="submit" disabled={submitting || !target}>
              {submitting ? '提交中…' : '确认调整'}
            </button>
          </div>
        </form>

        {result && (
          <div className="adm-alert" style={{ marginTop: 12 }}>
            调整成功：{result.nickname || result.username}（@{result.username}） {Number(result.amount) > 0 ? '+' : ''}{fmt(result.amount)} ·
            余额 {fmt(result.balanceBefore)} → {fmt(result.balanceAfter)} · 流水 #{result.logId}
          </div>
        )}
      </div>

      <div className="adm-card" style={{ marginTop: 16 }}>
        <div className="adm-card-head">
          <h3>最近人工调整</h3>
          <button className="btn btn-secondary btn-sm" type="button" onClick={loadRecent} disabled={recentLoading}>
            {recentLoading ? '加载中…' : '刷新'}
          </button>
        </div>
        {recent.length === 0 ? (
          <div className="adm-empty">暂无记录</div>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr><th>时间</th><th>用户</th><th>数量</th><th>理由</th><th>余额</th></tr>
              </thead>
              <tbody>
                {recent.map(l => (
                  <tr key={l.id}>
                    <td style={{ whiteSpace: 'nowrap' }}>{l.created_at}</td>
                    <td>{l.nickname || l.username || `#${l.user_id}`}</td>
                    <td style={{ color: Number(l.amount) >= 0 ? '#16a34a' : '#dc2626', fontWeight: 600 }}>
                      {Number(l.amount) > 0 ? '+' : ''}{fmt(l.amount)}
                    </td>
                    <td>{l.note || l.reason || '—'}</td>
                    <td>{l.balance_before != null ? `${fmt(l.balance_before)} → ` : ''}{fmt(l.balance_after ?? l.balance)}</td>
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
