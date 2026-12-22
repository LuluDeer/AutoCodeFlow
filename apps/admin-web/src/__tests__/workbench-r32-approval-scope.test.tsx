/**
 * R32 审批 scope 前端切片：once/session 可区分、白名单按钮诚实、自动允许只碰 eligible。
 * 验收级别：单测 / 内存替身（client、live-session hook 被替身，不触网、不启浏览器）。
 */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import { client } from '../api/client';
import { decideWorkbenchApproval, getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';
import { normalizeDetail, useWorkbenchSession } from '../hooks/useWorkbenchSession';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
import { parseApproval } from '../pages/workbench/stream';
import { useAutoGrant, type UseAutoGrantOptions } from '../pages/workbench/useAutoGrant';
import type { WorkbenchApprovalItem, WorkbenchSessionDetail } from '../pages/workbench/types-public';
import WorkbenchTimeline from '../components/workbench/WorkbenchTimeline';

vi.mock('../api/workbench', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/workbench')>();
  return {
    ...actual,
    decideWorkbenchApproval: vi.fn(),
    getWorkbenchSession: vi.fn(),
    listWorkbenchSessions: vi.fn(),
  };
});

vi.mock('../hooks/workbench/useWorkbenchLiveSession', () => ({ useWorkbenchLiveSession: vi.fn() }));

const BASE: WorkbenchSessionDetail = {
  sessionId: 's-r32',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-r32',
    toolName: 'rollback_task_version',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-22T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    ...over,
  };
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => window.setTimeout(() => cb(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => window.clearTimeout(id));
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  await setLanguage('zh');
});

describe('API body：scope 仅显式传入才出现', () => {
  it('旧调用逐字节不变；once/session 原样进入 body', async () => {
    const actual = await vi.importActual<typeof import('../api/workbench')>('../api/workbench');
    const post = vi.spyOn(client, 'post').mockResolvedValue({ ok: true } as never);
    const url = '/workbench/sessions/s-1/approvals/ap-1/decide';

    await actual.decideWorkbenchApproval('s-1', 'ap-1', { decision: 'grant', note: 'n' });
    expect(post).toHaveBeenCalledWith(url, { decision: 'grant', note: 'n' }, { skipGlobalToast: true });

    await actual.decideWorkbenchApproval('s-1', 'ap-1', { decision: 'grant' }, { scope: 'once' });
    expect(post).toHaveBeenLastCalledWith(url, { decision: 'grant', scope: 'once' }, { skipGlobalToast: true });

    await actual.decideWorkbenchApproval('s-1', 'ap-1', { decision: 'grant' }, { scope: 'session' });
    expect(post).toHaveBeenLastCalledWith(url, { decision: 'grant', scope: 'session' }, { skipGlobalToast: true });
  });
});

