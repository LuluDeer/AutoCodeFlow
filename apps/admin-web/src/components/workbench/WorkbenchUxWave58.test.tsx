// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { useRef } from 'react';
import { ConfigProvider } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import {
  SELECTION_POPOVER_MAX_CHARS,
  SELECTION_POPOVER_MIN_CHARS,
  SelectionQuotePopover,
  computeClampedPopoverPosition,
  formatMarkdownBlockquote,
  type SelectionQuotePopoverProps,
} from './SelectionQuotePopover';
import {
  CACHE_HIT_EMERALD_THRESHOLD_PCT,
  WorkbenchQuickMetricsStrip,
  deriveQuickMetricsSnapshot,
  formatCompactLatency,
  formatEstimatedCostUsd,
} from './WorkbenchQuickMetricsStrip';

const mockCopyText = vi.fn<(text: string) => Promise<boolean>>();

vi.mock('../../utils/clipboard', () => ({
  copyText: (text: string) => mockCopyText(text),
}));

function wrap(ui: React.ReactElement) {
  return <ConfigProvider>{ui}</ConfigProvider>;
}

function makeRect(overrides: Partial<DOMRect> = {}): DOMRect {
  const left = overrides.left ?? 220;
  const top = overrides.top ?? 180;
  const width = overrides.width ?? 160;
  const height = overrides.height ?? 20;
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: overrides.right ?? left + width,
    bottom: overrides.bottom ?? top + height,
    toJSON: () => ({}),
  } as DOMRect;
}

function mockBrowserSelection(opts: {
  node: Node;
  text: string;
  rect?: DOMRect;
  collapsed?: boolean;
}) {
  const rect = opts.rect ?? makeRect();
  const range = {
    commonAncestorContainer: opts.node,
    startContainer: opts.node,
    endContainer: opts.node,
    toString: () => opts.text,
    getBoundingClientRect: () => rect,
    getClientRects: () => [rect],
  };
  const removeAllRanges = vi.fn();
  const selection = {
    isCollapsed: opts.collapsed ?? false,
    rangeCount: opts.collapsed ? 0 : 1,
    anchorNode: opts.node,
    focusNode: opts.node,
    toString: () => opts.text,
    getRangeAt: () => range,
    removeAllRanges,
  };
  vi.spyOn(window, 'getSelection').mockReturnValue(selection as unknown as Selection);
  return { selection, removeAllRanges };
}

function SelectionHarness(
  props: Omit<SelectionQuotePopoverProps, 'containerRef'> & {
    sampleText?: string;
  },
) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const { sampleText = 'Assistant response excerpt with detailed root cause analysis.', ...rest } =
    props;

  return (
    <div>
      <div data-testid="outside-area">Outside workbench timeline text</div>
      <div ref={containerRef} data-testid="timeline-container">
        <p data-testid="message-paragraph">{sampleText}</p>
        <input data-testid="nested-input" defaultValue="Editable input value" />
        <textarea data-testid="nested-textarea" defaultValue="Editable textarea content" />
        <div
          data-testid="nested-contenteditable"
          contentEditable
          suppressContentEditableWarning
        >
          Editable rich block content
        </div>
      </div>
      <SelectionQuotePopover containerRef={containerRef} {...rest} />
    </div>
  );
}

