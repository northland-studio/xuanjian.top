// Web Push 客户端订阅辅助（系统级浏览器通知）
// 与「设置」页的推送开关共用同一套接口：GET /api/push/vapid-public-key、POST /api/push/subscribe
import { api } from '../api';

/** 当前环境是否支持 Web Push（通知权限 + Service Worker + PushManager） */
export function pushSupported() {
  return typeof window !== 'undefined'
    && 'Notification' in window
    && 'serviceWorker' in navigator
    && 'PushManager' in window;
}

/** VAPID 公钥（base64url）→ Uint8Array（PushManager.subscribe 的 applicationServerKey） */
export function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  const out = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/**
 * 请求通知权限并订阅 Web Push（必须在用户手势触发的调用栈里发起 requestPermission）。
 * 返回 { ok, denied?, message }
 */
export async function subscribeWebPush() {
  if (!pushSupported()) return { ok: false, message: '当前浏览器不支持系统通知' };
  try {
    let perm = Notification.permission;
    if (perm === 'default') perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      return { ok: false, denied: true, message: '未获得通知权限，可在浏览器站点设置中重新允许' };
    }
    const reg = await navigator.serviceWorker.ready;
    const r = await api.get('/api/push/vapid-public-key');
    const publicKey = r && r.publicKey;
    if (!publicKey) return { ok: false, message: '推送服务未启用' };
    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey)
      });
    }
    await api.post('/api/push/subscribe', { subscription: sub.toJSON() });
    return { ok: true, message: '已开启系统通知' };
  } catch (e) {
    return { ok: false, message: (e && e.message) || '开启通知失败' };
  }
}