describe('useWorkbenchSession.decideApproval：透传 scope', () => {
  const KEY = 'ap-r32-hook';
  const SESSION = 's-r32-hook';
  const detail = { ...BASE, sessionId: SESSION, approvalItems: [approval({ approvalKey: KEY })] };

  beforeEach(() => {
    vi.mocked(listWorkbenchSessions).mockResolvedValue({ items: [], total: 0 } as never);
    vi.mocked(getWorkbenchSession).mockResolvedValue(detail as never);
    vi.mocked(decideWorkbenchApproval).mockReset().mockResolvedValue({ ok: true } as never);
    vi.mocked(useWorkbenchLiveSession).mockImplementation(({ setDetail }) => {
      useEffect(() => { setDetail(detail); }, [setDetail]);
      return { retryDetail: () => undefined } as never;
    });
  });

  it('无 scope 时旧三参调用保留；显式 scope 进第四参', async () => {
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await act(async () => {});
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION));

    await act(async () => { await result.current.decideApproval(KEY, 'grant'); });
    expect(vi.mocked(decideWorkbenchApproval).mock.calls[0]).toHaveLength(3);
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(1, SESSION, KEY, { decision: 'grant', note: undefined });

    await act(async () => { await result.current.decideApproval(KEY, 'grant', { scope: 'once' }); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(
      2, SESSION, KEY, { decision: 'grant', note: undefined }, { scope: 'once' },
    );
    await act(async () => { await result.current.decideApproval(KEY, 'grant', { scope: 'session' }); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(
      3, SESSION, KEY, { decision: 'grant', note: undefined }, { scope: 'session' },
    );
  });
});

describe('DTO 管道：sessionGrantEligible 保留', () => {
  it('parseApproval 保留 true/false，缺席则不猜值', () => {
    expect(parseApproval({
      approvalKey: 'ap-1', sessionGrantEligible: false,
    })?.sessionGrantEligible).toBe(false);
    expect(parseApproval({
      approvalKey: 'ap-2', sessionGrantEligible: true,
    })?.sessionGrantEligible).toBe(true);
    expect(parseApproval({ approvalKey: 'ap-3' })?.sessionGrantEligible).toBeUndefined();
  });

  it('normalizeDetail 保留快照字段，缺席按旧数据兼容', () => {
    const snapshot = {
      sessionId: 's-1', kind: 'chat', status: 'pending', scope: {}, steps: [], toolCalls: [],
      approvals: {}, artifacts: [],
      approvalItems: [
        { approvalKey: 'ap-1', toolName: 'shell', status: 'pending', sessionGrantEligible: false },
        { approvalKey: 'ap-2', toolName: 'shell', status: 'pending', sessionGrantEligible: true },
        { approvalKey: 'ap-3', toolName: 'shell', status: 'pending' },
      ],
    } as never;
    const next = normalizeDetail('s-1', snapshot);
    expect(next.approvalItems.map((a) => a.sessionGrantEligible)).toEqual([false, true, undefined]);
  });
});

describe('WorkbenchTimeline：白名单按钮与诚实文案', () => {
  function renderTimeline(items: WorkbenchApprovalItem[], onDecide = vi.fn()) {
    return render(
      <WorkbenchTimeline
        detail={{ ...BASE, approvalItems: items }}
        live={false}
        actingKey={null}
        hideError
        onDecide={onDecide}
        onRetry={vi.fn()}
      />,
    );
  }

  it('仅 true 显示 grant-session；false 与缺省（未投影）只留拒绝与批准一次', () => {
    renderTimeline([
      approval({ sessionGrantEligible: false }),
      approval({ approvalKey: 'ap-2', sessionGrantEligible: true }),
      approval({ approvalKey: 'ap-3' }),
    ]);
    const cards = screen.getAllByTestId('workbench-approval-card');
    expect(cards).toHaveLength(3);
    expect(within(cards[0]).queryByTestId('workbench-approval-decision-grant-session')).toBeNull();
    expect(within(cards[0]).getByTestId('workbench-approval-decision-grant-once')).toBeTruthy();
    expect(within(cards[0]).getByTestId('workbench-approval-decision-deny')).toBeTruthy();
    expect(within(cards[1]).getByTestId('workbench-approval-decision-grant-session')).toBeTruthy();
    expect(within(cards[2]).queryByTestId('workbench-approval-decision-grant-session')).toBeNull();
    expect(within(cards[2]).getByTestId('workbench-approval-decision-grant-once')).toBeTruthy();
  });

  it('grant-session 按钮 title/aria 说明同参同工具与白名单，不宣称全会话免审', () => {
    renderTimeline([approval({ sessionGrantEligible: true })]);
    const button = screen.getByTestId('workbench-approval-decision-grant-session');
    const hint = '本会话内相同参数与工具的后续操作免审';
    expect(button.getAttribute('title')).toContain(hint);
    expect(button.getAttribute('aria-description')).toContain('白名单');
    expect(button.textContent).not.toContain('全量');
  });

  it('批准一次/同参免审（本会话）/拒绝仍是旧 action（scope 由父层按 decision 映射）', () => {
    const onDecide = vi.fn();
    renderTimeline([approval({ sessionGrantEligible: true })], onDecide);
    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once'));
    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-session'));
    fireEvent.click(screen.getByTestId('workbench-approval-decision-deny'));
    expect(onDecide.mock.calls).toEqual([
      ['ap-r32', 'grant'], ['ap-r32', 'grant-session'], ['ap-r32', 'deny'],
    ]);
  });
});

describe('useAutoGrant：父层映射 scope，自动允许只碰 eligible', () => {
  function setup(items: WorkbenchApprovalItem[]) {
    const decideApproval = vi.fn<UseAutoGrantOptions['decideApproval']>().mockResolvedValue(true);
    const detail = { ...BASE, approvalItems: items };
    const props: UseAutoGrantOptions = { detail, sessionId: detail.sessionId, decideApproval };
    return { ...renderHook(useAutoGrant, { initialProps: props }), props, detail, decideApproval };
  }

  it('手动 grant→once、grant-session→session、deny/withdraw 无 scope', async () => {
    const { result, decideApproval } = setup([approval()]);
    await act(async () => result.current.handleDecide('ap-r32', 'grant'));
    await act(async () => result.current.handleDecide('ap-r32', 'deny'));
    await act(async () => result.current.handleDecide('ap-r32', 'withdraw'));
    expect(decideApproval.mock.calls).toEqual([
      ['ap-r32', 'grant', { scope: 'once' }],
      ['ap-r32', 'deny'],
      ['ap-r32', 'withdraw'],
    ]);
  });

  it('自动允许：false/缺省不提交，只有 true 逐单带 scope=session', async () => {
    const { result, decideApproval } = setup([
      approval({ approvalKey: 'a', sessionGrantEligible: false }),
      approval({ approvalKey: 'b' }),
      approval({ approvalKey: 'c', sessionGrantEligible: true }),
      approval({ approvalKey: 'd', sessionGrantEligible: true }),
    ]);
    await act(async () => result.current.handleDecide('c', 'grant-session'));
    expect(decideApproval.mock.calls).toEqual([
      ['c', 'grant', { scope: 'session' }],
      ['d', 'grant', { scope: 'session' }],
    ]);
    // false 与缺省（未投影）都不自动 grant-session。
    expect(decideApproval.mock.calls.some(([key]) => key === 'a' || key === 'b')).toBe(false);
  });
});
