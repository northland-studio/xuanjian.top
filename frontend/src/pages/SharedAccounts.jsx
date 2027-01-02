import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../context/AuthContext';
import { useToast } from '../components/UI';
import { requireLogin } from '../utils';
import '../styles/shared-accounts.css';

const BOOKING_STATUS_LABEL = {
  booked: '已预约',
  active: '使用中',
  done: '已完成',
  cancelled: '已取消',
  missed: '爽约'
};

const EVENT_KIND_LABEL = {
  miss_points: '爽约扣贡献点',
  miss_freeze: '爽约冻结使用',
  freeze: '冻结使用'
};

const INCIDENT_TYPE_LABEL = {
  banned: '账号被封禁',
  kicked: '被踢下线/强退',
  stolen: '物品丢失',
  password: '密码被改',
  other: '其他'
};

const INCIDENT_STATUS_LABEL = {
  open: '待受理',
  accepted: '已受理',
  rejected: '已驳回',
  compensated: '已赔付'
};

function hhmm(ts) {
  return String(ts || '').slice(11, 16);
}
function dayLabel(ts) {
  return String(ts || '').slice(5, 16);
}
function hours(sec) {
  return (Number(sec || 0) / 3600).toFixed(2);
}

export default function SharedAccounts() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const { showToast } = useToast();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeAccountId, setActiveAccountId] = useState(0);
  const [cal, setCal] = useState(null);
  const [calLoading, setCalLoading] = useState(false);
  const [calDay, setCalDay] = useState(0);
  const [startSlot, setStartSlot] = useState('');
  const [slotCount, setSlotCount] = useState(1);
  const [busy, setBusy] = useState('');
  const [codeResult, setCodeResult] = useState(null);
  const [showAgreement, setShowAgreement] = useState(false);
  const [incForm, setIncForm] = useState({ accountId: 0, bookingId: '', type: 'other', description: '' });
  const [showIncident, setShowIncident] = useState(false);
  const autoRef = useRef(null);

  const load = useCallback(async (silent) => {
    if (!silent) setLoading(true);
    try {
      const d = await api.get('/api/shared/overview');
      setData(d);
      setError('');
      setActiveAccountId(prev => {
        if (prev && (d.accounts || []).some(a => a.id === prev)) return prev;
        const active = (d.accounts || []).find(a => a.status === 'active') || (d.accounts || [])[0];
        return active ? active.id : 0;
      });
      setIncForm(f => ({
        ...f,
        accountId: f.accountId || ((d.accounts || [])[0] ? d.accounts[0].id : 0)
      }));
    } catch (e) {
      if (!silent) setError(e.message || '加载失败');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!requireLogin(navigate)) return undefined;
    load();
    autoRef.current = setInterval(() => load(true), 30000);
    return () => clearInterval(autoRef.current);
  }, [navigate, load]);

  const loadCal = useCallback(async (accountId) => {
    if (!accountId) { setCal(null); return; }
    setCalLoading(true);
    try {
      const c = await api.get(`/api/shared/calendar?accountId=${accountId}&days=3`);
      setCal(c);
      setCalDay(0);
      setStartSlot('');
    } catch (e) {
      setCal(null);
      showToast(e.message || '加载时段失败', 'error');
    } finally {
      setCalLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (!activeAccountId) { setCal(null); return; }
    loadCal(activeAccountId);
  }, [activeAccountId, loadCal]);

  const settings = data?.settings || {};
  const accounts = data?.accounts || [];
  const activeAccount = useMemo(() => accounts.find(a => a.id === activeAccountId) || null, [accounts, activeAccountId]);
  const quota = data?.quota || null;
  const freeze = data?.freeze || null;
  const agreement = data?.agreement || { version: 'v1', text: '', signed: false };

  const days = cal?.days || [];
  const daySlots = days[calDay]?.slots || [];

  const slotRange = useMemo(() => {
    if (!startSlot) return null;
    const idx = daySlots.findIndex(s => s.start === startSlot);
    if (idx < 0) return null;
    const n = Math.max(1, Math.min(Number(slotCount) || 1, daySlots.length - idx));
    return { idx, n, start: daySlots[idx].start, end: daySlots[idx + n - 1].end };
  }, [startSlot, daySlots, slotCount]);

  const refresh = async () => {
    await load(true);
    if (activeAccountId) await loadCal(activeAccountId);
  };

  const signAgreement = async () => {
    setBusy('sign');
    try {
      await api.post('/api/shared/agreement/sign', { version: agreement.version });
      showToast('协议已签署，可以开始预约', 'success');
      setShowAgreement(false);
      await refresh();
    } catch (e) {
      showToast(e.message || '签署失败', 'error');
    } finally { setBusy(''); }
  };

  const doBook = async () => {
    if (!slotRange) { showToast('请先在时段表中点选开始时段', 'error'); return; }
    if (!agreement.signed) { showToast('请先签署《公会共享号使用协议》', 'error'); setShowAgreement(true); return; }
    setBusy('book');
    try {
      const r = await api.post('/api/shared/bookings', {
        accountId: activeAccountId,
        startAt: slotRange.start,
        slotCount: slotRange.n
      });
      showToast(`预约成功：${dayLabel(r.booking.startAt)} ~ ${hhmm(r.booking.endAt)}${r.booking.extraCost ? `（超出配额扣 ${r.booking.extraCost} 贡献点）` : ''}`, 'success');
      setStartSlot('');
      await refresh();
    } catch (e) {
      showToast(`${e.message || '预约失败'}${e.code === 'SLOT_TAKEN' ? '' : ''}`, 'error');
    } finally { setBusy(''); }
  };

  const doWaitlist = async () => {
    if (!slotRange) { showToast('请先在时段表中点选候补时段', 'error'); return; }
    setBusy('wait');
    try {
      await api.post('/api/shared/waitlist', {
        accountId: activeAccountId,
        startAt: slotRange.start,
        slotCount: slotRange.n
      });
      showToast('已加入候补，时段释放后会通知你', 'success');
      setStartSlot('');
      await refresh();
    } catch (e) {
      showToast(e.message || '加入候补失败', 'error');
    } finally { setBusy(''); }
  };

  const bookingAction = async (id, action) => {
    if (action === 'cancel') {
      const reason = window.prompt('取消原因（可留空；距开始不足免费时限将按爽约处理）', '');
      if (reason === null) return;
      setBusy('cancel' + id);
      try {
        await api.post(`/api/shared/bookings/${id}/cancel`, { reason });
        showToast('已取消预约', 'success');
        await refresh();
      } catch (e) { showToast(e.message || '取消失败', 'error'); }
      finally { setBusy(''); }
      return;
    }
    setBusy(action + id);
    try {
      if (action === 'checkin') {
        await api.post(`/api/shared/bookings/${id}/checkin`, {});
        showToast('签到成功，开始使用', 'success');
      } else if (action === 'end') {
        await api.post(`/api/shared/bookings/${id}/end`, {});
        showToast('已结束使用', 'success');
      } else if (action === 'code') {
        const r = await api.post(`/api/shared/bookings/${id}/code`, {});
        if (r.found) {
          setCodeResult({ code: r.code, subject: r.subject, from: r.from, accountName: r.accountName, at: new Date().toLocaleTimeString() });
          showToast('已取到验证码', 'success');
        } else {
          showToast(r.message || '最近没有新的验证码邮件', 'error');
        }
      }
      if (action !== 'code') await refresh();
    } catch (e) {
      showToast(e.message || '操作失败', 'error');
    } finally { setBusy(''); }
  };

  const claimWaitlist = async (id) => {
    setBusy('claim' + id);
    try {
      const r = await api.post(`/api/shared/waitlist/${id}/claim`, {});
      showToast(`候补确认成功：预约 #${r.booking ? r.booking.id : ''}`, 'success');
      await refresh();
    } catch (e) { showToast(e.message || '确认失败', 'error'); }
    finally { setBusy(''); }
  };

  const cancelWaitlist = async (id) => {
    setBusy('cw' + id);
    try {
      await api.delete(`/api/shared/waitlist/${id}`);
      showToast('已取消候补', 'success');
      await refresh();
    } catch (e) { showToast(e.message || '操作失败', 'error'); }
    finally { setBusy(''); }
  };

  const submitIncident = async () => {
    setBusy('inc');
    try {
      await api.post('/api/shared/incidents', {
        accountId: Number(incForm.accountId),
        bookingId: incForm.bookingId ? Number(incForm.bookingId) : undefined,
        type: incForm.type,
        description: incForm.description,
        evidenceUrls: []
      });
      showToast('事故申报已提交，管理员将尽快处理', 'success');
      setShowIncident(false);
      setIncForm(f => ({ ...f, type: 'other', description: '', bookingId: '' }));
      await refresh();
    } catch (e) { showToast(e.message || '提交失败', 'error'); }
    finally { setBusy(''); }
  };

  if (!user) return null;
  if (loading) return <div className="loading"><div className="spinner" />加载中…</div>;
  if (error) return <div className="empty-state"><p>{error}</p><button className="btn btn-primary mt-3" onClick={() => load()}>重试</button></div>;

  const myUpcoming = (data?.myBookings || []).filter(b => ['booked', 'active'].includes(b.status));
  const myHistory = (data?.myBookings || []).filter(b => !['booked', 'active'].includes(b.status)).slice(0, 12);

  return (
    <div className="fade-in-up sa-page">
      <div className="page-banner sa-banner" style={{ backgroundImage: "url('/images/shared-hero.jpg')" }}>
        <div className="page-banner-content">
          <h1>公会共享号预约</h1>
          <p>预约时段使用公会共享账号 · 签到后领取登录验证码 · 使用须遵守共享号使用协议</p>
        </div>
      </div>

      {!agreement.signed && (
        <div className="sa-alert sa-alert-warn">
          <div>
            <b>使用前请先阅读并签署《公会共享号使用协议》</b>
            <div className="sa-dim">协议包含账号归属、使用规范、封号赔付与爽约责任等条款，签署记录会与你的账号绑定。</div>
          </div>
          <button className="btn btn-primary" onClick={() => setShowAgreement(true)}>查看并签署</button>
        </div>
      )}

      {freeze.frozen && (
        <div className="sa-alert sa-alert-danger">
          <div>
            <b>共享号使用资格已被冻结</b>
            <div className="sa-dim">解冻时间：{dayLabel(freeze.until)}（因爽约处罚，如有异议可提交事故申报/联系管理员）</div>
          </div>
        </div>
      )}

      {!settings.enabled && (
        <div className="sa-alert sa-alert-warn"><div><b>共享号系统当前已关闭预约</b><div className="sa-dim">请等待管理员重新开启。</div></div></div>
      )}

      {/* 配额与余额 */}
      <div className="sa-stats">
        <div className="sa-stat">
          <div className="sa-stat-label">今日已用 / 免费时长</div>
          <div className="sa-stat-value">{quota ? quota.usedHours : 0} / {quota ? quota.freeHours : settings.free_hours_per_day} 小时</div>
          <div className="sa-dim sa-small">{quota ? quota.date : ''} 重置</div>
        </div>
        <div className="sa-stat">
          <div className="sa-stat-label">超出免费时长价格</div>
          <div className="sa-stat-value">{settings.extra_price_per_hour} 贡献点 / 小时</div>
          <div className="sa-dim sa-small">每次最多购买 {settings.max_extra_hours_per_day} 小时</div>
        </div>
        <div className="sa-stat">
          <div className="sa-stat-label">我的贡献点余额</div>
          <div className="sa-stat-value">{data?.balance ?? 0}</div>
          <div className="sa-dim sa-small">超出免费时长自动从余额扣除</div>
        </div>
        <div className="sa-stat">
          <div className="sa-stat-label">时段规则</div>
          <div className="sa-stat-value">{settings.slot_minutes} 分钟 / 格</div>
          <div className="sa-dim sa-small">单次最多连续 {settings.max_continuous_slots} 格 · 可提前 {settings.advance_days} 天预约</div>
        </div>
      </div>

      {/* 共享号选择 */}
      <div className="sa-card">
        <div className="sa-card-head">
          <h2>选择共享号</h2>
          <button className="btn btn-secondary btn-sm" onClick={refresh}>刷新</button>
        </div>
        {accounts.length === 0 ? (
          <div className="sa-empty">暂无可用共享号</div>
        ) : (
          <div className="sa-accounts">
            {accounts.map(a => (
              <button
                key={a.id}
                className={`sa-account ${a.id === activeAccountId ? 'is-active' : ''} ${a.status !== 'active' ? 'is-disabled' : ''}`}
                onClick={() => setActiveAccountId(a.id)}
              >
                <div className="sa-account-name">{a.name}</div>
                <div className="sa-account-mail">{a.email}</div>
                <div className="sa-account-state">
                  <span className={`sa-pill ${a.status === 'active' ? 'is-good' : 'is-warn'}`}>
                    {a.status === 'active' ? '可预约' : a.status === 'maintenance' ? '维护中' : '已归档'}
                  </span>
                  {a.note ? <span className="sa-dim sa-small">{a.note}</span> : null}
                </div>
              </button>
            ))}
          </div>
        )}
      </div>

      {/* 时段表 */}
      {activeAccount && (
        <div className="sa-card">
          <div className="sa-card-head">
            <h2>时段预约 · {activeAccount.name}</h2>
            <div className="sa-days">
              {days.map((d, i) => (
                <button key={d.date} className={`sa-day ${i === calDay ? 'is-active' : ''}`} onClick={() => { setCalDay(i); setStartSlot(''); }}>
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          {calLoading ? (
            <div className="sa-empty">加载时段…</div>
          ) : daySlots.length === 0 ? (
            <div className="sa-empty">该共享号暂无排班</div>
          ) : (
            <>
              <div className="sa-slot-grid">
                {daySlots.map((s, i) => {
                  const inRange = slotRange && i >= slotRange.idx && i < slotRange.idx + slotRange.n;
                  const cls = [
                    'sa-slot',
                    `is-${s.state}`,
                    inRange ? 'is-selected' : ''
                  ].filter(Boolean).join(' ');
                  return (
                    <button
                      key={s.start}
                      className={cls}
                      disabled={s.state === 'past' || s.state === 'occupied' || s.state === 'mine'}
                      title={s.state === 'mine' ? '我自己的预约' : s.state === 'occupied' ? '已被占用（可候补）' : s.state === 'past' ? '已过时段' : '点击选择开始时段'}
                      onClick={() => { setStartSlot(s.start); }}
                    >
                      {s.label}
                    </button>
                  );
                })}
              </div>
              <div className="sa-slot-legend">
                <span><i className="sa-dot is-free" />空闲</span>
                <span><i className="sa-dot is-selected" />已选</span>
                <span><i className="sa-dot is-mine" />我的预约</span>
                <span><i className="sa-dot is-occupied" />已被占用</span>
                <span><i className="sa-dot is-past" />已过</span>
                <span><i className="sa-dot is-waitlisted" />候补中</span>
              </div>

              <div className="sa-book-bar">
                <div className="sa-book-info">
                  {slotRange
                    ? <>已选：{dayLabel(slotRange.start)} ~ {hhmm(slotRange.end)}（{slotRange.n} 格，{slotRange.n * (settings.slot_minutes || 30)} 分钟）{!agreement.signed && <span className="sa-dim"> · 请先签署《公会共享号使用协议》</span>}</>
                    : <span className="sa-dim">{!agreement.signed ? '请先签署《公会共享号使用协议》，再点选时段预约' : '点击一个空闲时段选择开始时间，再选择连续格数'}</span>}
                </div>
                <div className="sa-book-ops">
                  <label className="sa-inline">
                    连续格数
                    <input
                      type="number"
                      min="1"
                      max={settings.max_continuous_slots || 4}
                      value={slotCount}
                      onChange={e => setSlotCount(Math.max(1, Math.min(settings.max_continuous_slots || 4, Number(e.target.value) || 1)))}
                      className="sa-input sa-input-num"
                    />
                  </label>
                  <button className="btn btn-primary" disabled={!slotRange || busy === 'book' || !settings.enabled || freeze.frozen} onClick={doBook}>预约</button>
                  <button className="btn btn-secondary" disabled={!slotRange || busy === 'wait'} onClick={doWaitlist}>加入候补</button>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* 验证码 */}
      {codeResult && (
        <div className="sa-code">
          <div>
            <div className="sa-code-label">{codeResult.accountName} · {codeResult.at}</div>
            <div className="sa-code-value">{codeResult.code}</div>
            <div className="sa-dim sa-small">来自：{codeResult.from} · {codeResult.subject}</div>
          </div>
          <button className="btn btn-secondary btn-sm" onClick={() => setCodeResult(null)}>关闭</button>
        </div>
      )}

      {/* 我的预约 */}
      <div className="sa-card">
        <div className="sa-card-head">
          <h2>我的预约</h2>
          <div className="sa-head-ops">
            <button className="btn btn-secondary btn-sm" onClick={() => setShowIncident(v => !v)}>事故申报</button>
          </div>
        </div>

        {showIncident && (
          <div className="sa-incident-form">
            <div className="sa-form-row">
              <label>共享号
                <select className="sa-input" value={incForm.accountId} onChange={e => setIncForm(f => ({ ...f, accountId: Number(e.target.value) }))}>
                  {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
              <label>关联预约
                <select className="sa-input" value={incForm.bookingId} onChange={e => setIncForm(f => ({ ...f, bookingId: e.target.value }))}>
                  <option value="">（不关联）</option>
                  {(data?.myBookings || []).slice(0, 20).map(b => (
                    <option key={b.id} value={b.id}>#{b.id} · {b.accountName} · {dayLabel(b.startAt)}</option>
                  ))}
                </select>
              </label>
              <label>类型
                <select className="sa-input" value={incForm.type} onChange={e => setIncForm(f => ({ ...f, type: e.target.value }))}>
                  {Object.entries(INCIDENT_TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
            </div>
            <textarea
              className="sa-input sa-textarea"
              rows={3}
              placeholder="请描述事故经过（何时、发生了什么、损失情况），至少 5 个字"
              value={incForm.description}
              onChange={e => setIncForm(f => ({ ...f, description: e.target.value }))}
            />
            <div className="sa-form-ops">
              <button className="btn btn-primary" disabled={busy === 'inc' || incForm.description.trim().length < 5} onClick={submitIncident}>提交申报</button>
              <button className="btn btn-secondary" onClick={() => setShowIncident(false)}>收起</button>
            </div>
          </div>
        )}

        {myUpcoming.length === 0 ? (
          <div className="sa-empty">暂无进行中的预约</div>
        ) : (
          <div className="sa-bookings">
            {myUpcoming.map(b => (
              <div key={b.id} className={`sa-booking is-${b.status}`}>
                <div className="sa-booking-main">
                  <div className="sa-booking-title">{b.accountName || '共享号'} · {dayLabel(b.startAt)} ~ {hhmm(b.endAt)}</div>
                  <div className="sa-booking-meta">
                    <span className={`sa-pill ${b.status === 'active' ? 'is-good' : ''}`}>{BOOKING_STATUS_LABEL[b.status] || b.status}</span>
                    {b.extraCost > 0 && <span className="sa-pill is-warn">超时购买 {b.extraCost} 贡献点</span>}
                    <span className="sa-dim sa-small">预约 #{b.id}</span>
                  </div>
                  <div className="sa-dim sa-small">
                    签到窗口：开始前 {settings.early_checkin_minutes ?? 5} 分钟起；开始后 {settings.miss_grace_minutes ?? 10} 分钟内未签到视为爽约；不足免费取消时限（{settings.cancel_free_minutes ?? 30} 分钟）取消也按爽约处理。
                  </div>
                </div>
                <div className="sa-booking-ops">
                  {b.status === 'booked' && (
                    <button className="btn btn-primary btn-sm" disabled={busy === 'checkin' + b.id} onClick={() => bookingAction(b.id, 'checkin')}>签到开始</button>
                  )}
                  {b.status === 'active' && (
                    <>
                      <button className="btn btn-primary btn-sm" disabled={busy === 'code' + b.id} onClick={() => bookingAction(b.id, 'code')}>领取验证码</button>
                      <button className="btn btn-secondary btn-sm" disabled={busy === 'end' + b.id} onClick={() => bookingAction(b.id, 'end')}>结束使用</button>
                    </>
                  )}
                  <button className="btn btn-danger btn-sm" disabled={busy === 'cancel' + b.id} onClick={() => bookingAction(b.id, 'cancel')}>取消</button>
                </div>
              </div>
            ))}
          </div>
        )}

        {myHistory.length > 0 && (
          <details className="sa-history">
            <summary>历史预约（{myHistory.length}）</summary>
            <table className="sa-table">
              <thead><tr><th>共享号</th><th>时段</th><th>状态</th><th>扣费</th></tr></thead>
              <tbody>
                {myHistory.map(b => (
                  <tr key={b.id}>
                    <td>{b.accountName || '共享号'}</td>
                    <td>{dayLabel(b.startAt)} ~ {hhmm(b.endAt)}</td>
                    <td>{BOOKING_STATUS_LABEL[b.status] || b.status}</td>
                    <td>{b.extraCost > 0 ? `${b.extraCost} 贡献点` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}
      </div>

      {/* 候补 */}
      {(data?.waitlist || []).length > 0 && (
        <div className="sa-card">
          <div className="sa-card-head"><h2>我的候补</h2></div>
          <div className="sa-bookings">
            {data.waitlist.map(w => (
              <div key={w.id} className={`sa-booking ${w.status === 'offered' ? 'is-offered' : ''}`}>
                <div className="sa-booking-main">
                  <div className="sa-booking-title">{w.accountName || '共享号'} · {dayLabel(w.startAt)} ~ {hhmm(w.endAt)}</div>
                  <div className="sa-booking-meta">
                    <span className={`sa-pill ${w.status === 'offered' ? 'is-warn' : ''}`}>{w.status === 'offered' ? '已释放，待确认' : '排队中'}</span>
                    {w.expiresAt && w.status === 'offered' && <span className="sa-dim sa-small">请在 {dayLabel(w.expiresAt)} 前确认</span>}
                  </div>
                </div>
                <div className="sa-booking-ops">
                  {w.status === 'offered' && (
                    <button className="btn btn-primary btn-sm" disabled={busy === 'claim' + w.id} onClick={() => claimWaitlist(w.id)}>确认候补</button>
                  )}
                  <button className="btn btn-secondary btn-sm" disabled={busy === 'cw' + w.id} onClick={() => cancelWaitlist(w.id)}>取消候补</button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 信用 / 事故记录 */}
      <div className="sa-grid-2">
        <div className="sa-card">
          <div className="sa-card-head"><h2>爽约信用记录</h2></div>
          {(data?.creditEvents || []).length === 0 ? <div className="sa-empty">暂无记录</div> : (
            <table className="sa-table">
              <thead><tr><th>时间</th><th>类型</th><th>详情</th><th>状态</th></tr></thead>
              <tbody>
                {data.creditEvents.map(e => (
                  <tr key={e.id}>
                    <td>{dayLabel(e.created_at)}</td>
                    <td>{EVENT_KIND_LABEL[e.kind] || e.kind}</td>
                    <td>{e.reason || ''}{Number(e.points) ? `（${e.points} 贡献点）` : ''}{e.freeze_until ? `（至 ${dayLabel(e.freeze_until)}）` : ''}</td>
                    <td>{Number(e.reversed) === 1 ? '已撤销' : '生效'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>

        <div className="sa-card">
          <div className="sa-card-head"><h2>事故申报记录</h2></div>
          {(data?.incidents || []).length === 0 ? <div className="sa-empty">暂无记录</div> : (
            <table className="sa-table">
              <thead><tr><th>时间</th><th>类型</th><th>状态</th><th>赔付</th></tr></thead>
              <tbody>
                {data.incidents.map(i => (
                  <tr key={i.id}>
                    <td>{dayLabel(i.createdAt)}</td>
                    <td>{INCIDENT_TYPE_LABEL[i.type] || i.type}</td>
                    <td>{INCIDENT_STATUS_LABEL[i.status] || i.status}{i.resolutionNote ? ` · ${i.resolutionNote}` : ''}</td>
                    <td>{i.compensationAmount != null ? `¥${i.compensationAmount}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>

      <div className="sa-footer-note">
        <Link to="/wiki/shared-accounts-guide">第一次使用共享号？阅读《公会共享号使用教程》</Link>
      </div>

      {showAgreement && (
        <div className="sa-modal-mask" onClick={() => setShowAgreement(false)}>
          <div className="sa-modal" onClick={e => e.stopPropagation()}>
            <div className="sa-modal-head">
              <h3>公会共享号使用协议（{agreement.version}）</h3>
              <button className="sa-modal-close" onClick={() => setShowAgreement(false)}>×</button>
            </div>
            <pre className="sa-agreement-text">{agreement.text}</pre>
            <div className="sa-modal-foot">
              <button className="btn btn-secondary" onClick={() => setShowAgreement(false)}>暂不签署</button>
              <button className="btn btn-primary" disabled={busy === 'sign'} onClick={signAgreement}>我已阅读并同意</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
