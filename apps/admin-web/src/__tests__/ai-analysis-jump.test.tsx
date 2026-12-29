/**
 * AI 分析只影响发起它的执行详情访问。用真实重试链导航和可控的 POST 回执，
 * 分开确认当前成功定位报告、离开后的旧回执不干扰新访问。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { tasksApi } from '../api/tasks';
import { artifactsApi } from '../api/artifacts';
import { executionReportsApi } from '../api/execution-reports';
import i18n from '../i18n';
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
  executionReportsApi: { report: vi.fn() },
}));

vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn().mockResolvedValue([]) },
}));

vi.mock('../pages/executions/ExecutionFailureTriagePanel', () => ({ default: () => null }));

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

const AI_TEXT = '根因：脚本第 12 行抛出 ZeroDivisionError。';
const executionA = {
  id: 'e1',
  taskId: 't1',
  taskName: 'nightly',
  status: 'failed',
  triggerType: 'manual',
  logs: 'execution A log',
  failureReason: 'script_error',
  retryCount: 0,
  createdAt: '2026-12-01T00:00:00Z',
};
const executionB = {
  ...executionA, id: 'e2', logs: 'execution B log', retryCount: 1, createdAt: '2026-12-01T00:01:00Z',
};
const executions = [executionA, executionB];
const analyses = new Map<string, string>();
const executionPath = (id: string) => `/tasks/t1/executions/${id}`;
const updatedSearch = '?source=new&tab=context&view=recent';
const unexpectedTransport = vi.fn((): never => { throw new Error('Unexpected network in AI analysis test'); });

function LocationProbe({ queryLink }: { queryLink: boolean }) {
  const { pathname, search, key } = useLocation();
  return (
    <>
      <span data-testid="location-probe">{JSON.stringify({ pathname, search, key })}</span>
      {queryLink && <Link to={`${executionPath('e1')}${updatedSearch}`}>更新当前查询参数</Link>}
    </>
  );
}

function location() {
  return JSON.parse(screen.getByTestId('location-probe').textContent!) as {
    pathname: string; search: string; key: string;
  };
}

function renderPage(search = '') {
  // 路由切换后的正常回读不能混进旧回执的读次数；显式 refetch 仍会调用真实 queryFn。
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[`${executionPath('e1')}${search}`]}>
        <LocationProbe queryLink={!!search} />
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

function queueAnalysis() {
  let resolve!: (result: { aiAnalysis: string }) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<{ aiAnalysis: string }>((res, rej) => { resolve = res; reject = rej; });
  vi.mocked(tasksApi.analyzeExecution).mockReturnValueOnce(promise);
  return async (result: string | Error) => {
    await act(async () => {
      if (result instanceof Error) reject(result);
      else resolve({ aiAnalysis: result });
      await promise.catch(() => undefined);
    });
  };
}

const headerAnalyze = () => screen.getByRole('button', { name: i18n.t('execDetail.aiAnalyze') });
const diagnosisAnalyze = () => within(screen.getByTestId('diagfail-ai-section'))
  .getByRole('button', { name: (name) => name.endsWith(i18n.t('diagfail.aiGenerate')) });

function analysisLoading() {
  return [headerAnalyze(), diagnosisAnalyze()].map((button) => button.classList.contains('ant-btn-loading'));
}

async function followRetryLink(target: typeof executionA) {
  fireEvent.click(screen.getByTestId('tab-label-retry'));
  fireEvent.click(await screen.findByRole('link', { name: `${target.id}…` }));
  await screen.findByText(target.logs);
  expect(location()).toMatchObject({ pathname: executionPath(target.id), search: '' });
}

const readTargets = () => ({
  details: vi.mocked(tasksApi.execution).mock.calls.map(([taskId, execId]) => [taskId, execId]),
  reports: vi.mocked(executionReportsApi.report).mock.calls.map(([taskId, execId]) => [taskId, execId]),
});

function effects() {
  return {
    location: location(),
    reads: readTargets(),
    feedback: [message.success, message.warning, message.error].map((fn) => vi.mocked(fn).mock.calls.slice()),
  };
}

beforeEach(() => {
  analyses.clear();
  unexpectedTransport.mockClear();
  vi.spyOn(globalThis, 'fetch').mockImplementation(unexpectedTransport);
  vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(unexpectedTransport);
  vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
  vi.spyOn(message, 'warning').mockImplementation(() => undefined as never);
  vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
  vi.mocked(tasksApi.execution).mockReset().mockImplementation(async (_taskId, execId) => ({
    ...executions.find((execution) => execution.id === execId),
    aiAnalysis: analyses.get(execId),
  } as never));
  vi.mocked(executionReportsApi.report).mockReset().mockImplementation(async (_taskId, execId) => ({
    execution: { id: execId, aiAnalysis: analyses.get(execId) }, timeline: [], report: null,
  }));
  vi.mocked(tasksApi.executionLogs).mockReset();
  vi.mocked(tasksApi.get).mockReset().mockResolvedValue({
    id: 't1', maxRetry: 3, retryDelay: 5, params: {},
  } as never);
  vi.mocked(tasksApi.executions).mockReset().mockResolvedValue({
    items: executions, total: executions.length, page: 1, pageSize: 100,
  } as never);
  vi.mocked(tasksApi.analyzeExecution).mockReset();
  vi.mocked(artifactsApi.listArtifacts).mockReset().mockResolvedValue([]);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  expect(unexpectedTransport).not.toHaveBeenCalled();
});

describe('执行详情的 AI 分析', () => {
  it('当前分析成功刷新本条执行并打开报告，只修改最新查询参数中的 tab', async () => {
    const settle = queueAnalysis();
    renderPage('?source=old');
    await screen.findByText(executionA.logs);
    fireEvent.click(headerAnalyze());
    expect(tasksApi.analyzeExecution).toHaveBeenCalledExactlyOnceWith('t1', 'e1');
    fireEvent.click(screen.getByRole('link', { name: '更新当前查询参数' }));
    expect(location().search).toBe(updatedSearch);

    analyses.set('e1', AI_TEXT);
    await settle(AI_TEXT);
    expect(location()).toMatchObject({
      pathname: executionPath('e1'), search: '?source=new&tab=report&view=recent',
    });
    const result = await within(screen.getByTestId('execution-report-panel')).findByText(AI_TEXT);
    expect(result).toBeTruthy();
    expect(readTargets()).toEqual({ details: [['t1', 'e1'], ['t1', 'e1']], reports: [['t1', 'e1']] });
    expect(message.success).toHaveBeenCalledExactlyOnceWith(i18n.t('execDetail.aiAnalyzeDone'));
  });

  it('控制组：未点按钮时 Tab 保持 logs，分析结果不提前出现', async () => {
    renderPage();
    await screen.findByText(executionA.logs);
    expect(location().search).toBe('');
    expect(screen.queryByTestId('execution-report-panel')).toBeNull();
    expect(screen.queryByTestId('diagfail-ai-text')).toBeNull();
  });

  it('A 的旧成功不返回 A、不刷新或提示；B 的同拍双入口只发一次且继续等待自己的回执', async () => {
    const settleA = queueAnalysis();
    renderPage();
    await screen.findByText(executionA.logs);
    fireEvent.click(headerAnalyze());
    await followRetryLink(executionB);

    const settleB = queueAnalysis();
    const header = headerAnalyze();
    const diagnosis = diagnosisAnalyze();
    // 原生同拍点击，避免第二次触发被 React 提交后的 antd loading 遮住，测不到共享去重。
    act(() => { header.click(); diagnosis.click(); });
    expect.soft(vi.mocked(tasksApi.analyzeExecution).mock.calls).toEqual([['t1', 'e1'], ['t1', 'e2']]);
    expect(analysisLoading()).toEqual([true, true]);

    const beforeA = effects();
    await settleA('Old analysis from A');
    expect(effects()).toEqual(beforeA);
    expect(analysisLoading()).toEqual([true, true]);

    analyses.set('e2', AI_TEXT);
    await settleB(AI_TEXT);
    expect(location()).toMatchObject({ pathname: executionPath('e2'), search: '?tab=report' });
    expect(headerAnalyze().classList.contains('ant-btn-loading')).toBe(false);
    expect(readTargets()).toEqual({
      details: [...beforeA.reads.details, ['t1', 'e2']], reports: [['t1', 'e2']],
    });
  });

  it('A → B → A：旧 A 的空回执不改变新 A 的 Tab、反馈、读请求和分析等待态', async () => {
    const settleOldA = queueAnalysis();
    renderPage();
    await screen.findByText(executionA.logs);
    fireEvent.click(headerAnalyze());
    await followRetryLink(executionB);
    await followRetryLink(executionA);
    fireEvent.click(screen.getByTestId('tab-label-context'));
    expect(location().search).toBe('?tab=context');

    const settleNewA = queueAnalysis();
    fireEvent.click(diagnosisAnalyze());
    expect.soft(vi.mocked(tasksApi.analyzeExecution).mock.calls).toEqual([['t1', 'e1'], ['t1', 'e1']]);
    const beforeOldA = effects();
    await settleOldA('   ');
    expect(effects()).toEqual(beforeOldA);
    expect(analysisLoading()).toEqual([true, true]);

    await settleNewA('');
    expect(message.warning).toHaveBeenCalledExactlyOnceWith(i18n.t('aiAnalysis.notReady'));
    expect(location().search).toBe('?tab=report');
    expect(analysisLoading()).toEqual([false, false]);
  });

  it('旧 A 拒绝不提示或释放 B 的等待；当前 B 拒绝仍通过原有错误提示退出等待', async () => {
    const settleA = queueAnalysis();
    renderPage();
    await screen.findByText(executionA.logs);
    fireEvent.click(headerAnalyze());
    await followRetryLink(executionB);
    const settleB = queueAnalysis();
    fireEvent.click(headerAnalyze());

    const beforeA = effects();
    await settleA(new Error('stale A rejection'));
    expect(effects()).toEqual(beforeA);
    expect(analysisLoading()).toEqual([true, true]);

    await settleB(new Error(''));
    expect(location()).toEqual(beforeA.location);
    expect(readTargets()).toEqual(beforeA.reads);
    expect(message.error).toHaveBeenCalledExactlyOnceWith(i18n.t('execDetail.aiAnalyzeFail'));
    expect(screen.queryByText(i18n.t('execDetail.aiAnalyzeFail'))).toBeNull();
    await waitFor(() => expect(analysisLoading()).toEqual([false, false]));
  });
});
