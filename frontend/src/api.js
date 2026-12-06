// API 客户端
// 网页版同源（''）；Capacitor / Electron / Tauri 等原生壳使用绝对地址
import { isCapacitor, isElectron, isTauri } from './lib/platform';

const SITE_ORIGIN = 'https://xuanjian.top';

function detectNative() {
  if (typeof window === 'undefined') return { capacitor: false, electron: false, tauri: false };
  return {
    capacitor: isCapacitor,
    electron: isElectron,
    tauri: isTauri
  };
}

/**
 * 解析 API 基址：
 *  - 浏览器 http/https 同源 → ''
 *  - 原生壳 / file: / capacitor: / app: 等非 http(s) 协议 → 线上站点绝对地址
 *  - Tauri 壳（tauri://localhost，Windows 上为 http://tauri.localhost）→ 线上站点绝对地址
 * 否则原生 WebView 里的相对路径会打到本地地址，导致接口全部失败。
 */
function detectApiBase() {
  if (typeof window === 'undefined') return '';
  if (isTauri) return SITE_ORIGIN;
  const proto = window.location.protocol;
  if (!/^https?:$/.test(proto)) return SITE_ORIGIN;
  if (isCapacitor) return SITE_ORIGIN;
  return '';
}

const native = detectNative();
const API_BASE = detectApiBase();

// 平台信息（供原生能力模块使用）
export const platformInfo = native;

// API 基址（同源为 ''，原生壳为线上绝对地址）
// 供需要自定义请求头 / 原生 fetch 的场景复用（例如集市下单要带 Idempotency-Key）
export const apiBase = API_BASE;

// SSR 环境（Node）没有 localStorage，统一兜底，避免服务端渲染抛 ReferenceError
const hasStorage = typeof localStorage !== 'undefined';
const storage = {
  get(k) { try { return hasStorage ? localStorage.getItem(k) : null; } catch { return null; } },
  set(k, v) { try { if (hasStorage) localStorage.setItem(k, v); } catch { /* 私密模式忽略 */ } },
  remove(k) { try { if (hasStorage) localStorage.removeItem(k); } catch { /* 忽略 */ } }
};

export function getToken() {
  return storage.get('token');
}

/**
 * WebSocket 地址（实时通知 / 聊天）。
 * 原生壳里 window.location.host 指向本地，必须改走 API 基址对应的主机。
 */
export function wsUrl() {
  if (typeof window === 'undefined') return '';
  const base = API_BASE || window.location.origin;
  try {
    const u = new URL(base, window.location.origin);
    const proto = u.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${u.host}/ws`;
  } catch {
    const proto = window.location.protocol === 'https:' ? 'wss' : 'ws';
    return `${proto}://${window.location.host}/ws`;
  }
}

/** 带鉴权 token 的完整 WS 地址 */
export function wsUrlWithToken() {
  const token = getToken();
  return token ? `${wsUrl()}?token=${encodeURIComponent(token)}` : wsUrl();
}

export function setAuth(token, user) {
  storage.set('token', token);
  storage.set('user', JSON.stringify(user));
}

export function getCurrentUser() {
  try {
    return JSON.parse(storage.get('user'));
  } catch {
    return null;
  }
}

export function clearAuth() {
  storage.remove('token');
  storage.remove('user');
}

async function request(url, options = {}) {
  const token = getToken();
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;

  const response = await fetch(`${API_BASE}${url}`, {
    ...options,
    headers
  });

  let data = null;
  try {
    data = await response.json();
  } catch {
    data = {};
  }

  if (!response.ok) {
    const error = new Error(data.error || data.message || '请求失败');
    error.status = response.status;
    error.data = data;
    throw error;
  }

  return data;
}

export const api = {
  get: (url) => request(url),
  post: (url, body) => request(url, { method: 'POST', body: JSON.stringify(body) }),
  put: (url, body) => request(url, { method: 'PUT', body: JSON.stringify(body) }),
  patch: (url, body) => request(url, { method: 'PATCH', body: JSON.stringify(body) }),
  delete: (url) => request(url, { method: 'DELETE' })
};

// 七牛云上传地址（亚太-新加坡区域 as0）
const QINIU_UPLOAD_URL = 'https://up-as0.qiniup.com/';

// 获取七牛上传凭证
async function getQiniuToken(filename, kind = 'image') {
  return request('/api/upload/token', {
    method: 'POST',
    body: JSON.stringify({ filename, kind })
  });
}

// 通过 XHR 直传七牛云，支持进度回调（0-100）
function xhrUpload(uploadToken, key, file, onProgress) {
  return new Promise((resolve, reject) => {
    const formData = new FormData();
    formData.append('token', uploadToken);
    formData.append('key', key);
    formData.append('file', file);

    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      if (xhr.status === 200) {
        try {
          const r = JSON.parse(xhr.responseText);
          resolve(r.key || key);
        } catch {
          resolve(key);
        }
      } else {
        let msg = `上传失败: HTTP ${xhr.status}`;
        try {
          const r = JSON.parse(xhr.responseText);
          if (r.error) msg = r.error;
        } catch { /* 忽略解析错误 */ }
        reject(new Error(msg));
      }
    };
    xhr.onerror = () => reject(new Error('网络错误'));
    xhr.open('POST', QINIU_UPLOAD_URL);
    xhr.send(formData);
  });
}

