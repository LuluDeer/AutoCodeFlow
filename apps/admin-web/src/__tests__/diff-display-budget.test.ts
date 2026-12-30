import { describe, it, expect } from 'vitest';
import {
  DIFF_DISPLAY_BUDGET,
  applyDiffDisplayBudget,
  normalizeDiffNewlines,
  truncateLongDiffLine,
} from '../pages/change-ledger/diffDisplayBudget';

describe('diffDisplayBudget', () => {
  it('keeps text byte-identical when within budget, including CJK and emoji', () => {
    const value = '标题：旧值 → 新值\nline2 😀🚀';
    const result = applyDiffDisplayBudget(value);
    expect(result.text).toBe(value);
    expect(result.truncated).toBe(false);
    expect(result.reason).toBe('none');
    expect(result.omittedLines).toBe(0);
    expect(result.omittedChars).toBe(0);
    expect(result.omittedBytes).toBe(0);
  });

  it('normalizes CRLF to LF', () => {
    expect(normalizeDiffNewlines('a\r\nb\r\n')).toBe('a\nb\n');
    expect(normalizeDiffNewlines('a\nb')).toBe('a\nb');
    expect(applyDiffDisplayBudget('a\r\nb').text).toBe('a\nb');
  });

  it('keeps head and tail of a long single line and reports omitted chars', () => {
    const head = 'H'.repeat(280);
    const tail = 'T'.repeat(120);
    const value = `${head}${'X'.repeat(900)}${tail}`;
    const result = applyDiffDisplayBudget(value);
    expect(result.truncated).toBe(true);
    expect(result.text.startsWith(head)).toBe(true);
    expect(result.text.endsWith(tail)).toBe(true);
    expect(result.text).toContain('…');
    expect(result.omittedChars).toBe(900);
    expect(result.text).not.toContain('XXXX');
  });

  it('never splits surrogate pairs or CJK glyphs at truncation boundaries', () => {
    const head = '中'.repeat(279) + '😀';
    const tail = '🚀' + '文'.repeat(119);
    const value = `${head}${'x'.repeat(50)}${tail}`;
    const result = truncateLongDiffLine(value);
    expect(result.text.startsWith(head)).toBe(true);
    expect(result.text.endsWith(tail)).toBe(true);
    expect(result.omitted).toBe(50);
    // Array.from iterates by code point, so a lone surrogate has a D800-DFFF code point.
    expect(
      Array.from(result.text).some((ch) => {
        const cp = ch.codePointAt(0) ?? 0;
        return cp >= 0xd800 && cp <= 0xdfff;
      }),
    ).toBe(false);
  });

  it('triggers the line count budget independently', () => {
    const budget = { ...DIFF_DISPLAY_BUDGET, maxLines: 3 };
    const result = applyDiffDisplayBudget('l1\nl2\nl3\nl4\nl5', budget);
    expect(result.reason).toBe('line');
    expect(result.omittedLines).toBe(2);
    expect(result.text.startsWith('l1\nl2\nl3')).toBe(true);
    expect(result.text).not.toContain('l5');
  });

  it('triggers the UTF-8 byte budget independently and includes the marker', () => {
    const budget = { ...DIFF_DISPLAY_BUDGET, maxBytes: 20 };
    const result = applyDiffDisplayBudget('short1\nshort2\nshort3\nshort4', budget);
    expect(result.reason).toBe('bytes');
    expect(result.truncated).toBe(true);
    expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(20);
    expect(result.text.endsWith('…')).toBe(true);
    expect(result.omittedLines).toBeGreaterThan(0);
  });

  it('reports both budgets when line and byte limits are exceeded together', () => {
    const budget = { ...DIFF_DISPLAY_BUDGET, maxLines: 2, maxBytes: 6 };
    const result = applyDiffDisplayBudget('aa\nbb\ncc\ndd\nee', budget);
    expect(result.reason).toBe('line+bytes');
    expect(new TextEncoder().encode(result.text).length).toBeLessThanOrEqual(6);
  });
});
