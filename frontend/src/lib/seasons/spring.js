/**
 * 主题：春节（除夕 – 正月十五）
 * 覆盖范围 = 正月初一前 1 天（除夕）到正月初一后 14 天（正月十五），共 16 天。
 * 日期依据：中国科学院紫金山天文台《中国天文年历》公布的正月初一日期。
 */
export const CNY_TABLE = {
  2025: [1, 29, '蛇'],
  2026: [2, 17, '马'],
  2027: [2, 6, '羊'],
  2028: [1, 26, '猴'],
  2029: [2, 13, '鸡'],
  2030: [2, 3, '狗'],
  2031: [1, 23, '猪'],
  2032: [2, 11, '鼠'],
  2033: [1, 31, '牛'],
  2034: [2, 19, '虎'],
  2035: [2, 8, '兔'],
  2036: [1, 28, '龙'],
  2037: [2, 15, '蛇'],
  2038: [2, 4, '马'],
  2039: [1, 24, '羊'],
  2040: [2, 12, '猴']
};

/** 春节覆盖范围：除夕（-1 天）到正月十五（+14 天） */
export const CNY_SPRING_FROM = -1;
export const CNY_SPRING_TO = 14;

function dayDiff(a, b) {
  const ua = Date.UTC(a.getFullYear(), a.getMonth(), a.getDate());
  const ub = Date.UTC(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((ua - ub) / 86400000);
}

export default {
  id: 'spring',
  meta: { label: '春节', months: '除夕–正月十五' },

  /** 命中：处于某年除夕到正月十五之间（跨公历年时需看上一年） */
  match(date) {
    const y = date.getFullYear();
    for (const cnyYear of [y - 1, y]) {
      const row = CNY_TABLE[cnyYear];
      if (!row) continue;
      const cny = new Date(cnyYear, row[0] - 1, row[1]);
      const diff = dayDiff(date, cny);
      if (diff >= CNY_SPRING_FROM && diff <= CNY_SPRING_TO) return true;
    }
    return false;
  },

  build(date) {
    const y = date.getFullYear();
    let cnyYear = null;
    for (const yy of [y - 1, y]) {
      const row = CNY_TABLE[yy];
      if (!row) continue;
      const cny = new Date(yy, row[0] - 1, row[1]);
      const diff = dayDiff(date, cny);
      if (diff >= CNY_SPRING_FROM && diff <= CNY_SPRING_TO) {
        cnyYear = yy;
        break;
      }
    }
    if (cnyYear === null) return null;
    const row = CNY_TABLE[cnyYear];
    const zodiac = row[2];
    return {
      id: 'spring',
      label: '春节',
      title: `新春快乐 · ${cnyYear} ${zodiac}年`,
      subtitle: `${zodiac}年大吉 · 万事如意`,
      dateText: `正月初一 ${row[0]}月${row[1]}日`,
      image: null,
      imageAlt: ''
    };
  },

  sample(year) {
    const y = CNY_TABLE[year] ? year : 2027;
    const row = CNY_TABLE[y];
    return this.build(new Date(y, row[0] - 1, row[1]));
  }
};
