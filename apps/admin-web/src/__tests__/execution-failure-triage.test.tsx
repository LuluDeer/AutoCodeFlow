// @vitest-environment jsdom
/**
 * W49-4-UI：任务失败智能归因与一键拉起排障数字员工面板单测。
 *
 * 覆盖路径：
 * 1. API 客户端契约（GET triage / POST launch-employee / signal 与 skipGlobalToast 透传）；
 * 2. 顶部故障指纹卡（OOM (137) / Timeout (124) / Auth (401) / Network、复发频次、特征行、可折叠脱敏日志尾、复制）；
 * 3. 上次成功执行基线增量卡（版本/执行器/耗时/参数键增删改 + onOpenDiff 回调 + 无基线空态）；
 * 4. 关联企业知识库 & 历史故障复盘 Top-3 点击/键盘跳 deepLink + 确定性修复建议按钮条；
 * 5. 一键拉起排障数字员工完整链路：
 *    - 正常建会话自动 navigate(workbenchUrl)；
 *    - 降级预填态展示 launchPrompt、复制并跳工作台；
 *    - 授权员工为空与接口报错原位承接；
 * 6. 加载失败重试、英文双语切换、暗色主题与 prefers-reduced-motion（零 transition: all）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme } from 'antd';
import { Link, MemoryRouter, Route, Routes, useLocation, useNavigate, useParams } from 'react-router-dom';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import {
  executionTriageApi,
  executionTriageKeys,
  getExecutionTriage,
  launchTriageEmployee,
  type ExecutionTriageResponse,
  type LaunchTriageEmployeeResponse,
} from '../api/executionTriage';
import { fetchEmployeeDesk, type EmployeeDeskList } from '../api/employee-desk';
import ExecutionFailureTriagePanel from '../pages/executions/ExecutionFailureTriagePanel';
import { copyText } from '../utils/clipboard';
import { message } from '../utils/toast';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
  },
}));

vi.mock('../api/employee-desk', () => ({
  fetchEmployeeDesk: vi.fn(),
}));

vi.mock('../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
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

function installMatchMedia(reducedMotion = false) {
  window.matchMedia = ((q: string) => ({
    matches: reducedMotion && q.includes('prefers-reduced-motion'),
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
const mockPost = client.post as unknown as ReturnType<typeof vi.fn>;
const mockFetchEmployeeDesk = fetchEmployeeDesk as unknown as ReturnType<typeof vi.fn>;
const mockCopyText = copyText as unknown as ReturnType<typeof vi.fn>;
const mockMessageSuccess = message.success as unknown as ReturnType<typeof vi.fn>;

const TASK_ID = '11111111-1111-4111-8111-111111111111';
const EXEC_ID = '22222222-2222-4222-8222-222222222222';
const BASELINE_ID = '33333333-3333-4333-8333-333333333333';
const EMP_ID_1 = '44444444-4444-4444-8444-444444444444';
const EMP_ID_2 = '55555555-5555-4555-8555-555555555555';
const OTHER_EXEC_ID = '66666666-6666-4666-8666-666666666666';
const executionPath = (execId: string) => `/tasks/${TASK_ID}/executions/${execId}`;
const triagePath = (execId: string) => `${executionPath(execId)}/triage`;

function makeTriageResponse(
  overrides?: Partial<ExecutionTriageResponse>,
): ExecutionTriageResponse {
  return {
    taskId: TASK_ID,
    executionId: EXEC_ID,
    status: 'failed',
    fingerprint: {
      failureCategory: 'oom',
      exitCode: 137,
      signatureLine: 'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
      errorLogTail: [
        '[2026-12-26T02:59:58Z] [INFO] loading batch 5000 records',
        '[2026-12-26T03:00:01Z] [ERROR] FATAL ERROR: JavaScript heap out of memory',
        '[2026-12-26T03:00:02Z] [ERROR] token=[REDACTED] process exited with code 137',
      ],
    },
    recurrence: {
      consecutiveFailures: 4,
      failuresLast24h: 9,
      lastSuccessAt: '2026-12-25T18:30:00.000Z',
    },
    baselineDiff: {
      lastSuccessExecutionId: BASELINE_ID,
      versionChanged: true,
      executorChanged: true,
      paramKeysDelta: {
        added: ['max_workers'],
        removed: ['legacy_flag'],
        changed: ['batch_size'],
      },
      durationDeltaMs: 15_000,
    },
    relatedKnowledge: [
      {
        source: 'kb',
        id: 'kb-doc-1',
        title: '批处理任务 OOM (137) 内存调优手册',
        snippet: '当批处理分片过大触发容器 SIGKILL 137 时，建议降低 batch_size 并启用流式分页。',
        deepLink: '/knowledge-base?docId=kb-doc-1',
      },
      {
        source: 'postmortem',
        id: 'pm-2026-12',
        title: '2026-12 夜间 ETL 内存溢出事故复盘',
        snippet: '执行器切换至低配节点后未同步调整内存上限，导致连续失败。',
        deepLink: '/incident-postmortems?id=pm-2026-12',
      },
      {
        source: 'kb',
        id: 'kb-doc-2',
        title: 'Node.js 任务堆内存配置指南',
        snippet: '通过 NODE_OPTIONS 限制老生代内存避免宿主 OOM Killer 介入。',
        deepLink: '/knowledge-base?docId=kb-doc-2',
      },
    ],
    suggestedActions: [
      {
        kind: 'rollback_version',
        title: '回滚到最近一次成功版本',
        description: '检测到任务版本较基线发生变化，建议优先回滚验证。',
        priority: 'high',
        deepLink: `/tasks/${TASK_ID}`,
      },
      {
        kind: 'check_executor',
        title: '检查执行器内存配额与峰值占用',
        description: '进程命中 OOM (137)，请核查承载执行器可用内存。',
        priority: 'high',
        deepLink: '/executors/exec-node-2',
      },
      {
        kind: 'retry_execution',
        title: '验证修复后重试执行',
        description: '完成配置修复后再触发重跑验证。',
        priority: 'low',
        deepLink: `/tasks/${TASK_ID}/executions/${EXEC_ID}`,
      },
    ],
    ...overrides,
  };
}

function makeEmployeeDeskList(items?: EmployeeDeskList['data']): EmployeeDeskList {
  const data = items ?? [
    {
      employeeId: EMP_ID_1,
      name: '值班排障专家',
      title: 'SRE On-Call',
      avatar: null,
      currentVersion: { id: 'ver-1', version: 2, publishedAt: '2026-12-20T00:00:00Z' },
      grant: { id: 'grant-1', expiryAt: null },
      capabilities: [],
      threadCount: 3,
      lastActiveAt: '2026-12-26T01:00:00Z',
      remainingDailyRuns: 18,
      favorite: true,
    },
    {
      employeeId: EMP_ID_2,
      name: '数据管道助手',
      title: 'ETL Debugger',
      avatar: null,
      currentVersion: { id: 'ver-2', version: 1, publishedAt: '2026-12-21T00:00:00Z' },
      grant: { id: 'grant-2', expiryAt: null },
      capabilities: [],
      threadCount: 1,
      lastActiveAt: null,
      remainingDailyRuns: null,
      favorite: false,
    },
  ];
  return { data, total: data.length, page: 1, pageSize: 100 };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-location">{`${loc.pathname}${loc.search}${loc.hash}`}</div>;
}

function HistoryBackProbe() {
  const navigate = useNavigate();
  return <button type="button" onClick={() => navigate(-1)}>测试历史后退</button>;
}

interface PanelFixtureOptions {
  onOpenDiff?: (lastSuccessExecutionId?: string | null) => void;
  onRetrigger?: () => void;
  dark?: boolean;
  initialLocation?: string;
  previousLocation?: string;
  executionLink?: string;
}

function RoutedPanel({ onOpenDiff, onRetrigger }: PanelFixtureOptions) {
  const { taskId = '', execId = '' } = useParams<{ taskId: string; execId: string }>();
  return (
    <ExecutionFailureTriagePanel
      taskId={taskId}
      execId={execId}
      executionStatus="failed"
      onOpenDiff={onOpenDiff}
      onRetrigger={onRetrigger}
    />
  );
}

function renderPanel(options: PanelFixtureOptions = {}) {
  const initialLocation = options.initialLocation ?? executionPath(EXEC_ID);
  const entries = options.previousLocation ? [options.previousLocation, initialLocation] : [initialLocation];
  return render(
    <ConfigProvider
      theme={{
        algorithm: options.dark ? theme.darkAlgorithm : theme.defaultAlgorithm,
      }}
    >
      <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
        <LocationProbe />
        {options.previousLocation && <HistoryBackProbe />}
        {options.executionLink && <Link to={options.executionLink}>查看另一条执行</Link>}
        <Routes>
          <Route
            path="/tasks/:taskId/executions/:execId"
            element={<RoutedPanel onOpenDiff={options.onOpenDiff} onRetrigger={options.onRetrigger} />}
          />
          <Route path="*" element={<div data-testid="navigated-route">Navigated</div>} />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

function deferTriage() {
  let resolve!: (report: ExecutionTriageResponse) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<ExecutionTriageResponse>((yes, no) => { resolve = yes; reject = no; });
  return {
    promise,
    async succeed(report: ExecutionTriageResponse) {
      await act(async () => { resolve(report); await promise; });
    },
    async fail(reason: string) {
      await act(async () => { reject(new Error(reason)); await promise.catch(() => undefined); });
    },
  };
}

function expectScopedTriageReads(execIds: string[], location: string) {
  expect(mockGet.mock.calls.map(([url]) => url)).toEqual(execIds.map(triagePath));
  for (const [, config] of mockGet.mock.calls) expect(config).toEqual(expect.objectContaining({ skipGlobalToast: true }));
  expect(screen.getByTestId('current-location').textContent).toBe(location);
  expect(mockPost).not.toHaveBeenCalled();
  expect(mockFetchEmployeeDesk).not.toHaveBeenCalled();
  expect(message.error).not.toHaveBeenCalled();
}

function expectInlineRetry(reason: string) {
  const error = screen.queryByTestId('triage-error-state');
  expect(error, '归因请求失败后应提供原位错误和重试').not.toBeNull();
  const alert = within(error!).getByRole('alert');
  expect(alert.textContent).toContain('加载执行归因报告失败');
  expect(alert.textContent).toContain(reason);
  return within(alert).getByRole('button', { name: /重试/ });
}

describe('executionTriageApi contract', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('calls GET /tasks/:taskId/executions/:execId/triage with signal and skipGlobalToast', async () => {
    const payload = makeTriageResponse();
    mockGet.mockResolvedValueOnce(payload);
    const controller = new AbortController();

    const result = await getExecutionTriage(TASK_ID, EXEC_ID, controller.signal);

    expect(result).toEqual(payload);
    expect(mockGet).toHaveBeenCalledWith(
      `/tasks/${TASK_ID}/executions/${EXEC_ID}/triage`,
      { signal: controller.signal, skipGlobalToast: true },
    );
    expect(executionTriageKeys.detail(TASK_ID, EXEC_ID)).toEqual([
      'execution-triage',
      TASK_ID,
      EXEC_ID,
    ]);
  });

  it('calls POST /tasks/:taskId/executions/:execId/triage/launch-employee with body and skipGlobalToast', async () => {
    const response: LaunchTriageEmployeeResponse = {
      sessionId: 'sess-001',
      employeeId: EMP_ID_1,
      workbenchUrl: `/workbench?session=sess-001&employeeId=${EMP_ID_1}`,
      launchPrompt: 'scrubbed triage prompt',
      degraded: false,
    };
    mockPost.mockResolvedValueOnce(response);

    const result = await launchTriageEmployee(TASK_ID, EXEC_ID, {
      employeeId: EMP_ID_1,
      extraNote: 'check OOM spike',
    });

    expect(result).toEqual(response);
    expect(mockPost).toHaveBeenCalledWith(
      `/tasks/${TASK_ID}/executions/${EXEC_ID}/triage/launch-employee`,
      { employeeId: EMP_ID_1, extraNote: 'check OOM spike' },
      { skipGlobalToast: true },
    );
    expect(executionTriageApi.getTriage).toBe(getExecutionTriage);
    expect(executionTriageApi.launchEmployee).toBe(launchTriageEmployee);
  });
});

describe('ExecutionFailureTriagePanel UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    installMatchMedia(false);
    setLanguage('zh');
    mockCopyText.mockResolvedValue(true);
    mockFetchEmployeeDesk.mockResolvedValue(makeEmployeeDeskList());
  });

  afterEach(() => {
    cleanup();
    setLanguage('zh');
  });

  it('renders fingerprint card, recurrence stats, signature line, and collapsible sanitized log tail', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    renderPanel();

    const categoryTag = await screen.findByTestId('triage-category-tag');
    expect(categoryTag.textContent).toBe('OOM (137)');
    expect(screen.getByTestId('triage-storm-badge')).toBeTruthy();
    expect(screen.getByTestId('triage-consecutive-failures').textContent).toContain('4 次');
    expect(screen.getByTestId('triage-failures-24h').textContent).toContain('9 次');
    expect(screen.getByTestId('triage-signature-line').textContent).toContain(
      'JavaScript heap out of memory',
    );

    // 复制特征行
    fireEvent.click(screen.getByTestId('triage-copy-signature-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledWith(
        'FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory',
      );
    });

    // 默认折叠，点击展开脱敏错误日志尾
    expect(screen.queryByTestId('triage-log-tail-content')).toBeNull();
    const collapseHeader = within(screen.getByTestId('triage-log-tail-collapse')).getByText(
      /脱敏错误日志尾/,
    );
    fireEvent.click(collapseHeader);

    const logTail = await screen.findByTestId('triage-log-tail-content');
    expect(logTail.textContent).toContain('token=[REDACTED]');
  });

  it('formats Auth (401), Timeout (124), and Network category badges accurately', async () => {
    mockGet.mockResolvedValueOnce(
      makeTriageResponse({
        fingerprint: {
          failureCategory: 'auth',
          exitCode: null,
          signatureLine: 'HTTP 401 Unauthorized',
          errorLogTail: [],
        },
      }),
    );
    renderPanel();
    expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('Auth (401)');
    cleanup();

    mockGet.mockResolvedValueOnce(
      makeTriageResponse({
        fingerprint: {
          failureCategory: 'timeout',
          exitCode: 124,
          signatureLine: 'Command timed out after 300s',
          errorLogTail: [],
        },
      }),
    );
    renderPanel();
    expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('Timeout (124)');
    cleanup();

    mockGet.mockResolvedValueOnce(
      makeTriageResponse({
        fingerprint: {
          failureCategory: 'network',
          exitCode: null,
          signatureLine: 'ECONNREFUSED upstream',
          errorLogTail: [],
        },
      }),
    );
    renderPanel();
    expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('Network');
  });

  it('renders baseline delta card and invokes onOpenDiff with lastSuccessExecutionId', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    const onOpenDiff = vi.fn();
    renderPanel({ onOpenDiff });

    const baselineCard = await screen.findByTestId('triage-baseline-card');
    expect(within(baselineCard).getByTestId('triage-delta-version').textContent).toContain(
      '版本已变更',
    );
    expect(within(baselineCard).getByTestId('triage-delta-executor').textContent).toContain(
      '执行器已切换',
    );
    expect(within(baselineCard).getByTestId('triage-delta-duration').textContent).toContain(
      '+15.0s',
    );
    expect(screen.getByTestId('triage-param-added').textContent).toBe('+max_workers');
    expect(screen.getByTestId('triage-param-removed').textContent).toBe('-legacy_flag');
    expect(screen.getByTestId('triage-param-changed').textContent).toBe('~batch_size');

    fireEvent.click(screen.getByTestId('triage-open-diff-btn'));
    expect(onOpenDiff).toHaveBeenCalledWith(BASELINE_ID);
  });

  it('renders no-baseline alert gracefully when lastSuccessExecutionId is null', async () => {
    mockGet.mockResolvedValueOnce(
      makeTriageResponse({
        recurrence: { consecutiveFailures: 1, failuresLast24h: 1, lastSuccessAt: null },
        baselineDiff: {
          lastSuccessExecutionId: null,
          versionChanged: false,
          executorChanged: false,
          paramKeysDelta: { added: [], removed: [], changed: [] },
          durationDeltaMs: null,
        },
      }),
    );
    renderPanel();

    expect(await screen.findByTestId('triage-no-baseline-alert')).toBeTruthy();
    expect(screen.getByTestId('triage-last-success').textContent).toContain('暂无成功记录');
  });

  it('navigates to deepLink on knowledge card click and handles suggested action buttons', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    const onRetrigger = vi.fn();
    renderPanel({ onRetrigger });

    // 先点重试建议按钮 -> 走页面 onRetrigger 回调
    const retryActionBtn = await screen.findByTestId('triage-action-btn-retry_execution');
    fireEvent.click(retryActionBtn);
    expect(onRetrigger).toHaveBeenCalledTimes(1);

    // 点击知识库卡片 -> 跳转到 deepLink
    const kbCard = screen.getByTestId('triage-knowledge-item-0');
    expect(kbCard.textContent).toContain('批处理任务 OOM (137) 内存调优手册');
    fireEvent.click(kbCard);

    await waitFor(() => {
      expect(screen.getByTestId('current-location').textContent).toBe(
        '/knowledge-base?docId=kb-doc-1',
      );
    });
  });

  it('supports keyboard navigation on postmortem card and deepLink on executor action button', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    renderPanel();

    const pmCard = await screen.findByTestId('triage-knowledge-item-1');
    expect(pmCard.textContent).toContain('历史故障复盘');
    fireEvent.keyDown(pmCard, { key: 'Enter' });

    await waitFor(() => {
      expect(screen.getByTestId('current-location').textContent).toBe(
        '/incident-postmortems?id=pm-2026-12',
      );
    });
    cleanup();

    mockGet.mockResolvedValueOnce(makeTriageResponse());
    renderPanel();

    const checkExecutorBtn = await screen.findByTestId('triage-action-btn-check_executor');
    fireEvent.click(checkExecutorBtn);

    await waitFor(() => {
      expect(screen.getByTestId('current-location').textContent).toBe('/executors/exec-node-2');
    });
  });

  it('launches troubleshooting employee and automatically navigates to workbenchUrl on success', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    const workbenchUrl = `/workbench?session=sess-abc&employeeId=${EMP_ID_1}`;
    mockPost.mockResolvedValueOnce({
      sessionId: 'sess-abc',
      employeeId: EMP_ID_1,
      workbenchUrl,
      launchPrompt: 'scrubbed prompt',
      degraded: false,
    } satisfies LaunchTriageEmployeeResponse);

    renderPanel();
    await screen.findByTestId('triage-category-tag');

    // 打开一键拉起排障数字员工弹窗
    fireEvent.click(screen.getByTestId('triage-launch-employee-btn'));
    await waitFor(() => {
      expect(mockFetchEmployeeDesk).toHaveBeenCalledWith({ page: 1, pageSize: 100 });
    });

    const submitBtn = screen.getByTestId('triage-launch-submit-btn') as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // 下拉选择已授权数字员工
    const selectInput = screen.getByLabelText('选择已授权数字员工');
    fireEvent.mouseDown(selectInput);
    const empOption = await screen.findByText('值班排障专家 · SRE On-Call');
    fireEvent.click(empOption);

    // 填写操作员补充说明
    const noteInput = screen.getByTestId('triage-extra-note-input');
    fireEvent.change(noteInput, { target: { value: '请重点核对 batch_size 变更后的内存曲线' } });

    expect(submitBtn.disabled).toBe(false);
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        `/tasks/${TASK_ID}/executions/${EXEC_ID}/triage/launch-employee`,
        {
          employeeId: EMP_ID_1,
          extraNote: '请重点核对 batch_size 变更后的内存曲线',
        },
        { skipGlobalToast: true },
      );
    });

    await waitFor(() => {
      expect(mockMessageSuccess).toHaveBeenCalled();
      expect(screen.getByTestId('current-location').textContent).toBe(workbenchUrl);
    });
  });

  it('后退到另一条执行后，迟到的员工排障成功不抢导航，只接受当前执行的成功', async () => {
    const locationA = `${executionPath(EXEC_ID)}?tab=report`;
    const locationB = `${executionPath(OTHER_EXEC_ID)}?tab=logs`;
    const location = () => screen.getByTestId('current-location').textContent;
    const workbenchA = `/workbench?session=late-session-a&employeeId=${EMP_ID_1}`;
    const workbenchB = `/workbench?session=current-session-b&employeeId=${EMP_ID_2}`;
    const resultA: LaunchTriageEmployeeResponse = {
      sessionId: 'late-session-a', employeeId: EMP_ID_1, workbenchUrl: workbenchA,
      launchPrompt: '脱敏样本 A', degraded: false,
    };
    const resultB: LaunchTriageEmployeeResponse = {
      sessionId: 'current-session-b', employeeId: EMP_ID_2, workbenchUrl: workbenchB,
      launchPrompt: '脱敏样本 B', degraded: false,
    };
    const reportB = makeTriageResponse();
    const signatureB = '执行 B 的独立故障指纹';
    mockGet.mockResolvedValueOnce(makeTriageResponse()).mockResolvedValueOnce({
      ...reportB,
      executionId: OTHER_EXEC_ID,
      fingerprint: { ...reportB.fingerprint, signatureLine: signatureB },
    });
    let finishA!: (value: LaunchTriageEmployeeResponse) => void;
    const pendingA = new Promise<LaunchTriageEmployeeResponse>(resolve => { finishA = resolve; });
    mockPost.mockReturnValueOnce(pendingA);

    async function openAndChooseEmployee(label: string) {
      fireEvent.click(screen.getByTestId('triage-launch-employee-btn'));
      fireEvent.mouseDown(await screen.findByLabelText('选择已授权数字员工'));
      fireEvent.click(await screen.findByText(label));
    }

    renderPanel({ initialLocation: locationA, previousLocation: locationB });
    await screen.findByTestId('triage-category-tag');
    expect(location()).toBe(locationA);
    await openAndChooseEmployee('值班排障专家 · SRE On-Call');
    fireEvent.change(screen.getByTestId('triage-extra-note-input'), { target: { value: '  仅执行 A 的备注  ' } });
    fireEvent.click(screen.getByTestId('triage-launch-submit-btn'));
    expect(mockFetchEmployeeDesk).toHaveBeenCalledExactlyOnceWith({ page: 1, pageSize: 100 });
    expect(mockPost).toHaveBeenCalledExactlyOnceWith(
      `${triagePath(EXEC_ID)}/launch-employee`,
      { employeeId: EMP_ID_1, extraNote: '仅执行 A 的备注' },
      { skipGlobalToast: true },
    );

    fireEvent.click(screen.getByRole('button', { name: '测试历史后退' }));
    expect(location()).toBe(locationB);
    expect((await screen.findByTestId('triage-signature-line')).textContent).toContain(signatureB);
    expect(mockGet.mock.calls.map(([url]) => url)).toEqual([triagePath(EXEC_ID), triagePath(OTHER_EXEC_ID)]);
    expect(screen.queryByRole('dialog')).toBeNull();
    await act(async () => { finishA(resultA); await pendingA; });

    expect({ location: location(), successes: mockMessageSuccess.mock.calls }).toEqual({ location: locationB, successes: [] });
    expect(screen.getByTestId('triage-signature-line').textContent).toContain(signatureB);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mockPost).toHaveBeenCalledTimes(1);

    await openAndChooseEmployee('数据管道助手 · ETL Debugger');
    expect((screen.getByTestId('triage-extra-note-input') as HTMLTextAreaElement).value).toBe('');
    mockPost.mockResolvedValueOnce(resultB);
    fireEvent.click(screen.getByTestId('triage-launch-submit-btn'));
    await waitFor(() => expect(location()).toBe(workbenchB));
    expect(mockPost).toHaveBeenCalledTimes(2);
    expect(mockPost).toHaveBeenNthCalledWith(
      2, `${triagePath(OTHER_EXEC_ID)}/launch-employee`, { employeeId: EMP_ID_2 }, { skipGlobalToast: true },
    );
    expect(mockMessageSuccess).toHaveBeenCalledExactlyOnceWith('排障会话已创建，正在跳转数字员工工作台');
  });

  it('handles degraded launch mode: previews launchPrompt, supports copy and workbench navigation', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    const degradedUrl = `/workbench?employeeId=${EMP_ID_1}&source=triage&taskId=${TASK_ID}&execId=${EXEC_ID}`;
    const promptText = '请协助排查自动化任务执行异常：OOM (137) [REDACTED]';
    mockPost.mockResolvedValueOnce({
      sessionId: null,
      employeeId: EMP_ID_1,
      workbenchUrl: degradedUrl,
      launchPrompt: promptText,
      degraded: true,
    } satisfies LaunchTriageEmployeeResponse);

    renderPanel();
    await screen.findByTestId('triage-category-tag');

    fireEvent.click(screen.getByTestId('triage-launch-employee-btn'));
    await waitFor(() => {
      expect(mockFetchEmployeeDesk).toHaveBeenCalledTimes(1);
    });

    const selectInput = screen.getByLabelText('选择已授权数字员工');
    fireEvent.mouseDown(selectInput);
    fireEvent.click(await screen.findByText('值班排障专家 · SRE On-Call'));

    fireEvent.click(screen.getByTestId('triage-launch-submit-btn'));

    // 停留在弹窗并呈现降级态与脱敏 Prompt
    const degradedBox = await screen.findByTestId('triage-launch-degraded-box');
    expect(within(degradedBox).getByTestId('triage-launch-prompt-preview').textContent).toBe(
      promptText,
    );

    // 复制 launchPrompt
    fireEvent.click(screen.getByTestId('triage-copy-launch-prompt-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledWith(promptText);
    });

    // 跳转工作台
    fireEvent.click(screen.getByTestId('triage-goto-workbench-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('current-location').textContent).toBe(degradedUrl);
    });
  });

  it('shows inline error in modal when launch fails and handles empty authorized employee list', async () => {
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    mockFetchEmployeeDesk.mockResolvedValueOnce(makeEmployeeDeskList([]));

    renderPanel();
    await screen.findByTestId('triage-category-tag');

    fireEvent.click(screen.getByTestId('triage-launch-employee-btn'));
    expect(await screen.findByTestId('triage-employee-empty')).toBeTruthy();
    cleanup();

    // 模拟拉起失败 403
    mockGet.mockResolvedValueOnce(makeTriageResponse());
    mockFetchEmployeeDesk.mockResolvedValueOnce(makeEmployeeDeskList());
    mockPost.mockRejectedValueOnce({ message: '无权操作该任务或缺少数字员工有效授权' });

    renderPanel();
    await screen.findByTestId('triage-category-tag');
    fireEvent.click(screen.getByTestId('triage-launch-employee-btn'));
    await waitFor(() => expect(mockFetchEmployeeDesk).toHaveBeenCalled());

    fireEvent.mouseDown(screen.getByLabelText('选择已授权数字员工'));
    fireEvent.click(await screen.findByText('值班排障专家 · SRE On-Call'));
    fireEvent.click(screen.getByTestId('triage-launch-submit-btn'));

    const errAlert = await screen.findByTestId('triage-launch-error');
    expect(errAlert.textContent).toContain('无权操作该任务或缺少数字员工有效授权');
  });

  it('shows StateError on initial load failure and recovers on retry', async () => {
    mockGet.mockRejectedValueOnce(new Error('Network down'));
    renderPanel();

    const errorBox = await screen.findByTestId('triage-error-state');
    expect(errorBox.textContent).toContain('Network down');

    mockGet.mockResolvedValueOnce(makeTriageResponse());
    const retryBtn = within(errorBox).getByRole('button', { name: /重试/ });
    fireEvent.click(retryBtn);

    expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('OOM (137)');
  });

  describe('warm refresh and execution changes', () => {
    const unexpectedTransport = vi.fn((): never => { throw new Error('Unexpected transport in triage test'); });

    beforeEach(() => {
      mockGet.mockReset();
      unexpectedTransport.mockClear();
      vi.spyOn(globalThis, 'fetch').mockImplementation(unexpectedTransport);
      vi.spyOn(XMLHttpRequest.prototype, 'send').mockImplementation(unexpectedTransport);
    });

    afterEach(() => {
      vi.restoreAllMocks();
      expect(unexpectedTransport).not.toHaveBeenCalled();
    });

    it('retains usable same-execution data through refresh failure and repeated local retry', async () => {
      const location = `${executionPath(EXEC_ID)}?tab=report&source=ops#diagnosis`;
      const onRetrigger = vi.fn();
      const previous = makeTriageResponse();
      const fresh = makeTriageResponse({
        fingerprint: { failureCategory: 'timeout', exitCode: 124, signatureLine: 'Fresh triage signature', errorLogTail: [] },
        suggestedActions: [],
      });
      const refresh = deferTriage();
      const firstRetry = deferTriage();
      const secondRetry = deferTriage();
      mockGet.mockResolvedValueOnce(previous).mockReturnValueOnce(refresh.promise)
        .mockReturnValueOnce(firstRetry.promise).mockReturnValueOnce(secondRetry.promise);
      renderPanel({ initialLocation: location, onRetrigger });
      await screen.findByTestId('triage-category-tag');
      const refreshButton = screen.getByTestId('triage-refresh-btn');
      const isRefreshing = () => refreshButton.classList.contains('ant-btn-loading');
      const expectOnlyReads = (count: number) => {
        expectScopedTriageReads(Array(count).fill(EXEC_ID), location);
        expect(onRetrigger).not.toHaveBeenCalled();
      };
      const expectPrevious = () => {
        expect(screen.getByTestId('triage-category-tag').textContent).toBe('OOM (137)');
        expect(screen.getByTestId('triage-signature-line').textContent).toContain(previous.fingerprint.signatureLine);
        expect(screen.getByTestId('triage-action-row-retry_execution').textContent).toContain('验证修复后重试执行');
      };
      const expectPending = async (count: number) => {
        await waitFor(() => expect(isRefreshing()).toBe(true));
        expect(screen.queryByTestId('triage-loading-skeleton')).toBeNull();
        expect(screen.queryByTestId('triage-error-state')).toBeNull();
        expectPrevious();
        expectOnlyReads(count);
      };

      await waitFor(() => expect(isRefreshing()).toBe(false));
      expectOnlyReads(1);
      fireEvent.click(refreshButton);
      await expectPending(2);
      await refresh.fail('Refresh unavailable');
      await waitFor(() => expect(isRefreshing()).toBe(false));
      expectPrevious();
      expectOnlyReads(2);
      const retry = expectInlineRetry('Refresh unavailable');
      fireEvent.click(screen.getByTestId('triage-copy-signature-btn'));
      await waitFor(() => expect(mockCopyText).toHaveBeenCalledExactlyOnceWith(previous.fingerprint.signatureLine));

      fireEvent.click(retry);
      await expectPending(3);
      await firstRetry.fail('Retry also unavailable');
      await waitFor(() => expect(isRefreshing()).toBe(false));
      expectPrevious();
      expectOnlyReads(3);
      expect(screen.queryByText('Refresh unavailable')).toBeNull();

      fireEvent.click(expectInlineRetry('Retry also unavailable'));
      await expectPending(4);
      await secondRetry.succeed(fresh);
      await waitFor(() => expect(isRefreshing()).toBe(false));
      expect(screen.queryByTestId('triage-error-state')).toBeNull();
      expect(screen.getByTestId('triage-category-tag').textContent).toBe('Timeout (124)');
      expect(screen.getByTestId('triage-signature-line').textContent).toContain('Fresh triage signature');
      expect(screen.queryByTestId('triage-action-row-retry_execution')).toBeNull();
      expectOnlyReads(4);
    });

    it('does not show retained or late A content after the real route changes to execution B', async () => {
      const lateA = deferTriage();
      const initialB = deferTriage();
      const locationB = `${executionPath(OTHER_EXEC_ID)}?tab=retry&source=neighbor#diagnosis`;
      const reportB = makeTriageResponse({
        executionId: OTHER_EXEC_ID,
        fingerprint: { failureCategory: 'timeout', exitCode: 124, signatureLine: 'Execution B signature', errorLogTail: [] },
        suggestedActions: [],
      });
      mockGet.mockResolvedValueOnce(makeTriageResponse()).mockReturnValueOnce(lateA.promise)
        .mockReturnValueOnce(initialB.promise);
      renderPanel({ executionLink: locationB });
      expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('OOM (137)');
      const refreshButton = screen.getByTestId('triage-refresh-btn');
      await waitFor(() => expect(refreshButton.classList.contains('ant-btn-loading')).toBe(false));
      fireEvent.click(refreshButton);
      expectScopedTriageReads([EXEC_ID, EXEC_ID], executionPath(EXEC_ID));
      fireEvent.click(screen.getByRole('link', { name: '查看另一条执行' }));
      expectScopedTriageReads([EXEC_ID, EXEC_ID, OTHER_EXEC_ID], locationB);

      const expectNoA = () => {
        expect(screen.queryByTestId('triage-category-tag'), '切到 B 后不能保留 A 的故障分类').toBeNull();
        expect(screen.queryByTestId('triage-signature-line')).toBeNull();
        expect(screen.queryByTestId('triage-action-row-retry_execution')).toBeNull();
        expect(screen.queryByTestId('triage-error-state')).toBeNull();
        expect(screen.getByTestId('triage-loading-skeleton')).toBeTruthy();
      };
      expectNoA();
      await lateA.fail('Late execution A failure');
      expectNoA();
      expectScopedTriageReads([EXEC_ID, EXEC_ID, OTHER_EXEC_ID], locationB);

      await initialB.succeed(reportB);
      expect((await screen.findByTestId('triage-category-tag')).textContent).toBe('Timeout (124)');
      expect(screen.getByTestId('triage-signature-line').textContent).toContain('Execution B signature');
      expect(screen.queryByTestId('triage-error-state')).toBeNull();
      expectScopedTriageReads([EXEC_ID, EXEC_ID, OTHER_EXEC_ID], locationB);
    });
  });

  it('supports English copy, dark theme, prefers-reduced-motion without transition: all, and zero AntD deprecation errors', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      installMatchMedia(true);
      setLanguage('en');
      mockGet.mockResolvedValueOnce(makeTriageResponse());

      const { container } = renderPanel({ onOpenDiff: vi.fn(), dark: true });

      await screen.findByTestId('triage-category-tag');
      expect(screen.getByText('Intelligent Failure Triage & Employee Handoff')).toBeTruthy();
      expect(screen.getByTestId('triage-launch-employee-btn').textContent).toContain(
        'Launch Troubleshooting Employee',
      );
      expect(screen.getByTestId('triage-open-diff-btn').textContent).toContain('Open Full Diff');

      // 验证 reduced-motion 下无 transition: all
      const knowledgeCard = screen.getByTestId('triage-knowledge-item-0');
      expect(knowledgeCard.style.transition).toBe('none');
      expect(container.innerHTML).not.toMatch(/transition\s*:\s*all/i);

      const antdWarnings = errorSpy.mock.calls
        .map((args) => args.map(String).join(' '))
        .filter((msg) => /deprecated|rc-collapse|Sum of column/i.test(msg));
      expect(antdWarnings).toEqual([]);
    } finally {
      errorSpy.mockRestore();
    }
  });
});
