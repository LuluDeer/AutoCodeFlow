/**
 * FAILDIAG-01：页首失败诊断区块的组件级回归。
 *
 * 覆盖：分类标签上屏、复制载荷含错误码/任务/时间、未知 token 不被吞、
 * AI 根因结果在默认日志视图即可见（不再只留在报告 Tab 弹窗/页签里）。
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import i18n from '../i18n';
import zh from '../locales/zh';
import diagfailZh from '../locales/diagfail.zh';
import diagfailEn from '../locales/diagfail.en';
import { tasksApi } from '../api/tasks';
import { artifactsApi } from '../api/artifacts';
import { queryKeys } from '../api/queries';
import ExecutionDetailPage from '../pages/ExecutionDetailPage';
import { message } from '../utils/toast';

vi.mock('../api/tasks', () => ({
  tasksApi: {
    execution: vi.fn(),
    executionLogs: vi.fn(),
    killExecution: vi.fn(),
    trigger: vi.fn(),
    analyzeExecution: vi.fn(),
    get: vi.fn(),
    executions: vi.fn(),
  },
}));

vi.mock('../api/artifacts', () => ({
  artifactsApi: {
    listArtifacts: vi.fn(),
    downloadArtifact: vi.fn(),
  },
}));

vi.mock('../api/execution-reports', () => ({
  executionReportsApi: {
    report: vi.fn().mockResolvedValue({ execution: {}, timeline: [], report: null }),
  },
}));

// toast 走 antd 通知层，组件级断言只看卡片内反馈；这里替换掉异步通知动画。
vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    warning: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
  },
}));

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

const writeText = vi.fn<(text: string) => Promise<void>>();
const AI_TEXT = 'AI 根因：脚本第 12 行 ZeroDivisionError。';
const BASE_EXECUTION = {
  id: 'e1',
  taskId: 't1',
  taskName: 'nightly',
  status: 'failed',
  triggerType: 'manual',
  logs: 'line-1\nline-2',
  failureReason: 'script_error',
  errorMessage: 'command exited with code 1',
  endTime: '2026-11-29T03:30:00.000Z',
  createdAt: '2026-11-29T03:29:00.000Z',
};

beforeAll(async () => {
  i18n.addResourceBundle('zh', 'translation', diagfailZh, true, true);
  i18n.addResourceBundle('en', 'translation', diagfailEn, true, true);
  await i18n.changeLanguage('zh');
});

beforeEach(() => {
  vi.clearAllMocks();
  writeText.mockReset().mockResolvedValue(undefined);
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });

  vi.mocked(tasksApi.execution).mockReset().mockResolvedValue({ ...BASE_EXECUTION } as never);
  vi.mocked(tasksApi.executionLogs).mockReset().mockResolvedValue({
    lines: ['line-1', 'line-2'],
    lineNumbers: [1, 2],
    nextCursor: null,
    logsPurged: false,
    logsPurgedAt: null,
  } as never);
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
    id: 't1', maxRetry: 3, retryDelay: 5, params: {},
  } as never);
  vi.mocked(tasksApi.executions).mockReset().mockResolvedValue({
    items: [{ id: 'e1', retryCount: 0, status: 'failed' }], total: 1, page: 1, pageSize: 100,
  } as never);
  vi.mocked(tasksApi.analyzeExecution).mockReset();
  vi.mocked(artifactsApi.listArtifacts).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderPage() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/t1/executions/e1']}>
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function deferredWrite() {
  let resolve!: () => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<void>((done, fail) => { resolve = done; reject = fail; });
  writeText.mockReturnValueOnce(promise);
  return { resolve, reject };
}

async function expectNoFallback(run: () => Promise<void>) {
  const original = Object.getOwnPropertyDescriptor(document, 'execCommand');
  const execCommand = vi.fn(() => false);
  const create = vi.spyOn(document, 'createElement');
  Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand });
  try {
    await run();
    expect(execCommand).not.toHaveBeenCalled();
    expect(create.mock.calls.some(([tag]) => tag === 'textarea')).toBe(false);
  } finally {
    create.mockRestore();
    if (original) Object.defineProperty(document, 'execCommand', original);
    else Reflect.deleteProperty(document, 'execCommand');
  }
}

function renderWarmRoutes() {
  const b = { ...BASE_EXECUTION, id: 'e2', failureReason: 'runtime_missing' };
  vi.mocked(tasksApi.execution).mockImplementation(async (_taskId, executionId) => (
    executionId === b.id ? b : BASE_EXECUTION
  ) as never);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  for (const execution of [BASE_EXECUTION, b]) {
    qc.setQueryData(queryKeys.executions.detail(execution.taskId, execution.id), execution);
  }
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={['/tasks/t1/executions/e1']}>
        <Link to="/tasks/t1/executions/e1">fixture execution A</Link>
        <Link to="/tasks/t1/executions/e2">fixture execution B</Link>
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('FAILDIAG-01 页首失败诊断', () => {
  it('失败分类标签与人类可读原因上屏', async () => {
    renderPage();
    const card = await screen.findByTestId('failure-diagnosis-card');
    const zhKeys = zh as Record<string, string>;

    expect(within(card).getByTestId('diagfail-category-tag').textContent)
      .toBe(zhKeys['execDetail.failure.scriptError']);
    expect(within(card).getByTestId('diagfail-reason-text').textContent)
      .toContain(diagfailZh['diagfail.reason.scriptError']);
    expect(within(card).getByTestId('diagfail-action-text').textContent?.length)
      .toBeGreaterThan(0);
  });

  it('复制按钮产出含错误码、任务 id、时间与原因的文本，并给出成功反馈', async () => {
    renderPage();
    const card = await screen.findByTestId('failure-diagnosis-card');
    await act(async () => {
      fireEvent.click(within(card).getByTestId('diagfail-copy'));
    });

    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    const copied = writeText.mock.calls[0]?.[0] ?? '';
    expect(copied).toContain('script_error');
    expect(copied).toContain('t1');
    expect(copied).toContain('e1');
    expect(copied).toContain(diagfailZh['diagfail.reason.scriptError']);
    expect(copied).toContain(diagfailZh['diagfail.timeLabel']);
    await vi.waitFor(() => {
      expect(within(card).getByTestId('diagfail-copy-feedback').textContent)
        .toBe(diagfailZh['diagfail.copied']);
    });
  });

  /**
   * CLIP-BF 反证：writeText 存在但被拒（权限/焦点/旧内核半实现）时必须降级
   * execCommand。旧实现只在 `navigator.clipboard` 缺失时走 legacyCopy，reject
   * 时直接报「复制失败」——本用例会因 execCommand 未被调用且反馈为失败而红。
   */
  it('writeText 被拒时降级 execCommand 并给出成功反馈（反证）', async () => {
    writeText.mockRejectedValueOnce(new Error('NotAllowedError'));
    const execCommand = vi.fn<(commandId: string) => boolean>().mockReturnValue(true);
    const original = document.execCommand;
    (document as unknown as { execCommand: unknown }).execCommand = execCommand;
    try {
      renderPage();
      const card = await screen.findByTestId('failure-diagnosis-card');
      await act(async () => {
        fireEvent.click(within(card).getByTestId('diagfail-copy'));
      });

      await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
      await vi.waitFor(() => expect(execCommand).toHaveBeenCalledWith('copy'));
      await vi.waitFor(() => {
        expect(within(card).getByTestId('diagfail-copy-feedback').textContent)
          .toBe(diagfailZh['diagfail.copied']);
      });
    } finally {
      (document as unknown as { execCommand: unknown }).execCommand = original;
    }
  });

  it('同卡快速复制两次各真实尝试写入：后一次成功，早一次迟拒不降级也不覆盖反馈', async () => {
    const first = deferredWrite();
    const second = deferredWrite();
    renderPage();
    const card = await screen.findByTestId('failure-diagnosis-card');
    const button = within(card).getByTestId('diagfail-copy');
    fireEvent.click(button);
    fireEvent.click(button);
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(writeText.mock.calls[1][0]).toBe(writeText.mock.calls[0][0]);
    await act(async () => second.resolve());
    expect(within(card).getByTestId('diagfail-copy-feedback').textContent).toBe(diagfailZh['diagfail.copied']);

    await expectNoFallback(() => act(async () => first.reject(new Error('older write denied'))));

    expect(within(card).getByTestId('diagfail-copy-feedback').textContent).toBe(diagfailZh['diagfail.copied']);
    expect(message.success).toHaveBeenCalledExactlyOnceWith(diagfailZh['diagfail.copied']);
    expect(message.error).not.toHaveBeenCalled();
  });

  it('预热路由 A→B→A 后旧复制成功不污染当前访问，本次仍可重新复制', async () => {
    const old = deferredWrite();
    renderWarmRoutes();
    const card = await screen.findByTestId('failure-diagnosis-card');
    fireEvent.click(within(card).getByTestId('diagfail-copy'));
    expect(writeText).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('link', { name: 'fixture execution B' }));
    await vi.waitFor(() => expect(screen.getByTestId('diagfail-error-code').textContent).toBe('runtime_missing'));
    fireEvent.click(screen.getByRole('link', { name: 'fixture execution A' }));
    await vi.waitFor(() => expect(screen.getByTestId('diagfail-error-code').textContent).toBe('script_error'));
    expect(screen.getByTestId('failure-diagnosis-card')).toBe(card);

    await act(async () => old.resolve());

    expect(within(card).queryByTestId('diagfail-copy-feedback')).toBeNull();
    expect(message.success).not.toHaveBeenCalled();
    expect(message.error).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(within(card).getByTestId('diagfail-copy')); });
    expect(writeText).toHaveBeenCalledTimes(2);
    expect(within(card).getByTestId('diagfail-copy-feedback').textContent).toBe(diagfailZh['diagfail.copied']);
  });

  it('预热路由 A→B 后旧复制迟拒不创建备用输入、不写入也不提示失败', async () => {
    const old = deferredWrite();
    renderWarmRoutes();
    const card = await screen.findByTestId('failure-diagnosis-card');
    fireEvent.click(within(card).getByTestId('diagfail-copy'));
    expect(writeText).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('link', { name: 'fixture execution B' }));
    await vi.waitFor(() => expect(screen.getByTestId('diagfail-error-code').textContent).toBe('runtime_missing'));
    expect(screen.getByTestId('failure-diagnosis-card')).toBe(card);

    await expectNoFallback(() => act(async () => old.reject(new Error('earlier execution write denied'))));

    expect(within(card).queryByTestId('diagfail-copy-feedback')).toBeNull();
    expect(message.success).not.toHaveBeenCalled();
    expect(message.error).not.toHaveBeenCalled();
  });

  it('未知 token 保留完整错误码，原因文案不被吞', async () => {
    const token = 'some_new_reason_token';
    vi.mocked(tasksApi.execution).mockResolvedValue({
      ...BASE_EXECUTION, failureReason: token,
    } as never);
    renderPage();
    const card = await screen.findByTestId('failure-diagnosis-card');

    expect(within(card).getByTestId('diagfail-error-code').textContent).toBe(token);
    expect(within(card).getByTestId('diagfail-reason-text').textContent).toContain(token);

    await act(async () => {
      fireEvent.click(within(card).getByTestId('diagfail-copy'));
    });
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledTimes(1));
    expect(writeText.mock.calls[0]?.[0] ?? '').toContain(token);
  });

  it('已有 AI 根因结果直接并入顶部诊断区块', async () => {
    vi.mocked(tasksApi.execution).mockResolvedValue({
      ...BASE_EXECUTION, aiAnalysis: AI_TEXT,
    } as never);
    renderPage();
    const card = await screen.findByTestId('failure-diagnosis-card');

    expect(within(card).getByTestId('diagfail-ai-text').textContent).toContain(AI_TEXT);
    expect(screen.queryByTestId('execution-report-panel')).toBeNull();
  });

  it('diagfail 中英文案片键集逐项对齐', () => {
    expect(Object.keys(diagfailZh).sort()).toEqual(Object.keys(diagfailEn).sort());
  });
});
