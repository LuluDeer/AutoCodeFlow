/**
 * R31 · 免审授权盘点页行内撤销回归。
 *
 * 替身层级：mock `../api/agent`（getAgentGrantInventory / revokeSessionGrant）与
 * `../utils/toast`；只证明页面装配、确认交互、请求参数、busy、刷新与失败兜底，
 * 不证明真实 HTTP / 后端契约（后端撤销面已有独立 spec）。
 *
 * 语义口径（已按后端核实）：盘点行全是 active 会话级授权，revokeSessionGrant 不看
 * policyState/usable —— stale（usable=false）/ unknown（usable=null）仍可撤销；
 * 只有 expiresAt 已过（本地时钟）或缺少 sessionId/approvalKey 的畸形行禁用并给 title。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AgentGrantsPage from '../pages/AgentGrantsPage';
import {
  agentApi,
  type AgentGrantInventoryItem,
  type AgentGrantInventoryResponse,
} from '../api/agent';
import { message } from '../utils/toast';
import { Modal as confirmModal } from '../utils/modal';
import { setLanguage } from '../i18n';

vi.mock('../api/agent', () => ({
  agentApi: {
    getAgentGrantInventory: vi.fn(),
    downloadGrantInventoryCsv: vi.fn(),
    revokeSessionGrant: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

const api = vi.mocked(agentApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}

function setMobile(mobile: boolean) {
  window.matchMedia = ((q: string) => ({
    matches: mobile && q.includes('max-width: 768px'),
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const futureIso = () => new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
const pastIso = () => new Date(Date.now() - 60 * 60 * 1000).toISOString();

const itemOf = (over: Partial<AgentGrantInventoryItem> = {}): AgentGrantInventoryItem => ({
  approvalKey: 'aprs-current',
  sessionId: 'sess-1111222233334444',
  sessionTitle: '官网部署会话',
  sessionCreatedBy: 'user:alice',
  toolName: 'bash',
  decidedBy: 'admin',
  decidedAt: '2026-12-10T08:00:00Z',
  expiresAt: futureIso(),
  createdAt: '2026-12-10T07:00:00Z',
  policyState: 'current',
  usable: true,
  ...over,
});

const responseOf = (
  items: AgentGrantInventoryItem[],
  summaryOver: Partial<AgentGrantInventoryResponse['summary']> = {},
): AgentGrantInventoryResponse => ({
  items,
  total: items.length,
  page: 1,
  pageSize: 20,
  summary: {
    total: items.length,
    current: items.filter((item) => item.policyState === 'current').length,
    stale: items.filter((item) => item.policyState === 'stale').length,
    unknown: items.filter((item) => item.policyState === 'unknown').length,
    expiringSoon: 0,
    ...summaryOver,
  },
});

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/agent-grants']}>
      <AgentGrantsPage />
    </MemoryRouter>,
  );
}

/** 点开行内撤销 → 返回被 spy 到的 Modal.confirm 配置（含 onOk / onCancel）。 */
async function openConfirm(button: HTMLElement) {
  const modalSpy = vi.spyOn(confirmModal, 'confirm');
  fireEvent.click(button);
  await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
  return { modalSpy, props: modalSpy.mock.calls[0][0] };
}

const revokeOk = () => ({ ok: true, auditRecorded: true });

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.clearAllMocks();
  setMobile(false);
});

