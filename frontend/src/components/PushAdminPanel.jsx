/**
 * Web Push 订阅查看（后台 · 成员 → WebPush 订阅）
 *
 * 后端：GET /api/admin/push/subscriptions（权限 admin.users.view）
 *       DELETE /api/admin/push/subscriptions/:id（权限 admin.users.edit）
 * 说明：只有「已登录并成功调用 PushManager.subscribe 入库」的设备才会出现在这里；
 *       浏览器侧的通知权限状态、未登录订阅都不会入库。浏览器卸载或推送返回 404/410 时记录会被自动清理。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';

function fmtTime(v) {
  if (!v) return '—';
  return String(v).replace('T', ' ').slice(0, 19);
}

export default function PushAdminPanel({ showToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [keyword, setKeyword] = useState('');
  const [expanded, setExpanded] = useState(0);
  const [busyId, setBusyId] = useState(0);
  const timer = useRef(null);

  const load = useCallback((search) => {
    setLoading(true);
    const q = search && search.trim() ? `&search=${encodeURIComponent(search.trim())}` : '';
    api.get(`/api/admin/push/subscriptions?limit=100${q}`)
      .then((d) => setData(d))
      .catch((e) => {
        setData(null);
        showToast?.(e?.message || '加载 WebPush 订阅失败', 'error');
      })
      .finally(() => setLoading(false));
  }, [showToast]);

  useEffect(() => { load(''); }, [load]);

  useEffect(() => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => load(keyword), 350);
    return () => clearTimeout(timer.current);
  }, [keyword, load]);

  const removeDevice = async (dev, uname) => {
    if (!window.confirm(`确定移除 ${uname} 的这台设备订阅（${dev.host}）？该设备将不再收到站内推送。`)) return;
    setBusyId(dev.id);
    try {
      await api.delete(`/api/admin/push/subscriptions/${dev.id}`);
      showToast?.('已移除该设备订阅', 'success');
      load(keyword);
    } catch (e) {
      showToast?.(e?.message || '移除失败', 'error');
    } finally {
      setBusyId(0);
    }
  };

  const items = data?.items || [];

  return (
    <div className="adm-page">
      <div className="adm-card">
        <div className="adm-card-head">
          <h3>WebPush 订阅</h3>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {data && (
              <span className={`adm-pill ${data.enabled ? 'is-good' : 'is-warn'}`}>
                {data.enabled ? 'VAPID 已配置' : 'VAPID 未配置'}
              </span>
            )}
            <button className="btn btn-secondary btn-sm" onClick={() => load(keyword)} disabled={loading}>
              {loading ? '加载中…' : '刷新'}
            </button>
          </div>
        </div>
        <p className="adm-hint" style={{ marginTop: 0 }}>
          只有「已登录并在浏览器允许通知、成功订阅」的设备才会出现在这里；同一账号多台设备会合并为一行。
          推送返回 404/410 的失效记录会被系统自动清理。
        </p>
        <div className="adm-stats" style={{ marginTop: 12 }}>
          <div className="adm-stat">
            <span className="adm-stat-label">已订阅账号</span>
            <span className="adm-stat-value">{data?.total?.users ?? '—'}</span>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-label">设备订阅总数</span>
            <span className="adm-stat-value">{data?.total?.devices ?? '—'}</span>
          </div>
          <div className="adm-stat">
            <span className="adm-stat-label">当前筛选命中</span>
            <span className="adm-stat-value">{data?.matched?.users ?? '—'}</span>
          </div>
        </div>
      </div>

      <div className="adm-card">
        <div className="adm-toolbar">
          <div className="adm-toolbar-left">
            <input
              className="adm-input"
              style={{ minWidth: 260 }}
              placeholder="搜索用户名 / 昵称 / 用户 ID"
              value={keyword}
              onChange={(e) => setKeyword(e.target.value)}
            />
          </div>
        </div>

        {loading && !data ? (
          <div className="adm-empty">加载中…</div>
        ) : items.length === 0 ? (
          <div className="adm-empty">{keyword.trim() ? '没有匹配的订阅账号' : '还没有任何账号开启 WebPush 订阅'}</div>
        ) : (
          <div className="adm-table-wrap">
            <table className="adm-table">
              <thead>
                <tr>
                  <th>账号</th>
                  <th style={{ width: 80 }}>设备数</th>
                  <th style={{ width: 170 }}>最近订阅</th>
                  <th style={{ width: 170 }}>首次订阅</th>
                  <th style={{ width: 110 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => (
                  <tr key={u.userId}>
                    <td>
                      <div style={{ fontWeight: 600 }}>{u.nickname}</div>
                      <div className="adm-hint" style={{ margin: 0 }}>@{u.username} · #{u.userId}</div>
                      {expanded === u.userId && (
                        <div style={{ marginTop: 8, display: 'flex', flexDirection: 'column', gap: 6 }}>
                          {u.devices.map((d) => (
                            <div key={d.id} style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 12 }}>
                              <span className="adm-mono">{d.host}</span>
                              <span className="adm-hint" style={{ margin: 0 }}>{fmtTime(d.createdAt)}</span>
                              <button
                                className="btn btn-danger btn-sm"
                                disabled={busyId === d.id}
                                onClick={() => removeDevice(d, u.nickname)}
                              >
                                {busyId === d.id ? '移除中…' : '移除'}
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </td>
                    <td>{u.deviceCount}</td>
                    <td>{fmtTime(u.lastAt)}</td>
                    <td>{fmtTime(u.firstAt)}</td>
                    <td>
                      <button className="btn btn-secondary btn-sm" onClick={() => setExpanded(expanded === u.userId ? 0 : u.userId)}>
                        {expanded === u.userId ? '收起设备' : '查看设备'}
                      </button>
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
