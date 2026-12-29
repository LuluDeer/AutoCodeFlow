/**
 * WorkbenchPage 契约（单一流程）：SSE 截断提示 + 取消二次确认。
 * 旧版草稿卡的时间戳断言随双轨 UI 一并下线。
 * Level: 单测 / 内存替身（API 与 SSE 全 mock）。
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchPage from '../pages/WorkbenchPage';
import { renderWorkbench } from './workbench-legacy-helper';
import {
  cancelWorkbenchSession,
  getWorkbenchSession,
  listWorkbenchSessions,
} from '../api/workbench';
import * as ephemeralApi from '../api/ephemeralAndPrefs';
import { useAuthStore } from '../store/auth';
import type { CreateEphemeralSessionResponse } from '../components/workbench/ephemeralAndPrefsTypes';
import type { WorkbenchSessionDetail } from '../pages/workbench/types-public';

const { createSseClientMock } = vi.hoisted(() => ({
  createSseClientMock: vi.fn(),
}));

vi.mock('../api/sse-client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/sse-client')>();
  return { ...actual, createSseClient: createSseClientMock };
});

vi.mock('../components/workbench/CrossSessionSearchModal', () => ({
  default: ({
    open,
    onJumpToSessionStep,
  }: {
    open: boolean;
    onJumpToSessionStep?: (sessionId: string, stepSeq: number) => void;
  }) =>
    open ? (
      <div data-testid="mock-cross-search-modal">
        <button
          type="button"
          data-testid="mock-jump-session-b-step-2"
          onClick={() =>
            onJumpToSessionStep?.('44444444-4444-4444-8444-444444444444', 2)
          }
        >
          Jump B#2
        </button>
      </div>
    ) : null,
}));

vi.mock('../api/workbench', () => ({
  previewPlan: vi.fn(),
  commitPlan: vi.fn(),
  createWorkbenchSession: vi.fn(),
  getWorkbenchSession: vi.fn(),
  listWorkbenchSessions: vi.fn(),
  createWorkbenchChatSession: vi.fn(),
  postWorkbenchMessage: vi.fn(),
  cancelWorkbenchSession: vi.fn(),
  decideWorkbenchApproval: vi.fn(),
  convertSessionToSop: vi.fn(),
}));

const SESSION_ID = '33333333-3333-4333-8333-333333333333';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

type CapturedOptions = {
  events: Record<string, (e: { data: string }) => void>;
  onStatus?: (status: string) => void;
};

function captured(): CapturedOptions {
  return createSseClientMock.mock.calls[0]?.[0] as CapturedOptions;
}

function detail(): WorkbenchSessionDetail {
  return {
    sessionId: SESSION_ID,
    kind: 'chat',
    status: 'running',
    stepCount: 0,
    steps: [],
    toolCallCount: 0,
    toolCalls: [],
    approvals: {},
    approvalItems: [],
    artifacts: [],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function ephemeralSession(token: string): CreateEphemeralSessionResponse {
  return {
    token,
    title: '无痕会话',
    expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
    ttlMinutes: 30,
    turnCount: 0,
    zeroPersistence: true,
    memoryExtractionDisabled: true,
  };
}

function ephemeralReply(token: string, prompt: string, answer: string): ephemeralApi.SendEphemeralMessageResponse {
  const createdAt = new Date().toISOString();
  return {
    token,
    userTurn: { seq: 1, role: 'user', content: prompt, createdAt },
    assistantTurn: { seq: 2, role: 'assistant', content: answer, createdAt },
    expiresAt: ephemeralSession(token).expiresAt,
  };
}

async function renderBlankEphemeralWorkbench() {
  window.history.replaceState({}, '', '/workbench');
  window.localStorage.removeItem('workbench.sessionId');
  vi.spyOn(ephemeralApi, 'fetchUserWorkbenchPrefs').mockResolvedValue({
    userId: 42,
    pinnedPresetIds: [],
    ephemeralByDefault: true,
    defaultSamplingParams: {},
    updatedAt: null,
  });
  renderWorkbench(<WorkbenchPage />);
  await waitFor(() => {
    expect(screen.getByTestId('workbench-empty-ephemeral-strip').getAttribute('data-ephemeral-default')).toBe('true');
  });
}

function sendPrompt(prompt: string) {
  fireEvent.change(screen.getByTestId('workbench-composer-input'), { target: { value: prompt } });
  fireEvent.click(screen.getByTestId('workbench-send'));
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
  window.history.replaceState({}, '', `/workbench?session=${SESSION_ID}`);
  window.localStorage.setItem('workbench.sessionId', SESSION_ID);
  useAuthStore.setState({ user: { id: 42, username: 'alice', role: 'user' } });
  vi.stubGlobal('EventSource', class FakeEventSource {});
  createSseClientMock.mockReset().mockImplementation((options: CapturedOptions) => {
    options.onStatus?.('live');
    return { close: vi.fn() };
  });
  vi.mocked(getWorkbenchSession).mockReset().mockResolvedValue(detail() as never);
  vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(cancelWorkbenchSession).mockReset().mockResolvedValue({ ok: true } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.history.replaceState({}, '', '/');
});

describe('WorkbenchPage 契约修复', () => {
  it('synced.truncated=true 在页面顶部显示历史截断提示', async () => {
    renderWorkbench(<WorkbenchPage />);
    await waitFor(() => expect(createSseClientMock).toHaveBeenCalled());

    await act(async () => {
      captured().events.synced({
        data: JSON.stringify({
          sessionId: SESSION_ID,
          lastSeq: 5000,
          status: 'running',
          activeStream: false,
          hasMore: true,
          truncated: true,
        }),
      });
    });

    expect(await screen.findByTestId('workbench-history-truncated')).toBeTruthy();
  });

  it('取消运行任务必须经 Popconfirm 二次确认', async () => {
    renderWorkbench(<WorkbenchPage />);
    const stop = await screen.findByTestId('workbench-stop');
    fireEvent.click(stop);
    expect(cancelWorkbenchSession).not.toHaveBeenCalled();

    const ok = await screen.findByTestId('workbench-cancel-confirm-ok');
    fireEvent.click(ok);
    await waitFor(() => expect(cancelWorkbenchSession).toHaveBeenCalledWith(SESSION_ID, { skipGlobalToast: true }));
  });

  it('新建任务使仍在创建中的无痕首发作废，不向旧会话发送消息', async () => {
    const oldCreate = deferred<CreateEphemeralSessionResponse>();
    const create = vi.spyOn(ephemeralApi, 'createEphemeralSession')
      .mockReturnValueOnce(oldCreate.promise)
      .mockResolvedValue(ephemeralSession('new-incognito'));
    const send = vi.spyOn(ephemeralApi, 'sendEphemeralMessage')
      .mockImplementation(async (token, { content }) => ephemeralReply(token, content, '首发回执'));
    await renderBlankEphemeralWorkbench();

    sendPrompt('作废的首发内容');
    expect(create).toHaveBeenCalledTimes(1);
    await act(async () => { fireEvent.click(screen.getByTestId('workbench-rail-empty-new')); });
    const freshInput = screen.getByTestId('workbench-composer-input') as HTMLTextAreaElement;
    expect(freshInput.value).toBe('');

    fireEvent.change(freshInput, { target: { value: '新会话首发内容' } });
    expect(screen.getByTestId('workbench-send').hasAttribute('disabled')).toBe(false);
    fireEvent.keyDown(freshInput, { key: 'Enter', code: 'Enter' });
    expect(create).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByTestId('workbench-send'));
    await screen.findByText('首发回执');

    await act(async () => { oldCreate.resolve(ephemeralSession('old-incognito')); });
    expect(screen.queryByText('作废的首发内容')).toBeNull();
    expect(create).toHaveBeenCalledTimes(2);
    expect(send.mock.calls).toEqual([['new-incognito', { content: '新会话首发内容' }]]);
  });

  it('新建任务后，已发送的旧无痕消息不能恢复旧回执或清掉新会话的发送状态', async () => {
    const oldSend = deferred<ephemeralApi.SendEphemeralMessageResponse>();
    const newSend = deferred<ephemeralApi.SendEphemeralMessageResponse>();
    const create = vi.spyOn(ephemeralApi, 'createEphemeralSession')
      .mockResolvedValueOnce(ephemeralSession('old-incognito'))
      .mockResolvedValueOnce(ephemeralSession('new-incognito'));
    const send = vi.spyOn(ephemeralApi, 'sendEphemeralMessage')
      .mockReturnValueOnce(oldSend.promise)
      .mockReturnValueOnce(newSend.promise);
    await renderBlankEphemeralWorkbench();

    sendPrompt('旧会话问题');
    await waitFor(() => expect(send).toHaveBeenCalledWith('old-incognito', { content: '旧会话问题' }));
    await screen.findByTestId('workbench-ephemeral-timeline');
    fireEvent.click(screen.getByTestId('workbench-rail-empty-new'));
    expect(screen.queryByTestId('workbench-ephemeral-timeline')).toBeNull();

    sendPrompt('新会话问题');
    await waitFor(() => expect(send).toHaveBeenCalledWith('new-incognito', { content: '新会话问题' }));
    const isSending = () => screen.getByTestId('workbench-send').classList.contains('ant-btn-loading');
    expect(isSending()).toBe(true);
    await act(async () => { oldSend.resolve(ephemeralReply('old-incognito', '旧会话问题', '旧会话答案')); });
    expect(screen.queryByText('旧会话答案')).toBeNull();
    expect(isSending()).toBe(true);

    await act(async () => { newSend.resolve(ephemeralReply('new-incognito', '新会话问题', '新会话答案')); });
    expect(isSending()).toBe(false);
    expect(screen.getAllByTestId('workbench-ephemeral-turn').map((turn) => turn.textContent)).toEqual([
      expect.stringContaining('新会话问题'),
      expect.stringContaining('新会话答案'),
    ]);
    expect(create).toHaveBeenCalledTimes(2);
    expect(send.mock.calls).toEqual([
      ['old-incognito', { content: '旧会话问题' }],
      ['new-incognito', { content: '新会话问题' }],
    ]);
  });

  /**
   * D 组 P2-4（真栈 500 注入）：会话列表读失败 ≠ 0 个会话。
   * 反证：旧代码在 listWorkbenchSessions reject 后 sessions=[]、sessionsTotal=0，
   * 页头渲染「0 个会话 · 0 个进行中」、左栏渲染「会话 0」——与「这不代表没有
   * 历史会话」的错误文案自相矛盾；下方「—」断言在旧代码上必红。
   */
  it('会话列表 500 → 页头/左栏计数显示「—」，不伪装成 0', async () => {
    vi.mocked(listWorkbenchSessions).mockReset().mockRejectedValue(new Error('injected 500') as never);
    renderWorkbench(<WorkbenchPage />);

    expect(await screen.findByText('获取工作台会话列表失败（这不代表没有历史会话，请重试）')).toBeTruthy();
    // 页头 meta 是一个组合节点（两个计数 + 分隔符），用 textContent 整体断言。
    expect(document.querySelector('.cxwb-meta')?.textContent).toBe('— 个会话 · — 个进行中');
    expect(screen.queryByText(/0 个会话/)).toBeNull();
    expect(screen.queryByText(/0 个进行中/)).toBeNull();
    expect(document.querySelector('.cxwb-rail-count')?.textContent).toBe('—');
  });

  it('会话列表正常返回 4 条 → 计数仍按真实数据渲染（错误态门控不回归）', async () => {
    vi.mocked(listWorkbenchSessions).mockReset().mockResolvedValue({
      items: [
        { sessionId: 's-1', title: '运行中', kind: 'chat', status: 'running', createdAt: null },
        { sessionId: 's-2', title: '等输入', kind: 'chat', status: 'waiting_input', createdAt: null },
        { sessionId: 's-3', title: '等审批', kind: 'chat', status: 'waiting_approval', createdAt: null },
        { sessionId: 's-4', title: '已完成', kind: 'chat', status: 'succeeded', createdAt: null },
      ],
      total: 4,
    } as never);
    renderWorkbench(<WorkbenchPage />);

    await waitFor(() => expect(document.querySelector('.cxwb-meta')?.textContent).toBe('4 个会话 · 3 个进行中'));
    expect(document.querySelector('.cxwb-rail-count')?.textContent).toBe('4');
  });

  it('Wave 58 P2-3: 运行中且已加载详情进入 polling 时仅显示 WorkbenchConnectionBanner，不叠加旧版壳层降级横幅', async () => {
    vi.mocked(getWorkbenchSession)
      .mockReset()
      .mockResolvedValueOnce(detail() as never)
      .mockImplementation(() => new Promise(() => {}) as never);

    renderWorkbench(<WorkbenchPage />);
    await waitFor(() => expect(createSseClientMock).toHaveBeenCalled());
    await screen.findByTestId('workbench-timeline');

    await act(async () => {
      captured().onStatus?.('reconnecting');
    });

    const banner = await screen.findByTestId('workbench-connection-banner');
    expect(banner.getAttribute('data-state')).toBe('polling');
    expect(banner.getAttribute('data-visible')).toBe('true');
    // 旧版 WorkbenchShell 降级 Alert 已被抑制，不产生双横幅堆叠
    expect(screen.queryByText('实时连接暂不可用，已切换为定时刷新。')).toBeNull();
  });

  it('Wave 58 P2-4: 跨会话跳转 pendingJumpStep 绑定目标 sessionId，并在切换无关会话或新建任务时清空', async () => {
    const SESSION_B_ID = '44444444-4444-4444-8444-444444444444';
    const SESSION_C_ID = '55555555-5555-4555-8555-555555555555';

    const makeStepsDetail = (sid: string, label: string): WorkbenchSessionDetail => ({
      sessionId: sid,
      title: label,
      kind: 'chat',
      status: 'completed',
      stepCount: 2,
      steps: [
        { seq: 1, role: 'user', content: `${label} user prompt` },
        { seq: 2, role: 'assistant', content: `${label} assistant answer` },
      ],
      toolCallCount: 0,
      toolCalls: [],
      approvals: {},
      approvalItems: [],
      artifacts: [],
    });

    let resolveB!: (v: WorkbenchSessionDetail) => void;
    let deferB = true;
    vi.mocked(getWorkbenchSession).mockImplementation((sid: string) => {
      if (sid === SESSION_ID) return Promise.resolve(makeStepsDetail(SESSION_ID, 'Session A')) as never;
      if (sid === SESSION_C_ID) return Promise.resolve(makeStepsDetail(SESSION_C_ID, 'Session C')) as never;
      if (sid === SESSION_B_ID) {
        if (deferB) {
          return new Promise<WorkbenchSessionDetail>((res) => {
            resolveB = res;
          }) as never;
        }
        return Promise.resolve(makeStepsDetail(SESSION_B_ID, 'Session B')) as never;
      }
      return Promise.resolve(makeStepsDetail(sid, sid)) as never;
    });
    vi.mocked(listWorkbenchSessions).mockResolvedValue({
      items: [
        { sessionId: SESSION_ID, title: 'Session A', kind: 'chat', status: 'completed', createdAt: null },
        { sessionId: SESSION_B_ID, title: 'Session B', kind: 'chat', status: 'completed', createdAt: null },
        { sessionId: SESSION_C_ID, title: 'Session C', kind: 'chat', status: 'completed', createdAt: null },
      ],
      total: 3,
    } as never);

    renderWorkbench(<WorkbenchPage />);
    await screen.findByText('Session A assistant answer');
    const railList = () => screen.getByTestId('workbench-session-list');

    // 1. 触发跨会话跳转到 Session B step 2，此时 Session B 详情尚未返回
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    fireEvent.click(await screen.findByTestId('workbench-rail-cross-search-btn'));
    fireEvent.click(await screen.findByTestId('mock-jump-session-b-step-2'));

    // Session A（即使存在 step 2）绝不能错误消费 Session B 的待跳转序号
    expect(document.querySelector('.wb-ux-step--jump-highlight')).toBeNull();

    // 2. 在 Session B 返回前切换到无关会话 Session C -> 清空 pendingJumpStep
    const sessionCBtn = await within(railList()).findByText('Session C');
    fireEvent.click(sessionCBtn);
    await screen.findByText('Session C assistant answer');
    expect(document.querySelector('.wb-ux-step--jump-highlight')).toBeNull();

    // 让旧的 Session B 请求收口，之后手动切换回 Session B -> 不应回放已清空的跳转
    deferB = false;
    await act(async () => {
      resolveB(makeStepsDetail(SESSION_B_ID, 'Session B'));
      await Promise.resolve();
    });
    fireEvent.click(within(railList()).getByText('Session B'));
    await screen.findByText('Session B assistant answer');
    expect(document.querySelector('.wb-ux-step--jump-highlight')).toBeNull();

    // 3. 切回 Session A 后直接跨会话跳转到 Session B step 2 -> Session B 正确高亮 step 2
    fireEvent.click(within(railList()).getByText('Session A'));
    await screen.findByText('Session A assistant answer');

    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    fireEvent.click(await screen.findByTestId('workbench-rail-cross-search-btn'));
    fireEvent.click(await screen.findByTestId('mock-jump-session-b-step-2'));

    await screen.findByText('Session B assistant answer');
    await waitFor(() => {
      const highlighted = document.querySelector<HTMLElement>(
        '[data-testid="workbench-step"][data-step-seq="2"].wb-ux-step--jump-highlight',
      );
      expect(highlighted).not.toBeNull();
    });

    // 4. 新建任务（handleNew）也会清空未消费的 pendingJumpStep
    deferB = true;
    fireEvent.click(within(railList()).getByText('Session A'));
    await screen.findByText('Session A assistant answer');
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    fireEvent.click(await screen.findByTestId('workbench-rail-cross-search-btn'));
    fireEvent.click(await screen.findByTestId('mock-jump-session-b-step-2'));
    fireEvent.click(screen.getByTestId('workbench-start-task'));
    await screen.findByTestId('workbench-empty-composer');
    deferB = false;
    await act(async () => {
      resolveB(makeStepsDetail(SESSION_B_ID, 'Session B'));
      await Promise.resolve();
    });
    fireEvent.click(within(railList()).getByText('Session B'));
    await screen.findByText('Session B assistant answer');
    expect(document.querySelector('.wb-ux-step--jump-highlight')).toBeNull();
  });
});
