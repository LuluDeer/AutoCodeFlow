/**
 * B-14（前端最小步）+ B-8（前端半边）回归：AgentSessionsPage
 *  ① 15s 轮询自动刷新——interval 注入 + 失焦暂停（对齐 ExecutionsPage 先例）；
 *  ② resumable 集合排除 running——后端对 running 会话的 resume 返回 409，
 *     前端同步隐藏「恢复」入口（B-8 双保险的前端半边）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor, act, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Modal } from 'antd';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';

vi.mock('../api/agent', () => ({
  agentApi: {
    listSessionGrants: vi.fn().mockResolvedValue([]),
    list: vi.fn(),
    detail: vi.fn(),
    resume: vi.fn(),
    budget: vi.fn(),
    create: vi.fn(),
    listApprovals: vi.fn(),
    grantApproval: vi.fn(),
    denyApproval: vi.fn(),
  },
  AGENT_SESSION_STATUSES: [
    'pending',
    'running',
    'waiting_input',
    'succeeded',
    'failed',
    'aborted',
    'budget_exceeded',
  ],
}));

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（对齐既有页面测试先例）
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

const realSetInterval = globalThis.setInterval;

// locales 由主控独占；这里只在本测试进程注册待落地的新键，验证写操作确认口径。
i18n.addResourceBundle('zh', 'translation', {
  agents: { resumeConfirm: {
    title: '恢复会话？',
    description: '将重新执行该会话，可能产生写操作与 token 成本。',
    ok: '确认恢复',
    cancel: '取消',
  } },
}, true, true);
i18n.addResourceBundle('en', 'translation', {
  agents: { resumeConfirm: {
    title: 'Resume session?',
    description: 'This re-runs the session and may perform writes and consume tokens.',
    ok: 'Resume',
    cancel: 'Cancel',
  } },
}, true, true);
void i18n.changeLanguage('zh');

/** URL-SYNC-01：页面消费 useSearchParams——渲染需包 Router 上下文 */
function renderPage() {
  return render(
    <MemoryRouter>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

const sessionOf = (id: string, status: string): AgentSession => ({
  id,
  kind: 'incident',
  status,
  title: `session-${id}`,
  triggerSource: 'cron',
  // G4 起 AgentSession.createdBy 是必填字段（'user:<name>' / 'system:cron' / null=存量未知）
  createdBy: null,
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 1,
  totalTokensIn: 1,
  totalTokensOut: 1,
  totalToolCalls: 0,
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

beforeEach(() => {
  setVisibility('visible');
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf('s-run', 'running'), sessionOf('s-wait', 'waiting_input')],
    total: 2,
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id, id === 's-run' ? 'running' : 'waiting_input'),
    steps: [],
    toolCalls: [],
    children: [],
  }));
  vi.mocked(agentApi.resume).mockReset().mockResolvedValue({ ok: true });
  // A1 审批闭环：详情抽屉会拉审批单列表（默认空，本文件用例不涉审批）
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40,
    maxTokens: 1000,
    wallClockMs: 60000,
    maxToolCalls: 20,
  });
});

afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
  vi.restoreAllMocks();
  delete (document as unknown as Record<string, unknown>).visibilityState;
});

describe('B-14 AgentSessionsPage 15s 轮询', () => {
  it('interval 注入：可见时每拍静默刷新；标签页隐藏时跳过本拍', async () => {
    const pollers: Array<() => void> = [];
    vi.spyOn(globalThis, 'setInterval').mockImplementation(((fn: () => void, delay?: number) => {
      if (delay === 15_000) {
        pollers.push(fn);
        return 0 as never;
      }
      return realSetInterval(fn as never, delay as never) as never;
    }) as never);

    renderPage();
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(1));

    await act(async () => {
      pollers[0]();
    });
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));

    setVisibility('hidden');
    await act(async () => {
      pollers[0]();
    });
    expect(agentApi.list).toHaveBeenCalledTimes(2);
  });
});