afterEach(async () => {
  cleanup();
  await act(async () => { confirmModal.destroyAll(); });
  document.querySelectorAll('.ant-modal-wrap, .ant-modal-root, .ant-modal-mask').forEach((n) => n.remove());
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('R31 · AgentGrantsPage 行内撤销', () => {
  it('① 可撤销行有撤销按钮；stale/unknown 仍可撤；过期/缺键行禁用并带 title 原因', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-current', toolName: 'bash', policyState: 'current', usable: true }),
      itemOf({ approvalKey: 'aprs-stale', toolName: 'git_push', policyState: 'stale', usable: false }),
      itemOf({ approvalKey: 'aprs-unknown', toolName: 'docker_build', policyState: 'unknown', usable: null }),
      itemOf({ approvalKey: 'aprs-expired', toolName: 'rm_rf', expiresAt: pastIso() }),
      itemOf({ approvalKey: 'aprs-malformed', toolName: 'curl', sessionId: '' }),
    ]));
    renderPage();
    await screen.findByText('bash');

    const btn = (key: string) => screen.getByTestId(`grant-revoke-${key}`) as HTMLButtonElement;
    expect(btn('aprs-current').disabled).toBe(false);
    expect(btn('aprs-stale').disabled).toBe(false);
    expect(btn('aprs-unknown').disabled).toBe(false);
    expect(btn('aprs-current').getAttribute('aria-label')).toBe('撤销 bash 的免审授权');

    expect(btn('aprs-expired').disabled).toBe(true);
    expect(btn('aprs-expired').getAttribute('title')).toBe('该授权已过期，无需撤销');
    expect(btn('aprs-malformed').disabled).toBe(true);
    expect(btn('aprs-malformed').getAttribute('title')).toBe('该授权行缺少会话或审批键，无法撤销');

    // 禁用行点击不打开确认框。
    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(btn('aprs-expired'));
    fireEvent.click(btn('aprs-malformed'));
    expect(modalSpy).not.toHaveBeenCalled();
  });

  it('② 确认后以 (sessionId, approvalKey, trim 后 reason) 调用撤销；成功 toast + 刷新列表/KPI', async () => {
    api.getAgentGrantInventory
      .mockResolvedValueOnce(responseOf([itemOf({ approvalKey: 'aprs-1', toolName: 'bash' })]))
      .mockResolvedValueOnce(responseOf([], { total: 0, current: 0, stale: 0, unknown: 0 }));
    api.revokeSessionGrant.mockResolvedValue(revokeOk());
    renderPage();
    await screen.findByText('bash');

    const { props } = await openConfirm(screen.getByTestId('grant-revoke-aprs-1'));
    const textarea = await screen.findByLabelText('撤销原因');
    fireEvent.change(textarea, { target: { value: '  策略收紧  ' } });
    await act(async () => { await props.onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(1);
    expect(api.revokeSessionGrant).toHaveBeenCalledWith(
      'sess-1111222233334444',
      'aprs-1',
      '策略收紧',
    );
    expect(message.success).toHaveBeenCalledWith('已撤销 bash 的免审授权');
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText('bash')).toBeNull());
    const totalCard = screen.getByText('生效授权').closest('.cx-kpi') as HTMLElement;
    expect(within(totalCard).getByText('0')).toBeTruthy();
  });

  it('③ 未填原因时第三参为 undefined（走无 body 的既有前端 helper 口径）', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf({ approvalKey: 'aprs-noreason' })]));
    api.revokeSessionGrant.mockResolvedValue(revokeOk());
    renderPage();
    await screen.findByText('bash');

    const { props } = await openConfirm(screen.getByTestId('grant-revoke-aprs-noreason'));
    await act(async () => { await props.onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(1);
    expect(api.revokeSessionGrant).toHaveBeenCalledWith(
      'sess-1111222233334444',
      'aprs-noreason',
      undefined,
    );
  });

  it('④ 在途 busy：按钮 loading+disabled，重复 onOk 只发一次；完成后解锁', async () => {
    let resolveRevoke!: (value: ReturnType<typeof revokeOk>) => void;
    const pending = new Promise<ReturnType<typeof revokeOk>>((res) => { resolveRevoke = res; });
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf({ approvalKey: 'aprs-busy' })]));
    api.revokeSessionGrant.mockReturnValue(pending as never);
    renderPage();
    await screen.findByText('bash');

    const btn = screen.getByTestId('grant-revoke-aprs-busy') as HTMLButtonElement;
    const { modalSpy, props } = await openConfirm(btn);
    let first: Promise<void> | undefined;
    await act(async () => { first = props.onOk?.() as Promise<void> | undefined; });

    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(true));
    expect(btn.className).toContain('ant-btn-loading');

    // 在途重复 onOk + 再点按钮：均不得发出第二次请求 / 第二个确认框。
    await act(async () => { await props.onOk?.(); });
    fireEvent.click(btn);
    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(1);
    expect(modalSpy).toHaveBeenCalledTimes(1);

    resolveRevoke(revokeOk());
    await act(async () => { await first; });
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
  });

  const failures: Array<{
    name: string;
    error: unknown;
    expected: RegExp;
  }> = [
    {
      name: '409 竞争（ALREADY_DECIDED）',
      error: {
        __status: 409,
        errorCode: 'AGENT_APPROVAL_ALREADY_DECIDED',
        params: { approvalKey: 'aprs-fail', status: 'revoked' },
      },
      expected: /已被处置/,
    },
    {
      name: '403 无权限',
      error: { __status: 403, errorCode: 'FORBIDDEN', message: '无权限执行该操作' },
      expected: /无权限执行该操作/,
    },
    {
      name: '404 不存在',
      error: {
        __status: 404,
        errorCode: 'AGENT_APPROVAL_NOT_FOUND',
        params: { approvalKey: 'aprs-fail' },
      },
      expected: /不存在/,
    },
    {
      name: '网络错误',
      error: new Error('Network Error'),
      expected: /Network Error/,
    },
  ];

  it.each(failures)('⑤ 失败：$name → 内联错误可见、保留行状态、不刷新、不乐观改状态', async ({ error, expected }) => {
    api.getAgentGrantInventory.mockResolvedValue(
      responseOf([itemOf({ approvalKey: 'aprs-fail', toolName: 'bash' })]),
    );
    api.revokeSessionGrant.mockRejectedValue(error);
    renderPage();
    await screen.findByText('bash');

    const btn = screen.getByTestId('grant-revoke-aprs-fail') as HTMLButtonElement;
    const { props } = await openConfirm(btn);
    await act(async () => { await props.onOk?.(); });

    const alert = await screen.findByTestId('grant-revoke-error');
    expect(alert.textContent).toContain('撤销「bash」的免审授权失败');
    expect(alert.textContent).toMatch(expected);
    // 行仍在、未被乐观改成已撤销；未触发 reload（get 仍只有首载 1 次）。
    expect(screen.getByText('bash')).toBeTruthy();
    expect(screen.getByTestId('grant-revoke-aprs-fail')).toBeTruthy();
    expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(1);
    expect(message.success).not.toHaveBeenCalled();
    expect(message.error).toHaveBeenCalledTimes(1);
    // 失败后按钮解锁，允许重试。
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
  });

  it('⑥ 取消确认 → 不调用撤销、不刷新，按钮恢复可点', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf({ approvalKey: 'aprs-cancel' })]));
    renderPage();
    await screen.findByText('bash');

    const btn = screen.getByTestId('grant-revoke-aprs-cancel') as HTMLButtonElement;
    const { props } = await openConfirm(btn);
    await act(async () => {
      (props.onCancel as (() => void) | undefined)?.();
    });

    expect(api.revokeSessionGrant).not.toHaveBeenCalled();
    expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(1);
    expect(screen.getByText('bash')).toBeTruthy();
    await waitFor(() => expect(btn.hasAttribute('disabled')).toBe(false));
  });

  it('⑦ 移动端卡片复用操作列（含行内撤销入口）', async () => {
    setMobile(true);
    api.getAgentGrantInventory.mockResolvedValue(responseOf([itemOf({ approvalKey: 'aprs-mobile' })]));
    renderPage();

    const list = await screen.findByTestId('grant-mobile-list');
    expect(document.querySelector('.ant-table-content')).toBeNull();
    const btn = within(list).getByTestId('grant-revoke-aprs-mobile');
    expect(btn.hasAttribute('disabled')).toBe(false);
    const modalSpy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(btn);
    await waitFor(() => expect(modalSpy).toHaveBeenCalledTimes(1));
  });
});
