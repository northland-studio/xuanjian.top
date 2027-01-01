/**
 * 公会共享号管理（后台 · 成员 → 共享号管理）
 *
 * 后端 /api/shared/admin/*：
 *   GET  /overview               概览（先 sweep）+ 账号/设置/预约/候补/信用/事故/取码/协议签署
 *   POST /accounts               新建共享号（含 IMAP 邮箱与加密密码）
 *   PUT  /accounts/:id           修改共享号（imapPass 留空表示不改）
 *   DELETE /accounts/:id         归档
 *   POST /accounts/:id/test      测试 IMAP 连通性
 *   PUT  /settings               更新系统设置
 *   POST /bookings/:id/action    强制取消/完成/爽约（cancel|done|missed）
 *   PUT  /credit-events/:id/reverse  撤销爽约处罚（退回贡献点/解冻）
 *   PUT  /incidents/:id          处理事故申报（accepted/rejected/compensated/open）
 *   POST /sweep                  手动执行一次超时扫描
 * 权限：shared.manage（账号/设置/预约）、shared.review（信用撤销/事故）
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '../api';
import '../styles/shared-accounts.css';

const STATUS_LABEL = { active: '可预约', maintenance: '维护中', archived: '已归档' };
const BOOKING_STATUS_LABEL = { booked: '已预约', active: '使用中', done: '已完成', cancelled: '已取消', missed: '爽约' };
const INCIDENT_STATUS_LABEL = { open: '待受理', accepted: '已受理', rejected: '已驳回', compensated: '已赔付' };
const EVENT_KIND_LABEL = { miss_points: '爽约扣贡献点', miss_freeze: '爽约冻结使用', freeze: '冻结使用' };
const CODE_STATUS_LABEL = { found: '已找到', not_found: '未找到邮件', error: '读取失败' };

const EMPTY_ACCOUNT = {
  id: 0, name: '', email: '', status: 'active', note: '', sort: 0,
  imapHost: 'imap.exmail.qq.com', imapPort: 993, imapUser: '', imapPass: '', fromWhitelist: ''
};

const SETTING_FIELDS = [
  { key: 'enabled', label: '启用预约系统', type: 'bool' },
  { key: 'slot_minutes', label: '时段长度（分钟）', type: 'num', hint: '15–240，默认 30' },
  { key: 'advance_days', label: '最多提前预约（天）', type: 'num', hint: '1–14，默认 3' },
  { key: 'max_continuous_slots', label: '单次最多连续格数', type: 'num', hint: '1–16，默认 4' },
  { key: 'free_hours_per_day', label: '每日免费时长（小时）', type: 'num', hint: '默认 5' },
  { key: 'extra_price_per_hour', label: '超出免费时长单价（贡献点/小时）', type: 'num', hint: '默认 20' },
  { key: 'max_extra_hours_per_day', label: '每日最多购买时长（小时）', type: 'num', hint: '默认 4' },
  { key: 'cancel_free_minutes', label: '免费取消时限（距开始，分钟）', type: 'num', hint: '默认 30；超过按爽约' },
  { key: 'miss_grace_minutes', label: '签到宽限（分钟）', type: 'num', hint: '开始后多久未签到判爽约，默认 10' },
  { key: 'early_checkin_minutes', label: '可提前签到（分钟）', type: 'num', hint: '默认 5' },
  { key: 'remind_minutes', label: '开始前提醒（分钟）', type: 'num', hint: '预约开始前多少分钟发站内通知 + WebPush，默认 5；0 关闭' },
  { key: 'end_remind_minutes', label: '即将下线提醒（分钟）', type: 'num', hint: '预约结束前多少分钟发「即将结束」通知，默认 5；0 关闭' },
  { key: 'waitlist_confirm_minutes', label: '候补确认时限（分钟）', type: 'num', hint: '默认 10' },
  { key: 'penalty_mode', label: '爽约惩罚方式', type: 'select', options: [['points', '扣贡献点'], ['freeze', '冻结使用']], hint: '重复爽约若勾选累进会切换为另一种惩罚' },
  { key: 'penalty_points', label: '爽约扣贡献点（点）', type: 'num', hint: '默认 10' },
  { key: 'penalty_freeze_days', label: '爽约冻结使用（天）', type: 'num', hint: '默认 3' },
  { key: 'penalty_repeat_escalate', label: '30 天内重复爽约累进升级', type: 'bool' },
  { key: 'compensation_default', label: '事故赔付默认金额（元）', type: 'num', hint: '默认 89（MC Java 最低档）' },
  { key: 'code_window_minutes', label: '取码邮件搜索窗口（分钟）', type: 'num', hint: '默认 15' },
  { key: 'code_interval_seconds', label: '两次取码最小间隔（秒）', type: 'num', hint: '默认 15' },
  { key: 'code_max_per_booking', label: '每次预约取码次数上限', type: 'num', hint: '默认 20' }
];

export default function SharedAccountsAdminPanel({ showToast }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState('accounts');
  const [accForm, setAccForm] = useState(EMPTY_ACCOUNT);
  const [accSaving, setAccSaving] = useState(false);
  const [testing, setTesting] = useState(0);
  const [settingsForm, setSettingsForm] = useState({});
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [agreeVersion, setAgreeVersion] = useState('v1');
  const [agreeText, setAgreeText] = useState('');
  const [agreeSaving, setAgreeSaving] = useState(false);
  const [agreePreview, setAgreePreview] = useState('');

  const load = useCallback(async (silent) => {
    if (!silent) setLoading(true);
    try {
      const d = await api.get('/api/shared/admin/overview');
      setData(d);
      setSettingsForm(prev => (Object.keys(prev).length ? prev : { ...d.settings }));
      setAgreeVersion(d.settings?.agreement_version || 'v1');
      setAgreeText(d.settings?.agreement_text || '');
      setAgreePreview(prev => prev || '');
    } catch (e) {
      showToast(e.message || '加载共享号管理数据失败', 'error');
    } finally {
      if (!silent) setLoading(false);
    }
  }, [showToast]);

  useEffect(() => { load(); }, [load]);

  const stats = data?.stats || { accounts: 0, activeBookings: 0, openIncidents: 0, agreements: 0, pendingOffers: 0 };
  const accounts = data?.accounts || [];
  const bookings = data?.bookings || [];
  const waitlist = data?.waitlist || [];
  const creditEvents = data?.creditEvents || [];
  const incidents = data?.incidents || [];
  const codeRequests = data?.codeRequests || [];

  const editAccount = (a) => {
    setTab('accounts');
    setAccForm({
      id: a.id, name: a.name || '', email: a.email || '', status: a.status || 'active', note: a.note || '',
      sort: a.sort || 0, imapHost: a.imapHost || 'imap.exmail.qq.com', imapPort: a.imapPort || 993,
      imapUser: a.imapUser || '', imapPass: '', fromWhitelist: a.fromWhitelist || ''
    });
    window.scrollTo && window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const resetAccForm = () => setAccForm({ ...EMPTY_ACCOUNT });

  const saveAccount = async () => {
    const f = accForm;
    if (!f.name.trim() || !f.email.trim()) { showToast('名称与邮箱必填', 'error'); return; }
    const body = {
      name: f.name, email: f.email, status: f.status, note: f.note, sort: Number(f.sort) || 0,
      imapHost: f.imapHost, imapPort: Number(f.imapPort) || 993, imapUser: f.imapUser, fromWhitelist: f.fromWhitelist
    };
    if (f.imapPass) body.imapPass = f.imapPass;
    setAccSaving(true);
    try {
      if (f.id) await api.put(`/api/shared/admin/accounts/${f.id}`, body);
      else await api.post('/api/shared/admin/accounts', body);
      showToast(f.id ? '共享号已更新' : '共享号已创建', 'success');
      resetAccForm();
      await load(true);
    } catch (e) {
      showToast(e.message || '保存失败', 'error');
    } finally { setAccSaving(false); }
  };

  const archiveAccount = async (a) => {
    if (!window.confirm(`确认归档共享号「${a.name}」？归档后玩家无法预约（历史记录保留）。`)) return;
    try {
      await api.delete(`/api/shared/admin/accounts/${a.id}`);
      showToast('已归档', 'success');
      await load(true);
    } catch (e) { showToast(e.message || '归档失败', 'error'); }
  };

  const testAccount = async (a) => {
    setTesting(a.id);
    try {
      const r = await api.post(`/api/shared/admin/accounts/${a.id}/test`, {});
      showToast(`IMAP 连接成功${r.mailbox ? `（${r.mailbox}）` : ''}`, 'success');
    } catch (e) {
      showToast(e.message || 'IMAP 连接失败', 'error');
    } finally { setTesting(0); }
  };

  const saveSettings = async () => {
    setSettingsSaving(true);
    try {
      const body = {};
      for (const f of SETTING_FIELDS) {
        const v = settingsForm[f.key];
        body[f.key] = f.type === 'bool' ? !!v : f.type === 'num' ? Number(v) : v;
      }
      const r = await api.put('/api/shared/admin/settings', body);
      setSettingsForm({ ...r.settings });
      showToast('设置已保存', 'success');
      await load(true);
    } catch (e) {
      showToast(e.message || '保存设置失败', 'error');
    } finally { setSettingsSaving(false); }
  };

  const saveAgreement = async (text, version, toastText) => {
    setAgreeSaving(true);
    try {
      const r = await api.put('/api/shared/admin/settings', {
        agreement_version: version || 'v1',
        agreement_text: text || ''
      });
      setAgreeVersion(r.settings?.agreement_version || version || 'v1');
      setAgreeText(r.settings?.agreement_text || '');
      showToast(toastText || '协议已保存', 'success');
      await load(true);
    } catch (e) {
      showToast(e.message || '保存协议失败', 'error');
    } finally { setAgreeSaving(false); }
  };

  const bookingAction = async (b, action) => {
    const label = action === 'cancel' ? '取消' : action === 'done' ? '标记完成' : '标记爽约';
    if (!window.confirm(`确认将预约 #${b.id}（${b.userNickname || b.userUsername || b.userId}）${label}？`)) return;
    try {
      await api.post(`/api/shared/admin/bookings/${b.id}/action`, { action });
      showToast(`预约 #${b.id} 已${label}`, 'success');
      await load(true);
    } catch (e) { showToast(e.message || '操作失败', 'error'); }
  };

  const reverseEvent = async (ev) => {
    const note = window.prompt('撤销理由（可选）', '');
    if (note === null) return;
    try {
      await api.put(`/api/shared/admin/credit-events/${ev.id}/reverse`, { note });
      showToast('已撤销并恢复用户权益', 'success');
      await load(true);
    } catch (e) { showToast(e.message || '撤销失败', 'error'); }
  };

  const resolveIncident = async (inc, status) => {
    let amount = inc.compensationDefault;
    if (status === 'compensated') {
      const input = window.prompt('赔付金额（元）', String(inc.compensationDefault ?? 89));
      if (input === null) return;
      amount = Number(input);
      if (!Number.isFinite(amount) || amount < 0) { showToast('金额不正确', 'error'); return; }
    }
    const note = window.prompt('处理说明（可选，会通知申报人）', '');
    if (note === null) return;
    try {
      await api.put(`/api/shared/admin/incidents/${inc.id}`, {
        status, compensationAmount: status === 'compensated' ? amount : undefined, resolutionNote: note
      });
      showToast('事故申报已处理', 'success');
      await load(true);
    } catch (e) { showToast(e.message || '处理失败', 'error'); }
  };

  const runSweep = async () => {
    try {
      const r = await api.post('/api/shared/admin/sweep', {});
      showToast(`扫描完成：判爽约 ${r.missed || 0}、结束 ${r.done || 0}、候补过期 ${r.offersExpired || 0}`, 'success');
      await load(true);
    } catch (e) { showToast(e.message || '扫描失败', 'error'); }
  };

  const openBookings = useMemo(() => bookings.filter(b => ['booked', 'active'].includes(b.status)), [bookings]);

  if (loading && !data) return <div className="adm-card">加载中…</div>;

  return (
    <div className="adm-page">
      <div className="adm-card">
        <div className="adm-card-head">
          <h3>公会共享号 · 概览</h3>
          <div style={{ display: 'flex', gap: 8 }}>
            <button className="btn btn-secondary btn-sm" type="button" onClick={runSweep}>手动超时扫描</button>
            <button className="btn btn-secondary btn-sm" type="button" onClick={() => load(true)}>刷新</button>
          </div>
        </div>
        <div className="adm-stats">
          <div className="adm-stat"><span className="adm-stat-label">可用共享号</span><b className="adm-stat-value">{stats.accounts}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">进行中预约</span><b className="adm-stat-value">{stats.activeBookings}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">待确认候补</span><b className="adm-stat-value">{stats.pendingOffers}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">待受理事故</span><b className="adm-stat-value">{stats.openIncidents}</b></div>
          <div className="adm-stat"><span className="adm-stat-label">已签协议人数</span><b className="adm-stat-value">{stats.agreements}</b></div>
        </div>
        <div className="adm-hint">服务端时间：{data?.serverTime || '—'} · 当前规则：{data?.settings?.slot_minutes} 分钟/格，每日免费 {data?.settings?.free_hours_per_day} 小时，爽约惩罚 {data?.settings?.penalty_mode === 'freeze' ? `冻结 ${data?.settings?.penalty_freeze_days} 天` : `扣 ${data?.settings?.penalty_points} 点`}</div>
      </div>

      <div className="sa-adm-tabs" style={{ marginTop: 16 }}>
        {[
          ['accounts', `共享号台账（${accounts.length}）`],
          ['settings', '系统设置'],
          ['agreement', '协议编辑'],
          ['bookings', `预约记录（${openBookings.length} 进行中 / ${bookings.length}）`],
          ['waitlist', `候补（${waitlist.length}）`],
          ['credit', `信用事件（${creditEvents.length}）`],
          ['incidents', `事故申报（${incidents.length}）`],
          ['codes', `取码审计（${codeRequests.length}）`]
        ].map(([k, label]) => (
          <button key={k} className={`sa-adm-tab ${tab === k ? 'is-active' : ''}`} onClick={() => setTab(k)}>{label}</button>
        ))}
      </div>

      {tab === 'accounts' && (
        <>
          <div className="adm-card">
            <div className="adm-card-head">
              <h3>{accForm.id ? `编辑共享号 #${accForm.id}` : '新建共享号'}</h3>
              {accForm.id > 0 && <button className="btn btn-secondary btn-sm" onClick={resetAccForm}>取消编辑</button>}
            </div>
            <div className="sa-adm-form">
              <label>名称 *<input value={accForm.name} onChange={e => setAccForm({ ...accForm, name: e.target.value })} placeholder="例如 公会共享号 A" /></label>
              <label>微软账号邮箱 *<input value={accForm.email} onChange={e => setAccForm({ ...accForm, email: e.target.value })} placeholder="xuanjian_guild@xuanjian.top" /></label>
              <label>状态
                <select value={accForm.status} onChange={e => setAccForm({ ...accForm, status: e.target.value })}>
                  {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                </select>
              </label>
              <label>排序（小在前）<input type="number" value={accForm.sort} onChange={e => setAccForm({ ...accForm, sort: e.target.value })} /></label>
              <label>IMAP 主机<input value={accForm.imapHost} onChange={e => setAccForm({ ...accForm, imapHost: e.target.value })} placeholder="imap.exmail.qq.com" /></label>
              <label>IMAP 端口<input type="number" value={accForm.imapPort} onChange={e => setAccForm({ ...accForm, imapPort: e.target.value })} /></label>
              <label>IMAP 用户名<input value={accForm.imapUser} onChange={e => setAccForm({ ...accForm, imapUser: e.target.value })} placeholder="通常与邮箱相同" /></label>
              <label>IMAP 密码 / 应用密码 {accForm.id ? '（留空不改）' : ''}
                <input type="password" autoComplete="new-password" value={accForm.imapPass} onChange={e => setAccForm({ ...accForm, imapPass: e.target.value })} placeholder={accForm.id ? '已加密保存，留空表示不修改' : '企业邮客户端专用密码'} />
              </label>
              <label className="is-wide">发件人白名单（逗号分隔追加，默认已含微软/Mojang 域）
                <input value={accForm.fromWhitelist} onChange={e => setAccForm({ ...accForm, fromWhitelist: e.target.value })} placeholder="microsoft.com, accountprotection.microsoft.com" />
              </label>
              <label className="is-wide">备注
                <input value={accForm.note} onChange={e => setAccForm({ ...accForm, note: e.target.value })} placeholder="给玩家看的说明（可空）" />
              </label>
            </div>
            <div className="sa-adm-actions">
              <button className="btn btn-primary" disabled={accSaving} onClick={saveAccount}>{accForm.id ? '保存修改' : '创建共享号'}</button>
              {accForm.id > 0 && <button className="btn btn-secondary" disabled={testing === accForm.id} onClick={() => testAccount(accForm)}>{testing === accForm.id ? '测试中…' : '测试 IMAP 连接'}</button>}
            </div>
            <div className="adm-hint" style={{ marginTop: 8 }}>IMAP 密码加密存储（AES-256-GCM），仅服务端可解密；列表只显示「已加密保存」。</div>
          </div>

          <div className="adm-card" style={{ marginTop: 16 }}>
            <div className="adm-card-head"><h3>共享号台账（{accounts.length}）</h3></div>
            {accounts.length === 0 ? <div className="adm-empty">还没有共享号，先在上方新建一个</div> : (
              <div className="adm-table-wrap">
                <table className="adm-table">
                  <thead><tr><th>名称</th><th>邮箱</th><th>状态</th><th>IMAP</th><th>最近取码</th><th>操作</th></tr></thead>
                  <tbody>
                    {accounts.map(a => (
                      <tr key={a.id}>
                        <td>{a.name}<div className="adm-hint">#{a.id}{a.note ? ` · ${a.note}` : ''}</div></td>
                        <td>{a.email}</td>
                        <td><span className={`adm-pill ${a.status === 'active' ? 'is-good' : 'is-warn'}`}>{STATUS_LABEL[a.status] || a.status}</span></td>
                        <td>{a.imapHost}:{a.imapPort}<div className="adm-hint">{a.imapPassMasked || '未设置密码'}</div></td>
                        <td>{a.lastCodeAt || '—'}</td>
                        <td>
                          <div className="adm-actions">
                            <button className="btn btn-secondary btn-sm" onClick={() => editAccount(a)}>编辑</button>
                            <button className="btn btn-secondary btn-sm" disabled={testing === a.id} onClick={() => testAccount(a)}>{testing === a.id ? '测试中…' : '测试连接'}</button>
                            {a.status !== 'archived' && <button className="btn btn-danger btn-sm" onClick={() => archiveAccount(a)}>归档</button>}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {tab === 'settings' && (
        <div className="adm-card">
          <div className="adm-card-head">
            <h3>系统设置</h3>
            <button className="btn btn-primary btn-sm" disabled={settingsSaving} onClick={saveSettings}>{settingsSaving ? '保存中…' : '保存设置'}</button>
          </div>
          <div className="sa-adm-form">
            {SETTING_FIELDS.map(f => (
              <label key={f.key} className={f.type === 'bool' ? 'sa-adm-check' : ''}>
                {f.type === 'bool' ? (
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                    <input type="checkbox" checked={!!settingsForm[f.key]} onChange={e => setSettingsForm({ ...settingsForm, [f.key]: e.target.checked })} />
                    {f.label}
                  </span>
                ) : f.type === 'select' ? (
                  <>
                    {f.label}
                    <select value={settingsForm[f.key] || 'points'} onChange={e => setSettingsForm({ ...settingsForm, [f.key]: e.target.value })}>
                      {f.options.map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                  </>
                ) : (
                  <>
                    {f.label}
                    <input type="number" step="any" value={settingsForm[f.key] ?? ''} onChange={e => setSettingsForm({ ...settingsForm, [f.key]: e.target.value })} />
                  </>
                )}
                {f.hint && <span className="adm-hint">{f.hint}</span>}
              </label>
            ))}
          </div>
          <div className="adm-hint" style={{ marginTop: 10 }}>设置修改即时生效，并写入权限审计日志（shared_settings_update）。</div>
        </div>
      )}

      {tab === 'agreement' && (
        <div className="adm-card">
          <div className="adm-card-head">
            <h3>《公会共享号使用协议》编辑</h3>
            <div className="adm-actions">
              {agreeText.trim() && (
                <button className="btn btn-secondary btn-sm" disabled={agreeSaving} onClick={() => saveAgreement('', agreeVersion, '已恢复默认协议文本')}>恢复默认文本</button>
              )}
              <button className="btn btn-secondary btn-sm" onClick={() => setAgreePreview(prev => prev ? '' : (data?.agreementPreviewText || ''))}>
                {agreePreview ? '收起预览' : '预览当前生效协议'}
              </button>
              <button className="btn btn-primary btn-sm" disabled={agreeSaving} onClick={() => saveAgreement(agreeText, agreeVersion)}>
                {agreeSaving ? '保存中…' : '保存协议'}
              </button>
            </div>
          </div>

          <div className="sa-adm-form">
            <label>
              协议版本号
              <input value={agreeVersion} onChange={e => setAgreeVersion(e.target.value)} placeholder="v1" />
              <span className="adm-hint">修改版本号（例如 v1 → v2）会使全部成员需要重新阅读并签署后才能预约；只改文字不改版本号则已签成员不受影响。</span>
            </label>
            <label style={{ gridColumn: '1 / -1' }}>
              协议正文（留空使用内置默认协议）
              <textarea
                rows={18}
                value={agreeText}
                onChange={e => setAgreeText(e.target.value)}
                placeholder={data?.agreementDefaultText || '（内置默认协议）'}
                style={{ width: '100%', fontFamily: 'inherit', lineHeight: 1.7, padding: 12, borderRadius: 10, border: '1px solid var(--border, #e5e7eb)', resize: 'vertical' }}
              />
              <span className="adm-hint">可用占位符：<code>{'${cancel_free}'}</code>（免费取消时限，分钟）、<code>{'${grace}'}</code>（签到宽限，分钟）、<code>{'${version}'}</code>（当前协议版本号），保存后自动替换为当前系统设置值。</span>
            </label>
          </div>

          {agreePreview && (
            <>
              <div className="adm-hint" style={{ marginTop: 12 }}>当前对成员展示的生效协议（版本 {data?.settings?.agreement_version || 'v1'}）：</div>
              <pre style={{ whiteSpace: 'pre-wrap', lineHeight: 1.8, padding: 16, borderRadius: 12, background: 'var(--bg-soft, #f7f8fa)', maxHeight: 460, overflow: 'auto', fontSize: 13 }}>{agreePreview}</pre>
            </>
          )}

          <div className="adm-hint" style={{ marginTop: 10 }}>保存会写入权限审计日志（shared_settings_update）。成员在预约页打开协议弹窗即可看到最新文本。</div>
        </div>
      )}

      {tab === 'bookings' && (
        <div className="adm-card">
          <div className="adm-card-head"><h3>预约记录（最近 200 条）</h3></div>
          {bookings.length === 0 ? <div className="adm-empty">暂无预约</div> : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead><tr><th>#</th><th>用户</th><th>共享号</th><th>时段</th><th>状态</th><th>扣费</th><th>操作</th></tr></thead>
                <tbody>
                  {bookings.map(b => (
                    <tr key={b.id}>
                      <td>{b.id}</td>
                      <td>{b.userNickname || b.userUsername || '—'}<div className="adm-hint">@{b.userUsername || b.userId}</div></td>
                      <td>{b.accountName || `#${b.accountId}`}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{String(b.startAt || '').slice(0, 16)}<div className="adm-hint">至 {String(b.endAt || '').slice(11, 16)}</div></td>
                      <td><span className={`adm-pill ${b.status === 'active' ? 'is-good' : b.status === 'missed' ? 'is-warn' : ''}`}>{BOOKING_STATUS_LABEL[b.status] || b.status}</span></td>
                      <td>{b.extraCost > 0 ? `${b.extraCost} 贡献点` : '—'}</td>
                      <td>
                        <div className="adm-actions">
                          {['booked', 'active'].includes(b.status) && <button className="btn btn-secondary btn-sm" onClick={() => bookingAction(b, 'cancel')}>取消</button>}
                          {b.status === 'active' && <button className="btn btn-secondary btn-sm" onClick={() => bookingAction(b, 'done')}>完成</button>}
                          {b.status === 'booked' && <button className="btn btn-danger btn-sm" onClick={() => bookingAction(b, 'missed')}>判爽约</button>}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'waitlist' && (
        <div className="adm-card">
          <div className="adm-card-head"><h3>候补队列（{waitlist.length}）</h3></div>
          {waitlist.length === 0 ? <div className="adm-empty">暂无候补</div> : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead><tr><th>#</th><th>用户</th><th>共享号</th><th>时段</th><th>状态</th><th>确认截止</th></tr></thead>
                <tbody>
                  {waitlist.map(w => (
                    <tr key={w.id}>
                      <td>{w.id}</td>
                      <td>{w.userNickname || w.userUsername || '—'}</td>
                      <td>{w.accountName || `#${w.accountId}`}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{String(w.startAt || '').slice(0, 16)} ~ {String(w.endAt || '').slice(11, 16)}</td>
                      <td><span className={`adm-pill ${w.status === 'offered' ? 'is-good' : ''}`}>{w.status === 'offered' ? '已释放待确认' : '排队中'}</span></td>
                      <td>{w.expiresAt || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'credit' && (
        <div className="adm-card">
          <div className="adm-card-head"><h3>爽约信用事件</h3></div>
          {creditEvents.length === 0 ? <div className="adm-empty">暂无信用事件</div> : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead><tr><th>#</th><th>用户</th><th>类型</th><th>处罚</th><th>原因</th><th>时间</th><th>状态</th><th>操作</th></tr></thead>
                <tbody>
                  {creditEvents.map(e => (
                    <tr key={e.id}>
                      <td>{e.id}</td>
                      <td>{e.userNickname || e.userUsername || `#${e.userId}`}</td>
                      <td>{EVENT_KIND_LABEL[e.kind] || e.kind}</td>
                      <td>{e.points > 0 ? `-${e.points} 贡献点` : ''}{e.freezeUntil ? `冻结至 ${String(e.freezeUntil).slice(0, 16)}` : ''}</td>
                      <td>{e.reason || '—'}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{String(e.createdAt || '').slice(0, 16)}</td>
                      <td>{e.reversed ? <span className="adm-pill">已撤销</span> : <span className="adm-pill is-warn">生效</span>}</td>
                      <td>{!e.reversed && <button className="btn btn-secondary btn-sm" onClick={() => reverseEvent(e)}>撤销</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'incidents' && (
        <div className="adm-card">
          <div className="adm-card-head"><h3>事故申报</h3></div>
          {incidents.length === 0 ? <div className="adm-empty">暂无事故申报</div> : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead><tr><th>#</th><th>申报人</th><th>共享号</th><th>类型</th><th>经过</th><th>状态</th><th>赔付</th><th>操作</th></tr></thead>
                <tbody>
                  {incidents.map(i => (
                    <tr key={i.id}>
                      <td>{i.id}</td>
                      <td>{i.userNickname || i.userUsername || `#${i.userId}`}</td>
                      <td>{i.accountName || `#${i.accountId}`}</td>
                      <td>{i.type}</td>
                      <td style={{ maxWidth: 260 }}>{i.description}</td>
                      <td><span className={`adm-pill ${i.status === 'open' ? 'is-warn' : i.status === 'compensated' ? 'is-good' : ''}`}>{INCIDENT_STATUS_LABEL[i.status] || i.status}</span></td>
                      <td>{i.compensationAmount != null ? `¥${i.compensationAmount}` : i.status === 'open' ? `默认 ¥${i.compensationDefault}` : '—'}</td>
                      <td>
                        <div className="adm-actions">
                          {i.status === 'open' && (
                            <>
                              <button className="btn btn-secondary btn-sm" onClick={() => resolveIncident(i, 'accepted')}>受理</button>
                              <button className="btn btn-primary btn-sm" onClick={() => resolveIncident(i, 'compensated')}>赔付</button>
                              <button className="btn btn-danger btn-sm" onClick={() => resolveIncident(i, 'rejected')}>驳回</button>
                            </>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {tab === 'codes' && (
        <div className="adm-card">
          <div className="adm-card-head"><h3>验证码取码审计（最近 100 条）</h3></div>
          {codeRequests.length === 0 ? <div className="adm-empty">暂无取码记录</div> : (
            <div className="adm-table-wrap">
              <table className="adm-table">
                <thead><tr><th>#</th><th>时间</th><th>用户</th><th>共享号</th><th>预约</th><th>结果</th><th>发件人 / 主题</th></tr></thead>
                <tbody>
                  {codeRequests.map(r => (
                    <tr key={r.id}>
                      <td>{r.id}</td>
                      <td style={{ whiteSpace: 'nowrap' }}>{String(r.createdAt || '').slice(0, 19)}</td>
                      <td>{r.userNickname || r.userUsername || `#${r.userId}`}</td>
                      <td>{r.accountName || `#${r.accountId}`}</td>
                      <td>#{r.bookingId}</td>
                      <td><span className={`adm-pill ${r.status === 'found' ? 'is-good' : r.status === 'error' ? 'is-warn' : ''}`}>{CODE_STATUS_LABEL[r.status] || r.status}</span></td>
                      <td>{r.sender || '—'}<div className="adm-hint">{r.subject || r.detail || ''}</div></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