describe('Wave 58 FE-9 — SelectionQuotePopover & WorkbenchQuickMetricsStrip', () => {
  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      globalThis.ResizeObserver = class ResizeObserver {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
    }
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: (query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: () => {},
        removeListener: () => {},
        addEventListener: () => {},
        removeEventListener: () => {},
        dispatchEvent: () => false,
      }),
    });
  });

  beforeEach(async () => {
    mockCopyText.mockReset();
    mockCopyText.mockResolvedValue(true);
    Object.defineProperty(window, 'innerWidth', { writable: true, configurable: true, value: 1280 });
    Object.defineProperty(window, 'innerHeight', { writable: true, configurable: true, value: 800 });
    await setLanguage('en');
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  // ── 1. Pure Helpers: SelectionQuotePopover ─────────────────────────────────
  describe('formatMarkdownBlockquote & computeClampedPopoverPosition', () => {
    it('formats single-line and multi-line selections as > quoted text\\n\\n', () => {
      expect(formatMarkdownBlockquote('Hello world')).toBe('> Hello world\n\n');
      expect(formatMarkdownBlockquote('Line 1\nLine 2')).toBe('> Line 1\n> Line 2\n\n');
      expect(formatMarkdownBlockquote('Para 1\n\n\n\nPara 2')).toBe('> Para 1\n>\n> Para 2\n\n');
      expect(formatMarkdownBlockquote('  \u200B  trimmed  \uFEFF  ')).toBe('> trimmed\n\n');
      expect(formatMarkdownBlockquote('   \u200B  ')).toBe('');
    });

    it('truncates cleanly to maxChars without splitting UTF-16 surrogate pairs', () => {
      const longText = 'A'.repeat(4500);
      const formatted = formatMarkdownBlockquote(longText, SELECTION_POPOVER_MAX_CHARS);
      expect(formatted.length).toBeLessThanOrEqual(SELECTION_POPOVER_MAX_CHARS);
      expect(formatted.startsWith('> ')).toBe(true);
      expect(formatted.endsWith('…\n\n')).toBe(true);

      // Surrogate pair boundary check
      const emojiText = '😀'.repeat(20);
      const small = formatMarkdownBlockquote(emojiText, 12);
      expect(small.endsWith('…\n\n')).toBe(true);
      const beforeEllipsis = small.charCodeAt(small.length - 4);
      expect(beforeEllipsis >= 0xd800 && beforeEllipsis <= 0xdbff).toBe(false);
    });

    it('clamps floating coordinates strictly inside viewport and flips below near top edge', () => {
      // Roomy center -> above selection
      const above = computeClampedPopoverPosition(
        { left: 500, top: 300, width: 120, height: 20 },
        { width: 1280, height: 800 },
        { popoverWidth: 300, popoverHeight: 38, gap: 10, margin: 10 },
      );
      expect(above.placement).toBe('above');
      expect(above.top).toBe(252);
      expect(above.left).toBe(410);

      // Near top edge -> flips below
      const below = computeClampedPopoverPosition(
        { left: 500, top: 20, width: 120, height: 20 },
        { width: 1280, height: 800 },
        { popoverWidth: 300, popoverHeight: 38, gap: 10, margin: 10 },
      );
      expect(below.placement).toBe('below');
      expect(below.top).toBe(50);

      // Near left edge -> clamped to margin
      const leftEdge = computeClampedPopoverPosition(
        { left: 4, top: 240, width: 30, height: 18 },
        { width: 1280, height: 800 },
        { popoverWidth: 300, popoverHeight: 38, margin: 12 },
      );
      expect(leftEdge.left).toBe(12);

      // Near right edge -> clamped so left + popoverWidth <= viewport.width - margin
      const rightEdge = computeClampedPopoverPosition(
        { left: 1220, top: 240, width: 50, height: 18 },
        { width: 1280, height: 800 },
        { popoverWidth: 300, popoverHeight: 38, margin: 12 },
      );
      expect(rightEdge.left).toBe(1280 - 300 - 12);
    });
  });

  // ── 2. SelectionQuotePopover Interactive Behavior ──────────────────────────
  describe('SelectionQuotePopover component', () => {
    it('shows 3 actions on valid selection inside containerRef and fires Quote / Ask /btw / Copy', async () => {
      const onQuoteToComposer = vi.fn();
      const onAskBtw = vi.fn();
      const onCopy = vi.fn();

      render(
        wrap(
          <SelectionHarness
            onQuoteToComposer={onQuoteToComposer}
            onAskBtw={onAskBtw}
            onCopy={onCopy}
          />,
        ),
      );

      const paragraph = screen.getByTestId('message-paragraph');
      const textNode = paragraph.firstChild!;
      const selected = 'detailed root cause analysis';
      mockBrowserSelection({ node: textNode, text: selected });

      fireEvent.mouseUp(paragraph, { button: 0 });

      const popover = screen.getByTestId('selection-quote-popover');
      expect(popover).toBeTruthy();
      expect(popover.getAttribute('data-placement')).toBe('above');
      expect(screen.getByTestId('selection-quote-action-quote').textContent).toContain(
        'Quote to Composer',
      );
      expect(screen.getByTestId('selection-quote-action-btw').textContent).toContain('Ask /btw');
      expect(screen.getByTestId('selection-quote-action-copy').textContent).toContain('Copy');

      // 1) Click Quote to Composer
      fireEvent.click(screen.getByTestId('selection-quote-action-quote'));
      expect(onQuoteToComposer).toHaveBeenCalledWith(`> ${selected}\n\n`, selected);
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // 2) Trigger via keyup and click Ask /btw
      mockBrowserSelection({ node: textNode, text: selected });
      fireEvent.keyUp(paragraph, { key: 'Shift' });
      expect(screen.getByTestId('selection-quote-popover')).toBeTruthy();

      fireEvent.click(screen.getByTestId('selection-quote-action-btw'));
      expect(onAskBtw).toHaveBeenCalledWith(selected);
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // 3) Trigger via selectionchange and click Copy
      vi.useFakeTimers();
      mockBrowserSelection({ node: textNode, text: selected });
      fireEvent(document, new Event('selectionchange'));
      expect(screen.getByTestId('selection-quote-popover')).toBeTruthy();

      await act(async () => {
        fireEvent.click(screen.getByTestId('selection-quote-action-copy'));
        await Promise.resolve();
      });

      expect(mockCopyText).toHaveBeenCalledWith(selected);
      expect(onCopy).toHaveBeenCalledWith(selected, true);
      expect(screen.getByTestId('selection-quote-action-copy').getAttribute('data-copied')).toBe(
        'true',
      );

      act(() => {
        vi.advanceTimersByTime(700);
      });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();
    });

    it('ignores selections < 4 chars, > 4000 chars, outside container, and inside input/textarea/contentEditable', () => {
      render(wrap(<SelectionHarness />));

      const paragraph = screen.getByTestId('message-paragraph');
      const outside = screen.getByTestId('outside-area');
      const inputEl = screen.getByTestId('nested-input');
      const textareaEl = screen.getByTestId('nested-textarea');
      const editableEl = screen.getByTestId('nested-contenteditable');

      // Too short (< 4 chars)
      mockBrowserSelection({
        node: paragraph.firstChild!,
        text: 'a'.repeat(SELECTION_POPOVER_MIN_CHARS - 1),
      });
      fireEvent.mouseUp(paragraph, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Too long (> 4000 chars)
      mockBrowserSelection({
        node: paragraph.firstChild!,
        text: 'z'.repeat(SELECTION_POPOVER_MAX_CHARS + 1),
      });
      fireEvent.mouseUp(paragraph, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Outside containerRef
      mockBrowserSelection({ node: outside.firstChild!, text: 'Outside workbench timeline text' });
      fireEvent.mouseUp(outside, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Inside <input>
      mockBrowserSelection({ node: inputEl, text: 'Editable input value' });
      fireEvent.mouseUp(inputEl, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Inside <textarea>
      mockBrowserSelection({ node: textareaEl, text: 'Editable textarea content' });
      fireEvent.mouseUp(textareaEl, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Inside contentEditable
      mockBrowserSelection({ node: editableEl.firstChild!, text: 'Editable rich block' });
      fireEvent.mouseUp(editableEl, { button: 0 });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();
    });

    it('dismisses cleanly on Escape, outside click, and scroll, and supports Arrow roving focus + XSS safety', async () => {
      const onQuoteToComposer = vi.fn();
      const xssPayload = '<script>window.__xss=1</script><img src=x onerror=alert(1)>';
      render(
        wrap(
          <SelectionHarness
            sampleText={xssPayload}
            onQuoteToComposer={onQuoteToComposer}
          />,
        ),
      );

      const paragraph = screen.getByTestId('message-paragraph');
      mockBrowserSelection({ node: paragraph.firstChild!, text: xssPayload });
      fireEvent.mouseUp(paragraph, { button: 0 });

      const popover = screen.getByTestId('selection-quote-popover');
      expect(popover.querySelector('script')).toBeNull();
      expect(popover.querySelector('img')).toBeNull();

      // Keyboard roving focus
      const quoteBtn = screen.getByTestId('selection-quote-action-quote');
      const btwBtn = screen.getByTestId('selection-quote-action-btw');
      const copyBtn = screen.getByTestId('selection-quote-action-copy');
      quoteBtn.focus();
      fireEvent.keyDown(popover, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(btwBtn);
      fireEvent.keyDown(popover, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(copyBtn);
      fireEvent.keyDown(popover, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(btwBtn);

      // Escape dismisses
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Outside mousedown dismisses
      mockBrowserSelection({ node: paragraph.firstChild!, text: xssPayload });
      fireEvent.mouseUp(paragraph, { button: 0 });
      expect(screen.getByTestId('selection-quote-popover')).toBeTruthy();
      fireEvent.mouseDown(screen.getByTestId('outside-area'));
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Scroll dismisses
      mockBrowserSelection({ node: paragraph.firstChild!, text: xssPayload });
      fireEvent.mouseUp(paragraph, { button: 0 });
      expect(screen.getByTestId('selection-quote-popover')).toBeTruthy();
      fireEvent.scroll(window);
      expect(screen.queryByTestId('selection-quote-popover')).toBeNull();

      // Bilingual ZH labels
      await act(async () => {
        await setLanguage('zh');
      });
      mockBrowserSelection({ node: paragraph.firstChild!, text: xssPayload });
      fireEvent.mouseUp(paragraph, { button: 0 });
      expect(screen.getByTestId('selection-quote-action-quote').textContent).toContain('引用到输入框');
      expect(screen.getByTestId('selection-quote-action-btw').textContent).toContain('追问 /btw');
      expect(screen.getByTestId('selection-quote-action-copy').textContent).toContain('复制');
    });
  });

  // ── 3. WorkbenchQuickMetricsStrip Pure Helpers & Rendering ─────────────────
  describe('WorkbenchQuickMetricsStrip helpers & component', () => {
    it('formats estimated USD cost from micro-USD and direct USD cleanly', () => {
      expect(formatEstimatedCostUsd({ costMicroUsd: 4200 })).toBe('$0.0042');
      expect(formatEstimatedCostUsd({ estimatedCostUsd: 0.0042 })).toBe('$0.0042');
      expect(formatEstimatedCostUsd({ costMicroUsd: 0 })).toBe('$0.0000');
      expect(formatEstimatedCostUsd({ costMicroUsd: 25 })).toBe('<$0.0001');
      expect(formatEstimatedCostUsd({ costMicroUsd: 145_000 })).toBe('$0.145');
      expect(formatEstimatedCostUsd({ estimatedCostUsd: 1240.5 })).toBe('$1,240.50');
      expect(formatEstimatedCostUsd({})).toBe('—');
    });

    it('formats compact latencies across ms/s/m/h ranges', () => {
      expect(formatCompactLatency(null)).toBe('—');
      expect(formatCompactLatency(0)).toBe('0ms');
      expect(formatCompactLatency(420)).toBe('420ms');
      expect(formatCompactLatency(1420)).toBe('1.4s');
      expect(formatCompactLatency(125_000)).toBe('2m 5s');
      expect(formatCompactLatency(3_720_000)).toBe('1h 2m');
    });

    it('derives normalized telemetry from WorkbenchSessionDetail and applies emerald tier at >= 50%', () => {
      const detail: WorkbenchSessionDetail = {
        sessionId: 'sess-w58',
        kind: 'chat',
        status: 'completed',
        steps: [
          { seq: 1, role: 'user', content: 'Analyze latency spike' },
          { seq: 2, role: 'assistant', content: 'Done', totalDurationMs: 1840 },
        ],
        toolCalls: [
          { toolName: 'kb_search', status: 'succeeded' },
          { toolName: 'read_file', status: 'ok' },
          { toolName: 'run_cmd', status: 'failed' },
        ],
        approvalItems: [],
        artifacts: [],
        usage: {
          input: 12480,
          output: 3210,
          cache: 7488, // 60% cache hit
          total: 15690,
        },
      };

      const snap = deriveQuickMetricsSnapshot({
        detail,
        traceSummary: { totalCostMicroUsd: 4200 },
      });

      expect(snap.inputTokens).toBe(12480);
      expect(snap.outputTokens).toBe(3210);
      expect(snap.cacheHitPct).toBe(60);
      expect(snap.isCacheHitHigh).toBe(true);
      expect(snap.costMicroUsd).toBe(4200);
      expect(snap.toolCallsOk).toBe(2);
      expect(snap.toolCallsTotal).toBe(3);
      expect(snap.toolCallsFailed).toBe(1);
      expect(snap.lastTurnLatencyMs).toBe(1840);
    });

    it('renders single-line role=status micro-strip with grouped digits, emerald cache pill >= 50%, and profiler trigger', async () => {
      const onOpenProfiler = vi.fn();
      const { rerender } = render(
        wrap(
          <WorkbenchQuickMetricsStrip
            inputTokens={12480}
            outputTokens={3210}
            cacheHitPct={CACHE_HIT_EMERALD_THRESHOLD_PCT}
            costMicroUsd={4200}
            toolCallsOk={4}
            toolCallsTotal={5}
            toolCallsFailed={1}
            lastTurnLatencyMs={1420}
            running={true}
            onOpenProfiler={onOpenProfiler}
          />,
        ),
      );

      const strip = screen.getByRole('status');
      expect(strip.getAttribute('data-testid')).toBe('workbench-quick-metrics-strip');
      expect(screen.getByTestId('workbench-quick-metrics-live-dot')).toBeTruthy();

      expect(screen.getByTestId('workbench-quick-metrics-tokens').textContent).toContain(
        '12,480 / 3,210',
      );

      const cachePill = screen.getByTestId('workbench-quick-metrics-cache');
      expect(cachePill.textContent).toContain('50%');
      expect(cachePill.getAttribute('data-cache-tier')).toBe('high');
      expect(cachePill.className).toContain('acf-w58-metric-pill--cache-high');

      expect(screen.getByTestId('workbench-quick-metrics-cost').textContent).toContain('$0.0042');

      const toolsPill = screen.getByTestId('workbench-quick-metrics-tools');
      expect(toolsPill.textContent).toContain('4/5');
      expect(toolsPill.getAttribute('data-tool-degraded')).toBe('true');

      expect(screen.getByTestId('workbench-quick-metrics-latency').textContent).toContain('1.4s');

      const profilerBtn = screen.getByTestId('workbench-quick-metrics-profiler-btn');
      expect(profilerBtn.textContent).toContain('Profiler');
      fireEvent.click(profilerBtn);
      expect(onOpenProfiler).toHaveBeenCalledTimes(1);

      // Cache hit < 50% drops emerald highlight, omitting onOpenProfiler hides button
      rerender(
        wrap(
          <WorkbenchQuickMetricsStrip
            inputTokens={2000}
            outputTokens={500}
            cacheHitPct={32}
            costMicroUsd={800}
            toolCallsOk={3}
            toolCallsTotal={3}
            lastTurnLatencyMs={420}
          />,
        ),
      );

      const neutralCache = screen.getByTestId('workbench-quick-metrics-cache');
      expect(neutralCache.textContent).toContain('32%');
      expect(neutralCache.getAttribute('data-cache-tier')).toBe('normal');
      expect(neutralCache.className).not.toContain('acf-w58-metric-pill--cache-high');
      expect(screen.queryByTestId('workbench-quick-metrics-profiler-btn')).toBeNull();
      expect(screen.queryByTestId('workbench-quick-metrics-live-dot')).toBeNull();

      // Switch to ZH locale
      await act(async () => {
        await setLanguage('zh');
      });
      rerender(
        wrap(
          <WorkbenchQuickMetricsStrip
            inputTokens={2000}
            outputTokens={500}
            cacheHitPct={78}
            costMicroUsd={4200}
            toolCallsOk={3}
            toolCallsTotal={3}
            lastTurnLatencyMs={420}
            onOpenProfiler={onOpenProfiler}
          />,
        ),
      );
      expect(screen.getByTestId('workbench-quick-metrics-cache').textContent).toContain('缓存命中');
      expect(screen.getByTestId('workbench-quick-metrics-profiler-btn').textContent).toContain(
        '火焰图',
      );
    });

    it('returns null when hideWhenEmpty is enabled and no metrics or profiler action exist', () => {
      const { container } = render(wrap(<WorkbenchQuickMetricsStrip hideWhenEmpty />));
      expect(container.querySelector('[data-testid="workbench-quick-metrics-strip"]')).toBeNull();
    });
  });

  // ── 4. CSS Design System, GPU-Only Motion & Guardrails Static Audit ────────
  describe('CSS Design System, Reduced-Motion & Transition Guardrails', () => {
    const cssPath = resolve(__dirname, './workbench-ux-wave58.css');
    const cssSource = readFileSync(cssPath, 'utf-8');
    const cssNoComments = cssSource.replace(/\/\*[\s\S]*?\*\//g, '');

    it('contains zero transition: all and declares explicit non-layout transition-property on every timed rule', () => {
      expect(cssNoComments).not.toMatch(/transition\s*:\s*all\b/i);
      expect(cssNoComments).not.toMatch(/transition-property\s*:\s*all\b/i);

      const layoutPropRe =
        /^(all|left$|right$|top$|bottom$|inset($|-)|width$|height$|inline-size$|block-size$|min-|max-|margin|padding|flex|grid)/i;

      const root = parse(cssSource, { from: cssPath });
      const missingPropertyOffenders: string[] = [];
      const layoutPropOffenders: string[] = [];

      root.walkRules((rule) => {
        const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
        const hasTiming = decls.some((d) =>
          [
            'transition-duration',
            'transition-timing-function',
            'transition-delay',
          ].includes(d.prop.toLowerCase()),
        );
        const propDecls = decls.filter((d) => d.prop.toLowerCase() === 'transition-property');
        for (const decl of propDecls) {
          for (const item of decl.value.split(',')) {
            const clean = item.replace(/!important/i, '').trim();
            if (clean !== 'none' && layoutPropRe.test(clean)) {
              layoutPropOffenders.push(`${rule.selector} -> ${clean}`);
            }
          }
        }
        if (!hasTiming) return;
        const isKill = decls
          .filter((d) => d.prop.toLowerCase() === 'transition-duration')
          .every((d) => /^0(\.01)?(ms|s)?(\s*!important)?$/i.test(d.value.trim()));
        if (isKill) return;
        if (propDecls.length === 0) {
          missingPropertyOffenders.push(rule.selector);
        }
      });

      expect(missingPropertyOffenders).toEqual([]);
      expect(layoutPropOffenders).toEqual([]);
    });

    it('restricts all @keyframes strictly to GPU-composited opacity and transform', () => {
      const root = parse(cssSource, { from: cssPath });
      const nonGpuProps: string[] = [];

      root.walkAtRules('keyframes', (atRule) => {
        atRule.walkDecls((decl) => {
          const prop = decl.prop.toLowerCase();
          if (prop !== 'opacity' && prop !== 'transform') {
            nonGpuProps.push(`${atRule.params}:${prop}`);
          }
        });
      });

      expect(nonGpuProps).toEqual([]);
    });

    it('supports paired light/dark --acf-* tokens, responsive collapse, and prefers-reduced-motion fallback', () => {
      expect(cssSource).toContain(':root');
      expect(cssSource).toContain("html[data-theme='dark']");
      expect(cssSource).toContain("[data-theme='dark']");
      expect(cssSource).toContain('var(--acf-');
      expect(cssSource).toContain('@media (prefers-reduced-motion: reduce)');
      expect(cssSource).toContain('tabular-nums');
      expect(cssSource).toContain('@media (max-width:');
    });
  });
});
