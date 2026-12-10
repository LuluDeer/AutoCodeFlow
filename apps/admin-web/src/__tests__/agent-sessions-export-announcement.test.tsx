/**
 * A11Y-ASYNC：Agent 会话详情「导出转录」的在途播报回归。
 *
 * 缺陷形态：antd v6 的 Button `loading` 只转圈、不会重读按钮名；导出转录是
 * 「点下去等一会儿才有结果」的异步动作，读屏用户此前拿不到任何在途反馈。
 * 修法：按钮外提成 `pages/agent-sessions/TranscriptExportButton.tsx`，内部常驻一个
 * 视觉隐藏的 `role="status" aria-live="polite"` 播报区（文案复用**既有**键
 * `feedback.loading.ariaLabel`，与 BatchActionBar / ExecutionsPage 同一口径）。
 *
 * 本文件四条（判据逐条对应验收口径）：
 *  (a) 点击后按钮 `aria-busy="true"`、播报区出现「加载中」；
 *  (b) 导出 resolve 后 `aria-busy` 回 `"false"`、播报区文本清空；
 *  (c) 防刷屏反证：loading 期间无关 rerender（切页签）不替换播报区**文本节点**；
 *  (d) 导出失败（exportSession reject）时播报区不残留 loading 文案，既有 toast
 *      报错路径（showApiError → message.error）仍生效。
 *
 * mock 结构对齐 `agent-sessions-page-fixes.test.tsx`（api 层 mock + jsdom shim）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import AgentSessionsPage from '../pages/AgentSessionsPage';
import { agentApi } from '../api/agent';
import type { AgentSession } from '../api/agent';
import { message } from '../utils/toast';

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
    exportSession: vi.fn(),
    backloggedCount: vi.fn(),
    listPendingApprovals: vi.fn(),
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

// jsdom 缺失 antd 依赖的浏览器 API，先行补齐（既有页面测试先例）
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

const sessionOf = (id: string): AgentSession => ({
  id,
  kind: 'incident',
  status: 'waiting_input',
  title: `session-${id}`,
  triggerSource: 'cron',
  createdBy: 'user:alice',
  parentSessionId: null,
  contextJson: {},
  scopeJson: {},
  budgetJson: null,
  resultJson: null,
  summary: null,
  errorMessage: null,
  totalSteps: 0,
  totalTokensIn: 0,
  totalTokensOut: 0,
  totalToolCalls: 0,
  waitingFor: null,
  startedAt: null,
  finishedAt: null,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-01T00:00:00Z',
});

/** 导出端点返回的自包含转录（只取按钮链路真正消费的形态）。 */
const EXPORT_PAYLOAD = {
  exportedAt: '2026-01-01T00:00:00Z',
  session: { id: 's-wait' },
  steps: [],
  toolCalls: [],
  approvals: [],
};

/** 手动控制 resolve/reject 的 promise：把「在途窗口」稳定地留在断言里。 */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * jsdom 不实现 `URL.createObjectURL`（成功路径会走到它）。照
 * agent-sessions-approvals.test.tsx 的 G5 用例直接补齐，并在用例结束还原。
 */
function stubObjectUrl() {
  const u = URL as unknown as Record<string, unknown>;
  const prevCreate = u.createObjectURL;
  const prevRevoke = u.revokeObjectURL;
  const create = vi.fn(() => 'blob:mock-agent-export');
  const revoke = vi.fn();
  u.createObjectURL = create;
  u.revokeObjectURL = revoke;
  return {
    create,
    revoke,
    restore: () => {
      if (prevCreate === undefined) delete u.createObjectURL;
      else u.createObjectURL = prevCreate;
      if (prevRevoke === undefined) delete u.revokeObjectURL;
      else u.revokeObjectURL = prevRevoke;
    },
  };
}

function renderPage() {
  // 直接带 session 深链打开详情抽屉：本文件测的是导出按钮，不是「怎么打开抽屉」。
  return render(
    <MemoryRouter initialEntries={['/agent-sessions?session=s-wait']}>
      <AgentSessionsPage />
    </MemoryRouter>,
  );
}

/** 等详情抽屉挂出「导出转录」按钮并返回它。 */
async function findExportButton(): Promise<HTMLButtonElement> {
  const btn = await screen.findByRole('button', { name: /导出转录/ });
  return btn as HTMLButtonElement;
}

const announcement = () => screen.getByTestId('agent-export-announcement');

