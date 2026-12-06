/**
 * LOG-INJ 反证（executor-node 本地等价 util）：
 * 控制字符必须变成可见转义文本，绝不残留可从单行日志里伪造新行的字符。
 */
import { sanitizeLogText } from './sanitize-log-text';

describe('sanitizeLogText (executor-node)', () => {
  it.each([
    ['\\n', 'a\nb', 'a\\nb'],
    ['\\r', 'a\rb', 'a\\rb'],
    ['\\x1b', 'a\x1b[2Jb', 'a\\x1b[2Jb'],
    ['\\x00', 'a\x00b', 'a\\x00b'],
    ['\\x0b', 'a\x0bb', 'a\\x0bb'],
  ])('%s → 可见转义，无控制字符、无伪造行', (_label, input, expected) => {
    const out = sanitizeLogText(input);
    expect(out).toBe(expected);
    expect(out).not.toMatch(/[\p{Cc}\p{Cf}]/u);
    expect(out.split('\n')).toHaveLength(1);
    expect(out.split('\r')).toHaveLength(1);
  });

  it('普通文本（含中文）逐字保留', () => {
    expect(sanitizeLogText('normal text 中文')).toBe('normal text 中文');
  });

  it('缺省值与模板字面量同语义，不因净化抛错', () => {
    expect(sanitizeLogText(undefined)).toBe('undefined');
    expect(sanitizeLogText(null)).toBe('null');
  });
});
