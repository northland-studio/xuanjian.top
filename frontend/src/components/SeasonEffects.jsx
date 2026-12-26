import { useEffect } from 'react';
import { activeSeason } from '../lib/season';
import { eggOf } from '../lib/season-eggs';
import {
  playFirecracker,
  playChime,
  playFanfare,
  playSnow,
  playSlogan
} from '../lib/season-sfx';
import { printSignature } from '../lib/console-signature';

/**
 * 季节彩蛋 + 全局 Konami 秘技 + 控制台签名。
 *
 * - 只在客户端挂载（服务端/SSG 输出 null），不进入静态渲染。
 * - 一个固定全屏 canvas（pointer-events:none）做粒子，对象池上限 220，粒子耗尽即停 rAF。
 * - 春节：点击 → 红金火花 + 鞭炮声；国庆：点击 → 红黄五角星 + 铃音。
 * - 元旦：点击 → 飘雪 + 铃音，12/31 最后 45 秒显示跨年倒计时，归零自动烟花。
 * - 会庆：点击会徽 → 旋转一圈 + 「成立至今 N 天」toast + 金色火花。
 * - 毛泽东诞辰：点击 → 浮现「为人民服务」浮字 + 低沉钟声。
 * - 公祭日及其它主题：无点击彩蛋（详见 lib/season-eggs.js）。
 * - Konami：↑↑↓↓←→←→ B A → 全屏烟花 + 琶音。
 * - prefers-reduced-motion 时不产生粒子（Konami 仍可触发音效）。
 */

const KONAMI = [
  'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown',
  'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight',
  'b', 'a'
];
const MAX_PARTICLES = 220;
const COLORS_GOLD = ['#FFD166', '#FFE066', '#F4B942', '#FFF3B0'];
const COLORS_RED = ['#E63946', '#F04E4E', '#FF7B7B'];
const COLORS_STAR = ['#FFD166', '#EE1C25', '#FFF3B0', '#E6B84C'];
const COLORS_FW = ['#FFD166', '#EE1C25', '#7CC7FF', '#FFE9A8', '#FF8E8E'];
const COLORS_SNOW = ['#FFFFFF', '#DBEAFE', '#E0F2FE'];
const ANNIVERSARY_START = new Date(2021, 0, 26).getTime();

