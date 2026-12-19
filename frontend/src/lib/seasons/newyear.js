/**
 * 主题：元旦（12/31 – 1/1）
 * 红金配色；12/31 当晚标题年份取即将到来的那一年。
 */
export default {
  id: 'newyear',
  meta: { label: '元旦', months: '12/31–1/1' },

  /** 日期命中：12 月 31 日或 1 月 1 日 */
  match(date) {
    const m = date.getMonth() + 1;
    const d = date.getDate();
    return (m === 12 && d === 31) || (m === 1 && d === 1);
  },

  build(date) {
    const y = date.getFullYear();
    const m = date.getMonth() + 1;
    const newYear = m === 12 ? y + 1 : y;
    return {
      id: 'newyear',
      label: '元旦',
      title: `元旦快乐 · ${newYear}`,
      subtitle: `新年快乐 · ${newYear} 万事顺意`,
      dateText: '1月1日',
      image: null,
      imageAlt: ''
    };
  },

  sample(year) {
    return this.build(new Date(year, 0, 1));
  }
};
