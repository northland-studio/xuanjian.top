/**
 * 季节主题彩蛋登记表：主题 id → 彩蛋类型
 *   spring      点击放鞭炮（红金火花 + 三连响）
 *   nationalday 点击落星（红黄五角星 + 铃音）
 *   newyear     点击飘雪 + 12/31 最后 45 秒倒计时，归零自动烟花
 *   anniversary 点击会徽旋转一圈 + 弹出「成立至今 N 天」+ 金色火花
 *   mao         点击浮现「为人民服务」金红浮字 + 低沉钟声
 * 公祭日（memorial）不设任何彩蛋，肃穆原则。
 * 全局另有 Konami 秘技（任何页面、任何时候可用）。
 */
export const SEASON_EGGS = {
  spring: 'firecracker',
  nationalday: 'stars',
  newyear: 'snow',
  anniversary: 'emblem',
  mao: 'slogan'
};

export const EGG_LABELS = {
  firecracker: '点击放鞭炮',
  stars: '点击落星',
  snow: '点击飘雪 + 跨年倒计时',
  emblem: '点击会徽旋转 + 成立天数',
  slogan: '点击浮现「为人民服务」'
};

export function eggOf(seasonId) {
  return SEASON_EGGS[seasonId] || null;
}
