/**
 * R8 决策卡顺序/回执 + 上下文用量条语义回归。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网、不启浏览器）。
 * 本文件是本切片唯一授权新增的测试；既有测试文件一律不改。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import { useAutoGrant, type UseAutoGrantOptions } from '../pages/workbench/useAutoGrant';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import * as clipboard from '../utils/clipboard';
import { message } from '../utils/toast';

// 当前 detail 契约没有用量字段；测试用局部结构类型描述「后端日后带上」的可选 usage，
// 只在 fixture 处做一次显式断言喂给组件，不改任何 API/type 文件。
type UsageProbe = {
  total?: number | null;
  window?: number | null;
  cache?: number | null;
  input?: number | null;
  output?: number | null;
  reasoning?: number | null;
};

function withUsage(usage: UsageProbe): WorkbenchSessionDetail {
  return { ...BASE, usage } as WorkbenchSessionDetail;
}

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-stage2',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-1',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    // R32：显式投影白名单资格（按钮/自动允许按 === true fail-closed）。
    sessionGrantEligible: true,
    ...over,
  };
}

function renderTimeline(detail: WorkbenchSessionDetail, onDecide = vi.fn()) {
  return render(
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={null}
      hideError
      onDecide={onDecide}
      onRetry={vi.fn()}
    />,
  );
}

function decisionButtons(): HTMLButtonElement[] {
  return Array.from(document.querySelectorAll<HTMLButtonElement>('.cxwb-approval-actions button'));
}

function usageProgress(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[role="progressbar"]'))
    .filter((node) => node.dataset.testid === 'workbench-context-usage-bar');
}

function usageFill(): HTMLElement | null {
  return document.querySelector<HTMLElement>('.cxwb-context-usage-fill');
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = window.setTimeout(() => cb(0), 0);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('B · 决策卡顺序、就地理由与回执', () => {
  it('待审批按钮 DOM 顺序为 deny → grant-session → grant-once，仅本次为主操作且最右', () => {
    renderTimeline({ ...BASE, approvalItems: [approval()] });

    const buttons = decisionButtons();
    const names = buttons.map((b) => b.getAttribute('data-testid') || '');
    expect(names).toEqual([
      'workbench-approval-decision-deny',
      'workbench-approval-decision-grant-session',
      'workbench-approval-decision-grant-once',
    ]);
    // antd 两字按钮会在字符间插空格，规范化后再断言文案存在。
    const norm = (s: string | null) => (s || '').replace(/\s+/g, '');
    expect(norm(buttons[0].textContent)).toContain('拒绝');
    // R33：按钮文案改为诚实口径「同参免审（本会话）」，不再宣称整会话全免审。
    expect(norm(buttons[1].textContent)).toContain('同参免审（本会话）');
    expect(norm(buttons[2].textContent)).toContain('批准一次');

    const denyIndex = 0;
    const sessionIndex = 1;
    const onceIndex = 2;
    expect(denyIndex).toBeGreaterThanOrEqual(0);
    expect(sessionIndex).toBeGreaterThan(denyIndex);
    expect(onceIndex).toBeGreaterThan(sessionIndex);
    expect(onceIndex).toBe(buttons.length - 1);

    const once = buttons[onceIndex];
    expect(once.dataset.testid).toBe('workbench-approval-decision-grant-once');
    expect(once.className).toMatch(/ant-btn-primary/);
    expect(buttons[denyIndex].dataset.testid).toBe('workbench-approval-decision-deny');
    expect(buttons[sessionIndex].dataset.testid).toBe('workbench-approval-decision-grant-session');
  });

  it('后端 reason 契约未支持（待后端切片），不渲染假理由输入；deny 仍调用原 onDecide 语义', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);

    // denyApproval/decideApproval/handleDecide 均无 reason 参数，后端 deny 端点也不接受
    // reason；前端不得显示“会提交但实际丢弃”的假理由输入，待后端契约支持后再补。
    expect(screen.queryByTestId('workbench-approval-deny-reason')).toBeNull();
    fireEvent.click(screen.getByTestId('workbench-approval-decision-deny'));
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-1', 'deny');
  });

  it('已决策卡收敛为 role=status 回执，沿用 decidedBy 与状态文案', () => {
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ status: 'granted', decidedBy: 'admin:alice' })],
    });

    const card = screen.getByTestId('workbench-approval-card');
    expect(decisionButtons()).toHaveLength(0);
    const receipt = within(card).getByRole('status');
    expect(receipt.textContent).toContain('admin:alice');
    expect(receipt.textContent).toContain('已批准');
  });

  it.each([
    ['zh', '已撤回', '撤回人：用户 #123'],
    ['en', 'Withdrawn', 'Withdrawn by user #123'],
  ] as const)('时间线和检查面板以 %s 区分创建者撤回与拒绝', async (language, status, actor) => {
    await setLanguage(language);
    const detail = { ...BASE, approvalItems: [approval({ status: 'denied', decidedBy: 'withdraw:user:123' })] };
    renderTimeline(detail);
    render(<WorkbenchInspector detail={detail} />);
    const receipt = within(screen.getByTestId('workbench-approval-card')).getByRole('status');
    expect(receipt.textContent).toContain(actor);
    expect(receipt.textContent).not.toContain('withdraw:user:');
    expect(within(receipt).getByText(status).classList.contains('cx-pill--danger')).toBe(false);
    expect(screen.getByTestId('workbench-inspector-approval').textContent).toContain(status);
    expect(decisionButtons()).toHaveLength(0);
  });

  it.each([
    ['denied', 'admin:alice', '已拒绝'],
    ['denied', 'withdraw:user:123x', '已拒绝'],
    ['denied', 'withdraw:admin:123', '已拒绝'],
    ['granted', 'withdraw:user:123', '已批准'],
    ['revoked', 'withdraw:user:123', '已撤销'],
  ])('状态 %s 与处置人 %s 不应被误判为撤回', (status, decidedBy, expected) => {
    renderTimeline({ ...BASE, approvalItems: [approval({ status, decidedBy })] });
    const receipt = screen.getByRole('status');
    expect(receipt.textContent).toContain(decidedBy);
    expect(receipt.textContent).toContain(expected);
  });
});

describe('会话内自动允许', () => {
  function setup() {
    const decideApproval = vi.fn<UseAutoGrantOptions['decideApproval']>().mockResolvedValue(true);
    const detail = { ...BASE, approvalItems: [approval()] };
    const props: UseAutoGrantOptions = { detail, sessionId: detail.sessionId, decideApproval };
    return { ...renderHook(useAutoGrant, { initialProps: props }), props, detail, decideApproval };
  }

  it('开启时仅批准一次，重复快照跳过已处理的单，停止后不再批准新单', async () => {
    const { result, rerender, props, detail, decideApproval } = setup();
    await act(async () => result.current.handleDecide('ap-1', 'grant-session'));
    // R32：会话级允许显式携带 scope=session（不再走后端缺省派生）。
    expect(decideApproval).toHaveBeenCalledExactlyOnceWith('ap-1', 'grant', { scope: 'session' });
    const updated = { ...detail, approvalItems: [
      approval(),
      approval({ approvalKey: 'ap-2' }),
      approval({ approvalKey: 'readonly', canDecide: false }),
      approval({ approvalKey: 'done', status: 'granted' }),
    ] };
    await act(async () => rerender({ ...props, detail: updated }));
    rerender({ ...props, detail: { ...updated } });
    expect(decideApproval.mock.calls).toEqual([
      ['ap-1', 'grant', { scope: 'session' }],
      ['ap-2', 'grant', { scope: 'session' }],
    ]);
    act(() => result.current.disableAutoGrant());
    rerender({ ...props, detail: { ...detail, approvalItems: [approval({ approvalKey: 'ap-3' })] } });
    expect(result.current.sessionAutoGrant).toBe(false);
    expect(decideApproval).toHaveBeenCalledTimes(2);
  });

  it('首笔失败时暂停自动允许，只有显式重试才能再次提交', async () => {
    const { result, rerender, props, detail, decideApproval } = setup();
    decideApproval.mockResolvedValueOnce(false);
    await act(async () => result.current.handleDecide('ap-1', 'grant-session'));
    expect(result.current.sessionAutoGrant).toBe(false);
    expect(result.current.autoGrantFailedKeys).toEqual(['ap-1']);
    rerender({ ...props, detail: { ...detail } });
    expect(decideApproval).toHaveBeenCalledTimes(1);
    await act(async () => result.current.retryAutoGrant());
    expect(decideApproval.mock.calls).toEqual([
      ['ap-1', 'grant', { scope: 'session' }],
      ['ap-1', 'grant', { scope: 'session' }],
    ]);
    expect(result.current.autoGrantFailedKeys).toHaveLength(0);
  });

  it('部分失败只重试失败项，快照仍待批的成功项和在途项均不重发', async () => {
    const { result, rerender, props, detail, decideApproval } = setup();
    let finishLast!: (applied: boolean) => void;
    decideApproval.mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      .mockImplementationOnce(() => new Promise<boolean>((resolve) => { finishLast = resolve; }));
    const items = ['a', 'b', 'c'].map((approvalKey) => approval({ approvalKey }));
    rerender({ ...props, detail: { ...detail, approvalItems: items } });
    await act(async () => result.current.handleDecide('a', 'grant-session'));
    expect(result.current.autoGrantFailedKeys).toEqual(['b']);
    expect(result.current.actingKey).toBe('c');
    await act(async () => result.current.retryAutoGrant());
    expect(decideApproval.mock.calls.map(([key]) => key)).toEqual(['a', 'b', 'c', 'b']);
    await act(async () => finishLast(false));
    expect(result.current.sessionAutoGrant).toBe(true);
    expect(result.current.autoGrantFailedKeys).toHaveLength(0);
    rerender({ ...props, detail: { ...detail, approvalItems: items } });
    expect(decideApproval).toHaveBeenCalledTimes(4);
  });

  it('主动停用后迟到失败不提示重开策略，用户仍可手动批准', async () => {
    const { result, decideApproval } = setup();
    let finish!: (applied: boolean) => void;
    decideApproval.mockImplementationOnce(() => new Promise<boolean>((resolve) => { finish = resolve; }));
    act(() => result.current.handleDecide('ap-1', 'grant-session'));
    act(() => result.current.disableAutoGrant());
    await act(async () => finish(false));
    expect(result.current.sessionAutoGrant).toBe(false);
    expect(result.current.autoGrantFailedKeys).toHaveLength(0);
    await act(async () => result.current.handleDecide('ap-1', 'grant-session'));
    expect(decideApproval).toHaveBeenCalledTimes(2);
    expect(result.current.sessionAutoGrant).toBe(true);
  });

  it('手工处置只清掉成功项的重试提示，其余失败项不会丢失或自动再批', async () => {
    const { result, rerender, props, detail, decideApproval } = setup();
    const items = ['a', 'b'].map((approvalKey) => approval({ approvalKey }));
    rerender({ ...props, detail: { ...detail, approvalItems: items } });
    let failFirst!: (applied: boolean) => void;
    decideApproval.mockImplementationOnce(() => new Promise<boolean>((resolve) => { failFirst = resolve; }))
      .mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    act(() => result.current.handleDecide('a', 'grant-session'));
    expect(decideApproval).toHaveBeenCalledTimes(2);
    await act(async () => failFirst(false));
    await act(async () => result.current.handleDecide('a', 'grant'));
    expect([...result.current.autoGrantFailedKeys].sort()).toEqual(['a', 'b']);
    await act(async () => result.current.handleDecide('a', 'grant'));
    expect(result.current.autoGrantFailedKeys).toEqual(['b']);
    await act(async () => result.current.handleDecide('b', 'deny'));
    expect(result.current.autoGrantFailedKeys).toHaveLength(0);
    expect(result.current.sessionAutoGrant).toBe(false);
    expect(decideApproval).toHaveBeenCalledTimes(5);
  });

  it.each(['grant', 'deny', 'withdraw'] as const)('手动 %s 不开启自动允许', async (decision) => {
    const { result, decideApproval } = setup();
    await act(async () => result.current.handleDecide('ap-1', decision));
    // R32：批准一次显式 scope=once；deny/withdraw 不带 scope（旧 body 不变）。
    if (decision === 'grant') {
      expect(decideApproval).toHaveBeenCalledExactlyOnceWith('ap-1', 'grant', { scope: 'once' });
    } else {
      expect(decideApproval).toHaveBeenCalledExactlyOnceWith('ap-1', decision);
    }
    expect(result.current.sessionAutoGrant).toBe(false);
  });

  it('切换会话时隔离旧开关与在途请求，详情错位时不处置', async () => {
    const { result, rerender, props, detail, decideApproval } = setup();
    let finishOld!: () => void;
    let finishNew!: () => void;
    decideApproval.mockImplementationOnce(() => new Promise<void>((resolve) => { finishOld = resolve; }));
    decideApproval.mockImplementationOnce(() => new Promise<void>((resolve) => { finishNew = resolve; }));
    act(() => result.current.handleDecide('ap-1', 'grant-session'));
    const next = { ...detail, sessionId: 'other', approvalItems: [approval({ approvalKey: 'ap-2' })] };
    rerender({ ...props, sessionId: next.sessionId, detail: next });
    expect(result.current.sessionAutoGrant).toBe(false);
    expect(result.current.actingKey).toBeNull();
    expect(decideApproval).toHaveBeenCalledTimes(1);
    act(() => result.current.handleDecide('ap-2', 'grant-session'));
    await act(async () => finishOld());
    expect(result.current.actingKey).toBe('ap-2');
    rerender({ ...props, sessionId: next.sessionId });
    act(() => result.current.handleDecide('ap-1', 'grant-session'));
    expect(decideApproval.mock.calls).toEqual([
      ['ap-1', 'grant', { scope: 'session' }],
      ['ap-2', 'grant', { scope: 'session' }],
    ]);
    await act(async () => finishNew());
    expect(result.current.actingKey).toBeNull();
  });
});

describe('审批摘要和复制', () => {
  it('仅按审批单计数，收起时仍显示待审批数，已撤销的回执无决策按钮', () => {
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ canDecide: false }), approval({ approvalKey: 'old', status: 'revoked' })],
      toolCalls: [{ toolName: 'terminal_send', status: 'awaiting_approval' }],
    });
    const count = screen.getByTestId('workbench-approval-pending-count');
    const summary = count.closest('summary')!;
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(false);
    expect(summary.textContent).toContain('审批（2）');
    expect(count.textContent).toBe('1 项待审批');
    expect(screen.queryByTestId('workbench-timeline-next-action')).toBeNull();
    fireEvent.click(summary);
    expect(screen.getByRole('status').textContent).toContain('已撤销');
    expect(decisionButtons()).toHaveLength(0);
  });

  it('仅有参数摘要时，复制真实摘要，不借用其他同名调用的命令，也不触发决策', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    const success = vi.spyOn(message, 'success').mockImplementation(vi.fn());
    const onDecide = vi.fn();
    const digest = 'd'.repeat(64);
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ argsDigest: digest, reviewUrl: '/inbox' })],
      toolCalls: [{ toolName: 'terminal_send', status: 'success', argsPreview: 'another command' }],
    }, onDecide);
    expect(screen.queryByTestId('workbench-approval-command')).toBeNull();
    expect(screen.getByRole('link', { name: '查看审批单' }).getAttribute('href')).toBe('/inbox');
    fireEvent.click(screen.getByRole('button', { name: '复制参数摘要' }));
    expect(copy).toHaveBeenCalledExactlyOnceWith(digest);
    await waitFor(() => expect(success).toHaveBeenCalledExactlyOnceWith('参数摘要已复制'));
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('只复制匹配的完整命令，拒绝把截断预览当成完整命令，失败反馈不报成功', async () => {
    await setLanguage('en');
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(false);
    const error = vi.spyOn(message, 'error').mockImplementation(vi.fn());
    const success = vi.spyOn(message, 'success').mockImplementation(vi.fn());
    const calls = ['x'.repeat(201), 'npm run build'].map((text, i) => ({
      callId: String(i), toolName: 'terminal_send', status: 'awaiting_approval', argsRaw: { text },
    }));
    renderTimeline({
      ...BASE,
      approvalItems: calls.map(({ callId }) => ({ ...approval({ approvalKey: callId }), callId })),
      toolCalls: calls,
    });
    expect(screen.getByText('Command preview truncated')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Copy command' }));
    expect(copy).toHaveBeenCalledExactlyOnceWith('npm run build');
    await waitFor(() => expect(error).toHaveBeenCalledExactlyOnceWith('Copy failed. Select and copy the text manually.'));
    expect(success).not.toHaveBeenCalled();
  });
});

describe('B · 上下文用量条只表示 provider 总量 / context window', () => {
  it('total/window 可得时只有一个 progressbar，aria-valuenow 正确且 65/85 分级生效', () => {
    const detail = withUsage({ total: 65, window: 100, cache: 10, input: 40, output: 10, reasoning: 5 });
    const { rerender } = render(<WorkbenchInspector detail={detail} />);

    let bars = usageProgress();
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute('aria-valuenow')).toBe('65');
    expect(bars[0].getAttribute('aria-valuemin')).toBe('0');
    expect(bars[0].getAttribute('aria-valuemax')).toBe('100');
    expect(bars[0].getAttribute('aria-label')).toBe('上下文用量条');
    expect(bars[0].className).toContain('is-warning');
    expect(bars[0].className).not.toContain('is-critical');
    // 可见 fill 恰一条：宽度随百分比，状态类随分级；aria-hidden 不进无障碍树。
    const fill65 = usageFill();
    expect(fill65).not.toBeNull();
    expect(fill65?.getAttribute('aria-hidden')).toBe('true');
    expect(fill65?.style.width).toBe('65%');
    expect(fill65?.className).toContain('is-warning');
    expect(fill65?.className).not.toContain('is-critical');
    expect(document.querySelectorAll('.cxwb-context-usage-fill')).toHaveLength(1);
    // 明细只做文本，不产生额外分段条。
    expect(document.querySelectorAll('.cxwb-context-usage-segment')).toHaveLength(0);
    const section = screen.getByTestId('workbench-context-usage');
    expect(section.textContent).toContain('缓存 10');
    expect(section.textContent).toContain('输入 40');
    expect(section.textContent).toContain('输出 10');
    expect(section.textContent).toContain('推理 5');
    expect(section.textContent).not.toContain('cache');

    rerender(
      <WorkbenchInspector
        detail={withUsage({ total: 85, window: 100, cache: 0, input: 80, output: 5, reasoning: 0 })}
      />,
    );
    bars = usageProgress();
    expect(bars).toHaveLength(1);
    expect(bars[0].getAttribute('aria-valuenow')).toBe('85');
    expect(bars[0].className).toContain('is-critical');
    const fill85 = usageFill();
    expect(fill85?.style.width).toBe('85%');
    expect(fill85?.className).toContain('is-critical');
    expect(fill85?.className).not.toContain('is-warning');
    expect(document.querySelectorAll('.cxwb-context-usage-fill')).toHaveLength(1);
    expect(document.querySelectorAll('.cxwb-context-usage-segment')).toHaveLength(0);
  });

  it('total 可得但 window 缺失时显示「最近一次模型输入 N tokens · 窗口未知」，不画进度条', () => {
    const detail = withUsage({ total: 12345, window: null, cache: null, input: 12000, output: 345, reasoning: null });
    render(<WorkbenchInspector detail={detail} />);

    expect(usageProgress()).toHaveLength(0);
    expect(usageFill()).toBeNull();
    const total = document.querySelector<HTMLElement>('[data-testid="workbench-context-usage-total"]');
    expect(total).not.toBeNull();
    expect(total?.textContent).toBe('最近一次模型输入 12,345 tokens · 窗口未知');
    expect(screen.queryByTestId('workbench-context-usage-missing')).toBeNull();
    expect(screen.getByTestId('workbench-context-usage').textContent).not.toContain('%');
    expect(document.querySelectorAll('.cxwb-context-usage-segment')).toHaveLength(0);
  });

  it('缺字段时显示「用量未知」和 title 说明，不伪造 0 或百分比', () => {
    render(<WorkbenchInspector detail={{ ...BASE }} />);

    expect(usageProgress()).toHaveLength(0);
    const missing = document.querySelector<HTMLElement>('[data-testid="workbench-context-usage-missing"]');
    expect(missing).not.toBeNull();
    expect(missing?.textContent).toBe('用量未知');
    expect(missing?.getAttribute('title')).toBe('会话详情未提供用量数据');
    expect(missing?.textContent).not.toContain('0%');
    expect(usageFill()).toBeNull();
    expect(document.querySelectorAll('.cxwb-context-usage-segment')).toHaveLength(0);
  });
});
