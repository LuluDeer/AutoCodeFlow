/**
 * 第 12 轮：审批卡键盘快捷键（交互改进，非纯 CSS）。
 *
 * 出处：结构参照 R8 审批卡（中性纸面 + 决策行），裁决语义参照 R9 审批流程；
 * 本仓库只落地卡片根节点聚焦后的两段式快捷键，不引入参考库的代码/数值/文案。
 *
 * 契约（既有 testid/role/aria 只增不减）：
 *  · 待审批卡聚焦后：Enter / Y = 仅本次允许（grant，主操作）；N = 拒绝（deny）。
 *  · 输入框 / select / 文本域 / contenteditable 内不拦截；输入法组合态不裁决。
 *  · 决策按钮自身聚焦时走原生 click，不重复触发；Esc 不绑定（沿用抽屉关闭契约）。
 *  · 已决策卡不响应快捷键。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网、不启浏览器）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setLanguage } from '../i18n';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-kbd',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-kbd-1',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    // R32：显式投影白名单资格（缺省不再默认展示 grant-session）。
    sessionGrantEligible: true,
    ...over,
  };
}

function renderTimeline(detail: WorkbenchSessionDetail, onDecide = vi.fn(), actingKey: string | null = null) {
  return render(
    <WorkbenchTimeline
      detail={detail}
      live={false}
      actingKey={actingKey}
      hideError
      onDecide={onDecide}
      onRetry={vi.fn()}
    />,
  );
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('审批卡键盘快捷键', () => {
  it('聚焦待审批卡：Y / Enter 触发 grant（仅本次允许），N 触发 deny', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);

    const card = screen.getByTestId('workbench-approval-card');
    card.focus();

    fireEvent.keyDown(card, { key: 'n' });
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-kbd-1', 'deny');

    fireEvent.keyDown(card, { key: 'y' });
    expect(onDecide).toHaveBeenCalledTimes(2);
    expect(onDecide).toHaveBeenNthCalledWith(2, 'ap-kbd-1', 'grant');

    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onDecide).toHaveBeenCalledTimes(3);
    expect(onDecide).toHaveBeenNthCalledWith(3, 'ap-kbd-1', 'grant');
  });

  it('忽略 Esc 与其他未绑定按键，不触发裁决', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);

    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    for (const key of ['Escape', 'Escape', 'a', 'Tab', ' ']) {
      fireEvent.keyDown(card, { key });
    }
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('已决策卡不响应快捷键', () => {
    const onDecide = vi.fn();
    renderTimeline(
      { ...BASE, approvalItems: [approval({ status: 'granted', decidedBy: 'admin:alice' })] },
      onDecide,
    );
    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    for (const key of ['y', 'n', 'Enter']) {
      fireEvent.keyDown(card, { key });
    }
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('决策按钮原生点击仍生效（快捷键不替代既有按钮契约）', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);

    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once'));
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-kbd-1', 'grant');

    fireEvent.click(screen.getByTestId('workbench-approval-decision-deny'));
    expect(onDecide).toHaveBeenCalledTimes(2);
    expect(onDecide).toHaveBeenNthCalledWith(2, 'ap-kbd-1', 'deny');
  });

  it('聚焦拒绝按钮按 Enter 只走原生 click 发 deny 一次，不冒泡触发 grant', async () => {
    const user = userEvent.setup();
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);
    const deny = screen.getByTestId('workbench-approval-decision-deny');
    deny.focus();
    await user.keyboard('{Enter}');
    expect(onDecide.mock.calls).toEqual([['ap-kbd-1', 'deny']]);
  });

  it('聚焦其他按钮 / 链接 / role=button 时 Enter 不被卡片快捷键截走', () => {
    const onDecide = vi.fn();
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ reviewUrl: '/agent-sessions?session=x&tab=approvals' })],
    }, onDecide);
    const card = screen.getByTestId('workbench-approval-card');
    const link = screen.getByRole('link', { name: '查看审批单' });
    link.focus();
    fireEvent.keyDown(link, { key: 'Enter' });
    expect(onDecide).not.toHaveBeenCalled();

    const fakeButton = document.createElement('span');
    fakeButton.setAttribute('role', 'button');
    fakeButton.tabIndex = 0;
    card.appendChild(fakeButton);
    fakeButton.focus();
    fireEvent.keyDown(fakeButton, { key: 'Enter' });
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('canDecide=false 时 Y / N / Enter 均不触发裁决', () => {
    const onDecide = vi.fn();
    renderTimeline(
      { ...BASE, approvalItems: [approval({ canDecide: false })] },
      onDecide,
    );
    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    for (const key of ['y', 'n', 'Enter']) fireEvent.keyDown(card, { key });
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('只允许卡片根节点的独立按键裁决：摘要、附言、输入法、修饰键、长按均不误审批', async () => {
    const onDecide = vi.fn();
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ preview: 'address: test', argsDigest: 'abc' })],
    }, onDecide);
    const card = screen.getByTestId('workbench-approval-card');
    const summary = card.querySelector('summary')!;
    card.focus();
    summary.focus();
    // jsdom 不实现 summary 的键盘默认动作。先验证按键未被拦截，再执行原生点击等价动作。
    expect(fireEvent.keyDown(summary, { key: 'Enter' })).toBe(true);
    fireEvent.click(summary);
    expect(summary.closest('details')?.open).toBe(true);
    expect(screen.getByTestId('workbench-approval-kbd-grant').dataset.visible).toBe('false');
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    card.focus();
    for (const patch of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }, { shiftKey: true }, { repeat: true }, { isComposing: true }, { keyCode: 229 }]) {
      fireEvent.keyDown(card, { key: 'Enter', ...patch });
    }
    expect(onDecide).not.toHaveBeenCalled();
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-kbd-1', 'grant');
  });

  it('未提供 canDecide 的只读审批不响应键盘授权', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval({ canDecide: undefined })] }, onDecide);
    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    expect(card.dataset.canKbd).toBe('false');
    for (const key of ['Enter', 'y', 'n']) fireEvent.keyDown(card, { key });
    expect(onDecide).not.toHaveBeenCalled();
  });

  it('acting（提交中）时 Y / N / Enter 均不触发裁决', () => {
    const onDecide = vi.fn();
    renderTimeline(
      { ...BASE, approvalItems: [approval()] },
      onDecide,
      'ap-kbd-1',
    );
    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    for (const key of ['y', 'n', 'Enter']) fireEvent.keyDown(card, { key });
    expect(onDecide).not.toHaveBeenCalled();
  });
});
