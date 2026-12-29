/**
 * R16 · 审批「只读回执行」行。
 *
 * 验收级别：单测 / 内存替身（纯函数 + 直接喂 detail 渲染，不触网）。
 * 覆盖：
 *  · 纯函数投影：服务端终态 → 裁决；pending + 本地投影 → 本地条目；系统收口不冒充人工裁决；
 *  · 渲染：点「批准一次」后出现独立只读回执行行（允许 + 附言 + 范围/策略指纹）；
 *    本地来源标记「待服务端确认」；裁决失败（Promise false）撤回投影；
 *  · 切会话清态；服务端已裁决条目用 server 来源回执行且不重复 reason 文案；
 *  · 空附言仍以两参调用 onDecide（既有调用方契约不变）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { setLanguage } from '../i18n';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';
import ApprovalDecisionReceipts from '../components/workbench/timeline/ApprovalDecisionReceipt';
import {
  APPROVAL_RECEIPT_TTL_MS,
  buildApprovalReceipts,
  pruneApprovalProjections,
  serverDecisionOf,
  type ApprovalReceiptProjection,
} from '../components/workbench/timeline/approvalReceiptProjection';
import type {
  WorkbenchApprovalItem,
  WorkbenchSessionDetail,
} from '../pages/workbench/types-public';

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-r16-receipt',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-r16-1',
    toolName: 'terminal_send',
    status: 'pending',
    reason: '需要终端权限',
    decidedBy: null,
    createdAt: '2026-12-21T00:00:00.000Z',
    argsDigest: 'sha256:abcdef0123456789abcdef',
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    sessionGrantEligible: true,
    ...over,
  };
}

function projection(over: Partial<ApprovalReceiptProjection> = {}): ApprovalReceiptProjection {
  return {
    approvalKey: 'ap-r16-1',
    decision: 'grant',
    recordedAt: Date.now(),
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

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('R16 审批回执行 · 纯函数投影', () => {
  it('服务端终态 → 裁决：granted=允许，denied=拒绝，withdraw:user=撤回，系统收口不冒充裁决', () => {
    expect(serverDecisionOf(approval({ status: 'granted' }))).toBe('grant');
    expect(serverDecisionOf(approval({ status: 'approved' }))).toBe('grant');
    expect(serverDecisionOf(approval({ status: 'denied', decidedBy: 'admin:alice' }))).toBe('deny');
    expect(serverDecisionOf(approval({ status: 'denied', decidedBy: 'withdraw:user:7' }))).toBe('withdraw');
    expect(serverDecisionOf(approval({ status: 'expired', decidedBy: 'system:approval-ttl' }))).toBeNull();
    expect(serverDecisionOf(approval({ status: 'revoked' }))).toBeNull();
    expect(serverDecisionOf(approval({ status: 'pending' }))).toBeNull();
  });

  it('pending + 本地投影 → local 条目：裁决 + 附言 + 范围 + 截断后的策略指纹', () => {
    const entries = buildApprovalReceipts(
      [approval()],
      { 'ap-r16-1': projection({ decision: 'grant-session', note: '  已核对参数  ' }) },
    );
    expect(entries).toHaveLength(1);
    const entry = entries[0];
    expect(entry.source).toBe('local');
    expect(entry.decision).toBe('grant-session');
    expect(entry.scope).toBe('session');
    expect(entry.note).toBe('已核对参数');
    expect(entry.fingerprint).toBe('sha256:abcdef01234…');
  });

  it('无投影的 pending 单 / 无 argsDigest 都不伪造回执行与指纹', () => {
    expect(buildApprovalReceipts([approval()], {})).toEqual([]);
    const entries = buildApprovalReceipts(
      [approval({ argsDigest: null })],
      { 'ap-r16-1': projection({ decision: 'deny', note: undefined }) },
    );
    expect(entries).toHaveLength(1);
    expect(entries[0].decision).toBe('deny');
    expect(entries[0].scope).toBe('none');
    expect(entries[0].fingerprint).toBeUndefined();
    expect(entries[0].note).toBeUndefined();
  });

  it('服务端已裁决 → server 条目（带处置人/时间），本地附言只作补充', () => {
    const entries = buildApprovalReceipts(
      [approval({ status: 'granted', decidedBy: 'admin:alice', decidedAt: '2026-12-21T00:01:00.000Z' })],
      { 'ap-r16-1': projection({ note: '同意执行' }) },
    );
    expect(entries[0].source).toBe('server');
    expect(entries[0].decision).toBe('grant');
    expect(entries[0].decidedBy).toBe('admin:alice');
    expect(entries[0].note).toBe('同意执行');
  });

  it('清态规则：单不在列表清、pending 超 TTL 清、pending 未超 TTL 保留、已裁决保留（补附言）', () => {
    const now = 1_000_000;
    const projections: Record<string, ApprovalReceiptProjection> = {
      gone: projection({ approvalKey: 'gone', recordedAt: now }),
      stale: projection({ approvalKey: 'stale', recordedAt: now - APPROVAL_RECEIPT_TTL_MS - 1 }),
      fresh: projection({ approvalKey: 'fresh', recordedAt: now - 1000 }),
      resolved: projection({ approvalKey: 'resolved', recordedAt: now - APPROVAL_RECEIPT_TTL_MS * 2 }),
    };
    const items = [
      approval({ approvalKey: 'stale' }),
      approval({ approvalKey: 'fresh' }),
      approval({ approvalKey: 'resolved', status: 'granted' }),
    ];
    const next = pruneApprovalProjections(projections, items, now);
    expect(Object.keys(next).sort()).toEqual(['fresh', 'resolved']);
  });
});

describe('R16 审批回执行 · 时间线渲染', () => {
  it('点「批准一次」后紧随审批卡出现独立只读回执行行，标本地待确认，不重复 reason', async () => {
    const onDecide = vi.fn(() => Promise.resolve(true));
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);
    expect(screen.queryByTestId('workbench-approval-receipt')).toBeNull();

    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once'));

    await waitFor(() => {
      expect(screen.getByTestId('workbench-approval-receipt')).toBeTruthy();
    });
    const row = screen.getByTestId('workbench-approval-receipt');
    expect(row.getAttribute('data-decision')).toBe('grant');
    expect(row.getAttribute('data-source')).toBe('local');
    expect(row.textContent).toContain('审批回执行');
    expect(row.textContent).toContain('允许 · 仅本次');
    expect(row.textContent).toContain('范围：仅本次');
    expect(row.textContent).toContain('策略指纹');
    expect(row.textContent).toContain('已提交 · 待服务端确认');
    // 只读行不重复审批卡已有的 reason 文案，也不含任何按钮。
    expect(row.textContent).not.toContain('需要终端权限');
    expect(row.querySelectorAll('button')).toHaveLength(0);
    // 空附言：保持既有两参调用。
    expect(onDecide).toHaveBeenCalledWith('ap-r16-1', 'grant');
    expect(onDecide.mock.calls[0]).toHaveLength(2);
  });

  it('裁决被后端拒绝（Promise false）→ 撤回本地投影，不留下假回执', async () => {
    const onDecide = vi.fn(() => Promise.resolve(false));
    renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);
    fireEvent.click(screen.getByTestId('workbench-approval-decision-deny'));
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-approval-receipt')).toBeNull();
    });
  });

  it('切会话清掉本地投影', async () => {
    const onDecide = vi.fn(() => Promise.resolve(true));
    const { rerender } = renderTimeline({ ...BASE, approvalItems: [approval()] }, onDecide);
    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-approval-receipt')).toBeTruthy();
    });
    rerender(
      <WorkbenchTimeline
        detail={{ ...BASE, sessionId: 's-r16-other', approvalItems: [approval()] }}
        live={false}
        actingKey={null}
        hideError
        onDecide={onDecide}
        onRetry={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-approval-receipt')).toBeNull();
    });
  });

  it('服务端已裁决的单据直接出 server 回执行（已确认），且不重复 reason', async () => {
    renderTimeline({
      ...BASE,
      approvalItems: [approval({ status: 'granted', decidedBy: 'admin:alice' })],
    });
    const row = await screen.findByTestId('workbench-approval-receipt');
    expect(row.getAttribute('data-source')).toBe('server');
    expect(row.getAttribute('data-decision')).toBe('grant');
    expect(row.textContent).toContain('服务端已确认');
    expect(row.textContent).not.toContain('需要终端权限');
  });
});

describe('R16 审批回执行 · 只读行组件', () => {
  it('附言原样展示，始终允许带会话范围', async () => {
    await setLanguage('zh');
    render(
      <ApprovalDecisionReceipts
        items={[approval()]}
        projections={{ 'ap-r16-1': projection({ decision: 'grant-session', note: '已核对参数' }) }}
      />,
    );
    const row = screen.getByTestId('workbench-approval-receipt');
    expect(row.textContent).toContain('始终允许');
    expect(row.textContent).toContain('范围：本会话 · 同参');
    expect(row.textContent).toContain('附言：已核对参数');
  });

  it('英文环境使用英文文案', async () => {
    await setLanguage('en');
    render(
      <ApprovalDecisionReceipts
        items={[approval({ status: 'granted', decidedBy: 'admin:alice' })]}
        projections={{}}
      />,
    );
    const row = screen.getByTestId('workbench-approval-receipt');
    expect(row.textContent).toContain('Approval receipt');
    expect(row.textContent).toContain('Confirmed by server');
  });
});
