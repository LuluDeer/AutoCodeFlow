/**
 * R34 · 工作台审批附言（可选）端到端（组件级 + hook 级）单测。
 *
 * 覆盖：
 *  · 仅 pending 且 canDecide/canWithdraw 的卡显示附言输入（maxLength=500 + showCount + aria 文案）；
 *  · 显式 grant / grant-session / deny / withdraw 与键盘 Enter/Y/N 都携带 trim 后的附言；
 *  · 空串/纯空白不传第三参（onDecide 仍是旧两参调用）；500 字可发、501 字不发送；
 *  · onDecide 返回 Promise<true> 才清空，false/undefined 保留；
 *  · useAutoGrant：人工附言进 options、scope 逻辑不变；自动 effect 绝不带 note；
 *  · useWorkbenchSession.decideApproval：note 只在 trim 后非空时进入 body。
 *
 * 验收级别：单测 / 内存替身（api/workbench + live-session hook 被 mock，不触网、不启浏览器）。
 */
import { useEffect } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n, { setLanguage } from '../i18n';
import { decideWorkbenchApproval, getWorkbenchSession, listWorkbenchSessions } from '../api/workbench';
import { useWorkbenchSession } from '../hooks/useWorkbenchSession';
import { useWorkbenchLiveSession } from '../hooks/workbench/useWorkbenchLiveSession';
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
  sessionId: 's-note-r34',
  kind: 'chat',
  status: 'waiting_approval',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
};

function approval(over: Partial<WorkbenchApprovalItem> = {}): WorkbenchApprovalItem {
  return {
    approvalKey: 'ap-note-r34',
    toolName: 'terminal_send',
    status: 'pending',
    reason: null,
    decidedBy: null,
    createdAt: '2026-12-22T00:00:00.000Z',
    argsDigest: null,
    canDecide: true,
    canWithdraw: false,
    reviewUrl: null,
    sessionGrantEligible: true,
    ...over,
  };
}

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

