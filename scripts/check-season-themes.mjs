#!/usr/bin/env node
/**
 * 季节主题校验脚本
 *   node scripts/check-season-themes.mjs
 *
 * 校验：
 *   1) frontend/src/lib/season.js 的日期解析（各主题边界日、优先级、春节区间、跨年）
 *   2) 各主题的图片素材存在（frontend/public/themes/...）
 *   3) frontend/src/styles/seasons.css 有每个主题的变量覆盖与横幅配色
 *   4) frontend/index.html 的 inline 引导脚本与 season.js 规则一致（主题 id 齐全、春节日期表一致）
 *   5) ?season= 强制预览 / ?season=off 关闭
 */
import { readFileSync, existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  resolveSeason,
  seasonIdOf,
  sampleSeason,
  activeSeason,
  upcomingSeasons,
  SEASON_IDS,
  SEASON_META,
  CNY_TABLE
} from '../frontend/src/lib/season.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

let failed = 0;
let passed = 0;
function ok(cond, msg) {
  if (cond) {
    passed++;
    console.log('  ✓ ' + msg);
  } else {
    failed++;
    console.log('  ✗ ' + msg);
  }
}
function at(ymd) {
  const [y, m, d] = ymd.split('-').map(Number);
  return new Date(y, m - 1, d, 12, 0, 0);
}
function idAt(ymd) {
  return seasonIdOf(at(ymd)) || null;
}

console.log('\n[1] 日期解析与边界');
// 国庆节 10/1 – 10/7
ok(idAt('2026-09-30') === null, '2026-09-30 → 无主题');
ok(idAt('2026-10-01') === 'nationalday', '2026-10-01 → nationalday');
ok(idAt('2026-10-07') === 'nationalday', '2026-10-07 → nationalday');
ok(idAt('2026-10-08') === null, '2026-10-08 → 无主题');
// 公祭日
ok(idAt('2026-12-13') === 'memorial', '2026-12-13 → memorial');
ok(idAt('2026-12-12') === null, '2026-12-12 → 无主题');
ok(idAt('2026-12-14') === null, '2026-12-14 → 无主题');
// 毛泽东诞辰
ok(idAt('2026-12-25') === 'mao', '2026-12-25 → mao');
ok(idAt('2026-12-26') === 'mao', '2026-12-26 → mao');
ok(idAt('2026-12-24') === null, '2026-12-24 → 无主题');
ok(idAt('2026-12-27') === null, '2026-12-27 → 无主题');
// 元旦
ok(idAt('2026-12-30') === null, '2026-12-30 → 无主题');
ok(idAt('2026-12-31') === 'newyear', '2026-12-31 → newyear');
ok(idAt('2027-01-01') === 'newyear', '2027-01-01 → newyear');
ok(idAt('2027-01-02') === null, '2027-01-02 → 无主题');
// 年会庆
ok(idAt('2027-01-24') === null, '2027-01-24 → 无主题');
ok(idAt('2027-01-25') === 'anniversary', '2027-01-25 → anniversary');
ok(idAt('2027-01-26') === 'anniversary', '2027-01-26 → anniversary');
ok(idAt('2027-01-27') === null, '2027-01-27 → 无主题');
// 春节 2027：正月初一 2/6，除夕 2/5，正月十五 2/20
ok(idAt('2027-02-04') === null, '2027-02-04 → 无主题（除夕前一天）');
ok(idAt('2027-02-05') === 'spring', '2027-02-05 除夕 → spring');
ok(idAt('2027-02-06') === 'spring', '2027-02-06 正月初一 → spring');
ok(idAt('2027-02-20') === 'spring', '2027-02-20 正月十五 → spring');
ok(idAt('2027-02-21') === null, '2027-02-21 → 无主题');
// 春节 2026：正月初一 2/17，除夕 2/16，正月十五 3/3
ok(idAt('2026-02-16') === 'spring', '2026-02-16 除夕 → spring');
ok(idAt('2026-03-03') === 'spring', '2026-03-03 正月十五 → spring');
ok(idAt('2026-03-04') === null, '2026-03-04 → 无主题');
// 春节 2028：正月初一 1/26，但 1/26 是年会庆（优先级更高）
ok(idAt('2028-01-25') === 'anniversary', '2028-01-25 → anniversary');
ok(idAt('2028-01-26') === 'anniversary', '2028-01-26 → anniversary（优先级高于春节）');
ok(idAt('2028-01-27') === 'spring', '2028-01-27 → spring（春节初二）');
ok(idAt('2028-02-09') === 'spring', '2028-02-09 → spring（正月十五）');
ok(idAt('2028-02-10') === null, '2028-02-10 → 无主题');

