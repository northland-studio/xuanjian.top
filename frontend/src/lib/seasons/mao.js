/**
 * 主题：毛泽东同志诞辰（12/25 – 12/26）
 * 朱红配色 + 1950 年官方标准像（公有领域，摄影：Chen Zhengqing，来源 Wikimedia Commons）。
 */
export const MAO_BIRTH_YEAR = 1893;

export default {
  id: 'mao',
  meta: { label: '毛泽东同志诞辰', months: '12/25–12/26' },

  /** 日期命中：12 月 25 日或 26 日 */
  match(date) {
    return date.getMonth() + 1 === 12 && (date.getDate() === 25 || date.getDate() === 26);
  },

  build(date) {
    const y = date.getFullYear();
    return {
      id: 'mao',
      label: '毛泽东同志诞辰',
      title: `纪念毛泽东同志诞辰${y - MAO_BIRTH_YEAR}周年`,
      subtitle: `1893 — ${y} · 为人民服务`,
      dateText: '12月26日',
      image: '/themes/mao/mao-portrait.png',
      imageAlt: '毛泽东'
    };
  },

  sample(year) {
    return this.build(new Date(year, 11, 26));
  }
};