// 上传图片（单张），onProgress 回调 0-100
export const UPLOAD_LIMITS = { maxSizeMB: 5, exts: ['png', 'jpg', 'jpeg', 'webp', 'gif'] };

/** 七牛/网络错误 → 用户能看懂的中文提示 */
function friendlyUploadError(err) {
  const msg = String((err && err.message) || err || '');
  if (/fsize|file too large|exceeds/i.test(msg)) return '图片超过大小限制（最大 5MB）';
  if (/401|token/i.test(msg) && /expire/i.test(msg)) return '上传凭证已过期，请重试';
  if (/network|timeout|Failed to fetch|NetworkError/i.test(msg)) return '网络异常，请检查网络后重试';
  if (/mime|type/i.test(msg)) return '不支持的图片格式（仅支持 PNG/JPG/WEBP/GIF）';
  return msg || '图片上传失败';
}

/** 上传单张图片到七牛（直传），带本地校验 + 自动重试 */
export async function uploadImage(file, onProgress) {
  if (!file) throw new Error('没有选择文件');
  const ext = String(file.name || '').split('.').pop().toLowerCase();
  if (!UPLOAD_LIMITS.exts.includes(ext)) {
    throw new Error('不支持的图片格式：.' + ext + '（仅支持 PNG/JPG/WEBP/GIF）');
  }
  if (file.size > UPLOAD_LIMITS.maxSizeMB * 1024 * 1024) {
    throw new Error('图片超过 ' + UPLOAD_LIMITS.maxSizeMB + 'MB 限制（当前 ' + (file.size / 1024 / 1024).toFixed(1) + 'MB）');
  }

  let lastErr = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const { uploadToken, key, domain } = await getQiniuToken(file.name, 'wiki');
      await xhrUpload(uploadToken, key, file, onProgress);
      return domain + '/' + key;
    } catch (e) {
      lastErr = e;
      if (attempt < 2) await new Promise((r) => setTimeout(r, 400 * Math.pow(2, attempt)));
    }
  }
  throw new Error(friendlyUploadError(lastErr));
}

// 上传多张图片（顺序上传），onProgress(doneCount, currentPercent, totalCount)
export async function uploadImages(files, onProgress) {
  const urls = [];
  for (let i = 0; i < files.length; i++) {
    const url = await uploadImage(files[i], (p) => onProgress?.(i, p, files.length));
    urls.push(url);
  }
  return urls;
}

// 上传投影文件（.litematic，七牛直传，最大20MB），onProgress 回调 0-100
export async function uploadProjection(file, onProgress) {
  const { uploadToken, key, domain } = await request('/api/upload/projection-token', {
    method: 'POST',
    body: JSON.stringify({ filename: file.name })
  });
  await xhrUpload(uploadToken, key, file, onProgress);
  return `${domain}/${key}`;
}

// 上传整合包文件（.mrpack，七牛直传，最大 512MB）
// 返回 { key, url, file_name, file_size, sha1 }，可直接喂给 POST /api/packs/:id/versions
export async function uploadPackFile(file, onProgress) {
  const { uploadToken, key, domain } = await request('/api/upload/pack-token', {
    method: 'POST',
    body: JSON.stringify({ filename: file.name })
  });
  await xhrUpload(uploadToken, key, file, onProgress);

  // 上传完成后再算 SHA-1（原生 WebCrypto，很快；超大文件或环境不支持时留空）
  let sha1 = '';
  try {
    if (file.size <= 256 * 1024 * 1024 && typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = await file.arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-1', buf);
      sha1 = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
    }
  } catch {
    sha1 = '';
  }

  return { key, url: `${domain}/${key}`, file_name: file.name, file_size: file.size, sha1 };
}

// 上传 Pressroom 素材（图片 / 文档），返回可直接写进投稿 files[] 的对象
export async function uploadPressroomFile(file, onProgress) {
  const { uploadToken, key, domain, maxSizeMB } = await request('/api/upload/pressroom-token', {
    method: 'POST',
    body: JSON.stringify({ filename: file.name })
  });
  if (maxSizeMB && file.size > maxSizeMB * 1024 * 1024) {
    throw new Error(`文件超过 ${maxSizeMB}MB 限制`);
  }
  await xhrUpload(uploadToken, key, file, onProgress);
  const isImage = /^image\//.test(file.type || '');
  return {
    kind: isImage ? 'image' : 'attachment',
    url: `${domain}/${key}`,
    name: file.name,
    mimeType: file.type || '',
    size: file.size
  };
}

// 上传 Minecraft 皮肤（本地 /api/skins，FormData，64x64 PNG）
// gameId: 游戏ID（可选，留空则使用用户名显示在模型头顶）
export async function uploadSkin(file, gameId = '', onProgress) {
  return new Promise((resolve, reject) => {
    const token = getToken();
    const formData = new FormData();
    formData.append('skin', file);
    formData.append('gameId', gameId);

    const xhr = new XMLHttpRequest();
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress?.(Math.round((e.loaded / e.total) * 100));
    };
    xhr.onload = () => {
      try {
        const r = JSON.parse(xhr.responseText);
        if (xhr.status === 200) resolve(r);
        else reject(new Error(r.error || `上传失败: HTTP ${xhr.status}`));
      } catch {
        reject(new Error('上传失败'));
      }
    };
    xhr.onerror = () => reject(new Error('网络错误'));
    xhr.open('POST', `${API_BASE}/api/skins`);
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.send(formData);
  });
}