console.log('\n[2] 文案与年份计算');
ok(sampleSeason('mao', 2026).title === '纪念毛泽东同志诞辰133周年', '毛诞 2026 → 133 周年');
ok(sampleSeason('anniversary', 2027).title === '玄剑公会第6周年会庆', '会庆 2027 → 第 6 周年');
ok(sampleSeason('newyear', 2027).title === '元旦快乐 · 2027', '元旦 2027 标题');
ok(sampleSeason('spring', 2027).title.includes('2027') && sampleSeason('spring', 2027).title.includes('羊年'), '春节 2027 羊年');
ok(sampleSeason('spring', 2026).title.includes('马年'), '春节 2026 马年');
ok(sampleSeason('spring', 2027).dateText.includes('正月初一'), '春节 dateText 含正月初一');
ok(sampleSeason('memorial', 2026).subtitle.includes('勿忘国耻'), '公祭日副标题');
ok(sampleSeason('nationalday', 2026).title === '庆祝中华人民共和国成立77周年', '国庆 2026 → 77 周年');
ok(sampleSeason('nationalday', 2049).title === '庆祝中华人民共和国成立100周年', '国庆 2049 → 100 周年');

console.log('\n[3] 素材存在');
for (const id of SEASON_IDS) {
  const s = sampleSeason(id, 2026);
  ok(!!s, `sampleSeason(${id}) 有返回`);
  if (s && s.image) {
    const f = resolve(root, 'frontend/public', s.image.replace(/^\//, ''));
    ok(existsSync(f), `${id} 图片 ${s.image} 存在`);
  }
}

console.log('\n[4] CSS 覆盖完整');
const baseCss = readFileSync(resolve(root, 'frontend/src/styles/seasons.css'), 'utf8');
ok(baseCss.includes('.season-banner'), 'seasons.css 定义横幅基础样式');
ok(baseCss.includes('.season-banner-inner'), 'seasons.css 定义横幅内层布局');
for (const id of SEASON_IDS) {
  const file = resolve(root, 'frontend/src/styles/seasons', `${id}.css`);
  ok(existsSync(file), `主题样式文件 seasons/${id}.css 存在`);
  if (!existsSync(file)) continue;
  const css = readFileSync(file, 'utf8');
  ok(css.includes(`html[data-season="${id}"]`), `seasons/${id}.css 覆盖 html[data-season="${id}"] 变量`);
  ok(css.includes(`.season-banner--${id}`), `seasons/${id}.css 定义 .season-banner--${id}`);
  ok(css.includes(`html[data-theme="dark"][data-season="${id}"]`), `seasons/${id}.css 覆盖暗色 ${id}`);
}
// SeasonBanner 必须引入每个主题的样式文件
const banner = readFileSync(resolve(root, 'frontend/src/components/SeasonBanner.jsx'), 'utf8');
for (const id of SEASON_IDS) {
  ok(banner.includes(`styles/seasons/${id}.css`), `SeasonBanner 引入 seasons/${id}.css`);
}

console.log('\n[5] index.html inline 引导脚本一致性');
const html = readFileSync(resolve(root, 'frontend/index.html'), 'utf8');
ok(html.includes("setAttribute('data-season'"), 'index.html 有 inline 写入 data-season');
for (const id of SEASON_IDS) {
  ok(html.includes(`'${id}'`), `index.html 含主题 id ${id}`);
}
// 春节日期表一致性：把 html 里的 { yyyy: [m, d] } 抽出来与 CNY_TABLE 比对
const tableMatch = html.match(/var cny = \{([\s\S]*?)\};/);
ok(!!tableMatch, 'index.html 含春节日期表 var cny');
if (tableMatch) {
  const entries = [...tableMatch[1].matchAll(/(\d{4}):\s*\[(\d{1,2}),\s*(\d{1,2})\]/g)];
  ok(entries.length === Object.keys(CNY_TABLE).length, `内联表条数 = CNY_TABLE（${entries.length}/${Object.keys(CNY_TABLE).length}）`);
  let mismatch = [];
  for (const [, y, m, d] of entries) {
    const row = CNY_TABLE[Number(y)];
    if (!row || row[0] !== Number(m) || row[1] !== Number(d)) mismatch.push(y);
  }
  ok(mismatch.length === 0, `内联表与 CNY_TABLE 日期一致${mismatch.length ? '（不一致: ' + mismatch.join(',') + '）' : ''}`);
}

console.log('\n[6] 强制预览与区间列表');
ok(activeSeason(at('2026-12-13'), '?season=spring')?.id === 'spring', '?season=spring 覆盖日期');
ok(activeSeason(at('2026-12-13'), '?season=off') === null, '?season=off 关闭主题');
ok(activeSeason(at('2026-12-13'), '?season=none') === null, '?season=none 关闭主题');
ok(activeSeason(at('2026-12-13'), '')?.id === 'memorial', '无参数按日期');
const list = upcomingSeasons(at('2026-10-01'), 2);
ok(list.length > 0 && list.every((r) => r.start <= r.end), 'upcomingSeasons 区间有序');
ok(list.some((r) => r.id === 'memorial' && r.start === '2026-12-13' && r.end === '2026-12-13'), '区间列表含 2026-12-13 memorial');
ok(list.some((r) => r.id === 'spring' && r.start === '2027-02-05' && r.end === '2027-02-20'), '区间列表含 2027 春节 2/5–2/20');
ok(Object.keys(SEASON_META).length === SEASON_IDS.length, `SEASON_META 条数 = SEASON_IDS（${Object.keys(SEASON_META).length}）`);

console.log('\n[7] 季节彩蛋');
const eggsSrc = readFileSync(resolve(root, 'frontend/src/lib/season-eggs.js'), 'utf8');
const sfxSrc = readFileSync(resolve(root, 'frontend/src/lib/season-sfx.js'), 'utf8');
const fxSrc = readFileSync(resolve(root, 'frontend/src/components/SeasonEffects.jsx'), 'utf8');
const layoutSrc = readFileSync(resolve(root, 'frontend/src/components/Layout.jsx'), 'utf8');
ok(eggsSrc.includes("spring: 'firecracker'"), '春节登记了鞭炮彩蛋');
ok(eggsSrc.includes("nationalday: 'stars'"), '国庆登记了落星彩蛋');
ok(!/memorial\s*:/.test(eggsSrc), '公祭日没有登记任何彩蛋');
ok(sfxSrc.includes('AudioContext') && sfxSrc.includes('playFirecracker') && sfxSrc.includes('playChime') && sfxSrc.includes('playFanfare'),
  '音效全部 Web Audio 现场合成（无音频文件）');
ok(fxSrc.includes("'ArrowUp', 'ArrowUp', 'ArrowDown', 'ArrowDown'") && fxSrc.includes("'ArrowLeft', 'ArrowRight', 'ArrowLeft', 'ArrowRight'"),
  'SeasonEffects 含 Konami 序列');
ok(fxSrc.includes('MAX_PARTICLES') && fxSrc.includes('prefers-reduced-motion'), '粒子上限与 reduced-motion 守卫存在');
ok(fxSrc.includes('pointer-events:none'), '粒子画布不拦截点击');
ok(layoutSrc.includes('SeasonEffects'), 'Layout 挂载 SeasonEffects');
ok(banner.includes('toggleSfx') && baseCss.includes('.season-banner-sfx'), '横幅提供音效开关且有样式');

// 二期彩蛋：元旦飘雪+倒计时 / 会庆会徽 / 毛诞浮字
const seasonCss = readFileSync(resolve(root, 'frontend/src/styles/seasons.css'), 'utf8');
ok(eggsSrc.includes("newyear: 'snow'"), '元旦登记了飘雪彩蛋');
ok(eggsSrc.includes("anniversary: 'emblem'"), '会庆登记了会徽彩蛋');
ok(eggsSrc.includes("mao: 'slogan'"), '毛泽东诞辰登记了浮字彩蛋');
ok(eggsSrc.includes('EGG_LABELS') && eggsSrc.includes('点击飘雪'), '彩蛋标签表存在');
ok(sfxSrc.includes('playSnow') && sfxSrc.includes('playSlogan'), '飘雪/钟声音效已合成');
ok(fxSrc.includes('playSnow') && fxSrc.includes('spawnSnow'), 'SeasonEffects 接入飘雪');
ok(fxSrc.includes('playSlogan') && fxSrc.includes('为人民服务'), 'SeasonEffects 接入「为人民服务」浮字');
ok(fxSrc.includes('season-toast') && fxSrc.includes('2021-01-26'), 'SeasonEffects 接入会庆 toast');
ok(fxSrc.includes('season-float-text') && fxSrc.includes('.season-banner--anniversary .season-banner-img'), '会徽旋转与浮字节点选择器存在');
ok(fxSrc.includes('season-countdown') && fxSrc.includes('新年快乐'), '元旦跨年倒计时存在');
ok(seasonCss.includes('.season-toast') && seasonCss.includes('.season-float-text') && seasonCss.includes('.season-countdown'), '彩蛋浮层样式齐全');
ok(seasonCss.includes('season-emblem-spin') && seasonCss.includes('.season-banner--anniversary .season-banner-img.is-spin'), '会徽旋转动画样式存在');

console.log(`\n结果：${passed} 通过，${failed} 失败`);
process.exit(failed ? 1 : 0);
