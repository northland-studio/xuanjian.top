/**
 * 主题：南京大屠杀死难者国家公祭日（12/13）
 * 全站降饱和灰调；文案取自「铭记历史 · 勿忘国耻 · 珍爱和平」。
 */
export default {
  id: 'memorial',
  meta: { label: '南京大屠杀死难者国家公祭日', months: '12/13' },

  /** 日期命中：仅 12 月 13 日 */
  match(date) {
    return date.getMonth() + 1 === 12 && date.getDate() === 13;
  },

  /** 构造展示对象 */
  build() {
    return {
      id: 'memorial',
      label: '南京大屠杀死难者国家公祭日',
      title: '南京大屠杀死难者国家公祭日',
      subtitle: '铭记历史 · 勿忘国耻 · 珍爱和平',
      dateText: '12月13日',
      image: null,
      imageAlt: ''
    };
  },

  /** 强制预览（?season=memorial）用的样例 */
  sample() {
    return this.build();
  }
};
