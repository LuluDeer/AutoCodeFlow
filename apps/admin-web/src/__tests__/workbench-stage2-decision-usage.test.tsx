/**
 * R8 决策卡顺序/回执 + 上下文用量条语义回归。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网、不启浏览器）。
 * 本文件是本切片唯一授权新增的测试；既有测试文件一律不改。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';
import WorkbenchInspector from '../components/workbench/WorkbenchInspector';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';

// 当前 detail 契约没有用量字段；测试用局部结构类型描述「后端日后带上」的可选 usage，
// 只在 fixture 处做一次显式断言喂给组件，不改任何 API/type 文件。
type UsageProbe = {
  total?: number;
  window?: number;
  cache?: number;
  input?: number;
  output?: number;
  reasoning?: number;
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
    expect(norm(buttons[1].textContent)).toContain('本次会话允许');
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
    expect(document.body.textContent).toContain('cache');
    expect(document.body.textContent).toContain('input');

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

  it('缺字段时显示 — 和 title 说明，不伪造 0 或百分比', () => {
    render(<WorkbenchInspector detail={{ ...BASE }} />);

    expect(usageProgress()).toHaveLength(0);
    const missing = document.querySelector<HTMLElement>('[data-testid="workbench-context-usage-missing"]');
    expect(missing).not.toBeNull();
    expect(missing?.textContent).toContain('—');
    expect(missing?.getAttribute('title')).toContain('provider');
    expect(missing?.getAttribute('title')).toContain('context window');
    expect(missing?.textContent).not.toContain('0%');
    expect(usageFill()).toBeNull();
    expect(document.querySelectorAll('.cxwb-context-usage-segment')).toHaveLength(0);
  });
});
