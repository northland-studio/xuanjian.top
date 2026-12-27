import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { api } from '../api';
import { pushSupported, subscribeWebPush } from '../lib/push-client';

/**
 * 系统通知订阅引导（临时弹窗）
 *  - 仅对已登录用户、浏览器支持 Web Push、通知权限仍为「未决定」时弹出；
 *  - 弹窗里说明只推送重要业务（公会公告、个人贡献点相关），不做广告；
 *  - 支持「不再显示」（localStorage 永久记录）与本次会话跳过（sessionStorage）。
 */
const DISMISS_KEY = 'xj_notify_prompt_dismissed';
const SNOOZE_KEY = 'xj_notify_prompt_snoozed';
const SHOW_DELAY = 1600;

function readFlag(kind, key) {
  try {
    const s = kind === 'session' ? window.sessionStorage : window.localStorage;
    return s.getItem(key) === '1';
  } catch { return false; }
}

function writeFlag(kind, key) {
  try {
    const s = kind === 'session' ? window.sessionStorage : window.localStorage;
    s.setItem(key, '1');
  } catch { /* 忽略 */ }
}

export default function NotifyPermissionModal() {
  const { user } = useAuth();
  const location = useLocation();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null); // { ok, text }
  const [never, setNever] = useState(false);
  const uid = user && user.id;

  /* 检查是否需要弹出：已登录 + 支持推送 + 未决定权限 + 未订阅 + 未被关闭 */
  // 只依赖用户 id：AuthContext 刷新 /api/auth/me 后会换一个新的 user 对象，
  // 依赖整个 user 会让定时器被清理后因「已检查」标记不再重排，导致弹窗永远不出。
  useEffect(() => {
    if (!uid) return;

    const decide = async () => {
      if (!pushSupported()) return;
      if (Notification.permission !== 'default') return;
      if (readFlag('local', DISMISS_KEY) || readFlag('session', SNOOZE_KEY)) return;
      // 管理后台、冻结提示页不打扰
      const path = window.location.pathname || '';
      if (path.startsWith('/admin') || path === '/freeze') return;
      try {
        const st = await api.get('/api/push/status');
        if (!st || !st.enabled || st.subscribed) return;
      } catch { return; }
      setOpen(true);
    };

    const timer = setTimeout(decide, SHOW_DELAY);
    return () => clearTimeout(timer);
  }, [uid]);

  /* 关闭：never 勾选 → 永久不再显示；否则本次会话不再打扰 */
  const close = useCallback((permanent) => {
    if (permanent || never) writeFlag('local', DISMISS_KEY);
    else writeFlag('session', SNOOZE_KEY);
    setOpen(false);
  }, [never]);

  /* 允许：请求系统通知权限并订阅 */
  const allow = useCallback(async () => {
    setBusy(true);
    setMsg(null);
    const r = await subscribeWebPush();
    if (r.ok) {
      setMsg({ ok: true, text: r.message || '已开启系统通知' });
      // 成功后关闭；若勾选了「不再显示」一并写入
      setTimeout(() => close(false), 900);
      setBusy(false);
      return;
    }
    setMsg({ ok: false, text: r.message || '开启通知失败' });
    setBusy(false);
  }, [close]);

  if (!open) return null;

  return (
    <div className="modal-overlay notify-prompt-overlay" role="dialog" aria-modal="true"
      aria-labelledby="notify-prompt-title"
      onClick={(e) => { if (e.target === e.currentTarget && !busy) close(false); }}>
      <div className="modal-content notify-prompt">
        <div className="modal-header">
          <div className="modal-title" id="notify-prompt-title">开启系统通知</div>
          <button type="button" className="modal-close" aria-label="关闭" disabled={busy}
            onClick={() => close(false)}>×</button>
        </div>
        <div className="modal-body">
          <p className="notify-prompt-text">开启后，玄剑公会可以在浏览器或系统通知中心向你发送提醒，网页关闭时也能收到。</p>
          <ul className="notify-prompt-list">
            <li>公会公告与重要通知</li>
            <li>个人贡献点相关业务（如到账、扣除、转账、任务结算）</li>
          </ul>
          <p className="notify-prompt-note">只发送与重要业务相关的消息，不会推送广告或无关内容。你可以随时在「设置」中关闭。</p>
          {msg && (
            <div className={`notify-prompt-msg ${msg.ok ? 'is-ok' : 'is-err'}`}>{msg.text}</div>
          )}
        </div>
        <div className="modal-footer notify-prompt-footer">
          <label className="notify-prompt-never">
            <input type="checkbox" checked={never} onChange={e => setNever(e.target.checked)} />
            不再显示
          </label>
          <div className="notify-prompt-actions">
            <button type="button" className="btn btn-secondary" disabled={busy}
              onClick={() => close(false)}>暂不开启</button>
            <button type="button" className="btn btn-primary" disabled={busy}
              onClick={allow}>{busy ? '正在开启…' : '开启通知'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}
