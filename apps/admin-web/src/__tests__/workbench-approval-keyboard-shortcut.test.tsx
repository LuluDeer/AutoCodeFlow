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
});
