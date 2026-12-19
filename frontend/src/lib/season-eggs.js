/**
 * 季节主题彩蛋登记表：主题 id → 彩蛋类型
 *   spring      点击放鞭炮（红金火花 + 三连响）
 *   nationalday 点击落星（红黄五角星 + 铃音）
 * 公祭日（memorial）不设任何彩蛋，肃穆原则。
 * 全局另有 Konami 秘技（任何页面、任何时候可用）。
 */
export const SEASON_EGGS = {
  spring: 'firecracker',
  nationalday: 'stars'
};

export function eggOf(seasonId) {
  return SEASON_EGGS[seasonId] || null;
}
