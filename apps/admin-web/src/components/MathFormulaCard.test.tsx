// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import MathFormulaCard, {
  MAX_DISPLAY_FORMULA_CHARS,
  convertLatexToUnicode,
  extractBlockFormula,
  splitTextByMath,
} from './MathFormulaCard';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

afterEach(() => cleanup());

describe('MathFormulaCard — dependency-free lightweight formula rendering (safety boundaries)', () => {
  it('maps common LaTeX symbols to Unicode text', () => {
    const result = convertLatexToUnicode('\\alpha \\le \\beta \\to \\infty');
    expect(result.ok).toBe(true);
    expect(result.text).toBe('α ≤ β → ∞');
  });

  it('maps fractions, square roots and scripts without any HTML', () => {
    expect(convertLatexToUnicode('\\frac{1}{2}').text).toBe('1/2');
    expect(convertLatexToUnicode('\\frac{a+b}{c}').text).toBe('(a+b)/c');
    expect(convertLatexToUnicode('\\sqrt{x^2+1}').text).toBe('√(x²+1)');
    expect(convertLatexToUnicode('\\sqrt[3]{x}').text).toBe('³√x');
    expect(convertLatexToUnicode('x_1 + y^{n}').text).toBe('x₁ + yⁿ');
    expect(convertLatexToUnicode('\\mathbb{R}').ok).toBe(true);
    expect(convertLatexToUnicode('\\mathbb{R}').text).toBe('ℝ');
  });

  it('renders a display formula with bilingual label and display flag', () => {
    render(<MathFormulaCard tex="E = mc^2" display />);
    const formula = screen.getByTestId('math-formula');
    expect(formula.getAttribute('data-display')).toBe('true');
    expect(formula.getAttribute('role')).toBe('math');
    expect(screen.getByTestId('math-formula-label').textContent).toBe(i18n.t('markdown.math.formula'));
    expect(screen.getByTestId('math-formula-body').textContent).toBe('E = mc²');
  });

  it('renders an inline formula without the block label', () => {
    render(<MathFormulaCard tex="x_1" />);
    const formula = screen.getByTestId('math-formula');
    expect(formula.getAttribute('data-display')).toBe('false');
    expect(screen.queryByTestId('math-formula-label')).toBeNull();
    expect(screen.getByTestId('math-formula-body').textContent).toBe('x₁');
  });

  it('degrades over-long formulas to monospace source text', () => {
    const long = `x+${'y+'.repeat(MAX_DISPLAY_FORMULA_CHARS)}1`;
    render(<MathFormulaCard tex={long} display />);
    const fallback = screen.getByTestId('math-formula-fallback');
    expect(fallback.tagName).toBe('CODE');
    expect(fallback.getAttribute('data-formula-fallback')).toBe('too-long');
    expect(fallback.textContent).toBe(`$$${long}$$`);
    expect(screen.queryByTestId('math-formula')).toBeNull();
  });

  it('degrades unbalanced braces and empty formulas to source fallback', () => {
    const { rerender } = render(<MathFormulaCard tex={'\\frac{1}{2'} display />);
    expect(screen.getByTestId('math-formula-fallback').getAttribute('data-formula-fallback')).toBe('unbalanced');
    rerender(<MathFormulaCard tex="   " />);
    expect(screen.getByTestId('math-formula-fallback').getAttribute('data-formula-fallback')).toBe('empty');
  });

  it('degrades unsupported commands (including \\href) without creating links', () => {
    render(<MathFormulaCard tex={'\\href{javascript:alert(1)}{click}'} />);
    const fallback = screen.getByTestId('math-formula-fallback');
    expect(fallback.getAttribute('data-formula-fallback')).toBe('unsupported-command');
    expect(fallback.textContent).toContain('\\href{javascript:alert(1)}{click}');
    expect(document.querySelector('a')).toBeNull();
  });

  it('never injects HTML from XSS-shaped formula payloads', () => {
    const payload = '<img src=x onerror=alert(1)>';
    const { container } = render(<MathFormulaCard tex={payload} display />);
    const fallback = screen.getByTestId('math-formula-fallback');
    expect(fallback.getAttribute('data-formula-fallback')).toBe('unsafe');
    expect(fallback.tagName).toBe('CODE');
    expect(container.querySelector('img')).toBeNull();
    expect(fallback.textContent).toContain(payload);
    expect(document.querySelector('script')).toBeNull();
  });

  it('renders script payloads inside text braces as escaped text only', () => {
    const payload = '\\text{<script>alert(1)</script>}';
    render(<MathFormulaCard tex={payload} />);
    const fallback = screen.getByTestId('math-formula-fallback');
    expect(fallback.getAttribute('data-formula-fallback')).toBe('unsafe');
    expect(document.querySelector('script')).toBeNull();
    expect(fallback.textContent).toContain('<script>alert(1)</script>');
  });

  it('splits inline and display math while leaving currency and escaped dollars alone', () => {
    expect(splitTextByMath('Price $5 and $10 stays text')).toEqual([
      { kind: 'text', text: 'Price $5 and $10 stays text' },
    ]);
    expect(splitTextByMath('Cost \\$5 for $x$')).toEqual([
      { kind: 'text', text: 'Cost $5 for ' },
      { kind: 'formula', tex: 'x', display: false },
    ]);
    expect(splitTextByMath('Before $$a+b$$ after')).toEqual([
      { kind: 'text', text: 'Before ' },
      { kind: 'formula', tex: 'a+b', display: true },
      { kind: 'text', text: ' after' },
    ]);
  });

  it('recognizes math fenced blocks and $$ delimiters only', () => {
    expect(extractBlockFormula('math', 'x^2')).toBe('x^2');
    expect(extractBlockFormula('latex', '$$\\frac{1}{2}$$')).toBe('\\frac{1}{2}');
    expect(extractBlockFormula('', '$$a^2+b^2$$')).toBe('a^2+b^2');
    expect(extractBlockFormula('ts', 'const x = 1')).toBeNull();
    expect(extractBlockFormula('math', '   ')).toBeNull();
  });
});
