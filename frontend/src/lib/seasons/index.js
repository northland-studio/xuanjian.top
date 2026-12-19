/**
 * 玄剑公会 · 季节主题（节日主题）引擎
 *
 * 纯函数，不依赖 React / DOM；前端与 Node 校验脚本共用（frontend/package.json 已设 "type": "module"）。
 * 每个主题一个模块（./memorial.js → ./spring.js），本文件只负责按优先级串联。
 * 设计说明与新增主题步骤见 docs/SEASONAL-THEMES.md。
 *
 * 优先级（同一天命中多个时取靠前的）：
 *   1. memorial   南京大屠杀死难者国家公祭日   12/13
 *   2. newyear    元旦                          12/31 – 1/1
 *   3. mao        毛泽东同志诞辰                12/25 – 12/26
 *   4. anniversary 公会会庆日                   1/25 – 1/26（建会 2021-01-26）
 *   5. spring     春节                          除夕 – 正月十五
 *   6. nationalday 国庆节                        10/1 – 10/7
 */
import memorial from './memorial.js';
import newyear from './newyear.js';
import mao from './mao.js';
import anniversary from './anniversary.js';
import spring, { CNY_TABLE, CNY_SPRING_FROM, CNY_SPRING_TO } from './spring.js';
import nationalday from './nationalday.js';

/** 优先级顺序即数组顺序 */
export const THEMES = [memorial, newyear, mao, anniversary, spring, nationalday];

/** 全部主题 id（预览参数 ?season= 的白名单） */
export const SEASON_IDS = THEMES.map((t) => t.id);

/** 主题元信息（id → { label, months }） */
export const SEASON_META = THEMES.reduce((acc, t) => {
  acc[t.id] = t.meta;
  return acc;
}, {});

/** UTC 日差（b → a），只算日期，不受时分秒/时区影响 */
export function dayDiff(a, b) {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ua - ub) / 86400000);
}

/** 解析给定日期的季节主题；无命中返回 null */
export function resolveSeason(date = new Date()) {
  for (const theme of THEMES) {
    let hit = false;
    try {
      hit = theme.match(date);
    } catch {
      hit = false;
    }
    if (!hit) continue;
    const season = theme.build(date);
    if (season) return season;
  }
  return null;
}

/** 当前主题 id；无主题返回空字符串（index.html 引导脚本用同一语义） */
export function seasonIdOf(date = new Date()) {
  const s = resolveSeason(date);
  return s ? s.id : '';
}

/** 用「某个主题的样例日期」构造一份展示对象（?season=xxx 强制预览用） */
export function sampleSeason(id, year = new Date().getFullYear()) {
  const theme = THEMES.find((t) => t.id === id);
  if (!theme) return null;
  return theme.sample(year);
}

/**
 * 当前生效主题：默认按日期解析；URL 带 ?season=<id> 时强制预览该主题；?season=off / none 关闭全部主题
 */
export function activeSeason(date = new Date(), search = '') {
  let forced = '';
  try {
    forced = new URLSearchParams(search || '').get('season') || '';
  } catch {
    forced = '';
  }
  if (forced === 'off' || forced === 'none') return null;
  if (forced && SEASON_IDS.includes(forced)) return sampleSeason(forced, date.getFullYear());
  return resolveSeason(date);
}

/** 调试：列出未来 N 年内所有命中区间（文档 / 测试用，日期为本机本地日期 YYYY-MM-DD） */
export function upcomingSeasons(from, years = 2) {
  const out = [];
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const end = new Date(start.getFullYear() + years, start.getMonth(), start.getDate());
  const fmt = (dt) =>
    `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  let last = '';
  let runStart = null;
  let prev = null;
  for (let t = new Date(start); t <= end; t.setDate(t.getDate() + 1)) {
    const id = seasonIdOf(t);
    if (id !== last) {
      if (last && runStart) out.push({ start: fmt(runStart), end: fmt(prev), id: last });
      last = id;
      runStart = id ? new Date(t) : null;
    }
    prev = new Date(t);
  }
  if (last && runStart) out.push({ start: fmt(runStart), end: fmt(prev), id: last });
  return out;
}

export { CNY_TABLE, CNY_SPRING_FROM, CNY_SPRING_TO };