function noteField(): HTMLTextAreaElement {
  return screen.getByTestId('workbench-approval-note') as HTMLTextAreaElement;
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

describe('审批卡附言：渲染条件与可访问性', () => {
  it('仅 pending 且 canDecide 或 canWithdraw 显示；maxLength=500、showCount、aria-label + 描述', () => {
    renderTimeline([
      approval({ approvalKey: 'a', canDecide: true }),
      approval({ approvalKey: 'b', canDecide: false, canWithdraw: true }),
      approval({ approvalKey: 'c', canDecide: false, canWithdraw: false }),
      approval({ approvalKey: 'd', status: 'granted', decidedBy: 'admin:alice' }),
    ]);

    const fields = screen.getAllByTestId('workbench-approval-note');
    expect(fields).toHaveLength(2);
    const field = fields[0] as HTMLTextAreaElement;
    expect(field.getAttribute('maxlength')).toBe('500');
    expect(field.maxLength).toBe(500);
    expect(field.getAttribute('aria-label')).toBe(i18n.t('workbench.approval.noteLabel'));

    const describedBy = field.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const describedText = (describedBy as string)
      .split(/\s+/)
      .map((id) => document.getElementById(id)?.textContent ?? '')
      .join(' ');
    expect(describedText).toContain(i18n.t('workbench.approval.noteHint'));
    expect(describedText).toContain('/ 500');

    // showCount：antd 的计数节点存在并显示上限。
    const count = document.querySelector('.ant-input-data-count');
    expect(count).not.toBeNull();
    expect(count?.textContent).toContain('500');
    expect(field.placeholder).toBe(i18n.t('workbench.approval.notePlaceholder'));
  });

  it('已决策卡不显示输入，也不暴露旧的附言值', () => {
    renderTimeline([approval({ status: 'denied', decidedBy: 'admin:alice' })]);
    expect(screen.queryByTestId('workbench-approval-note')).toBeNull();
  });
});

describe('审批卡附言：显式动作透传 trimmed note', () => {
  it.each([
    ['deny', 'workbench-approval-decision-deny'],
    ['grant', 'workbench-approval-decision-grant-once'],
    ['grant-session', 'workbench-approval-decision-grant-session'],
    ['withdraw', 'workbench-approval-decision-withdraw'],
  ] as const)('%s 按钮携带 trim 后的附言，成功后清空', async (decision, testId) => {
    const onDecide = vi.fn().mockResolvedValue(true);
    renderTimeline([approval({ canWithdraw: true })], onDecide);
    const field = noteField();
    fireEvent.change(field, { target: { value: '  同意，理由充分  ' } });

    await act(async () => { fireEvent.click(screen.getByTestId(testId)); });

    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-note-r34', decision, '同意，理由充分');
    expect(field.value).toBe('');
  });

  it('空/纯空白附言不发送：onDecide 只收到旧的两参调用', () => {
    const onDecide = vi.fn();
    renderTimeline([approval({ canWithdraw: true })], onDecide);
    const field = noteField();

    fireEvent.click(screen.getByTestId('workbench-approval-decision-deny'));
    fireEvent.change(field, { target: { value: '   \n\t ' } });
    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once'));
    fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-session'));
    fireEvent.click(screen.getByTestId('workbench-approval-decision-withdraw'));

    expect(onDecide.mock.calls).toEqual([
      ['ap-note-r34', 'deny'],
      ['ap-note-r34', 'grant'],
      ['ap-note-r34', 'grant-session'],
      ['ap-note-r34', 'withdraw'],
    ]);
  });
});

describe('审批卡附言：500 边界与成败清空语义', () => {
  it('500 字可发送；501 字在提交前被拒（不调用 onDecide）', async () => {
    const onDecide = vi.fn().mockResolvedValue(true);
    renderTimeline([approval()], onDecide);
    const field = noteField();
    const atLimit = 'a'.repeat(500);

    fireEvent.change(field, { target: { value: atLimit } });
    await act(async () => { fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once')); });
    expect(onDecide).toHaveBeenCalledExactlyOnceWith('ap-note-r34', 'grant', atLimit);

    fireEvent.change(field, { target: { value: 'b'.repeat(501) } });
    await act(async () => { fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once')); });
    expect(onDecide).toHaveBeenCalledTimes(1);
  });

  it('Promise<false> 与 undefined（旧替身）都保留附言；Promise<true> 才清空', async () => {
    const onDecide = vi.fn().mockResolvedValue(false);
    renderTimeline([approval()], onDecide);
    const field = noteField();
    fireEvent.change(field, { target: { value: '  保留我  ' } });

    await act(async () => { fireEvent.click(screen.getByTestId('workbench-approval-decision-deny')); });
    expect(onDecide).toHaveBeenNthCalledWith(1, 'ap-note-r34', 'deny', '保留我');
    expect(field.value).toBe('  保留我  ');

    onDecide.mockResolvedValueOnce(undefined);
    await act(async () => { fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once')); });
    expect(field.value).toBe('  保留我  ');

    onDecide.mockResolvedValueOnce(true);
    await act(async () => { fireEvent.click(screen.getByTestId('workbench-approval-decision-grant-once')); });
    expect(field.value).toBe('');
  });
});

describe('审批卡附言：键盘快捷键', () => {
  it('Enter/Y/N 携带 trim 后的附言；textarea 内按键不触发裁决', () => {
    const onDecide = vi.fn();
    renderTimeline([approval()], onDecide);
    const field = noteField();
    fireEvent.change(field, { target: { value: '  键盘附言  ' } });

    for (const key of ['Enter', 'y', 'n']) fireEvent.keyDown(field, { key });
    expect(onDecide).not.toHaveBeenCalled();

    const card = screen.getByTestId('workbench-approval-card');
    card.focus();
    fireEvent.keyDown(card, { key: 'n' });
    fireEvent.keyDown(card, { key: 'y' });
    fireEvent.keyDown(card, { key: 'Enter' });

    expect(onDecide.mock.calls).toEqual([
      ['ap-note-r34', 'deny', '键盘附言'],
      ['ap-note-r34', 'grant', '键盘附言'],
      ['ap-note-r34', 'grant', '键盘附言'],
    ]);
  });

  it('键盘裁决与按钮共用成败语义：失败保留、成功后清空', async () => {
    const onDecide = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    renderTimeline([approval()], onDecide);
    const field = noteField();
    fireEvent.change(field, { target: { value: '  键盘保留  ' } });
    const card = screen.getByTestId('workbench-approval-card');
    card.focus();

    await act(async () => { fireEvent.keyDown(card, { key: 'n' }); });
    expect(onDecide).toHaveBeenNthCalledWith(1, 'ap-note-r34', 'deny', '键盘保留');
    expect(field.value).toBe('  键盘保留  ');

    await act(async () => { fireEvent.keyDown(card, { key: 'y' }); });
    expect(onDecide).toHaveBeenNthCalledWith(2, 'ap-note-r34', 'grant', '键盘保留');
    expect(field.value).toBe('');
  });
});

describe('useAutoGrant：人工附言透传，自动允许绝不带 note', () => {
  function setup(items: WorkbenchApprovalItem[]) {
    const decideApproval = vi.fn<UseAutoGrantOptions['decideApproval']>().mockResolvedValue(true);
    const detail = { ...BASE, approvalItems: items };
    const props: UseAutoGrantOptions = { detail, sessionId: detail.sessionId, decideApproval };
    return { ...renderHook(useAutoGrant, { initialProps: props }), props, detail, decideApproval };
  }

  it('grant→once / grant-session→session / deny、withdraw 无 scope，附言并入同一 options', async () => {
    const { result, decideApproval } = setup([approval()]);
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'grant', '  批准  '); });
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'deny', ' 驳回 '); });
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'withdraw', ' 撤回 '); });
    expect(decideApproval.mock.calls).toEqual([
      ['ap-note-r34', 'grant', { scope: 'once', note: '批准' }],
      ['ap-note-r34', 'deny', { note: '驳回' }],
      ['ap-note-r34', 'withdraw', { note: '撤回' }],
    ]);
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'grant-session', ' 同参 '); });
    expect(decideApproval).toHaveBeenLastCalledWith(
      'ap-note-r34', 'grant', { scope: 'session', note: '同参' },
    );
  });

  it('自动 effect 的 grant-session 不带 note；同一轮手动 grant-session 的附言只跟该次调用', async () => {
    const { result, decideApproval } = setup([
      approval({ approvalKey: 'manual' }),
      approval({ approvalKey: 'auto-1' }),
    ]);
    await act(async () => { await result.current.handleDecide('manual', 'grant-session', ' 人工附言 '); });

    expect(decideApproval.mock.calls).toEqual([
      ['manual', 'grant', { scope: 'session', note: '人工附言' }],
      ['auto-1', 'grant', { scope: 'session' }],
    ]);
    expect('note' in (decideApproval.mock.calls[1][2] as object)).toBe(false);
  });

  it('空/纯空白附言不进入 options；trim 后 >500 不发送；scope 逻辑不变', async () => {
    const { result, decideApproval } = setup([approval()]);
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'deny', '   '); });
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'grant', ''); });
    expect(decideApproval.mock.calls).toEqual([
      ['ap-note-r34', 'deny'],
      ['ap-note-r34', 'grant', { scope: 'once' }],
    ]);

    decideApproval.mockClear();
    await act(async () => { await result.current.handleDecide('ap-note-r34', 'grant', 'x'.repeat(501)); });
    expect(decideApproval).not.toHaveBeenCalled();
  });

  it('带附言时返回 decideApproval 的结果 promise（成功 true / 失败 false）', async () => {
    const { result, decideApproval } = setup([approval()]);
    decideApproval.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    let ok: boolean | void = undefined;
    await act(async () => { ok = await result.current.handleDecide('ap-note-r34', 'grant', ' n '); });
    expect(ok).toBe(true);
    await act(async () => { ok = await result.current.handleDecide('ap-note-r34', 'grant', ' n '); });
    expect(ok).toBe(false);
  });
});

