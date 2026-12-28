// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ConfigProvider } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import { parseMarkdown } from '../../utils/markdown';
import {
  inspectStreamingMarkdownState,
  stabilizeStreamingMarkdown,
} from '../../utils/streaming-markdown-stabilizer';
import {
  DotMatrixPhaseIndicator,
  TurnToolGroupCard,
  classifyToolSemanticVerb,
  deriveDotMatrixPhase,
  formatToolGroupSummary,
  groupConsecutiveToolCalls,
  type DotMatrixPhase,
  type TurnToolCallItem,
} from './TurnToolGroupCard';
import {
  DEFAULT_STREAM_RESUMED_MS,
  WorkbenchConnectionBanner,
} from './WorkbenchConnectionBanner';
import {
  DEFAULT_COMPACTION_THRESHOLD_PCT,
  TurnFollowUpChips,
  deriveTurnFollowUpChips,
} from './TurnFollowUpChips';

function wrap(ui: React.ReactElement) {
  return <ConfigProvider>{ui}</ConfigProvider>;
}

let reducedMotionMatches = false;

describe('Wave 57 FE-7 — Streaming Markdown Stabilizer, Tool-Group Ribbon, Connection Banner & Follow-Up Chips', () => {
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
        matches: query.includes('prefers-reduced-motion') ? reducedMotionMatches : false,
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
    reducedMotionMatches = false;
    await setLanguage('en');
  });

  afterEach(() => {
    vi.useRealTimers();
    cleanup();
    vi.restoreAllMocks();
  });

  // ── 1. streaming-markdown-stabilizer.ts ─────────────────────────────────────
  describe('streaming-markdown-stabilizer', () => {
    it('closes unclosed backtick and tilde fenced code blocks without touching inner code', () => {
      const unclosedTs = 'Intro:\n```ts\nconst raw = "**not bold `unclosed";';
      const stabilizedTs = stabilizeStreamingMarkdown(unclosedTs);
      expect(stabilizedTs).toBe(`${unclosedTs}\n\`\`\``);
      expect(parseMarkdown(stabilizedTs)).toEqual([
        { type: 'para', children: [{ type: 'text', text: 'Intro:' }] },
        { type: 'code', lang: 'ts', text: 'const raw = "**not bold `unclosed";' },
      ]);

      const unclosedTilde = '~~~yaml\nkey: value\n';
      expect(stabilizeStreamingMarkdown(unclosedTilde)).toBe('~~~yaml\nkey: value\n~~~');

      // 4-backtick outer fence containing an inner 3-backtick fence stays open until 4 backticks close it.
      const nested = '````md\n```js\nconst x = 1;\n```';
      expect(stabilizeStreamingMarkdown(nested)).toBe(`${nested}\n\`\`\`\``);
    });

    it('balances dangling inline backticks, bold, italic, and strikethrough cleanly', () => {
      expect(stabilizeStreamingMarkdown('Run `kubectl get pods')).toBe(
        'Run `kubectl get pods`',
      );
      expect(stabilizeStreamingMarkdown('Use ``foo ` bar')).toBe('Use ``foo ` bar``');
      // Bare trailing backtick drops empty opener to avoid empty `` flicker.
      expect(stabilizeStreamingMarkdown('Run `')).toBe('Run ');

      expect(stabilizeStreamingMarkdown('Status: **degraded')).toBe(
        'Status: **degraded**',
      );
      // Partial closing `**` token (`**degraded*`) completes to `**degraded**` instead of `***`.
      expect(stabilizeStreamingMarkdown('Status: **degraded*')).toBe(
        'Status: **degraded**',
      );
      expect(stabilizeStreamingMarkdown('Status: __critical')).toBe(
        'Status: __critical__',
      );
      expect(stabilizeStreamingMarkdown('Status: __critical_')).toBe(
        'Status: __critical__',
      );
      expect(stabilizeStreamingMarkdown('See *important note')).toBe(
        'See *important note*',
      );
      expect(stabilizeStreamingMarkdown('See _emphasis')).toBe('See _emphasis_');
      expect(stabilizeStreamingMarkdown('Old ~~deprecated')).toBe(
        'Old ~~deprecated~~',
      );
      // Nested bold + italic closes in LIFO order.
      expect(stabilizeStreamingMarkdown('Alert: **bold and *italic')).toBe(
        'Alert: **bold and *italic***',
      );
      // Trailing space stays outside closing marker so parser recognizes emphasis.
      expect(stabilizeStreamingMarkdown('Check **latency ')).toBe(
        'Check **latency** ',
      );
      // Bare trailing `**` does not flash literal `****`.
      expect(stabilizeStreamingMarkdown('Check **')).toBe('Check ');
    });

    it('masks trailing half-typed links and images without altering completed links or citations', () => {
      expect(
        stabilizeStreamingMarkdown('Open [Runbook](https://docs.example.com/p1'),
      ).toBe('Open Runbook');
      expect(stabilizeStreamingMarkdown('Open [Runbook](')).toBe('Open Runbook');
      expect(
        stabilizeStreamingMarkdown('See ![Topology](https://cdn.example.com/arch'),
      ).toBe('See Topology');
      expect(
        stabilizeStreamingMarkdown('Read [Docs](https://a.com) and [Guide](https://b.co/in'),
      ).toBe('Read [Docs](https://a.com) and Guide');
      // Nested link inside unclosed bold stabilizes both cleanly.
      expect(
        stabilizeStreamingMarkdown('See **[Runbook](https://docs.example.com/a'),
      ).toBe('See **Runbook**');
      // Citations and completed links remain completely untouched.
      const completed =
        'Evidence [1] and [2#1] from [Status](https://status.example.com/a_(b)).';
      expect(stabilizeStreamingMarkdown(completed)).toBe(completed);
    });

    it('does not mutate already-completed rich Markdown, snake_case, list bullets, HRs, or multi-line bold', () => {
      const completeDoc = [
        '# Incident Report',
        '',
        '- check `user_session_id` and max_retry_count',
        '* confirm 2 * 3 = 6 and \\*escaped\\*',
        '',
        'This is **multi-line',
        'bold text** with *italic* and [Link](https://example.com/foo_bar).',
        '',
        '***',
        '',
        '```ts',
        'const a = "**inside fence";',
        '```',
      ].join('\n');

      const inspection = inspectStreamingMarkdownState(completeDoc);
      expect(inspection.stabilized).toBe(completeDoc);
      expect(inspection.hasUnclosedFence).toBe(false);
      expect(inspection.hasUnclosedInlineCode).toBe(false);
      expect(inspection.hasUnclosedEmphasis).toBe(false);
      expect(inspection.hasIncompleteLink).toBe(false);
    });

    it('runs in O(n) linear time on large streaming payloads without quadratic blowup', () => {
      const chunk = 'Paragraph with **bold**, `code`, snake_case_id, and [link](https://a.example/x).\n';
      const payload = `${chunk.repeat(800)}Trailing **unclosed [doc](https://a.example/par`;
      const start = performance.now();
      const result = stabilizeStreamingMarkdown(payload);
      const elapsedMs = performance.now() - start;

      expect(result.endsWith('Trailing **unclosed doc**')).toBe(true);
      expect(elapsedMs).toBeLessThan(250);
    });
  });

  // ── 2. TurnToolGroupCard & 5x5 SVG Dot-Matrix Indicator ─────────────────────
  describe('TurnToolGroupCard', () => {
    const SAMPLE_CALLS: TurnToolCallItem[] = [
      { id: 'c1', toolName: 'kb_search', status: 'ok', argsPreview: 'q="latency spike"', durationMs: 450 },
      { id: 'c2', toolName: 'kb_search', status: 'ok', argsPreview: 'q="redis pool"', durationMs: 550 },
      { id: 'c3', toolName: 'doc_search', status: 'ok', argsPreview: 'q="rollback sop"', durationMs: 400 },
      { id: 'c4', toolName: 'run_command', status: 'ok', argsPreview: 'kubectl get pods', durationMs: 600 },
      {
        id: 'c5',
        toolName: 'terminal_run',
        status: 'error',
        argsPreview: 'helm rollback api',
        errorSummary: 'release: not found',
        durationMs: 400,
      },
    ];

    it('classifies tools into Search, Read, Run, MCP, and Other and groups consecutive calls', () => {
      expect(classifyToolSemanticVerb('kb_search')).toBe('Search');
      expect(classifyToolSemanticVerb('read_file')).toBe('Read');
      expect(classifyToolSemanticVerb('run_command')).toBe('Run');
      expect(classifyToolSemanticVerb('mcp__github__list_prs')).toBe('MCP');
      expect(classifyToolSemanticVerb('custom_notifier')).toBe('Other');

      const groups = groupConsecutiveToolCalls(SAMPLE_CALLS);
      expect(groups).toHaveLength(2);
      expect(groups[0]).toMatchObject({
        verb: 'Search',
        count: 3,
        failedCount: 0,
        totalDurationMs: 1400,
      });
      expect(groups[1]).toMatchObject({
        verb: 'Run',
        count: 2,
        failedCount: 1,
        totalDurationMs: 1000,
      });

      // Non-consecutive verbs preserve separate chronological clusters.
      const interleaved = groupConsecutiveToolCalls([
        { id: 'a', toolName: 'kb_search', status: 'ok' },
        { id: 'b', toolName: 'read_file', status: 'ok' },
        { id: 'c', toolName: 'kb_search', status: 'ok' },
      ]);
      expect(interleaved.map((g) => `${g.verb}:${g.count}`)).toEqual([
        'Search:1',
        'Read:1',
        'Search:1',
      ]);
    });

    it('formats compact single-line summary matching expected copy in EN and ZH', () => {
      const groups = groupConsecutiveToolCalls(SAMPLE_CALLS);
      expect(formatToolGroupSummary(groups, 'en')).toBe(
        'Searched 3 KB docs, ran 2 commands · 2.4s · 1 failed',
      );
      expect(formatToolGroupSummary(groups, 'zh')).toBe(
        '检索 3 篇知识库文档，执行 2 条命令 · 2.4s · 1 项失败',
      );
    });

    it('renders 14px 5x5 SVG dot-matrix across all 4 phases and becomes static under prefers-reduced-motion', () => {
      const phases: DotMatrixPhase[] = ['thinking', 'running', 'waiting', 'degraded'];
      for (const phase of phases) {
        const { unmount } = render(<DotMatrixPhaseIndicator phase={phase} />);
        const svg = screen.getByTestId('dot-matrix-indicator');
        expect(svg.getAttribute('width')).toBe('14');
        expect(svg.getAttribute('height')).toBe('14');
        expect(svg.getAttribute('data-phase')).toBe(phase);
        expect(svg.getAttribute('data-static')).toBe('false');
        expect(svg.querySelectorAll('rect')).toHaveLength(25);
        unmount();
      }

      reducedMotionMatches = true;
      render(<DotMatrixPhaseIndicator phase="running" />);
      const staticSvg = screen.getByTestId('dot-matrix-indicator');
      expect(staticSvg.getAttribute('data-static')).toBe('true');
      expect(staticSvg.querySelectorAll('rect')).toHaveLength(25);
    });

    it('expands smoothly into grouped tool rows and invokes onSelectToolCall', () => {
      const onSelectToolCall = vi.fn();
      expect(deriveDotMatrixPhase(SAMPLE_CALLS)).toBe('degraded');

      render(
        wrap(
          <TurnToolGroupCard
            calls={SAMPLE_CALLS}
            onSelectToolCall={onSelectToolCall}
          />,
        ),
      );

      const card = screen.getByTestId('turn-tool-group-card');
      expect(card.getAttribute('data-phase')).toBe('degraded');
      expect(card.getAttribute('data-expanded')).toBe('false');
      expect(screen.getByTestId('turn-tool-group-summary').textContent).toBe(
        'Searched 3 KB docs, ran 2 commands · 2.4s · 1 failed',
      );
      expect(screen.queryByTestId('turn-tool-group-body')).toBeNull();

      // Click summary trigger to expand
      const trigger = screen.getByTestId('turn-tool-group-trigger');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(trigger);

      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      expect(card.getAttribute('data-expanded')).toBe('true');
      const body = screen.getByTestId('turn-tool-group-body');
      expect(within(body).getByTestId('turn-tool-row-c1')).toBeTruthy();
      expect(within(body).getByTestId('turn-tool-row-c5').textContent).toContain(
        'release: not found',
      );

      // Selecting an individual row fires callback with original call item
      fireEvent.click(within(body).getByTestId('turn-tool-row-c5'));
      expect(onSelectToolCall).toHaveBeenCalledTimes(1);
      expect(onSelectToolCall).toHaveBeenCalledWith(SAMPLE_CALLS[4]);

      // Collapse back
      fireEvent.click(trigger);
      expect(screen.queryByTestId('turn-tool-group-body')).toBeNull();
    });
  });

  // ── 3. WorkbenchConnectionBanner ────────────────────────────────────────────
  describe('WorkbenchConnectionBanner', () => {
    it('renders zero-height hidden slot with no visible chrome when initially live', () => {
      render(wrap(<WorkbenchConnectionBanner state="live" />));
      const slot = screen.getByTestId('workbench-connection-banner');
      expect(slot.getAttribute('data-state')).toBe('live');
      expect(slot.getAttribute('data-visible')).toBe('false');
      expect(slot.className).toContain('acf-w57-conn-slot--hidden');
      expect(screen.queryByTestId('workbench-connection-resumed-pill')).toBeNull();
      expect(screen.queryByTestId('workbench-connection-reconnect-btn')).toBeNull();
    });

    it('shows attempt count and [Reconnect] button in connecting/reconnecting and degraded info in polling', () => {
      const onReconnect = vi.fn();
      const { rerender } = render(
        wrap(
          <WorkbenchConnectionBanner
            state="reconnecting"
            attempt={3}
            onReconnect={onReconnect}
          />,
        ),
      );

      expect(screen.getByTestId('workbench-connection-title').textContent).toContain(
        'Reconnecting',
      );
      expect(screen.getByTestId('workbench-connection-attempt').textContent).toBe(
        'Attempt 3',
      );
      fireEvent.click(screen.getByTestId('workbench-connection-reconnect-btn'));
      expect(onReconnect).toHaveBeenCalledTimes(1);

      rerender(
        wrap(
          <WorkbenchConnectionBanner
            state="polling"
            pollIntervalMs={5000}
            onReconnect={onReconnect}
          />,
        ),
      );
      expect(screen.getByTestId('workbench-connection-title').textContent).toContain(
        'Degraded polling',
      );
      expect(screen.getByTestId('workbench-connection-polling-meta').textContent).toContain(
        'every 5s',
      );
      fireEvent.click(screen.getByTestId('workbench-connection-reconnect-btn'));
      expect(onReconnect).toHaveBeenCalledTimes(2);
    });

    it('shows auto-dismissing 2s "Stream resumed" pill upon recovering to live and cancels if dropped again', () => {
      vi.useFakeTimers();
      const { rerender } = render(
        wrap(<WorkbenchConnectionBanner state="reconnecting" attempt={2} />),
      );

      // Recover to live -> "Stream resumed" confirmation pill appears inside zero-height overlay slot
      rerender(wrap(<WorkbenchConnectionBanner state="live" />));
      const slot = screen.getByTestId('workbench-connection-banner');
      expect(slot.className).toContain('acf-w57-conn-slot--resumed');
      expect(slot.getAttribute('data-visible')).toBe('resumed');
      expect(screen.getByTestId('workbench-connection-resumed-pill').textContent).toContain(
        'Stream resumed',
      );

      // Still visible before 2000ms
      act(() => {
        vi.advanceTimersByTime(DEFAULT_STREAM_RESUMED_MS - 100);
      });
      expect(screen.getByTestId('workbench-connection-resumed-pill')).toBeTruthy();

      // Auto-dismisses at 2000ms back to hidden zero-height state
      act(() => {
        vi.advanceTimersByTime(150);
      });
      expect(screen.queryByTestId('workbench-connection-resumed-pill')).toBeNull();
      expect(slot.getAttribute('data-visible')).toBe('false');
      expect(slot.className).toContain('acf-w57-conn-slot--hidden');

      // Dropping out of live cancels resumed pill immediately
      rerender(wrap(<WorkbenchConnectionBanner state="polling" />));
      rerender(wrap(<WorkbenchConnectionBanner state="live" />));
      expect(screen.getByTestId('workbench-connection-resumed-pill')).toBeTruthy();
      rerender(wrap(<WorkbenchConnectionBanner state="connecting" attempt={1} />));
      expect(screen.queryByTestId('workbench-connection-resumed-pill')).toBeNull();
    });

    it('renders localized ZH labels cleanly', async () => {
      await setLanguage('zh');
      const { rerender } = render(
        wrap(<WorkbenchConnectionBanner state="reconnecting" attempt={2} />),
      );
      expect(screen.getByTestId('workbench-connection-attempt').textContent).toBe('第 2 次尝试');
      expect(screen.getByTestId('workbench-connection-reconnect-btn').textContent).toContain(
        '立即重连',
      );
      rerender(wrap(<WorkbenchConnectionBanner state="live" />));
      expect(screen.getByTestId('workbench-connection-resumed-pill').textContent).toContain(
        '实时流已恢复',
      );
    });
  });

  // ── 4. TurnFollowUpChips ────────────────────────────────────────────────────
  describe('TurnFollowUpChips', () => {
    it('derives zero-LLM contextual chips accurately across all turn signals', () => {
      expect(
        deriveTurnFollowUpChips({
          hasFailedTool: false,
          hasArtifactOrCode: false,
          contextUtilizationPct: 42,
          hasApprovalBlocked: false,
        }),
      ).toEqual([]);

      const all = deriveTurnFollowUpChips({
        hasFailedTool: true,
        hasArtifactOrCode: true,
        contextUtilizationPct: 86,
        hasApprovalBlocked: true,
      });
      expect(all.map((c) => c.id)).toEqual([
        'review_blocked_approval',
        'diagnose_failed_tool',
        'open_live_canvas',
        'crystallize_sop',
        'preview_compaction',
      ]);
      expect(all.map((c) => c.label.en)).toEqual([
        'Review pending approval',
        'Diagnose failed tool',
        'Open Live Canvas',
        'Crystallize as SOP',
        'Preview Compaction',
      ]);
      expect(all[4].badge).toBe('86%');

      // Threshold boundary: 74% does not trigger compaction, 75% triggers it.
      expect(
        deriveTurnFollowUpChips({ contextUtilizationPct: DEFAULT_COMPACTION_THRESHOLD_PCT - 1 }),
      ).toEqual([]);
      expect(
        deriveTurnFollowUpChips({ contextUtilizationPct: DEFAULT_COMPACTION_THRESHOLD_PCT }),
      ).toHaveLength(1);
    });

    it('renders horizontally scrollable chips, fires onAction(chip), supports Arrow navigation, and hides when empty', async () => {
      const onAction = vi.fn();
      const { rerender } = render(
        wrap(
          <TurnFollowUpChips
            hasFailedTool={false}
            hasArtifactOrCode={false}
            contextUtilizationPct={20}
            hasApprovalBlocked={false}
            onAction={onAction}
          />,
        ),
      );
      expect(screen.queryByTestId('turn-followup-chips')).toBeNull();

      rerender(
        wrap(
          <TurnFollowUpChips
            hasFailedTool={true}
            hasArtifactOrCode={true}
            contextUtilizationPct={92}
            hasApprovalBlocked={false}
            onAction={onAction}
          />,
        ),
      );

      const bar = screen.getByTestId('turn-followup-chips');
      expect(bar).toBeTruthy();

      const diagnoseBtn = screen.getByTestId('turn-followup-chip-diagnose_failed_tool');
      const canvasBtn = screen.getByTestId('turn-followup-chip-open_live_canvas');
      const sopBtn = screen.getByTestId('turn-followup-chip-crystallize_sop');
      const compactBtn = screen.getByTestId('turn-followup-chip-preview_compaction');

      expect(diagnoseBtn.textContent).toContain('Diagnose failed tool');
      expect(canvasBtn.textContent).toContain('Open Live Canvas');
      expect(sopBtn.textContent).toContain('Crystallize as SOP');
      expect(compactBtn.textContent).toContain('Preview Compaction');
      expect(screen.getByTestId('turn-followup-chip-badge-preview_compaction').textContent).toBe(
        '92%',
      );
      expect(compactBtn.getAttribute('data-tone')).toBe('danger');

      fireEvent.click(diagnoseBtn);
      expect(onAction).toHaveBeenCalledTimes(1);
      expect(onAction.mock.calls[0][0].id).toBe('diagnose_failed_tool');

      // Keyboard roving focus with ArrowRight / ArrowLeft
      diagnoseBtn.focus();
      fireEvent.keyDown(diagnoseBtn, { key: 'ArrowRight' });
      expect(document.activeElement).toBe(canvasBtn);
      fireEvent.keyDown(canvasBtn, { key: 'ArrowLeft' });
      expect(document.activeElement).toBe(diagnoseBtn);

      // Localized ZH labels
      await act(async () => {
        await setLanguage('zh');
      });
      rerender(
        wrap(
          <TurnFollowUpChips
            hasFailedTool={true}
            hasArtifactOrCode={true}
            contextUtilizationPct={82}
            onAction={onAction}
          />,
        ),
      );
      expect(
        screen.getByTestId('turn-followup-chip-diagnose_failed_tool').textContent,
      ).toContain('诊断失败工具');
      expect(
        screen.getByTestId('turn-followup-chip-crystallize_sop').textContent,
      ).toContain('沉淀为 SOP');
    });
  });

  // ── 5. Design System, GPU-Only Motion & Guardrails Static Audit ─────────────
  describe('CSS Design System, Reduced-Motion & Transition Guardrails', () => {
    const cssPath = resolve(__dirname, './workbench-streaming-wave57.css');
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
        const propDecls = decls.filter(
          (d) => d.prop.toLowerCase() === 'transition-property',
        );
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

    it('restricts all @keyframes to GPU-only transform/opacity and dot-matrix keyframes strictly to opacity', () => {
      const root = parse(cssSource, { from: cssPath });
      const nonGpuProps: string[] = [];
      const dotNonOpacityProps: string[] = [];

      root.walkAtRules('keyframes', (atRule) => {
        const isDot = atRule.params.startsWith('acf-w57-dot-');
        atRule.walkDecls((decl) => {
          const prop = decl.prop.toLowerCase();
          if (prop !== 'opacity' && prop !== 'transform') {
            nonGpuProps.push(`${atRule.params}:${prop}`);
          }
          if (isDot && prop !== 'opacity') {
            dotNonOpacityProps.push(`${atRule.params}:${prop}`);
          }
        });
      });

      expect(nonGpuProps).toEqual([]);
      expect(dotNonOpacityProps).toEqual([]);
    });

    it('supports light and dark themes via --acf-* tokens and enforces prefers-reduced-motion downgrade', () => {
      expect(cssSource).toContain(':root');
      expect(cssSource).toContain("html[data-theme='dark']");
      expect(cssSource).toContain('var(--acf-');
      expect(cssSource).toContain('@media (prefers-reduced-motion: reduce)');
      expect(cssSource).toContain('.acf-w57-dotmatrix-cell');
      expect(cssSource).toContain('.acf-w57-conn-slot--hidden');
    });
  });
});
