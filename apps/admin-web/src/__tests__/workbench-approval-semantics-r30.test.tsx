/**
 * R30 · 审批卡终态语义与 DTO 边界守卫。
 *
 * 验收级别：单测 / 内存替身（直接喂 detail，不触网、不启浏览器）。
 * 覆盖：
 *  · denied（人拒绝）/ withdrawn（decidedBy=withdraw:user:<id>）/ expired（系统 TTL 收口）
 *    在文案、语气与 data-approval-outcome 上可区分；撤回不显示成已拒绝；
 *  · 过期单的 system:approval-ttl 署名不冒充「处置人」；后端无 unavailable 字段，不伪造；
 *  · 现有 DTO 无 scope 字段：审批卡不重复渲染同一作用域文案（当前仅动作按钮各一次）；
 *  · 无 callId/argsRaw/requester：不伪造命令/发起者，argsDigest 摘要与复制入口不变；
 *  · 既有 role=status、testid、快捷键护栏与折叠摘要不回退（由既有测试 + 本文件守护）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import {
  approvalDisplay,
  approvalOutcome,
  approvalTone,
} from '../components/workbench/statusLabel';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';
import * as clipboard from '../utils/clipboard';
import { message } from '../utils/toast';

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-r30-approval',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-r30-1',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-21T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    // R32：显式投影白名单资格（缺省不再默认展示 grant-session）。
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

function renderOne(item: WorkbenchApprovalItem) {
  return renderTimeline({ ...BASE, approvalItems: [item] });
}

function receiptOf(card: HTMLElement): HTMLElement {
  return within(card).getByRole('status');
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('R30 审批卡终态语义三分', () => {
  it('denied（人拒绝）：已拒绝 + danger 语气 + 处置人，语义属性 denied', () => {
    renderOne(approval({ status: 'denied', decidedBy: 'admin:alice' }));
    const card = screen.getByTestId('workbench-approval-card');
    const receipt = receiptOf(card);

    expect(card.getAttribute('data-approval-outcome')).toBe('denied');
    expect(receipt.textContent).toContain('已拒绝');
    expect(receipt.textContent).toContain('处置人：admin:alice');
    expect(within(receipt).getByText('已拒绝').className).toContain('cx-pill--danger');
    expect(within(card).queryByTestId('workbench-approval-decision-grant-once')).toBeNull();
  });

  it('withdrawn（创建者撤回）：已撤回 + 中性语气 + 撤回人，不回显原始标记、不显示成已拒绝', () => {
    renderOne(approval({ status: 'denied', decidedBy: 'withdraw:user:123' }));
    const card = screen.getByTestId('workbench-approval-card');
    const receipt = receiptOf(card);
    const pill = within(receipt).getByText('已撤回');

    expect(card.getAttribute('data-approval-outcome')).toBe('withdrawn');
    expect(receipt.textContent).toContain('撤回人：用户 #123');
    expect(receipt.textContent).not.toContain('已拒绝');
    expect(receipt.textContent).not.toContain('withdraw:user:');
    expect(pill.className).toContain('cx-pill');
    expect(pill.className).not.toContain('cx-pill--danger');
    expect(pill.className).not.toContain('cx-pill--warning');
  });

  it('expired（TTL 过期）：已过期 + warning 语气，和 denied 的 danger 语气可区分；system 署名不当处置人', () => {
    renderOne(approval({ status: 'expired', decidedBy: 'system:approval-ttl' }));
    const card = screen.getByTestId('workbench-approval-card');
    const receipt = receiptOf(card);
    const pill = within(receipt).getByText('已过期');

    expect(card.getAttribute('data-approval-outcome')).toBe('expired');
    expect(receipt.textContent).not.toContain('已拒绝');
    expect(receipt.textContent).not.toContain('system:approval-ttl');
    expect(receipt.textContent).not.toContain('处置人');
    expect(pill.className).toContain('cx-pill--warning');
    expect(pill.className).not.toContain('cx-pill--danger');
  });

  it('expired 无 decidedBy 仍为已过期（不伪造 unavailable 字段/文案）', () => {
    renderOne(approval({ status: 'expired', decidedBy: null }));
    const card = screen.getByTestId('workbench-approval-card');
    const receipt = receiptOf(card);

    expect(card.getAttribute('data-approval-outcome')).toBe('expired');
    expect(receipt.textContent).toContain('已过期');
    expect(receipt.textContent).not.toContain('处置人');
    expect(receipt.textContent.toLowerCase()).not.toContain('unavailable');
    expect(receipt.textContent).not.toContain('已拒绝');
  });

  it('英文界面同样三分：Denied / Withdrawn / Expired 文案不混用', async () => {
    await setLanguage('en');
    renderTimeline({
      ...BASE,
      approvalItems: [
        approval({ approvalKey: 'ap-denied', status: 'denied', decidedBy: 'admin:alice' }),
        approval({ approvalKey: 'ap-withdrawn', status: 'denied', decidedBy: 'withdraw:user:123' }),
        approval({ approvalKey: 'ap-expired', status: 'expired', decidedBy: 'system:approval-ttl' }),
      ],
    });
    const receipts = screen.getAllByRole('status');
    expect(receipts).toHaveLength(3);
    expect(receipts[0].textContent).toContain('Denied');
    expect(receipts[1].textContent).toContain('Withdrawn');
    expect(receipts[1].textContent).not.toContain('Denied');
    expect(receipts[2].textContent).toContain('Expired');
    expect(receipts[2].textContent).not.toContain('Denied');
    expect(receipts[2].textContent).not.toContain('system:approval-ttl');
  });

  it('既有反例仍成立：非 withdraw:user:<数字> 标记不误判为撤回；revoked/granted 沿用原文案', () => {
    expect(approvalOutcome({ status: 'denied', decidedBy: 'withdraw:user:123x' })).toBe('denied');
    expect(approvalOutcome({ status: 'denied', decidedBy: 'withdraw:admin:123' })).toBe('denied');
    expect(approvalOutcome({ status: 'granted', decidedBy: 'withdraw:user:123' })).toBe('granted');
    expect(approvalOutcome({ status: 'revoked', decidedBy: 'withdraw:user:123' })).toBe('revoked');
    expect(approvalOutcome({ status: 'mystery' })).toBe('unknown');

    renderOne(approval({ status: 'revoked', decidedBy: 'withdraw:user:123' }));
    const receipt = screen.getByRole('status');
    expect(receipt.textContent).toContain('已撤销');
    expect(receipt.textContent).toContain('withdraw:user:123');
  });

  it('语气映射：denied=error、expired=warning、withdrawn=default；pending 保持 warning', () => {
    expect(approvalTone('denied')).toBe('error');
    expect(approvalTone('expired')).toBe('warning');
    expect(approvalTone('withdrawn')).toBe('default');
    expect(approvalTone('granted')).toBe('success');
    expect(approvalTone('pending')).toBe('warning');
    const keyOnly = (key: string) => key;
    expect(approvalDisplay(keyOnly, { status: 'denied', decidedBy: 'withdraw:user:9' })).toMatchObject({
      withdrawn: true,
      outcome: 'withdrawn',
    });
    expect(approvalDisplay(keyOnly, { status: 'expired', decidedBy: 'system:approval-ttl' })).toMatchObject({
      withdrawn: false,
      outcome: 'expired',
      actor: null,
    });
  });

  it('pending 仍走待审批卡：保留全部动作 testid、无 role=status 回执，语义属性 pending', () => {
    const onDecide = vi.fn();
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);
    const card = screen.getByTestId('workbench-approval-card');

    expect(card.getAttribute('data-approval-outcome')).toBe('pending');
    expect(within(card).queryByRole('status')).toBeNull();
    expect(screen.getByTestId('workbench-approval-decision-deny')).toBeTruthy();
    expect(screen.getByTestId('workbench-approval-decision-grant-session')).toBeTruthy();
    expect(screen.getByTestId('workbench-approval-decision-grant-once')).toBeTruthy();

    card.focus();
    fireEvent.keyDown(card, { key: 'n' });
    expect(onDecide).toHaveBeenLastCalledWith('ap-r30-1', 'deny');
    fireEvent.keyDown(card, { key: 'Enter' });
    expect(onDecide).toHaveBeenLastCalledWith('ap-r30-1', 'grant');
  });
});

describe('R30 审批卡 DTO 边界：Scope / 发起者 / 命令全文', () => {
  it('当前 DTO 无 scope 字段：卡片不重复渲染同一作用域文案，每个作用域表述最多一次', () => {
    renderOne(approval({
      reason: '写类工具 terminal_send 需人工审批。',
      argsDigest: 'd'.repeat(64),
    }));
    const card = screen.getByTestId('workbench-approval-card');
    const text = card.textContent ?? '';

    // 同一作用域若被重复渲染会超过一次：当前只有动作按钮各带一次作用域语义。
    for (const token of ['Scope', '作用域', '本次会话', '同参免审', '仅本次', '批准一次']) {
      const occurrences = text.split(token).length - 1;
      expect(occurrences, token).toBeLessThanOrEqual(1);
    }
    // R33：诚实口径——只承诺「同参免审」，不写「本次会话允许」这种过宽表述。
    expect(text).toContain('同参免审（本会话）');
    expect(text).not.toContain('本次会话允许');
    expect(text).toContain('批准一次');
    // 参数摘要/哈希仍原样展示一次，且复制入口还在。
    expect(text.split('d'.repeat(64)).length - 1).toBe(1);
    expect(screen.getByRole('button', { name: '复制参数摘要' })).toBeTruthy();
  });

  it('无 callId/argsRaw 不伪造命令；toolCall.argsPreview 不按同名工具猜测关联', () => {
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ argsDigest: 'e'.repeat(64), reason: null })],
      toolCalls: [{
        id: 'tc-1',
        toolName: 'terminal_send',
        status: 'awaiting_approval',
        argsPreview: '{"text":"preview-only-not-a-command"}',
      }],
    });
    const card = screen.getByTestId('workbench-approval-card');
    expect(screen.queryByTestId('workbench-approval-command')).toBeNull();
    expect(card.textContent).not.toContain('preview-only-not-a-command');
    // 摘要仍在、复制仍只复制摘要本身。
    expect(within(card).getByText('e'.repeat(64))).toBeTruthy();
    expect(within(card).getByRole('button', { name: '复制参数摘要' })).toBeTruthy();
    // 不伪造发起者字段（DTO 无 requester/createdBy 透传到本组件）。
    expect(card.textContent).not.toContain('发起者');
    expect(card.textContent).not.toContain('发起人');
  });

  it('参数摘要复制入口与既有行为一致：只复制摘要、不触发裁决', async () => {
    const copy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);
    const success = vi.spyOn(message, 'success').mockImplementation(vi.fn());
    const onDecide = vi.fn();
    const digest = 'f'.repeat(64);
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ argsDigest: digest })],
    }, onDecide);
    fireEvent.click(screen.getByRole('button', { name: '复制参数摘要' }));
    expect(copy).toHaveBeenCalledExactlyOnceWith(digest);
    await waitFor(() => expect(success).toHaveBeenCalledExactlyOnceWith('参数摘要已复制'));
    expect(onDecide).not.toHaveBeenCalled();
  });
});

describe('R30 多轮会话用户消息', () => {
  it('按 seq 顺序渲染全部 user 步与 assistant 步，不再只留最后一条用户消息', () => {
    renderTimeline({
      ...BASE,
      steps: [
        { seq: 1, role: 'user', content: '第一问' },
        { seq: 2, role: 'assistant', content: '第一答' },
        { seq: 3, role: 'user', content: '第二问' },
        { seq: 4, role: 'assistant', content: '第二答' },
      ],
    });
    const steps = screen.getAllByTestId('workbench-step');
    expect(steps.map((node) => node.getAttribute('data-role')))
      .toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(steps[0].textContent).toContain('第一问');
    expect(steps[2].textContent).toContain('第二问');
  });

  it('重试仍取最后一条 user 文案（历史消息可见但不改变重试语义）', () => {
    const onRetry = vi.fn();
    render(
      <WorkbenchTimeline
        detail={{
          ...BASE,
          errorMessage: '出错了',
          steps: [
            { seq: 1, role: 'user', content: '第一问' },
            { seq: 3, role: 'user', content: '第二问' },
          ],
        }}
        live={false}
        actingKey={null}
        onDecide={vi.fn()}
        onRetry={onRetry}
      />,
    );
    // antd 两字按钮会在字符间插空格，按正则匹配可访问名。
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(onRetry).toHaveBeenCalledExactlyOnceWith('第二问');
  });
});
