import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { onlineManager, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import type { ExecutionReportPayload } from '../api/execution-reports';
import { queryKeys } from '../api/queries';
import { createQueryClient } from '../api/queryClient';
import type { TaskExecution } from '../api/tasks';
import ExecutionDetailPage from '../pages/ExecutionDetailPage';

// Keep the page, its hooks, and Query cancellation real. Count attempts at the GET
// boundary (before Axios retries), not calls to a mocked useExecutionReport.
vi.mock('../api/client', () => ({
  client: { get: vi.fn(), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

const A = { taskId: 'task-1', execId: 'exec-a' };
const B = { taskId: 'task-1', execId: 'exec-b' };
type Identity = typeof A;
type Status = TaskExecution['status'];
type Tab = 'report' | 'context' | 'retry';
type RequestState = 'pending' | 'aborted' | 'completed' | 'failed';
type Attempt = {
  url: string;
  state: RequestState;
  finish: (payload: unknown) => void;
  fail: () => void;
};

const detailKey = ({ taskId, execId }: Identity) => queryKeys.executions.detail(taskId, execId);
const reportKey = ({ taskId, execId }: Identity) => queryKeys.executions.report(taskId, execId);
const detailUrl = ({ taskId, execId }: Identity) => `/tasks/${taskId}/executions/${execId}`;
const reportUrl = (id: Identity) => `${detailUrl(id)}/report`;
const route = (id: Identity, tab: Tab) => `${detailUrl(id)}?tab=${tab}`;

function row({ taskId, execId }: Identity, status: Status): TaskExecution {
  return {
    id: execId, taskId, taskName: `name-${execId}`, status, triggerType: 'manual',
    createdAt: '2026-01-01T00:00:00.000Z', startTime: '2026-01-01T00:01:00.000Z',
    ...(!['pending', 'waiting', 'running'].includes(status) && { endTime: '2026-01-01T00:02:00.000Z' }),
    retryCount: execId === B.execId ? 1 : 0,
  };
}

function report(id: Identity, status: Status, marker: string): ExecutionReportPayload {
  return { execution: { ...row(id, status), aiAnalysis: marker }, timeline: [], report: null };
}

let qc: ReturnType<typeof createQueryClient>;
let unexpected: string[];
let attempts: Attempt[];
let invalidated: unknown[][];
let unsubscribe: () => void;
let wasOnline: boolean;

beforeEach(() => {
  wasOnline = onlineManager.isOnline();
  qc = createQueryClient();
  unexpected = [];
  attempts = [];
  invalidated = [];
  unsubscribe = qc.getQueryCache().subscribe((event) => {
    if (event.type === 'updated' && event.action.type === 'invalidate' && event.query.queryKey[1] === 'report') {
      invalidated.push([...event.query.queryKey]);
    }
  });
  vi.mocked(client.get).mockReset().mockImplementation((url, config) => {
    if (/^\/tasks\/task-\d+\/executions\/exec-[ab](\/report)?$/.test(url)) {
      const signal = config?.signal;
      expect(signal).toBeInstanceOf(AbortSignal);
      expect(signal?.aborted).toBe(false);
      return new Promise((resolve, reject) => {
        const attempt: Attempt = {
          url,
          state: 'pending',
          finish: (payload) => {
            expect(attempt.state).toBe('pending');
            attempt.state = 'completed';
            resolve(payload);
          },
          fail: () => {
            expect(attempt.state).toBe('pending');
            attempt.state = 'failed';
            reject(new Error('fake report failure'));
          },
        };
        attempts.push(attempt);
        signal?.addEventListener?.('abort', () => {
          if (attempt.state === 'pending') {
            attempt.state = 'aborted';
            reject(new DOMException('Aborted', 'AbortError'));
          }
        }, { once: true });
      });
    }
    if (/^\/tasks\/task-\d+$/.test(url)) return Promise.resolve({ id: url.slice('/tasks/'.length), maxRetry: 0 });
    if (/^\/tasks\/task-\d+\/executions$/.test(url)) {
      return Promise.resolve({ items: [row(A, 'cancelled'), row(B, 'success')], total: 2, page: 1, pageSize: 100 });
    }
    if (url === '/executors' || /^\/tasks\/executions\/exec-[ab]\/artifacts$/.test(url)) return Promise.resolve([]);
    if (/^\/tasks\/task-\d+\/executions\/exec-[ab]\/triage$/.test(url)) return Promise.resolve(null);
    if (/^\/tasks\/task-\d+\/executions\/exec-[ab]\/logs$/.test(url)) {
      return Promise.resolve({ lines: [], lineNumbers: [], totalLines: 0, hasMore: false, nextCursor: 0 });
    }
    unexpected.push(url);
    return Promise.reject(new Error(`Unexpected fake GET: ${url}`));
  });
});

afterEach(() => {
  cleanup();
  qc.clear();
  unsubscribe();
  onlineManager.setOnline(wasOnline);
  vi.restoreAllMocks();
  expect(attempts.filter((attempt) => attempt.state === 'pending')).toEqual([]);
  expect(unexpected).toEqual([]);
});

function detail(id: Identity, status: Status) {
  qc.setQueryData(detailKey(id), row(id, status));
}

function cacheReport(id: Identity, payload: ExecutionReportPayload, stale = false) {
  qc.setQueryData(reportKey(id), payload, stale ? { updatedAt: Date.now() - 31_000 } : undefined);
}

function states(url = reportUrl(B)): RequestState[] {
  return attempts.filter((attempt) => attempt.url === url).map((attempt) => attempt.state);
}

function pending(url: string) {
  const current = attempts.find((attempt) => attempt.url === url && attempt.state === 'pending');
  if (!current) throw new Error(`No pending request for ${url}`);
  return current;
}

async function finish(url: string, payload: unknown) {
  await act(async () => { pending(url).finish(payload); });
}

function mount(aStatus: Status = 'cancelled', tab: Tab = 'report', { aReport = true, stale = false } = {}) {
  detail(A, aStatus);
  if (aReport) cacheReport(A, report(A, aStatus, 'A-cache'), stale);

  let navigate: ReturnType<typeof useNavigate>;
  function RouterProbe() {
    navigate = useNavigate();
    const { pathname, search } = useLocation();
    return <output data-testid="route-probe">{pathname}{search}</output>;
  }
  const page = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[route(A, tab)]}>
        <RouterProbe />
        <Routes>
          <Route path="/tasks/:taskId/executions/:execId" element={<ExecutionDetailPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );

  return {
    ...page,
    async go(id = B, nextTab = tab) {
      await act(async () => { navigate(route(id, nextTab)); });
      expect(screen.getByTestId('route-probe').textContent).toBe(route(id, nextTab));
    },
  };
}

async function openReportTab() {
  await act(async () => { fireEvent.click(screen.getByTestId('tab-label-report')); });
}

// When offline, counting GETs alone cannot tell whether the page attempted a
// manual refetch that React Query collapsed into the paused automatic one.
function observeManualRefetch(id: Identity) {
  const original = QueryObserver.prototype.refetch;
  const calls: string[] = [];
  vi.spyOn(QueryObserver.prototype, 'refetch').mockImplementation(function (this: QueryObserver, options) {
    const query = this.getCurrentQuery();
    if (JSON.stringify(query.queryKey) === JSON.stringify(reportKey(id))) calls.push(query.state.fetchStatus);
    return original.call(this, options);
  });
  return calls;
}

describe('execution detail report refresh is scoped to the current execution', () => {
  it('reuses a fresh aligned report on in-place A → B navigation', async () => {
    detail(B, 'success');
    cacheReport(B, report(B, 'success', 'B-cache'));
    const page = mount();

    await page.go();

    expect(screen.getByText('B-cache')).toBeTruthy();
    expect(screen.queryByText('A-cache')).toBeNull();
    expect(states()).toEqual([]);
    expect(states(detailUrl(B))).toEqual([]);
    expect(invalidated).toEqual([]);
  });

  it('uses the full route key when the task changes but the execution segment stays the same', async () => {
    const otherTask = { taskId: 'task-2', execId: A.execId };
    detail(otherTask, 'success');
    cacheReport(otherTask, report(otherTask, 'success', 'other-task-cache'));
    const page = mount();

    await page.go(otherTask);

    expect(screen.getByText('other-task-cache')).toBeTruthy();
    expect(states(reportUrl(otherTask))).toEqual([]);
    expect(states(reportUrl(A))).toEqual([]);
  });

  it.each(['only detail', 'both'] as const)('preserves navigation with %s cold', async (cold) => {
    const coldReport = cold === 'both';
    if (!coldReport) cacheReport(B, report(B, 'success', 'B-cache'));
    const page = mount();

    await page.go();

    expect(page.container.querySelector('.cdp-loading-state')).not.toBeNull();
    expect(screen.queryByTestId('execution-report-panel')).toBeNull();
    expect(states(detailUrl(B))).toEqual(['pending']);
    expect(states()).toEqual(coldReport ? ['pending'] : []);
    await finish(detailUrl(B), row(B, 'success'));
    if (coldReport) await finish(reportUrl(B), report(B, 'success', 'B-network'));
    expect(await screen.findByText(coldReport ? 'B-network' : 'B-cache')).toBeTruthy();
    expect(states(detailUrl(B))).toEqual(['completed']);
    expect(states()).toEqual(coldReport ? ['completed'] : []);
    expect(invalidated).toEqual([]);
  });

  it('leaves a stale but aligned report to its single automatic request', async () => {
    detail(B, 'success');
    cacheReport(B, report(B, 'success', 'B-cache'), true);
    const calls = observeManualRefetch(B);
    const page = mount();

    await page.go();

    expect(screen.getByText('B-cache')).toBeTruthy();
    expect(states()).toEqual(['pending']);
    expect(calls).toEqual([]);
    await finish(reportUrl(B), report(B, 'success', 'B-network'));
    expect(await screen.findByText('B-network')).toBeTruthy();
    expect(states()).toEqual(['completed']);
  });

  it('does not invalidate aligned B after following a retry-chain link outside the report tab', async () => {
    detail(B, 'success');
    cacheReport(B, report(B, 'success', 'B-cache'));
    mount('cancelled', 'retry');

    const link = await screen.findByRole('link', { name: `${B.execId}…` });
    expect(link.getAttribute('href')).toBe(detailUrl(B));
    await act(async () => { fireEvent.click(link); });
    expect(screen.getByTestId('route-probe').textContent).toBe(detailUrl(B));
    expect(invalidated).toEqual([]);
    expect(states()).toEqual([]);
    await openReportTab();
    expect(await screen.findByText('B-cache')).toBeTruthy();
    expect(states()).toEqual([]);
  });

  it.each(['success', 'error', 'still open'] as const)(
    'repairs the exact idle report that is behind at most once (%s)', async (outcome) => {
      detail(B, 'success');
      cacheReport(B, report(B, 'running', 'B-cache'));
      // Equal A/B detail status proves the correction is based on B's report, not on A.
      const calls = observeManualRefetch(B);
      const page = mount('success');

      await page.go();

      expect(states()).toEqual(['pending']);
      if (outcome === 'error') {
        await act(async () => { pending(reportUrl(B)).fail(); });
        expect(await screen.findByTestId('report-load-retry')).toBeTruthy();
      } else {
        await finish(reportUrl(B), report(B, outcome === 'success' ? 'success' : 'waiting', 'B-network'));
        expect(await screen.findByText('B-network')).toBeTruthy();
      }
      expect(qc.getQueryState(reportKey(B))?.fetchStatus).toBe('idle');
      // Keep the tab enabled: remounting after a query error is allowed to retry.
      // A same-status detail update rerenders the real page, but is not a new visit.
      await act(async () => {
        qc.setQueryData(detailKey(B), { ...row(B, 'success'), taskName: 'name-after-refetch' });
      });
      expect(await screen.findByRole('heading', { level: 1, name: /name-after-refetch/ })).toBeTruthy();
      expect(calls).toEqual(['idle']);
      expect(states()).toEqual([outcome === 'error' ? 'failed' : 'completed']);
    },
  );

  it.each([
    ['report already ahead', 'running', B.execId, 'success'],
    ['report status missing', 'success', B.execId, undefined],
    ['report status unknown', 'success', B.execId, 'unknown'],
    ['report id missing', 'success', undefined, 'waiting'],
    ['report id belongs to A', 'success', A.execId, 'waiting'],
    ['both statuses open', 'running', B.execId, 'waiting'],
    ['both statuses terminal', 'success', B.execId, 'killed'],
  ] as const)('does not guess report freshness when %s', async (_name, status, snapshotId, snapshotStatus) => {
    detail(B, status);
    cacheReport(B, {
      ...report(B, 'waiting', 'B-cache'),
      execution: { id: snapshotId, status: snapshotStatus, aiAnalysis: 'B-cache' },
    });
    const page = mount();

    await page.go();

    expect(screen.getByText('B-cache')).toBeTruthy();
    expect(states()).toEqual([]);
    expect(invalidated).toEqual([]);
  });

  it.each(['fetching', 'paused'] as const)('does not refetch a behind report while %s', async (fetchStatus) => {
    detail(B, 'success');
    cacheReport(B, report(B, 'running', 'B-cache'), true);
    const calls = observeManualRefetch(B);
    const page = mount();
    if (fetchStatus === 'paused') await act(async () => { onlineManager.setOnline(false); });

    await page.go();

    expect(qc.getQueryState(reportKey(B))?.fetchStatus).toBe(fetchStatus);
    expect(calls).toEqual([]);
    expect(states()).toEqual(fetchStatus === 'paused' ? [] : ['pending']);
    if (fetchStatus === 'paused') await act(async () => { onlineManager.setOnline(true); });
    await waitFor(() => expect(states()).toEqual(['pending']));
    await finish(reportUrl(B), report(B, 'success', 'B-network'));
    expect(await screen.findByText('B-network')).toBeTruthy();
    expect(states()).toEqual(['completed']);
  });

  it('invalidates only the exact behind report outside its tab, then reads it on demand', async () => {
    detail(B, 'success');
    cacheReport(B, report(B, 'waiting', 'B-cache'));
    const longerKey = [...reportKey(B), 'unrelated'];
    qc.setQueryData(longerKey, { value: 'unrelated' });
    const page = mount('success', 'context');

    await page.go();

    expect(invalidated).toEqual([reportKey(B)]);
    expect(qc.getQueryState(reportKey(B))?.isInvalidated).toBe(true);
    expect(qc.getQueryState(reportKey(A))?.isInvalidated).toBe(false);
    expect(qc.getQueryState(longerKey)?.isInvalidated).toBe(false);
    expect(states()).toEqual([]);
    await openReportTab();
    expect(states()).toEqual(['pending']);
    await finish(reportUrl(B), report(B, 'success', 'B-network'));
    expect(await screen.findByText('B-network')).toBeTruthy();
    expect(states()).toEqual(['completed']);
  });

  it('retains the last known same-visit status while the execution detail is temporarily empty', async () => {
    const page = mount('waiting');
    const url = reportUrl(A);
    await act(async () => { void qc.resetQueries({ queryKey: detailKey(A), exact: true }); });

    await waitFor(() => expect(page.container.querySelector('.cdp-loading-state')).not.toBeNull());
    expect(states(url)).toEqual([]);
    await finish(detailUrl(A), row(A, 'success'));
    await waitFor(() => expect(states(url)).toEqual(['pending']));
    await finish(url, report(A, 'success', 'A-terminal'));
    expect(await screen.findByText('A-terminal')).toBeTruthy();
    expect(states(url)).toEqual(['completed']);
  });

  it('preserves cancel-and-refetch on a same-visit concrete transition with warm report data', async () => {
    const url = reportUrl(A);
    mount('waiting', 'report', { stale: true });
    expect(states(url)).toEqual(['pending']);

    await act(async () => { detail(A, 'success'); });

    await waitFor(() => expect(states(url)).toEqual(['aborted', 'pending']));
    await finish(url, report(A, 'success', 'A-terminal'));
    expect(await screen.findByText('A-terminal')).toBeTruthy();
    expect(states(url)).toEqual(['aborted', 'completed']);
  });

  it('preserves same-visit nonterminal transitions and their inactive invalidation', async () => {
    const url = reportUrl(A);
    mount('waiting', 'context');
    await act(async () => { detail(A, 'running'); });

    await waitFor(() => expect(invalidated).toEqual([reportKey(A)]));
    expect(states(url)).toEqual([]);
    await openReportTab();
    expect(states(url)).toEqual(['pending']);
    await finish(url, report(A, 'running', 'A-running'));
    expect(await screen.findByText('A-running')).toBeTruthy();
    expect(states(url)).toEqual(['completed']);
  });
});