function pick(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

function reducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

function isFormField(t) {
  if (!t || !t.closest) return false;
  return !!t.closest('input, textarea, select, [contenteditable="true"]');
}

function drawStar(g, cx, cy, r, rot) {
  g.beginPath();
  for (let i = 0; i < 10; i++) {
    const rr = i % 2 === 0 ? r : r * 0.45;
    const a = rot + (Math.PI / 5) * i - Math.PI / 2;
    const px = cx + Math.cos(a) * rr;
    const py = cy + Math.sin(a) * rr;
    if (i === 0) g.moveTo(px, py);
    else g.lineTo(px, py);
  }
  g.closePath();
  g.fill();
}

export default function SeasonEffects() {
  useEffect(() => {
    printSignature();

    if (typeof document === 'undefined') return undefined;

    const canvas = document.createElement('canvas');
    canvas.setAttribute('aria-hidden', 'true');
    canvas.style.cssText =
      'position:fixed;left:0;top:0;width:100%;height:100%;pointer-events:none;z-index:850;';
    document.body.appendChild(canvas);
    const g = canvas.getContext('2d');

    const state = {
      season: null,
      particles: [],
      raf: 0,
      lastTs: 0,
      lastBurst: 0,
      width: 0,
      height: 0
    };
    const timers = new Set();
    const transient = new Set();
    const dropNode = (el) => {
      transient.delete(el);
      if (el && el.parentNode) el.parentNode.removeChild(el);
    };
    const showToast = (text) => {
      const el = document.createElement('div');
      el.className = 'season-toast';
      el.setAttribute('role', 'status');
      el.textContent = text;
      document.body.appendChild(el);
      transient.add(el);
      requestAnimationFrame(() => el.classList.add('is-show'));
      const id = setTimeout(() => {
        timers.delete(id);
        el.classList.remove('is-show');
        const id2 = setTimeout(() => {
          timers.delete(id2);
          dropNode(el);
        }, 360);
        timers.add(id2);
      }, 2400);
      timers.add(id);
      return el;
    };
    const showFloatText = (text, x, y) => {
      const el = document.createElement('span');
      el.className = 'season-float-text';
      el.setAttribute('aria-hidden', 'true');
      el.textContent = text;
      el.style.left = `${x}px`;
      el.style.top = `${y}px`;
      document.body.appendChild(el);
      transient.add(el);
      const id = setTimeout(() => {
        timers.delete(id);
        dropNode(el);
      }, 1900);
      timers.add(id);
    };

    const computeSeason = () => {
      try {
        const s = activeSeason(new Date(), window.location.search);
        return s ? s.id : null;
      } catch {
        return null;
      }
    };
    state.season = computeSeason();

    const resize = () => {
      if (!g) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      state.width = window.innerWidth;
      state.height = window.innerHeight;
      canvas.width = Math.max(1, Math.floor(state.width * dpr));
      canvas.height = Math.max(1, Math.floor(state.height * dpr));
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const addParticle = (p) => {
      if (state.particles.length >= MAX_PARTICLES) return;
      state.particles.push(p);
    };

    function tick(ts) {
      const dt = state.lastTs ? Math.min(2.5, (ts - state.lastTs) / 16.667) : 1;
      state.lastTs = ts;
      g.clearRect(0, 0, state.width, state.height);
      const parts = state.particles;
      for (let i = parts.length - 1; i >= 0; i--) {
        const p = parts[i];
        p.ttl -= dt / 60;
        if (p.ttl <= 0) {
          parts.splice(i, 1);
          continue;
        }
        p.vy += p.gravity * dt;
        if (p.drag !== 1) {
          const d = Math.pow(p.drag, dt);
          p.vx *= d;
          p.vy *= d;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.rot += p.vr * dt;
        const alpha = Math.max(0, Math.min(1, p.ttl / 0.3));
        g.globalAlpha = alpha * (p.alpha ?? 1);
        g.fillStyle = p.color;
        if (p.shape === 'star') {
          drawStar(g, p.x, p.y, p.size, p.rot);
        } else if (p.shape === 'confetti') {
          g.save();
          g.translate(p.x, p.y);
          g.rotate(p.rot);
          g.fillRect(-p.size, -p.size * 0.45, p.size * 2, p.size * 0.9);
          g.restore();
        } else {
          g.beginPath();
          g.arc(p.x, p.y, p.size, 0, Math.PI * 2);
          g.fill();
        }
      }
      g.globalAlpha = 1;
      if (parts.length > 0) {
        state.raf = requestAnimationFrame(tick);
      } else {
        state.raf = 0;
        state.lastTs = 0;
        g.clearRect(0, 0, state.width, state.height);
      }
    }

    const kick = () => {
      if (!g) return;
      if (state.raf) return;
      state.lastTs = 0;
      state.raf = requestAnimationFrame(tick);
    };

    // —— 春节：红金火花 ——
    const spawnFirecracker = (x, y) => {
      const n = 24;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const sp = 1.6 + Math.random() * 3.8;
        addParticle({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp - 0.7,
          ttl: 0.45 + Math.random() * 0.55,
          size: 1.4 + Math.random() * 2.2,
          color: Math.random() < 0.55 ? pick(COLORS_GOLD) : pick(COLORS_RED),
          shape: Math.random() < 0.3 ? 'confetti' : 'dot',
          gravity: 0.05,
          drag: 0.975,
          rot: Math.random() * Math.PI,
          vr: (Math.random() - 0.5) * 0.3,
          alpha: 1
        });
      }
      kick();
    };

    // —— 国庆：红黄五角星下落 ——
    const spawnStars = (x, y) => {
      const n = 12;
      for (let i = 0; i < n; i++) {
        addParticle({
          x: x + (Math.random() - 0.5) * 30,
          y: y + (Math.random() - 0.5) * 16,
          vx: (Math.random() - 0.5) * 2.6,
          vy: -1.2 + Math.random() * 1.4,
          ttl: 0.9 + Math.random() * 0.6,
          size: 5 + Math.random() * 5,
          color: pick(COLORS_STAR),
          shape: 'star',
          gravity: 0.085,
          drag: 0.995,
          rot: Math.random() * Math.PI * 2,
          vr: (Math.random() - 0.5) * 0.22,
          alpha: 1
        });
      }
      kick();
    };

    // —— 元旦：细雪下落 ——
    const spawnSnow = (x, y) => {
      const n = 14;
      for (let i = 0; i < n; i++) {
        addParticle({
          x: x + (Math.random() - 0.5) * 40,
          y: y + (Math.random() - 0.5) * 24,
          vx: (Math.random() - 0.5) * 1.2,
          vy: 0.4 + Math.random() * 0.9,
          ttl: 1.2 + Math.random() * 0.8,
          size: 2 + Math.random() * 2.2,
          color: pick(COLORS_SNOW),
          shape: 'dot',
          gravity: 0.02,
          drag: 0.99,
          rot: 0,
          vr: 0,
          alpha: 0.95
        });
      }
      kick();
    };

    // —— Konami：金色烟花 ——
    const spawnFirework = (x, y) => {
      const n = 40;
      const color = pick(COLORS_FW);
      for (let i = 0; i < n; i++) {
        const a = (Math.PI * 2 * i) / n + Math.random() * 0.1;
        const sp = 1.8 + Math.random() * 3.2;
        addParticle({
          x,
          y,
          vx: Math.cos(a) * sp,
          vy: Math.sin(a) * sp,
          ttl: 0.8 + Math.random() * 0.8,
          size: 1.6 + Math.random() * 2.2,
          color: Math.random() < 0.7 ? color : pick(COLORS_FW),
          shape: Math.random() < 0.25 ? 'confetti' : 'dot',
          gravity: 0.035,
          drag: 0.96,
          rot: Math.random() * Math.PI,
          vr: (Math.random() - 0.5) * 0.35,
          alpha: 1
        });
      }
      kick();
    };

    // —— 点击彩蛋 ——
    const onPointerDown = (e) => {
      if (isFormField(e.target)) return;
      const egg = eggOf(state.season);
      if (!egg) return;
      const now = performance.now();
      if (now - state.lastBurst < 110) return;
      state.lastBurst = now;
      const calm = reducedMotion();
      if (egg === 'firecracker') {
        if (!calm) spawnFirecracker(e.clientX, e.clientY);
        playFirecracker();
      } else if (egg === 'stars') {
        if (!calm) spawnStars(e.clientX, e.clientY);
        playChime();
      } else if (egg === 'snow') {
        if (!calm) spawnSnow(e.clientX, e.clientY);
        playSnow();
      } else if (egg === 'slogan') {
        showFloatText('为人民服务', e.clientX, e.clientY);
        playSlogan();
      } else if (egg === 'emblem') {
        const emblem =
          e.target && e.target.closest
            ? e.target.closest('.season-banner--anniversary .season-banner-img')
            : null;
        if (!emblem) return;
        emblem.classList.remove('is-spin');
        // 触发重排，保证连续点击也能重播动画
        void emblem.offsetWidth;
        emblem.classList.add('is-spin');
        const days = Math.max(
          0,
          Math.floor((Date.now() - ANNIVERSARY_START) / 86400000)
        );
        showToast(`玄剑公会成立于 2021-01-26 · 至今 ${days} 天`);
        if (!calm) {
          const rect = emblem.getBoundingClientRect();
          spawnFirecracker(rect.left + rect.width / 2, rect.top + rect.height / 2);
        }
        playChime();
      }
    };

    // —— Konami 秘技 ——
    let konamiIdx = 0;
    const triggerKonami = () => {
      playFanfare();
      if (reducedMotion()) return;
      const bursts = 7;
      for (let i = 0; i < bursts; i++) {
        const id = setTimeout(() => {
          timers.delete(id);
          const x = state.width * (0.14 + (i % 4) * 0.24 + Math.random() * 0.06);
          const y = state.height * (0.16 + Math.random() * 0.3);
          spawnFirework(x, y);
        }, 120 + i * 160);
        timers.add(id);
      }
    };

    const onKeyDown = (e) => {
      if (isFormField(e.target)) return;
      const key = e.key && e.key.length === 1 ? e.key.toLowerCase() : e.key;
      const need = KONAMI[konamiIdx];
      if (key === need) {
        konamiIdx += 1;
        if (konamiIdx === KONAMI.length) {
          konamiIdx = 0;
          triggerKonami();
        }
      } else {
        konamiIdx = key === KONAMI[0] ? 1 : 0;
      }
    };

    // —— 元旦跨年倒计时：仅 12/31 最后 45 秒（及跨年后 10 秒内）显示 ——
    let countdownEl = null;
    let newYearCelebrated = false;
    const clearCountdown = () => {
      if (countdownEl) {
        dropNode(countdownEl);
        countdownEl = null;
      }
    };
    const ensureCountdownEl = () => {
      if (!countdownEl) {
        countdownEl = document.createElement('div');
        countdownEl.className = 'season-countdown';
        countdownEl.setAttribute('aria-live', 'off');
        document.body.appendChild(countdownEl);
        transient.add(countdownEl);
      }
      return countdownEl;
    };
    const newYearTick = () => {
      if (state.season !== 'newyear') {
        clearCountdown();
        return;
      }
      const now = new Date();
      const y = now.getFullYear();
      const nextYear = now.getMonth() === 11 ? y + 1 : y;
      const target = new Date(nextYear, 0, 1).getTime();
      const left = target - now.getTime();
      if (left > 45000 || left < -10000) {
        clearCountdown();
        return;
      }
      if (left <= 0) {
        ensureCountdownEl().textContent = `新年快乐 · ${nextYear}`;
        if (!newYearCelebrated) {
          newYearCelebrated = true;
          triggerKonami();
        }
        return;
      }
      ensureCountdownEl().textContent = `距 ${nextYear} 年还有 ${Math.ceil(left / 1000)} 秒`;
    };
    const countdownTimer = setInterval(newYearTick, 1000);

    // —— 季节切换复查 ——
    const refreshSeason = () => {
      state.season = computeSeason();
    };
    const seasonTimer = setInterval(refreshSeason, 60000);

    window.addEventListener('resize', resize);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('popstate', refreshSeason);

    return () => {
      clearInterval(seasonTimer);
      clearInterval(countdownTimer);
      timers.forEach((id) => clearTimeout(id));
      timers.clear();
      transient.forEach((el) => {
        if (el && el.parentNode) el.parentNode.removeChild(el);
      });
      transient.clear();
      window.removeEventListener('resize', resize);
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('popstate', refreshSeason);
      if (state.raf) cancelAnimationFrame(state.raf);
      if (canvas.parentNode) canvas.parentNode.removeChild(canvas);
      state.particles.length = 0;
    };
  }, []);

  return null;
}