describe('B-8 resumable 集合排除 running', () => {
  it('running 会话详情不出现「恢复」按钮；waiting_input 出现', async () => {
    renderPage();
    await screen.findByText('session-s-run');

    // 行内「详 情」按钮进详情（antd 两字按钮插空格）；行本身不可点
    const detailButtons = await screen.findAllByText('详 情');
    expect(detailButtons.length).toBe(2); // s-run 行在前、s-wait 行在后
    fireEvent.click(detailButtons[0]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-run'));
    // 抽屉打开的标志：meta 标签页出现
    await screen.findByText('上下文与结论');
    expect(screen.queryByText('恢复')).toBeNull();
    expect(screen.queryByText('恢 复')).toBeNull();

    // 打开第二行（waiting_input）：恢复入口在
    fireEvent.click((await screen.findAllByText('详 情'))[1]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-wait'));
    await waitFor(() => {
      const resume = screen.queryByText('恢复') ?? screen.queryByText('恢 复');
      expect(resume).toBeTruthy();
    });
  });
});

describe('恢复会话写操作确认', () => {
  it('单击「恢复」先出确认：取消不发请求；确认后仅发一次 resume', async () => {
    vi.mocked(agentApi.detail).mockImplementation(async (id: string) => ({
      session: sessionOf(id, 'failed'),
      steps: [], toolCalls: [], children: [],
    }));
    renderPage();
    await screen.findByText('session-s-run');
    fireEvent.click((await screen.findAllByText('详 情'))[0]);
    await screen.findByText('上下文与结论');
    const resumeButton = await screen.findByText(/恢\s*复/);

    fireEvent.click(resumeButton);
    expect((await screen.findAllByText('恢复会话？')).length).toBeGreaterThan(0);
    expect(screen.getByText(/可能产生写操作与 token 成本/)).toBeTruthy();
    expect(agentApi.resume).not.toHaveBeenCalled();

    // 抽屉里新增了「取消会话」按钮（I10），确认框的「取消」要限定在弹窗内取。
    const confirmDialog = document.querySelector('.ant-modal-confirm') as HTMLElement;
    fireEvent.click(within(confirmDialog).getByRole('button', { name: /取\s*消/ }));
    Modal.destroyAll();
    document.querySelectorAll('.ant-modal-wrap, .ant-modal-root').forEach((n) => n.remove());
    expect(agentApi.resume).not.toHaveBeenCalled();

    fireEvent.click(await screen.findByText(/恢\s*复/));
    fireEvent.click(await screen.findByRole('button', { name: '确认恢复' }));
    await waitFor(() => expect(agentApi.resume).toHaveBeenCalledExactlyOnceWith('s-run'));
  });
});

describe('观测审计 P2：人工会话入口（新建会话）', () => {
  it('填写类型/标题后调用 agentApi.create 并刷新列表', async () => {
    vi.mocked(agentApi.create).mockReset().mockResolvedValue({ id: 's-new', status: 'pending' });
    renderPage();
    await screen.findByText('session-s-run');

    fireEvent.click(screen.getAllByText('新建会话')[0]);
    const dialog = await screen.findByText('新建 Agent 会话');
    const modal = dialog.closest('.ant-modal') as HTMLElement;
    fireEvent.change(within(modal).getByPlaceholderText('例如：昨天为什么挂了'), {
      target: { value: '排查一下' },
    });
    fireEvent.click(within(modal).getByRole('button', { name: '新建会话' }));

    // 仅填标题也保留原操作路径，但模型只读 context；用用户原文作为问题。
    await waitFor(() => expect(agentApi.create).toHaveBeenCalledWith({
      kind: 'chat', title: '排查一下', context: { question: '排查一下' },
    }));
    // 创建后刷新列表（load 的第二次调用）
    await waitFor(() => expect(agentApi.list).toHaveBeenCalledTimes(2));
  });

  it('上下文不是 JSON 对象 → 前端拒绝提交（不把脏数据发给后端）', async () => {
    vi.mocked(agentApi.create).mockReset();
    renderPage();
    await screen.findByText('session-s-run');

    fireEvent.click(screen.getAllByText('新建会话')[0]);
    const dialog = await screen.findByText('新建 Agent 会话');
    const modal = dialog.closest('.ant-modal') as HTMLElement;
    fireEvent.change(
      within(modal).getByPlaceholderText('例如：{"question": "昨天的执行为什么失败"}'),
      { target: { value: '{not-json' } },
    );
    fireEvent.click(within(modal).getByRole('button', { name: '新建会话' }));

    await waitFor(() => expect(screen.getByText('上下文必须是 JSON 对象')).toBeTruthy());
    expect(agentApi.create).not.toHaveBeenCalled();
  });
});

describe('观测审计 P3：budget_exceeded 不显示「恢复」入口', () => {
  it('后端对 budget_exceeded 固定回 ok:false，前端不再给死入口', async () => {
    vi.mocked(agentApi.detail).mockImplementation(async (id: string) => ({
      session: sessionOf(id, id === 's-run' ? 'running' : 'budget_exceeded'),
      steps: [],
      toolCalls: [],
      children: [],
    }));
    renderPage();
    await screen.findByText('session-s-run');
    const detailButtons = await screen.findAllByText('详 情');
    fireEvent.click(detailButtons[1]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-wait'));
    await screen.findByText('上下文与结论');
    expect(screen.queryByText('恢复')).toBeNull();
    expect(screen.queryByText('恢 复')).toBeNull();
  });
});

// UIUX-F-2（审计 P2-1，同型 SOPS-RACE-01）：openDetail 无「谁是最新」判据时，
// 先点 A（响应慢）再点 B（响应快），A 的旧响应晚到会把 B 抽屉的
// steps/toolCalls/children 覆盖成 A 的数据——标题是 B、内容是 A。
describe('UIUX-F-2 openDetail 竞态守卫', () => {
  const stepOf = (id: string, sessionId: string, content: string) => ({
    id, sessionId, seq: 1, role: 'assistant', content, reasoning: null,
    toolCallsJson: null, toolCallId: null, tokensIn: 0, tokensOut: 0,
    latencyMs: 1, provider: null, model: null, summary: null,
    createdAt: '2026-01-01T00:00:00Z',
  });

  it('慢的旧会话响应晚到，不得覆盖新选中会话的详情', async () => {
    let resolveA!: (v: Awaited<ReturnType<typeof agentApi.detail>>) => void;
    vi.mocked(agentApi.detail).mockImplementation(async (id: string) => {
      if (id === 's-run') {
        return new Promise((resolve) => { resolveA = resolve; }); // A 慢
      }
      return { // B 快
        session: sessionOf('s-wait', 'waiting_input'),
        steps: [stepOf('st-b', 's-wait', 'STEP-B-CONTENT')],
        toolCalls: [],
        children: [],
      };
    });

    renderPage();
    await screen.findByText('session-s-run');
    const detailButtons = await screen.findAllByText('详 情');

    // 先点 A（挂起）→ 再点 B（立即返回）
    fireEvent.click(detailButtons[0]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-run'));
    fireEvent.click((await screen.findAllByText('详 情'))[1]);
    await waitFor(() => expect(agentApi.detail).toHaveBeenCalledWith('s-wait'));
    await screen.findByText('STEP-B-CONTENT');

    // A 的慢响应此刻才到达——必须被丢弃，抽屉仍是 B 的内容
    await act(async () => {
      resolveA({
        session: sessionOf('s-run', 'running'),
        steps: [stepOf('st-a', 's-run', 'STEP-A-STALE-CONTENT')],
        toolCalls: [],
        children: [],
      });
    });
    expect(screen.queryByText('STEP-A-STALE-CONTENT')).toBeNull();
    expect(screen.getByText('STEP-B-CONTENT')).toBeTruthy();
  });
});