let urlStub: ReturnType<typeof stubObjectUrl>;
let toastSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  void i18n.changeLanguage('zh');
  vi.mocked(agentApi.list).mockReset().mockResolvedValue({
    items: [sessionOf('s-wait')],
    total: 1,
  });
  vi.mocked(agentApi.detail).mockReset().mockImplementation(async (id: string) => ({
    session: sessionOf(id),
    steps: [],
    toolCalls: [],
    children: [],
  }));
  vi.mocked(agentApi.listApprovals).mockReset().mockResolvedValue([]);
  vi.mocked(agentApi.listPendingApprovals).mockReset().mockResolvedValue({
    items: [], total: 0, sessionTotal: 0, returned: 0, truncated: false, degraded: false,
  } as never);
  vi.mocked(agentApi.budget).mockReset().mockResolvedValue({
    maxSteps: 40, maxTokens: 1000, wallClockMs: 60000, maxToolCalls: 20,
  });
  vi.mocked(agentApi.backloggedCount).mockReset().mockResolvedValue({
    sessionIds: [], count: 0, probed: 0, truncated: false,
  });
  vi.mocked(agentApi.exportSession).mockReset();
  // 既有 toast 出口（showApiError → message.error）的真实调用面：只记录，不落 DOM。
  toastSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
  // jsdom 里 <a download>.click() 会走「未实现导航」，桩掉它只保留调用事实。
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  urlStub = stubObjectUrl();
});

afterEach(() => {
  cleanup();
  urlStub.restore();
  // antd 静态 message 的 holder 挂在 body，cleanup() 清不掉；删残留通知即可。
  document.querySelectorAll('.ant-message-notice').forEach((n) => n.remove());
  vi.restoreAllMocks();
  void i18n.changeLanguage('zh');
});

describe('导出转录按钮的在途播报（aria-live）', () => {
  it('(a)(b) 点击 → aria-busy=true + 播报「加载中」；resolve 后回 false 并清空', async () => {
    const d = deferred<typeof EXPORT_PAYLOAD>();
    vi.mocked(agentApi.exportSession).mockReturnValueOnce(d.promise as never);
    renderPage();
    const btn = await findExportButton();
    const live = announcement();

    // 初始：按钮可交互、播报区常驻但为空（不是条件挂载）。
    expect(btn.getAttribute('aria-busy')).toBe('false');
    expect(live.isConnected).toBe(true);
    expect(live.textContent).toBe('');

    fireEvent.click(btn);

    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('true'));
    // 文案来自既有键，不是硬编码；同时钉住「这个键真的有译文」。
    const loadingText = i18n.t('feedback.loading.ariaLabel');
    expect(loadingText).toBeTruthy();
    expect(live.textContent).toBe(loadingText);
    expect(agentApi.exportSession).toHaveBeenCalledWith('s-wait');
    // 在途窗口内还没有下载副作用（Blob URL 未创建）。
    expect(urlStub.create).not.toHaveBeenCalled();

    await act(async () => {
      d.resolve(EXPORT_PAYLOAD);
    });

    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('false'));
    expect(live.textContent).toBe('');
    // 成功路径仍把自包含 JSON 下载下来（既有行为未被播报改造破坏）。
    expect(urlStub.create).toHaveBeenCalledTimes(1);
    expect(urlStub.revoke).toHaveBeenCalledWith('blob:mock-agent-export');
  });

  it('(c) 防刷屏反证：loading 期间无关 rerender 不替换播报区文本节点', async () => {
    const d = deferred<typeof EXPORT_PAYLOAD>();
    vi.mocked(agentApi.exportSession).mockReturnValueOnce(d.promise as never);
    renderPage();
    const btn = await findExportButton();
    fireEvent.click(btn);
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('true'));

    const live = announcement();
    const textNode = live.firstChild;
    expect(textNode?.nodeType).toBe(Node.TEXT_NODE);
    const textBefore = live.textContent;
    expect(textBefore).toBe(i18n.t('feedback.loading.ariaLabel'));

    // 无关 rerender：切到「工具调用」页签（只改 URL tab，与导出状态无关）。
    fireEvent.click(screen.getByRole('tab', { name: /工具调用/ }));
    await waitFor(() =>
      expect(
        screen.getByRole('tab', { name: /工具调用/ }).getAttribute('aria-selected'),
      ).toBe('true'),
    );

    // 判据是**同一个 DOM 节点 + 同一个文本节点**：live region 只有在文本变化时
    // 才会重新播报，节点被重建/文本被重写就是「刷屏」的成因。
    expect(announcement()).toBe(live);
    expect(live.firstChild).toBe(textNode);
    expect(live.textContent).toBe(textBefore);

    // 收尾：让在途 promise 落地，避免用例结束时仍挂着 loading。
    await act(async () => {
      d.resolve(EXPORT_PAYLOAD);
    });
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('false'));
  });

  it('(d) 导出失败：播报区不残留 loading 文案，既有 toast 报错路径仍生效', async () => {
    // axios 形态的失败体：getErrMsg 取 response.data.message 作为 toast 文案。
    const apiErr = Object.assign(new Error('Request failed'), {
      response: { data: { message: 'EXPORT-BOOM' } },
    });
    vi.mocked(agentApi.exportSession).mockRejectedValueOnce(apiErr);
    renderPage();
    const btn = await findExportButton();
    const live = announcement();

    fireEvent.click(btn);

    // 既有报错路径：showApiError(err, t('agents.exportFailed')) → message.error(服务端文案)
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith('EXPORT-BOOM'));
    await waitFor(() => expect(btn.getAttribute('aria-busy')).toBe('false'));
    expect(live.textContent).toBe('');
    // 失败不产生下载副作用
    expect(urlStub.create).not.toHaveBeenCalled();
  });
});
