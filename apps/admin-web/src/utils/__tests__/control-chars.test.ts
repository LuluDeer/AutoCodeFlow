/**
 * C0 判据在 admin-web 包内收敛到 `utils/control-chars` 单一事实源后的反证。
 *
 * 两种形态各有不可替代的用途（与 admin-api 同构）：
 *   - `CONTROL_CHARS_RE`（u）供写面 `.test()`：不带 g，连续调用不受 lastIndex 影响；
 *   - `CONTROL_CHARS_GLOBAL_RE`（gu）供 `.replace()` 全局净化：由前者 `.source` 派生。
 *
 * 这里只钉判据本身及其派生关系；两个消费者（TaskFormBasicSection 的任务名校验、
 * TemplateUseDialog 的默认名净化）的行为由各自的 spec 覆盖，不在本文件复制断言。
 */
import { describe, expect, it } from 'vitest';
import { CONTROL_CHARS_GLOBAL_RE, CONTROL_CHARS_RE } from '../control-chars';

describe('control-chars：admin-web 包内控制字符判据单一事实源', () => {
  it('全局判据由写面判据派生：字符类逐字同源，仅标志不同', () => {
    expect(CONTROL_CHARS_GLOBAL_RE.source).toBe(CONTROL_CHARS_RE.source);
    expect(CONTROL_CHARS_RE.flags).not.toContain('g');
    expect(CONTROL_CHARS_GLOBAL_RE.flags).toContain('g');
  });

  it('写面判据不带 g：同一实例连续 .test() 不受 lastIndex 影响', () => {
    const evil = '备份\u202e';
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    // 命中与未命中交替调用也必须稳定（lastIndex 残留的典型症状）
    expect(CONTROL_CHARS_RE.test('每日备份')).toBe(false);
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    expect(CONTROL_CHARS_RE.test('每日备份')).toBe(false);
  });

  it('C0/Cf 全数命中：NUL / ESC / VT / FF / DEL / 换行制表 / 双向格式符 / 零宽字符', () => {
    for (const ch of [
      '\x00',
      '\x1b',
      '\x0b',
      '\x0c',
      '\x7f',
      '\n',
      '\r',
      '\t',
      '\u202e',
      '\u200b',
    ]) {
      expect(CONTROL_CHARS_RE.test(ch)).toBe(true);
    }
  });

  it('合法值全部通过：中文 / 日文 / emoji / 空格 / ASCII 标识符', () => {
    for (const value of [
      '每日备份',
      '日次バックアップ',
      '备份 🚀',
      'daily report',
      'job_2026_01',
    ]) {
      expect(CONTROL_CHARS_RE.test(value)).toBe(false);
    }
  });

  it('全局版一次替换全部控制字符，且连续两次 replace 不受 lastIndex 残留影响', () => {
    expect('a\u0000b\u202ec'.replace(CONTROL_CHARS_GLOBAL_RE, 'X')).toBe('aXbXc');
    expect('\x1b\x1b'.replace(CONTROL_CHARS_GLOBAL_RE, 'X')).toBe('XX');
  });

  it('两形态判据等价：确定性语料上 u 版 .test() 与 gu 版查找逐项一致', () => {
    // 用导出源的副本探测，避免改动共享实例的 lastIndex 污染消费者
    const probe = new RegExp(CONTROL_CHARS_GLOBAL_RE.source, CONTROL_CHARS_GLOBAL_RE.flags);
    const corpus = [
      '',
      '每日备份',
      '备份\u200b',
      'a\u0000b',
      '\t任务',
      '🚀 日报',
      'job_2026_01',
      '\u202eRTL',
      '中文（生产）',
    ];
    for (const value of corpus) {
      probe.lastIndex = 0;
      expect(CONTROL_CHARS_RE.test(value)).toBe(probe.test(value));
    }
  });
});