describe('useWorkbenchSession.decideApproval：note 只在 trim 后非空时进入 body', () => {
  const KEY = 'ap-note-hook';
  const SESSION = 's-note-hook';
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

  it('未传/空串/纯空白不包含 note 键；非空 trim 后发送，scope 传参不变', async () => {
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await act(async () => {});
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION));

    await act(async () => { await result.current.decideApproval(KEY, 'grant'); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(1, SESSION, KEY, { decision: 'grant' });

    await act(async () => { await result.current.decideApproval(KEY, 'grant', { note: '   ' }); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(2, SESSION, KEY, { decision: 'grant' });
    expect('note' in (vi.mocked(decideWorkbenchApproval).mock.calls[1][2] as object)).toBe(false);

    await act(async () => { await result.current.decideApproval(KEY, 'deny', { note: '  附言  ' }); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(3, SESSION, KEY, { decision: 'deny', note: '附言' });

    await act(async () => { await result.current.decideApproval(KEY, 'grant', { note: 'n', scope: 'once' }); });
    expect(decideWorkbenchApproval).toHaveBeenNthCalledWith(
      4, SESSION, KEY, { decision: 'grant', note: 'n' }, { scope: 'once' },
    );
  });

  it('空附言 + scope：body 不含 note，但第四参 scope 仍在', async () => {
    const { result } = renderHook(() => useWorkbenchSession(() => null));
    await act(async () => {});
    await waitFor(() => expect(result.current.detail?.sessionId).toBe(SESSION));

    await act(async () => { await result.current.decideApproval(KEY, 'grant', { note: '', scope: 'session' }); });
    const call = vi.mocked(decideWorkbenchApproval).mock.calls[0];
    expect(call).toEqual([SESSION, KEY, { decision: 'grant' }, { scope: 'session' }]);
  });
});
