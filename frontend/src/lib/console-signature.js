/**
 * 控制台签名：首次加载时在 DevTools Console 打印公会署名（每页只打一次）。
 * 纯控制台输出，不影响页面；别在 Console 粘贴陌生代码 :)
 */
let printed = false;

export function printSignature() {
  if (printed || typeof console === 'undefined' || !console.log) return;
  printed = true;
  try {
    console.log(
      '%c玄剑公会 · XUANJIAN GUILD\n%c探索无限可能，创造属于我们的世界\n%chttps://xuanjian.top',
      'color:#004AAD;font-size:20px;font-weight:700;line-height:1.6;',
      'color:#64748b;font-size:13px;line-height:1.6;',
      'color:#94a3b8;font-size:12px;line-height:1.6;'
    );
  } catch {
    /* 忽略 */
  }
}
