/**
 * Wave 55 FE-7 tests:
 *  - `SubSessionPeekSteerDrawer`: header metadata (role, 5-state status pill,
 *    elapsed timer, model/tokens, Open Full Session), live step feed with
 *    auto-follow toggle & collapsible tool-call summaries, mid-flight steer
 *    composer (Cmd/Ctrl+Enter, quick-steer presets, error preservation, Stop/Cancel,
 *    terminal state), existing workbench/subagent adapters, ZH/EN parity.
 *  - `GoalIslandPill`: collapsed translucent pill (status dot, title, milestone
 *    fraction, active snippet, budget badge), expanded popover (milestone checklist,
 *    blocker/approval CTA, Pause/Resume/Stop, Open Goal Detail), keyboard support
 *    (Enter/Space expand, Escape collapse + focus restore), aria-expanded &
 *    aria-live="polite", `goalIslandFromGoalDetail` adapter, ZH/EN parity.
 *  - Static CSS guardrail audit for `subsession-goal-ux.css`: zero `transition: all`,
 *    explicit non-layout `transition-property`, GPU-only keyframes (`transform`/`opacity`),
 *    paired light/dark `--acf-*` tokens (including `--acf-color-link` / `--acf-color-focus-ring`),
 *    and `@media (prefers-reduced-motion: reduce)` fallback.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import type { SubagentTreeNode } from '../../api/memoryAssetBridge';
import type { GoalDetail } from '../../pages/employee-goals/types';
import type { WorkbenchSessionDetail } from '../../pages/workbench/types-public';
import {
  SubSessionPeekSteerDrawer,
  normalizeSubSessionStatus,
  subSessionFromDetail,
  subSessionFromTreeNode,
  type SubSessionPeekData,
} from './SubSessionPeekSteerDrawer';
import {
  GoalIslandPill,
  goalIslandFromGoalDetail,
  type GoalIslandData,
} from './GoalIslandPill';

function makeSubSession(overrides: Partial<SubSessionPeekData> = {}): SubSessionPeekData {
  return {
    subSessionId: 'sub-session-9f8a7b6c5d4e',
    parentSessionId: 'parent-session-001',
    title: 'Investigate auth token latency spike',
    role: 'Diagnostics Agent',
    status: 'running',
    startedAt: new Date(Date.now() - 42_000).toISOString(),
    model: 'claude-sonnet-4',
    tokens: { input: 1800, output: 2400, total: 4200 },
    steps: [
      {
        id: 's1',
        seq: 1,
        role: 'assistant',
        content: 'Inspecting JWT verifier cache hit rate across worker nodes.',
        createdAt: new Date(Date.now() - 25_000).toISOString(),
        toolCall: {
          id: 'tc-1',
          toolName: 'metrics.query_latency',
          status: 'done',
          durationMs: 420,
          argsPreview: '{"service":"auth-gateway","window":"15m"}',
          outputPreview: 'p99=812ms, cacheMissRate=34%',
        },
      },
      {
        id: 's2',
        seq: 2,
        role: 'assistant',
        content: 'Checking Redis connection pool saturation.',
        createdAt: new Date(Date.now() - 8_000).toISOString(),
        toolCall: {
          id: 'tc-2',
          toolName: 'redis.inspect_pool',
          status: 'failed',
          durationMs: 1200,
          argsPreview: '{"cluster":"auth-cache"}',
          errorSummary: 'ETIMEDOUT waiting for pool slot',
        },
      },
    ],
    ...overrides,
  };
}

function makeGoal(overrides: Partial<GoalIslandData> = {}): GoalIslandData {
  return {
    id: 'goal-overnight-01',
    title: 'Overnight Regression Triage & Patch',
    status: 'active',
    priority: 'high',
    activeStepSnippet: 'Running integration suite on auth-worker',
    budget: {
      remainingLabel: '2h 15m left',
    },
    updatedAt: new Date(Date.now() - 120_000).toISOString(),
    milestones: [
      { id: 'm1', title: 'Collect failing CI logs', status: 'done' },
      { id: 'm2', title: 'Reproduce race locally', status: 'done' },
      { id: 'm3', title: 'Draft minimal fix', status: 'done' },
      { id: 'm4', title: 'Run integration suite', status: 'in_progress', note: 'Shard 2/4 active' },
      { id: 'm5', title: 'Verify dark mode contrast', status: 'pending' },
      { id: 'm6', title: 'Skip legacy IE polyfill', status: 'skipped' },
      { id: 'm7', title: 'Publish morning summary', status: 'pending' },
    ],
    ...overrides,
  };
}

describe('SubSessionPeekSteerDrawer (Wave 55 FE-7)', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    setLanguage('zh');
  });

  it('renders header metadata, 5 normalized status pills, elapsed timer, model/tokens, and Open Full Session link', () => {
    const onOpenFullSession = vi.fn();
    const { rerender } = render(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={makeSubSession()}
        onOpenFullSession={onOpenFullSession}
      />,
    );

    expect(screen.getByText('Investigate auth token latency spike')).toBeTruthy();
    expect(screen.getByTestId('subpeek-role-badge').textContent).toContain('Diagnostics Agent');

    const pill = screen.getByTestId('subpeek-status-pill');
    expect(pill.getAttribute('data-status')).toBe('running');
    expect(pill.textContent).toContain('Running');

    expect(screen.getByTestId('subpeek-elapsed-timer')).toBeTruthy();
    const modelTokens = screen.getByTestId('subpeek-model-tokens');
    expect(modelTokens.textContent).toContain('claude-sonnet-4');
    expect(modelTokens.textContent).toContain('4.2k tok');

    fireEvent.click(screen.getByTestId('subpeek-open-full-session'));
    expect(onOpenFullSession).toHaveBeenCalledWith('sub-session-9f8a7b6c5d4e');

    // Verify remaining 4 canonical statuses + backend alias normalization
    const statusChecks: Array<[string, string, string]> = [
      ['waiting_input', 'waiting', 'Waiting'],
      ['budget_exceeded', 'blocked', 'Blocked'],
      ['succeeded', 'done', 'Done'],
      ['aborted', 'failed', 'Failed'],
    ];

    for (const [raw, expectedNorm, expectedLabel] of statusChecks) {
      rerender(
        <SubSessionPeekSteerDrawer
          open
          getContainer={false}
          onClose={vi.fn()}
          subSession={makeSubSession({ status: raw })}
        />,
      );
      const updatedPill = screen.getByTestId('subpeek-status-pill');
      expect(updatedPill.getAttribute('data-status')).toBe(expectedNorm);
      expect(updatedPill.textContent).toContain(expectedLabel);
    }
  });

  it('renders live step feed, toggles auto-follow, and expands/collapses tool-call summaries', () => {
    render(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={makeSubSession()}
      />,
    );

    expect(screen.getByTestId('subpeek-step-1')).toBeTruthy();
    expect(screen.getByTestId('subpeek-step-2')).toBeTruthy();

    // Auto-follow toggle starts active
    const followToggle = screen.getByTestId('subpeek-autofollow-toggle');
    expect(followToggle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(followToggle);
    expect(followToggle.getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByTestId('subpeek-jump-latest')).toBeTruthy();

    // Jump to latest re-enables auto-follow
    fireEvent.click(screen.getByTestId('subpeek-jump-latest'));
    expect(followToggle.getAttribute('aria-pressed')).toBe('true');

    // Tool call summaries start collapsed and expand on click
    const tool1Card = screen.getByTestId('subpeek-tool-tc-1');
    const tool1Btn = tool1Card.querySelector('button')!;
    expect(tool1Btn.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/p99=812ms/)).toBeNull();

    fireEvent.click(tool1Btn);
    expect(tool1Btn.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByText(/p99=812ms/)).toBeTruthy();

    // Expand-all button reveals failed tool error summary too
    fireEvent.click(screen.getByTestId('subpeek-toggle-all-tools'));
    expect(screen.getByText(/ETIMEDOUT waiting for pool slot/)).toBeTruthy();
  });

  it('applies quick-steer presets, submits mid-flight steer via Cmd+Enter & Ctrl+Enter, and handles Stop/Cancel', async () => {
    const onSteer = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn().mockResolvedValue(undefined);

    render(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={makeSubSession()}
        onSteer={onSteer}
        onCancel={onCancel}
      />,
    );

    // Quick-steer presets present with expected labels
    const presetRoot = screen.getByTestId('subpeek-preset-prioritize-root-cause');
    const presetPause = screen.getByTestId('subpeek-preset-pause-and-report');
    const presetWrap = screen.getByTestId('subpeek-preset-wrap-up-summarize');
    expect(presetRoot.textContent).toContain('Prioritize root cause');
    expect(presetPause.textContent).toContain('Pause and report progress');
    expect(presetWrap.textContent).toContain('Wrap up & summarize');

    // Clicking preset populates textarea and focuses it
    fireEvent.click(presetRoot);
    const textarea = screen.getByTestId('subpeek-steer-input') as HTMLTextAreaElement;
    expect(textarea.value).toContain('Prioritize root cause');

    // Cmd+Enter dispatches onSteer and clears draft
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    });

    await waitFor(() => {
      expect(onSteer).toHaveBeenCalledTimes(1);
    });
    expect(onSteer).toHaveBeenCalledWith(
      'sub-session-9f8a7b6c5d4e',
      expect.stringContaining('Prioritize root cause'),
    );
    expect(textarea.value).toBe('');
    expect(screen.getByTestId('subpeek-feedback').textContent).toContain('Mid-flight steer instruction sent.');

    // Ctrl+Enter also dispatches onSteer
    fireEvent.change(textarea, { target: { value: '  Check pool timeout config  ' } });
    await act(async () => {
      fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });
    });
    await waitFor(() => {
      expect(onSteer).toHaveBeenCalledTimes(2);
    });
    expect(onSteer).toHaveBeenLastCalledWith(
      'sub-session-9f8a7b6c5d4e',
      'Check pool timeout config',
    );

    // Stop / Cancel button dispatches onCancel
    await act(async () => {
      fireEvent.click(screen.getByTestId('subpeek-cancel-btn'));
    });
    await waitFor(() => {
      expect(onCancel).toHaveBeenCalledWith('sub-session-9f8a7b6c5d4e');
    });
  });

  it('preserves draft text and surfaces inline error when onSteer rejects, and locks composer on terminal sessions', async () => {
    const onSteer = vi.fn().mockRejectedValue(new Error('Sub-agent mailbox busy'));
    const { rerender } = render(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={makeSubSession()}
        onSteer={onSteer}
      />,
    );

    const textarea = screen.getByTestId('subpeek-steer-input') as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'Focus on shard 2 only' } });
    await act(async () => {
      fireEvent.click(screen.getByTestId('subpeek-steer-send-btn'));
    });

    await waitFor(() => {
      expect(screen.getByTestId('subpeek-feedback').getAttribute('data-tone')).toBe('error');
    });
    expect(screen.getByTestId('subpeek-feedback').textContent).toContain('Sub-agent mailbox busy');
    expect(textarea.value).toBe('Focus on shard 2 only');

    // Terminal session shows terminal note instead of steer controls
    rerender(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={makeSubSession({ status: 'done' })}
        onSteer={onSteer}
      />,
    );
    expect(screen.queryByTestId('subpeek-steer-input')).toBeNull();
    expect(screen.getByTestId('subpeek-terminal-note')).toBeTruthy();
  });

  it('maps SubagentTreeNode and WorkbenchSessionDetail via exported adapters and supports ZH labels', () => {
    const node: SubagentTreeNode = {
      sessionId: 'child-123',
      parentSessionId: 'root-001',
      depth: 1,
      status: 'waiting_input',
      kind: 'researcher',
      title: 'Audit SQL queries',
      summary: null,
      errorMessage: null,
      totalSteps: 2,
      totalToolCalls: 1,
      totalTokensIn: 500,
      totalTokensOut: 700,
      waitingFor: 'Approve read-only prod replica query',
      announceMode: 'barrier',
      batchId: 'b1',
      announcedAt: null,
      announceState: 'pending',
      durationMs: 18_500,
      startedAt: '2026-12-27T01:00:00.000Z',
      finishedAt: null,
      createdAt: '2026-12-27T01:00:00.000Z',
      subagentTimeoutAt: null,
      children: [],
    };
    const detail: WorkbenchSessionDetail = {
      sessionId: 'child-123',
      title: 'Audit SQL queries',
      kind: 'chat',
      status: 'waiting_input',
      steps: [{ seq: 1, role: 'assistant', content: 'Found slow index scan.' }],
      toolCalls: [{ id: 't1', toolName: 'sql.explain', status: 'done', outputPreview: 'Seq Scan' }],
      approvalItems: [],
      artifacts: [],
      usage: { input: 500, output: 700, total: 1200 },
    };

    const adaptedFromTree = subSessionFromTreeNode(node, detail);
    expect(adaptedFromTree.status).toBe('waiting');
    expect(adaptedFromTree.tokens?.total).toBe(1200);
    expect(adaptedFromTree.steps).toHaveLength(1);
    expect(adaptedFromTree.toolCalls).toHaveLength(1);

    const adaptedFromDetail = subSessionFromDetail(detail);
    expect(adaptedFromDetail.subSessionId).toBe('child-123');
    expect(normalizeSubSessionStatus('paused')).toBe('blocked');

    setLanguage('zh');
    render(
      <SubSessionPeekSteerDrawer
        open
        getContainer={false}
        onClose={vi.fn()}
        subSession={adaptedFromTree}
      />,
    );
    expect(screen.getByTestId('subpeek-status-pill').textContent).toContain('等待中');
    expect(screen.getByTestId('subpeek-waiting-banner').textContent).toContain(
      'Approve read-only prod replica query',
    );
  });
});

describe('GoalIslandPill (Wave 55 FE-7)', () => {
  beforeEach(() => {
    setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    setLanguage('zh');
  });

  it('renders collapsed translucent pill with status dot, fraction, snippet, budget, and aria-live="polite"', () => {
    render(<GoalIslandPill goal={makeGoal()} placement="bottom-right" dockMode="absolute" />);

    const anchor = screen.getByTestId('goal-island-anchor');
    expect(anchor.getAttribute('data-placement')).toBe('bottom-right');
    expect(anchor.getAttribute('data-dock')).toBe('absolute');

    const pill = screen.getByTestId('goal-island-pill');
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByTestId('goal-island-status-dot').getAttribute('data-pulsing')).toBe('true');
    expect(screen.getByTestId('goal-island-fraction').textContent).toBe('3/7 milestones');
    expect(screen.getByTestId('goal-island-snippet').textContent).toContain(
      'Running integration suite on auth-worker',
    );
    expect(screen.getByTestId('goal-island-budget').textContent).toContain('2h 15m left');

    const liveRegion = screen.getByTestId('goal-island-live-region');
    expect(liveRegion.getAttribute('aria-live')).toBe('polite');
    expect(liveRegion.textContent).toContain('3 of 7 milestones complete');
    expect(screen.queryByTestId('goal-island-popover')).toBeNull();
  });

  it('supports full keyboard expand/collapse (Enter, Space, Escape) and restores focus to trigger', async () => {
    render(<GoalIslandPill goal={makeGoal()} />);

    const pill = screen.getByTestId('goal-island-pill');
    pill.focus();

    // Enter expands popover
    fireEvent.keyDown(pill, { key: 'Enter' });
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('goal-island-popover')).toBeTruthy();

    // Escape collapses popover and returns focus to trigger
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(pill.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByTestId('goal-island-popover')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(pill);
    });

    // Space also expands popover
    fireEvent.keyDown(pill, { key: ' ' });
    expect(pill.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByTestId('goal-island-popover')).toBeTruthy();
  });

  it('renders milestone checklist, blocker/approval CTA, Pause/Resume/Stop controls, and Open Goal Detail link', async () => {
    const onPause = vi.fn().mockResolvedValue(undefined);
    const onResume = vi.fn().mockResolvedValue(undefined);
    const onStop = vi.fn().mockResolvedValue(undefined);
    const onResolveBlocker = vi.fn().mockResolvedValue(undefined);
    const onOpenDetail = vi.fn();

    const waitingGoal = makeGoal({
      status: 'waiting_user',
      blocker: {
        summary: 'Approval required to deploy hotfix to staging cluster',
        kind: 'approval',
        approvalKey: 'apr-8821',
      },
    });

    const { rerender } = render(
      <GoalIslandPill
        goal={waitingGoal}
        defaultExpanded
        onPause={onPause}
        onResume={onResume}
        onStop={onStop}
        onResolveBlocker={onResolveBlocker}
        onOpenDetail={onOpenDetail}
      />,
    );

    // Checklist renders all 7 milestones with status attributes
    expect(screen.getByTestId('goal-island-milestone-m1').getAttribute('data-status')).toBe('done');
    expect(screen.getByTestId('goal-island-milestone-m4').getAttribute('data-status')).toBe('in_progress');
    expect(screen.getByTestId('goal-island-milestone-m5').getAttribute('data-status')).toBe('pending');
    expect(screen.getByTestId('goal-island-milestone-m6').getAttribute('data-status')).toBe('skipped');

    // Blocker CTA
    expect(screen.getByTestId('goal-island-blocker').textContent).toContain(
      'Approval required to deploy hotfix to staging cluster',
    );
    await act(async () => {
      fireEvent.click(screen.getByTestId('goal-island-blocker-cta'));
    });
    expect(onResolveBlocker).toHaveBeenCalledWith('goal-overnight-01', waitingGoal.blocker);

    // Pause, Resume, Stop, and Open Goal Detail
    await act(async () => {
      fireEvent.click(screen.getByTestId('goal-island-pause-btn'));
    });
    expect(onPause).toHaveBeenCalledWith('goal-overnight-01');

    await act(async () => {
      fireEvent.click(screen.getByTestId('goal-island-resume-btn'));
    });
    expect(onResume).toHaveBeenCalledWith('goal-overnight-01');

    await act(async () => {
      fireEvent.click(screen.getByTestId('goal-island-stop-btn'));
    });
    expect(onStop).toHaveBeenCalledWith('goal-overnight-01');

    fireEvent.click(screen.getByTestId('goal-island-open-detail'));
    expect(onOpenDetail).toHaveBeenCalledWith('goal-overnight-01');

    // Paused state hides Pause and keeps Resume + Stop
    rerender(
      <GoalIslandPill
        goal={makeGoal({ status: 'paused' })}
        defaultExpanded
        onPause={onPause}
        onResume={onResume}
        onStop={onStop}
      />,
    );
    expect(screen.queryByTestId('goal-island-pause-btn')).toBeNull();
    expect(screen.getByTestId('goal-island-resume-btn')).toBeTruthy();
    expect(screen.getByTestId('goal-island-stop-btn')).toBeTruthy();
  });

  it('adapts GoalDetail via goalIslandFromGoalDetail and renders ZH labels cleanly', () => {
    const detail: GoalDetail = {
      id: 'g-42',
      employeeId: 'emp-1',
      title: '每日对账巡检',
      objective: '核对昨日全部账单差异',
      status: 'active',
      priority: 'urgent',
      progress: 50,
      dueAt: '2026-12-28T00:00:00.000Z',
      latestSummary: '已完成 1/2',
      creatorName: 'Ops',
      completedAt: null,
      createdAt: '2026-12-27T00:00:00.000Z',
      updatedAt: '2026-12-27T02:00:00.000Z',
      suggestComplete: false,
      milestones: [
        {
          id: 'ms-2',
          goalId: 'g-42',
          title: '生成对账单',
          status: 'in_progress',
          position: 2,
          dueAt: null,
          note: null,
          completedAt: null,
        },
        {
          id: 'ms-1',
          goalId: 'g-42',
          title: '拉取流水',
          status: 'done',
          position: 1,
          dueAt: null,
          note: null,
          completedAt: '2026-12-27T01:00:00.000Z',
        },
      ],
    };

    const adapted = goalIslandFromGoalDetail(detail);
    expect(adapted.milestones.map((m) => m.id)).toEqual(['ms-1', 'ms-2']);
    expect(adapted.activeStepSnippet).toBe('生成对账单');

    setLanguage('zh');
    render(<GoalIslandPill goal={adapted} />);
    expect(screen.getByTestId('goal-island-fraction').textContent).toBe('1/2 里程碑');
    expect(screen.getByTestId('goal-island-snippet').textContent).toBe('生成对账单');
  });
});

describe('subsession-goal-ux.css static guardrail audit', () => {
  const cssPath = join(__dirname, 'subsession-goal-ux.css');
  const cssText = readFileSync(cssPath, 'utf-8');
  const root = parse(cssText, { from: cssPath });

  const LAYOUT_PROP_RE =
    /^(all|left$|right$|top$|bottom$|inset($|-)|width$|height$|inline-size$|block-size$|min-|max-|margin|padding|flex|grid)/;
  const GPU_KEYFRAME_PROPS = new Set(['transform', 'opacity']);
  const TIMING_PROPS = new Set([
    'transition-duration',
    'transition-timing-function',
    'transition-delay',
  ]);

  function isMotionKillValue(value: string): boolean {
    return value.split(',').every((raw) => {
      const v = raw.trim().toLowerCase();
      if (v === '0' || v === '0s' || v === '0ms') return true;
      const m = /^(\d*\.?\d+)(ms|s)$/.exec(v);
      if (!m) return false;
      const ms = m[2] === 's' ? Number(m[1]) * 1000 : Number(m[1]);
      return ms <= 0.01;
    });
  }

  it('contains zero `transition: all` and declares explicit non-layout transition-property on every animated rule', () => {
    const offenders: string[] = [];

    root.walkRules((rule) => {
      const decls = rule.nodes.filter(
        (node): node is Declaration => node.type === 'decl',
      );
      for (const d of decls) {
        if (d.prop.toLowerCase() === 'transition' && /\ball\b/i.test(d.value)) {
          offenders.push(`${rule.selector}: transition: ${d.value}`);
        }
        if (d.prop.toLowerCase() === 'transition-property') {
          for (const prop of d.value.split(',').map((s) => s.trim().toLowerCase())) {
            if (LAYOUT_PROP_RE.test(prop)) {
              offenders.push(`${rule.selector}: forbidden transition-property "${prop}"`);
            }
          }
        }
      }

      const timingDecls = decls.filter((d) => TIMING_PROPS.has(d.prop.toLowerCase()));
      if (timingDecls.length > 0) {
        const hasExplicitProp = decls.some(
          (d) => d.prop.toLowerCase() === 'transition-property',
        );
        const isKill = timingDecls.every((d) => isMotionKillValue(d.value));
        if (!hasExplicitProp && !isKill) {
          offenders.push(`${rule.selector}: timing without transition-property`);
        }
      }
    });

    expect(offenders).toEqual([]);
  });

  it('animates ONLY GPU-composited properties (transform, opacity) inside @keyframes', () => {
    const nonGpuProps: string[] = [];
    let keyframeCount = 0;

    root.walkAtRules('keyframes', (atRule) => {
      keyframeCount += 1;
      atRule.walkDecls((decl) => {
        if (!GPU_KEYFRAME_PROPS.has(decl.prop.toLowerCase())) {
          nonGpuProps.push(`${atRule.params}: ${decl.prop}`);
        }
      });
    });

    expect(keyframeCount).toBeGreaterThanOrEqual(3);
    expect(nonGpuProps).toEqual([]);
  });

  it('defines paired light/dark --acf-* tokens (with --acf-color-link & --acf-color-focus-ring) and prefers-reduced-motion fallback', () => {
    expect(cssText).toContain(':root');
    expect(cssText).toContain("html[data-theme='dark']");
    expect(cssText).toContain('var(--acf-color-link');
    expect(cssText).toContain('var(--acf-color-focus-ring');
    expect(cssText).toContain('@media (prefers-reduced-motion: reduce)');
  });
});
