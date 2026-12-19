/**
 * 主题：国庆节（10/1 – 10/7）
 * 国旗红 + 金；标题年份为中华人民共和国成立周年（1949 年起算）。
 */
export default {
  id: 'nationalday',
  meta: { label: '国庆节', months: '10/1–10/7' },

  /** 日期命中：10 月 1 日至 10 月 7 日 */
  match(date) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    return m === 10 && d >= 1 && d <= 7;
  },

  build(date) {
    const y = date.getFullYear();
    return {
      id: 'nationalday',
      label: '国庆节',
      title: `庆祝中华人民共和国成立${y - 1949}周年`,
      subtitle: `1949 — ${y} · 盛世华诞 · 举国同庆`,
      dateText: '10月1日',
      image: '/themes/nationalday/flag.png',
      imageAlt: '中华人民共和国国旗'
    };
  },

  sample(year) {
    return this.build(new Date(year, 9, 1));
  }
};
