// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import i18n from '../i18n';
import MarkdownView from './MarkdownView';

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

describe('MarkdownView — lightweight LaTeX ($...$ / $$...$$ / fenced math)', () => {
  it('renders inline $...$ as MathFormulaCard inside a paragraph', () => {
    const { container } = render(<MarkdownView source="Energy is $E = mc^2$ exactly." disableCollapse />);
    const formula = screen.getByTestId('math-formula');
    expect(formula.getAttribute('data-display')).toBe('false');
    expect(screen.getByTestId('math-formula-body').textContent).toBe('E = mc²');
    expect(container.textContent).toContain('Energy is');
    expect(container.textContent).toContain('exactly.');
  });

  it('renders display $$...$$ as a labelled block without a code block card', () => {
    render(<MarkdownView source={'Result:\n\n$$\\frac{a+b}{2}$$\n'} disableCollapse />);
    const formula = screen.getByTestId('math-formula');
    expect(formula.getAttribute('data-display')).toBe('true');
    expect(screen.getByTestId('math-formula-label').textContent).toBe(i18n.t('markdown.math.formula'));
    expect(screen.getByTestId('math-formula-body').textContent).toBe('(a+b)/2');
    expect(screen.queryByTestId('markdown-code-block')).toBeNull();
  });

  it('renders fenced math/latex/tex blocks as display formulas', () => {
    render(
      <MarkdownView
        source={['```math', '\\alpha + \\beta', '```', '', '```latex', 'x^2', '```', '', '```tex', '\\sqrt{4}', '```'].join('\n')}
        disableCollapse
      />,
    );
    const formulas = screen.getAllByTestId('math-formula');
    expect(formulas).toHaveLength(3);
    expect(formulas.every((node) => node.getAttribute('data-display') === 'true')).toBe(true);
    expect(screen.queryByTestId('markdown-code-block')).toBeNull();
  });

  it('renders a fenced block wrapped in $$ as a display formula even without a math language', () => {
    render(<MarkdownView source={'```\n$$a^2+b^2=c^2$$\n```'} disableCollapse />);
    expect(screen.getByTestId('math-formula-body').textContent).toBe('a²+b²=c²');
    expect(screen.queryByTestId('markdown-code-block')).toBeNull();
  });

  it('keeps currency text and inline code untouched', () => {
    const { container } = render(
      <MarkdownView source={'Budget $5 and $10 stays plain, while `$x$` is code.'} disableCollapse />,
    );
    expect(screen.queryByTestId('math-formula')).toBeNull();
    expect(screen.queryByTestId('math-formula-fallback')).toBeNull();
    expect(container.textContent).toContain('$5 and $10');
    expect(container.textContent).toContain('$x$');
  });

  it('degrades unsupported or over-long formulas to monospace source in Markdown', () => {
    const long = `x+${'y+'.repeat(220)}1`;
    render(
      <MarkdownView
        source={['Known $\\alpha$', '', `Long $${long}$`, '', 'Bad $\\href{javascript:alert(1)}{x}$'].join('\n')}
        disableCollapse
      />,
    );
    expect(screen.getAllByTestId('math-formula').length).toBe(1);
    const fallbacks = screen.getAllByTestId('math-formula-fallback');
    expect(fallbacks.map((node) => node.tagName)).toEqual(['CODE', 'CODE']);
    expect(fallbacks.map((node) => node.getAttribute('data-formula-fallback'))).toContain('too-long');
    expect(document.querySelector('a')).toBeNull();
  });

  it('escapes XSS-shaped formula payloads in Markdown without creating elements', () => {
    const { container } = render(
      <MarkdownView source={'Payload $<img src=x onerror=alert(1)>$ end'} disableCollapse />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('script')).toBeNull();
    const fallback = screen.getByTestId('math-formula-fallback');
    expect(fallback.textContent).toContain('<img src=x onerror=alert(1)>');
  });
});
