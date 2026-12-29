// @vitest-environment jsdom
/**
 * UX-EXECUTION-DIFF-UI 单元测试（单测 / HTTP mock 级）。
 *
 * 覆盖：
 *  1. API 层契约：compare / compareLastSuccess 路由、参数与 AbortSignal 透传；
 *  2. 双模式自动拉取（compare-last-success 与 baseId/targetId 配对）及抽屉内自由切换基线 / 交换方向；
 *  3. 顶部回归诊断看板（状态迁移、退出码 + 137 OOM 提示、耗时变化趋势、执行器切换警告、根因线索卡）；
 *  4. 参数变更表 + 归一化日志 Diff（Unified/Split 切换、跳转首个分歧行平滑滚动、只看变更行、复制完整报告）；
 *  5. 无历史成功基线空态引导、错误态重试、中英双语切换与暗色主题零 AntD 弃用告警。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import {
  compareExecutionLastSuccess,
  compareExecutions,
  executionDiffApi,
  type ExecutionDiffResult,
  type ExecutionSummary,
} from '../api/executionDiff';
import { ExecutionDiffDrawer } from '../components/executions/ExecutionDiffDrawer';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
  },
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

// jsdom 缺失 antd 依赖的 ResizeObserver / matchMedia
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const mockGet = client.get as unknown as ReturnType<typeof vi.fn>;
const mockCopyText = copyText as unknown as ReturnType<typeof vi.fn>;

const TASK_ID = 'task-nightly-etl-001';
const BASE_ID = '11111111-1111-4111-8111-111111111111';
const TARGET_ID = '22222222-2222-4222-8222-222222222222';
const ALT_BASE_ID = '33333333-3333-4333-8333-333333333333';

function makeRegressionDiff(overrides?: Partial<ExecutionDiffResult>): ExecutionDiffResult {
  return {
    hasBaseline: true,
    base: {
      id: BASE_ID,
      taskId: TASK_ID,
      taskName: 'nightly-etl',
      status: 'success',
      exitCode: 0,
      duration: 10_000,
      executorId: 'exec-node-1',
      executorName: 'worker-alpha',
      startTime: '2026-12-26T02:00:00.000Z',
    },
    target: {
      id: TARGET_ID,
      taskId: TASK_ID,
      taskName: 'nightly-etl',
      status: 'failed',
      exitCode: 137,
      duration: 25_000,
      executorId: 'exec-node-2',
      executorName: 'worker-beta',
      startTime: '2026-12-26T03:00:00.000Z',
    },
    deltas: {
      durationDeltaMs: 15_000,
      durationDeltaPct: 150,
      statusChanged: true,
      exitCodeChanged: true,
      executorChanged: true,
      sameTask: true,
    },
    paramDiffs: [
      { key: 'batch_size', kind: 'changed', baseValue: 500, targetValue: 5000 },
      { key: 'enable_cache', kind: 'added', targetValue: true },
      { key: 'legacy_mode', kind: 'removed', baseValue: 'v1' },
    ],
    logDiff: {
      addedLines: 2,
      removedLines: 1,
      unchangedCount: 2,
      truncated: true,
      firstDivergence: {
        baseLine: 11,
        targetLine: 11,
        preview: 'FATAL: Out of memory (exit 137)',
      },
      hunks: [
        {
          baseStart: 10,
          targetStart: 10,
          lines: [
            { type: 'context', text: '[INFO] loading batch pipeline', baseLineNo: 10, targetLineNo: 10 },
            { type: 'remove', text: '[INFO] processed 500 rows cleanly', baseLineNo: 11 },
            { type: 'add', text: '[ERROR] allocation failed for 5000 rows', targetLineNo: 11 },
            { type: 'add', text: 'FATAL: Out of memory (exit 137)', targetLineNo: 12 },
            { type: 'context', text: '[INFO] cleanup finished', baseLineNo: 12, targetLineNo: 13 },
          ],
        },
      ],
    },
    summaryBullets: [
      {
        zh: '进程以退出码 137 异常终止，疑似容器内存溢出（OOM / SIGKILL）',
        en: 'Process terminated with exit code 137, indicating likely OOM / SIGKILL',
        severity: 'error',
      },
      {
        zh: '执行器由 worker-alpha 切换至 worker-beta',
        en: 'Executor switched from worker-alpha to worker-beta',
        severity: 'warn',
      },
      'Parameter batch_size increased 10x (500 -> 5000)',
    ],
    ...overrides,
  };
}

function makePairDiff(baseId: string, targetId: string): ExecutionDiffResult {
  const { base, target } = makeRegressionDiff();
  const runs = new Map<string, ExecutionSummary>([
    [BASE_ID, base!],
    [TARGET_ID, target],
    [ALT_BASE_ID, { ...target, id: ALT_BASE_ID, status: 'timeout', exitCode: 124 }],
  ]);
  const pairBase = runs.get(baseId);
  const pairTarget = runs.get(targetId);
  if (!pairBase || !pairTarget) throw new Error(`Unexpected comparison: ${baseId} → ${targetId}`);
  return { hasBaseline: true, base: pairBase, target: pairTarget };
}

function mockDiffRequests(deferredBaseline?: Promise<ExecutionDiffResult>) {
  mockGet.mockImplementation(async (path: string, options?: {
    params?: { baseId: string; targetId: string };
  }) => {
    if (path === '/tasks/executions/compare' && options?.params) {
      const { baseId, targetId } = options.params;
      return deferredBaseline && baseId === ALT_BASE_ID && targetId === TARGET_ID
        ? deferredBaseline
        : makePairDiff(baseId, targetId);
    }
    const lastSuccess = path.match(new RegExp(`^/tasks/${TASK_ID}/executions/([^/]+)/compare-last-success$`));
    if (lastSuccess) return makePairDiff(BASE_ID, lastSuccess[1]);
    throw new Error(`Unexpected diff request: ${path}`);
  });
}

describe('executionDiffApi contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('compareExecutions calls GET /tasks/executions/compare with baseId, targetId and signal', async () => {
    const payload = makeRegressionDiff();
    mockGet.mockResolvedValueOnce(payload);
    const ac = new AbortController();

    const res = await compareExecutions(BASE_ID, TARGET_ID, ac.signal);

    expect(res).toBe(payload);
    expect(mockGet).toHaveBeenCalledWith('/tasks/executions/compare', {
      params: { baseId: BASE_ID, targetId: TARGET_ID },
      signal: ac.signal,
    });
  });

  it('compareExecutionLastSuccess calls GET /tasks/:taskId/executions/:executionId/compare-last-success', async () => {
    const payload = makeRegressionDiff();
    mockGet.mockResolvedValueOnce(payload);
    const ac = new AbortController();

    const res = await compareExecutionLastSuccess('task/1', 'exec/2', ac.signal);

    expect(res).toBe(payload);
    expect(mockGet).toHaveBeenCalledWith(
      '/tasks/task%2F1/executions/exec%2F2/compare-last-success',
      { signal: ac.signal },
    );
  });

  it('executionDiffApi exposes compare and compareLastSuccess aliases', () => {
    expect(executionDiffApi.compare).toBe(compareExecutions);
    expect(executionDiffApi.compareLastSuccess).toBe(compareExecutionLastSuccess);
  });
});

describe('ExecutionDiffDrawer', () => {
  beforeEach(async () => {
    mockGet.mockReset();
    mockCopyText.mockReset();
    await setLanguage('zh');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('auto-fetches compare-last-success and renders diagnosis dashboard, clues, params and log diff', async () => {
    mockGet.mockResolvedValueOnce(makeRegressionDiff());

    render(
      <ExecutionDiffDrawer
        open
        onClose={() => {}}
        taskId={TASK_ID}
        targetExecutionId={TARGET_ID}
        taskName="nightly-etl"
      />,
    );

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        `/tasks/${TASK_ID}/executions/${TARGET_ID}/compare-last-success`,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });

    // 顶部诊断看板
    const statusCard = await screen.findByTestId('diff-metric-status');
    expect(within(statusCard).getByText('成功')).toBeTruthy();
    expect(within(statusCard).getByText('失败')).toBeTruthy();
    expect(within(statusCard).getByText('回归失败')).toBeTruthy();

    const exitCard = screen.getByTestId('diff-metric-exit-code');
    expect(within(exitCard).getByText('0')).toBeTruthy();
    expect(within(exitCard).getByText('137')).toBeTruthy();
    expect(within(exitCard).getByText(/SIGKILL/)).toBeTruthy();

    const durationCard = screen.getByTestId('diff-metric-duration');
    expect(within(durationCard).getByTestId('duration-trend-up')).toBeTruthy();
    expect(within(durationCard).getByText('+15.0s')).toBeTruthy();
    expect(within(durationCard).getByText('(+150%)')).toBeTruthy();

    const executorCard = screen.getByTestId('diff-metric-executor');
    expect(within(executorCard).getByText('执行器已切换')).toBeTruthy();
    expect(within(executorCard).getByText('worker-alpha')).toBeTruthy();
    expect(within(executorCard).getByText('worker-beta')).toBeTruthy();

    // 自动根因线索卡片
    const clueCards = screen.getAllByTestId('execution-diff-clue-card');
    expect(clueCards).toHaveLength(3);
    expect(clueCards[0].getAttribute('data-severity')).toBe('error');
    expect(clueCards[0].getAttribute('data-category')).toBe('oom');
    expect(clueCards[1].getAttribute('data-category')).toBe('executor');
    expect(clueCards[2].getAttribute('data-category')).toBe('params');

    // 参数变更表
    const paramsSection = screen.getByTestId('execution-diff-params-section');
    expect(within(paramsSection).getByText('batch_size')).toBeTruthy();
    expect(within(paramsSection).getByText('enable_cache')).toBeTruthy();
    expect(within(paramsSection).getByText('legacy_mode')).toBeTruthy();

    // 归一化日志 Diff 统计与首个分歧条
    expect(screen.getByTestId('log-diff-stat-added').textContent).toBe('+2');
    expect(screen.getByTestId('log-diff-stat-removed').textContent).toBe('-1');
    expect(screen.getByTestId('first-divergence-banner').textContent).toContain('Base L11 / Target L11');
  });

  it('supports pair mode, in-drawer baseline switching, switching back to last-success, and swapping', async () => {
    mockDiffRequests();

    render(
      <ExecutionDiffDrawer
        open
        onClose={() => {}}
        taskId={TASK_ID}
        baseExecutionId={BASE_ID}
        targetExecutionId={TARGET_ID}
      />,
    );

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/tasks/executions/compare',
        expect.objectContaining({
          params: { baseId: BASE_ID, targetId: TARGET_ID },
        }),
      );
    });
    await screen.findByTestId('execution-diff-kpi-grid');

    // 自由切换基线 ID
    const input = screen.getByTestId('baseline-id-input');
    fireEvent.change(input, { target: { value: ALT_BASE_ID } });
    fireEvent.click(screen.getByTestId('apply-baseline-btn'));

    const exitCard = await screen.findByTestId('diff-metric-exit-code');
    expect(within(exitCard).getByText('124')).toBeTruthy();
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/tasks/executions/compare',
        expect.objectContaining({
          params: { baseId: ALT_BASE_ID, targetId: TARGET_ID },
        }),
      );
    });
    // 一键交换基线与目标
    fireEvent.click(screen.getByTestId('swap-direction-btn'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/tasks/executions/compare',
        expect.objectContaining({
          params: { baseId: TARGET_ID, targetId: ALT_BASE_ID },
        }),
      );
    });

    // 切回自动对比上次成功
    fireEvent.click(screen.getByTestId('switch-last-success-btn'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        `/tasks/${TASK_ID}/executions/${TARGET_ID}/compare-last-success`,
        expect.objectContaining({ signal: expect.any(AbortSignal) }),
      );
    });
  });

  it('swaps the applied baseline while its comparison is pending and copies only the swapped result', async () => {
    let resolveBaseline!: (result: ExecutionDiffResult) => void;
    const pendingBaseline = new Promise<ExecutionDiffResult>((resolve) => { resolveBaseline = resolve; });
    mockDiffRequests(pendingBaseline);
    mockCopyText.mockResolvedValue(true);
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    render(
      <ExecutionDiffDrawer open onClose={() => {}} taskId={TASK_ID} targetExecutionId={TARGET_ID} />,
    );
    await screen.findByTestId('execution-diff-kpi-grid');

    fireEvent.change(screen.getByTestId('baseline-id-input'), { target: { value: ALT_BASE_ID } });
    fireEvent.click(screen.getByTestId('apply-baseline-btn'));
    await screen.findByTestId('execution-diff-loading');
    expect(mockGet).toHaveBeenLastCalledWith('/tasks/executions/compare', expect.objectContaining({
      params: { baseId: ALT_BASE_ID, targetId: TARGET_ID },
      signal: expect.any(AbortSignal),
    }));
    const pendingSignal = mockGet.mock.lastCall![1].signal as AbortSignal;
    expect(pendingSignal.aborted).toBe(false);

    const copyButton = screen.getByTestId<HTMLButtonElement>('copy-diff-report-btn');
    expect(copyButton.disabled).toBe(true);
    fireEvent.click(copyButton);
    expect(mockCopyText).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('swap-direction-btn'));
    await screen.findByTestId('execution-diff-kpi-grid');
    expect(pendingSignal.aborted).toBe(true);
    await act(async () => { fireEvent.click(copyButton); });
    expect(mockCopyText).toHaveBeenLastCalledWith(expect.stringContaining(
      `- Target: ${ALT_BASE_ID} | status=timeout | exitCode=124`,
    ));
    expect(mockGet).toHaveBeenLastCalledWith('/tasks/executions/compare', expect.objectContaining({
      params: { baseId: TARGET_ID, targetId: ALT_BASE_ID },
    }));

    // Even if transport delivers the superseded request after abort, it must not replace the swap.
    await act(async () => { resolveBaseline(makePairDiff(ALT_BASE_ID, TARGET_ID)); });
    await act(async () => { fireEvent.click(copyButton); });
    expect(mockCopyText).toHaveBeenCalledTimes(2);
    expect(mockCopyText).toHaveBeenLastCalledWith(expect.stringContaining(
      `- Target: ${ALT_BASE_ID} | status=timeout | exitCode=124`,
    ));
  });

  it('supports Unified/Split toggle, Only Changes filter, Jump to First Divergence, and Copy Full Report', async () => {
    mockGet.mockResolvedValueOnce(makeRegressionDiff());
    mockCopyText.mockResolvedValueOnce(true);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);

    render(
      <ExecutionDiffDrawer
        open
        onClose={() => {}}
        taskId={TASK_ID}
        targetExecutionId={TARGET_ID}
      />,
    );

    await screen.findByTestId('log-diff-unified-table');

    // 初始 Unified 包含 2 条 context 行 + 1 remove + 2 add
    const unifiedTable = screen.getByTestId('log-diff-unified-table');
    expect(unifiedTable.querySelectorAll('[data-diff-line="context"]')).toHaveLength(2);
    expect(unifiedTable.querySelectorAll('[data-diff-line="add"]')).toHaveLength(2);
    expect(unifiedTable.querySelectorAll('[data-diff-line="remove"]')).toHaveLength(1);

    // 跳转首个分歧行平滑滚动
    const firstDivRow = unifiedTable.querySelector('[data-first-divergence="true"]') as HTMLElement;
    expect(firstDivRow).toBeTruthy();
    const scrollIntoViewMock = vi.fn();
    firstDivRow.scrollIntoView = scrollIntoViewMock;

    fireEvent.click(screen.getByTestId('jump-first-divergence-btn'));
    expect(scrollIntoViewMock).toHaveBeenCalledWith({ behavior: 'smooth', block: 'center' });

    // 开启「只看变更行」
    fireEvent.click(screen.getByTestId('only-changes-toggle'));
    expect(unifiedTable.querySelectorAll('[data-diff-line="context"]')).toHaveLength(0);
    expect(unifiedTable.querySelectorAll('[data-diff-line="add"]')).toHaveLength(2);
    expect(unifiedTable.querySelectorAll('[data-diff-line="remove"]')).toHaveLength(1);

    // 切换 Split 视图
    fireEvent.click(screen.getByText('Split'));
    const splitTable = await screen.findByTestId('log-diff-split-table');
    expect(screen.getByTestId('execution-diff-log-section').getAttribute('data-view-mode')).toBe(
      'split',
    );
    expect(splitTable.querySelectorAll('[data-diff-side="left"][data-diff-kind="remove"]')).toHaveLength(1);
    expect(splitTable.querySelectorAll('[data-diff-side="right"][data-diff-kind="add"]')).toHaveLength(2);

    // 复制完整 Diff 报告
    fireEvent.click(screen.getByTestId('copy-diff-report-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledTimes(1);
    });
    const reportText = mockCopyText.mock.calls[0][0] as string;
    expect(reportText).toContain(BASE_ID);
    expect(reportText).toContain(TARGET_ID);
    expect(reportText).toContain('batch_size');
    expect(reportText).toContain('+FATAL: Out of memory (exit 137)');
    expect(successSpy).toHaveBeenCalled();
  });

  it('renders friendly empty state when no historical successful baseline exists and allows manual fallback', async () => {
    mockGet.mockResolvedValueOnce({
      hasBaseline: false,
      message: '该任务此前尚无成功执行记录',
      base: null,
      target: {
        id: TARGET_ID,
        taskId: TASK_ID,
        taskName: 'first-run-job',
        status: 'failed',
        exitCode: 1,
        duration: 4200,
        executorName: 'worker-1',
        startTime: '2026-12-26T04:00:00.000Z',
      },
    } satisfies ExecutionDiffResult);

    render(
      <ExecutionDiffDrawer
        open
        onClose={() => {}}
        taskId={TASK_ID}
        targetExecutionId={TARGET_ID}
      />,
    );

    const emptyBlock = await screen.findByTestId('execution-diff-no-baseline');
    expect(within(emptyBlock).getByText('尚无历史成功基线可供自动对比')).toBeTruthy();
    expect(within(emptyBlock).getByText('该任务此前尚无成功执行记录')).toBeTruthy();
    expect(within(emptyBlock).getByText(/exitCode=1/)).toBeTruthy();

    // 在空态下仍可直接输入基线 ID 发起配对对比
    mockGet.mockResolvedValueOnce(makeRegressionDiff());
    fireEvent.change(screen.getByTestId('baseline-id-input'), { target: { value: BASE_ID } });
    fireEvent.click(screen.getByTestId('apply-baseline-btn'));

    await screen.findByTestId('execution-diff-kpi-grid');
  });

  it('renders error alert on API failure and recovers on Retry click', async () => {
    mockGet.mockRejectedValueOnce(new Error('Backend diff service unavailable'));

    render(
      <ExecutionDiffDrawer
        open
        onClose={() => {}}
        taskId={TASK_ID}
        targetExecutionId={TARGET_ID}
      />,
    );

    const alert = await screen.findByTestId('execution-diff-error');
    expect(within(alert).getByText(/Backend diff service unavailable/)).toBeTruthy();

    mockGet.mockResolvedValueOnce(makeRegressionDiff());
    fireEvent.click(screen.getByTestId('retry-diff-btn'));

    await screen.findByTestId('execution-diff-kpi-grid');
  });

  it('adapts cleanly to English locale and AntD 6 dark theme without deprecation warnings', async () => {
    await setLanguage('en');
    mockGet.mockResolvedValueOnce(makeRegressionDiff());
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: theme.darkAlgorithm }}>
        <ExecutionDiffDrawer
          open
          onClose={() => {}}
          taskId={TASK_ID}
          targetExecutionId={TARGET_ID}
          taskName="nightly-etl"
        />
      </ConfigProvider>,
    );

    await screen.findByTestId('execution-diff-kpi-grid');

    expect(screen.getByText('Execution Diff & Regression Diagnosis')).toBeTruthy();
    expect(screen.getByText('Status Transition')).toBeTruthy();
    expect(screen.getByText('Executor switched')).toBeTruthy();
    expect(
      screen.getByText('Process terminated with exit code 137, indicating likely OOM / SIGKILL'),
    ).toBeTruthy();
    expect(screen.getByText('Jump to first divergence')).toBeTruthy();

    const deprecationCalls = errSpy.mock.calls.filter((args) =>
      String(args[0] ?? '').toLowerCase().includes('deprecated'),
    );
    expect(deprecationCalls).toEqual([]);
  });
});
