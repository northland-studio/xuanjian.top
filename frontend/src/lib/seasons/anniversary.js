/**
 * 主题：玄剑公会会庆日（1/25 – 1/26）
 * 建会于 2021-01-26（公会档案日期），会徽素材：/themes/anniversary/emblem.png。
 * 与春节重叠年份（如 2028 年正月初一 = 1/26）优先级更高。
 */
export const FOUNDING_YEAR = 2021;
export const FOUNDING_DATE = '2021-01-26';

export default {
  id: 'anniversary',
  meta: { label: '公会会庆日', months: '1/25–1/26' },

  /** 日期命中：1 月 25 日或 26 日 */
  match(date) {
    return date.getMonth() + 1 === 1 && (date.getDate() === 25 || date.getDate() === 26);
  },

  build(date) {
    const y = date.getFullYear();
    return {
      id: 'anniversary',
      label: '公会会庆日',
      title: `玄剑公会第${y - FOUNDING_YEAR}周年会庆`,
      subtitle: `${FOUNDING_DATE} — ${y} · 探索无限可能`,
      dateText: '1月26日',
      image: '/themes/anniversary/emblem.png',
      imageAlt: '玄剑公会会徽'
    };
  },

  sample(year) {
    return this.build(new Date(year, 0, 26));
  }
};
