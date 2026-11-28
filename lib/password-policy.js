/**
 * 密码强度策略（单点定义，登录/改密/未来开放注册统一引用）
 *
 * 背景：渗透测试报告中 M-03 指出存在 `Onion/123456` 这类弱口令可登录。
 * 已发生的弱口令无法强制重设，但新设置的密码必须挡住：
 *  - 纯数字、6 位以下、常见弱口令字典、单字符重复
 * 长度上限 72 是 bcrypt 的输入截断点（超过会被静默忽略，造成"改了但没生效"的错觉）。
 */

const WEAK_PASSWORDS = new Set([
    '123456', '1234567', '12345678', '123456789', '1234567890',
    'password', 'passw0rd', 'p@ssword', 'qwerty', 'qwerty123',
    '111111', '000000', '666666', '888888', 'abc123', 'abcd1234',
    'admin', 'admin123', 'administrator', 'root', 'root123',
    'iloveyou', 'monkey', 'dragon', 'letmein', 'welcome',
    'a123456', 'aa123456', '123qwe', '1qaz2wsx', 'qazwsx',
    'woaini', 'woaini1314', '5201314', '1314520', 'zxcvbnm',
    'xuanjian', 'xuanjian123', 'xuanjian2024', 'xuanjian2025'
]);

/**
 * 校验密码强度
 * @param {string} raw 明文密码
 * @param {{minLength?: number}} [opts]
 * @returns {string|null} 不合规时返回中文原因，合规返回 null
 */
function checkPassword(raw, opts = {}) {
    const minLength = opts.minLength ?? 8;
    if (typeof raw !== 'string' || raw.length === 0) return '请输入密码';
    if (raw.length < minLength) return `密码至少 ${minLength} 位`;
    if (raw.length > 72) return '密码最多 72 位';
    if (!/\D/.test(raw)) return '密码不能是纯数字';
    if (WEAK_PASSWORDS.has(raw.toLowerCase())) return '该密码过于常见，容易被猜解，请更换';
    if (/^(.)\1+$/.test(raw)) return '密码不能是同一字符的重复';
    // 连续键盘/数字序列（如 12345678、qwertyui、abcdefgh）
    if (/(0123456|1234567|2345678|3456789|abcdefg|qwertyu|asdfghj|zxcvbnm)/i.test(raw)) {
        return '密码不能是连续字符序列';
    }
    return null;
}

module.exports = { checkPassword, WEAK_PASSWORDS };
