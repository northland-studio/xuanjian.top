/**
 * 季节彩蛋音效 —— 全部用 Web Audio API 现场合成，不加载任何音频文件、不产生网络请求。
 *
 * 存储：localStorage['season_sfx'] = '0' 表示关闭，其它/缺省为开启。
 * 浏览器自动播放策略要求先有用户手势；所有音效都由点击 / 键盘触发，所以不会撞策略。
 */

const STORAGE_KEY = 'season_sfx';
let ctx = null;
let noiseCache = null;

export function isSfxEnabled() {
  try {
    return localStorage.getItem(STORAGE_KEY) !== '0';
  } catch {
    return true;
  }
}

export function setSfxEnabled(on) {
  try {
    localStorage.setItem(STORAGE_KEY, on ? '1' : '0');
  } catch {
    /* 忽略隐私模式写入失败 */
  }
}

export function toggleSfx() {
  const next = !isSfxEnabled();
  setSfxEnabled(next);
  return next;
}

function getCtx() {
  if (!isSfxEnabled()) return null;
  try {
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      ctx = new AC();
    }
    if (ctx.state === 'suspended') {
      ctx.resume().catch(() => {});
    }
    return ctx;
  } catch {
    return null;
  }
}

function getNoise(c) {
  if (noiseCache && noiseCache.sampleRate === c.sampleRate) return noiseCache;
  const len = Math.floor(c.sampleRate * 0.5);
  const buf = c.createBuffer(1, len, c.sampleRate);
  const d = buf.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  noiseCache = buf;
  return buf;
}

/** 单个「炮仗」：带通噪声爆裂 + 低频闷响 */
function pop(c, at, gainScale = 1) {
  const t = at;
  const src = c.createBufferSource();
  src.buffer = getNoise(c);
  const bp = c.createBiquadFilter();
  bp.type = 'bandpass';
  bp.frequency.setValueAtTime(1500 + Math.random() * 900, t);
  bp.Q.value = 0.8;
  const g = c.createGain();
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(0.28 * gainScale, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  src.connect(bp).connect(g).connect(c.destination);
  src.start(t);
  src.stop(t + 0.2);

  const o = c.createOscillator();
  o.type = 'sine';
  o.frequency.setValueAtTime(120, t);
  o.frequency.exponentialRampToValueAtTime(52, t + 0.12);
  const og = c.createGain();
  og.gain.setValueAtTime(0.0001, t);
  og.gain.exponentialRampToValueAtTime(0.22 * gainScale, t + 0.006);
  og.gain.exponentialRampToValueAtTime(0.0001, t + 0.16);
  o.connect(og).connect(c.destination);
  o.start(t);
  o.stop(t + 0.2);
}

/** 春节 · 鞭炮：三连响 */
export function playFirecracker() {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  pop(c, t0, 1);
  pop(c, t0 + 0.085, 0.8);
  pop(c, t0 + 0.16, 0.9);
}

/** 国庆 · 落星：清脆铃音（两个泛音 + 短衰减） */
export function playChime() {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  const freqs = [1318.5, 1975.5];
  freqs.forEach((f, i) => {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f + (Math.random() - 0.5) * 30, t0);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(0.075 / (i + 1), t0 + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.55);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + 0.6);
  });
}

/** 元旦 · 飘雪：三点高音铃 */
export function playSnow() {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  [1046.5, 1318.5, 1568].forEach((f, i) => {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f, t0 + i * 0.055);
    const g = c.createGain();
    const st = t0 + i * 0.055;
    g.gain.setValueAtTime(0.0001, st);
    g.gain.exponentialRampToValueAtTime(0.055, st + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, st + 0.45);
    o.connect(g).connect(c.destination);
    o.start(st);
    o.stop(st + 0.5);
  });
}

/** 毛泽东诞辰 · 浮字：低沉的钟声式长音（G3 + D4） */
export function playSlogan() {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.01;
  [196, 293.66].forEach((f, i) => {
    const o = c.createOscillator();
    o.type = i === 0 ? 'sine' : 'triangle';
    o.frequency.setValueAtTime(f, t0);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(i === 0 ? 0.16 : 0.06, t0 + 0.03);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + 1.1);
    o.connect(g).connect(c.destination);
    o.start(t0);
    o.stop(t0 + 1.15);
  });
}

/** Konami 秘技：上行琶音 + 收尾和弦 */
export function playFanfare() {
  const c = getCtx();
  if (!c) return;
  const t0 = c.currentTime + 0.02;
  const notes = [523.25, 659.25, 783.99, 1046.5];
  notes.forEach((f, i) => {
    const o = c.createOscillator();
    o.type = 'triangle';
    o.frequency.setValueAtTime(f, t0 + i * 0.12);
    const g = c.createGain();
    const st = t0 + i * 0.12;
    g.gain.setValueAtTime(0.0001, st);
    g.gain.exponentialRampToValueAtTime(0.14, st + 0.015);
    g.gain.exponentialRampToValueAtTime(0.0001, st + 0.32);
    o.connect(g).connect(c.destination);
    o.start(st);
    o.stop(st + 0.34);
  });
  // 收尾和弦
  const chordAt = t0 + notes.length * 0.12 + 0.02;
  [523.25, 659.25, 783.99, 1046.5].forEach((f) => {
    const o = c.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(f, chordAt);
    const g = c.createGain();
    g.gain.setValueAtTime(0.0001, chordAt);
    g.gain.exponentialRampToValueAtTime(0.085, chordAt + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, chordAt + 0.9);
    o.connect(g).connect(c.destination);
    o.start(chordAt);
    o.stop(chordAt + 0.95);
  });
}
