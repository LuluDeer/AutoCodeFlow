/**
 * R34 · AgentGrants 批量选择 + 批量撤销回归（C1）。
 *
 * 替身层级：mock ../api/agent（getAgentGrantInventory / revokeSessionGrant）与
 * ../utils/toast；只证明页面装配、选择规则、确认交互、逐项请求参数、部分失败
 * 汇总与重试、reload 与防重入，不证明真实 HTTP / 浏览器路径。
 *
 * 断言不依赖新词条是否已合并：选中数 / 成功数 / 失败数读 data-* 属性，文案只
 * 用既有 key（如「撤销原因」）或 toolName / approvalKey 等数据。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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
import { grantRevokeBlockReason } from '../pages/agent-grants/shared';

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
  total: number = items.length,
): AgentGrantInventoryResponse => ({
  items,
  total,
  page: 1,
  pageSize: 20,
  summary: {
    total: items.length,
    current: items.filter((item) => item.policyState === 'current').length,
    stale: items.filter((item) => item.policyState === 'stale').length,
    unknown: items.filter((item) => item.policyState === 'unknown').length,
    expiringSoon: 0,
  },
});

const revokeOk = () => ({ ok: true, auditRecorded: true });

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/agent-grants']}>
      <AgentGrantsPage />
    </MemoryRouter>,
  );
}

/** 桌面表行首 checkbox（rowSelection 列）。 */
function rowCheckboxes(): HTMLInputElement[] {
  return Array.from(
    document.querySelectorAll('.ant-table-row .ant-checkbox-input'),
  ) as HTMLInputElement[];
}
function rowCheckbox(index: number): HTMLInputElement {
  return rowCheckboxes()[index] as HTMLInputElement;
}

/** antd/rc-checkbox 把 title 放在 .ant-checkbox 容器 span 上（input 的父级）。 */
function checkboxTitle(input: HTMLInputElement): string | null {
  return input.closest('.ant-checkbox')?.getAttribute('title') ?? input.getAttribute('title');
}

function selectedCount(): string | null {
  return screen.getByTestId('grant-batch-count').getAttribute('data-count');
}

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

describe('R34 · AgentGrants 批量撤销', () => {
  it('① 勾选 2 行 → 确认 → 逐项撤销正确参数（共享原因 trim）；全成功清空选择 + toast + reload', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', sessionId: 'sess-1', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-2', sessionId: 'sess-2', toolName: 'git_push' }),
    ]));
    api.revokeSessionGrant.mockResolvedValue(revokeOk());
    renderPage();
    await screen.findByText('bash');

    expect(selectedCount()).toBe('0');
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));
    expect(selectedCount()).toBe('2');

    const spy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    // 打开确认框本身不发请求；确认框说明逐项撤销 N 项、best-effort 无回滚、部分失败逐条列出。
    expect(api.revokeSessionGrant).not.toHaveBeenCalled();
    expect(spy.mock.calls[0][0].title).toBe('批量撤销 2 项免审授权？');
    expect(await screen.findByText(/best-effort/)).toBeTruthy();
    expect(await screen.findByText(/部分失败时会在结果中逐条列出失败项/)).toBeTruthy();

    const textarea = await screen.findByLabelText('撤销原因');
    expect((textarea as HTMLTextAreaElement).maxLength).toBe(200);
    fireEvent.change(textarea, { target: { value: '  批量收紧  ' } });
    await act(async () => { await spy.mock.calls[0][0].onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(2);
    expect(api.revokeSessionGrant).toHaveBeenNthCalledWith(1, 'sess-1', 'aprs-1', '批量收紧');
    expect(api.revokeSessionGrant).toHaveBeenNthCalledWith(2, 'sess-2', 'aprs-2', '批量收紧');
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(selectedCount()).toBe('0'));
    expect(message.success).toHaveBeenCalledTimes(1);
    const result = screen.getByTestId('grant-batch-result');
    expect(result.getAttribute('data-success')).toBe('2');
    expect(result.getAttribute('data-failed')).toBe('0');
  });

  it('② 取消确认 → 不发请求、不改选择、不刷新；取消后仍可再次打开确认框', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-2', toolName: 'git_push' }),
    ]));
    renderPage();
    await screen.findByText('bash');
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));

    const spy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    const props = spy.mock.calls[0][0];
    await act(async () => {
      (props.onCancel as (() => void) | undefined)?.();
    });

    expect(api.revokeSessionGrant).not.toHaveBeenCalled();
    expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(1);
    expect(selectedCount()).toBe('2');
    expect(screen.queryByTestId('grant-batch-result')).toBeNull();

    // 取消后确认闸复位：再点仍可打开确认框（不叠框）。
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
  });

  it('③ 部分失败：一成一败 → 失败项列出并保持选中、成功项移出选择；重试只调用失败项', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-ok', sessionId: 'sess-ok', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-bad', sessionId: 'sess-bad', toolName: 'git_push' }),
    ]));
    api.revokeSessionGrant.mockImplementation(async (_sessionId: string, approvalKey: string) => {
      if (approvalKey === 'aprs-bad') throw new Error('boom-失败原因');
      return revokeOk();
    });
    renderPage();
    await screen.findByText('bash');
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));

    const spy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await act(async () => { await spy.mock.calls[0][0].onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(2);
    const result = await screen.findByTestId('grant-batch-result');
    expect(result.getAttribute('data-success')).toBe('1');
    expect(result.getAttribute('data-failed')).toBe('1');
    const failure = screen.getByTestId('grant-batch-failure-aprs-bad');
    expect(failure.textContent).toContain('git_push');
    expect(failure.textContent).toContain('aprs-bad');
    expect(failure.textContent).toContain('boom-失败原因');
    expect(message.success).not.toHaveBeenCalled();

    // 成功项移出选择；失败项仍选中；reload 已触发（不乐观改行，由重拉决定）。
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(selectedCount()).toBe('1'));
    await waitFor(() => expect(rowCheckbox(0).checked).toBe(false));
    expect(rowCheckbox(1).checked).toBe(true);

    // 重试：只调用失败 key（重置 mock 计数后应为 1 次）。
    api.revokeSessionGrant.mockReset();
    api.revokeSessionGrant.mockResolvedValue(revokeOk());
    fireEvent.click(screen.getByTestId('grant-batch-retry-failed'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(2));
    await act(async () => { await spy.mock.calls[1][0].onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(1);
    expect(api.revokeSessionGrant).toHaveBeenCalledWith('sess-bad', 'aprs-bad', undefined);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(selectedCount()).toBe('0'));
    expect(message.success).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(screen.getByTestId('grant-batch-result').getAttribute('data-failed')).toBe('0'));
    expect(screen.queryByTestId('grant-batch-failure-aprs-bad')).toBeNull();
  });

  it('④ 全成功：请求未返回前不乐观改行 / 不清选择；完成后清空选择并 reload', async () => {
    let resolveRevoke!: (value: unknown) => void;
    const pending = new Promise((resolve) => { resolveRevoke = resolve; });
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', toolName: 'bash' }),
    ]));
    api.revokeSessionGrant.mockReturnValue(pending as never);
    renderPage();
    await screen.findByText('bash');
    fireEvent.click(rowCheckbox(0));

    const spy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    let inflight: Promise<void> | undefined;
    await act(async () => { inflight = spy.mock.calls[0][0].onOk?.() as Promise<void> | undefined; });

    // 在途：行还在、选择还在、批量按钮 disabled、没有成功 toast、还没 reload。
    expect(screen.getByText('bash')).toBeTruthy();
    expect(screen.getByTestId('grant-revoke-aprs-1')).toBeTruthy();
    expect(selectedCount()).toBe('1');
    expect((screen.getByTestId('grant-batch-revoke') as HTMLButtonElement).disabled).toBe(true);
    expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(1);
    expect(message.success).not.toHaveBeenCalled();

    resolveRevoke(revokeOk());
    await act(async () => { await inflight; });
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(selectedCount()).toBe('0'));
    expect(message.success).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('grant-batch-result').getAttribute('data-success')).toBe('1');
  });

  it('⑤ 过期 / 畸形行 checkbox disabled 并带既有 title 原因；全选只选当前页可选行', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-ok', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-expired', toolName: 'rm_rf', expiresAt: pastIso() }),
      itemOf({ approvalKey: 'aprs-malformed', toolName: 'curl', sessionId: '' }),
    ]));
    renderPage();
    await screen.findByText('bash');

    expect(rowCheckboxes().length).toBe(3);
    const ok = rowCheckbox(0);
    const expired = rowCheckbox(1);
    const malformed = rowCheckbox(2);
    expect(ok.disabled).toBe(false);
    expect(expired.disabled).toBe(true);
    expect(malformed.disabled).toBe(true);
    expect(checkboxTitle(expired)).toBe('该授权已过期，无需撤销');
    expect(checkboxTitle(malformed)).toBe('该授权行缺少会话或审批键，无法撤销');

    // 点禁用行不改变选择；全选只勾可选行。
    fireEvent.click(expired);
    expect(selectedCount()).toBe('0');
    fireEvent.click(screen.getByTestId('grant-batch-select-all'));
    expect(selectedCount()).toBe('1');
    expect(ok.checked).toBe(true);
    expect(expired.checked).toBe(false);
    expect(malformed.checked).toBe(false);
  });

  it('⑥ 全选本页 / 反选 / 清除只作用于当前页可选行；翻页与提交筛选都清空选择', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-a', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-b', toolName: 'git_push' }),
      itemOf({ approvalKey: 'aprs-c', toolName: 'docker_build' }),
      itemOf({ approvalKey: 'aprs-exp', toolName: 'rm_rf', expiresAt: pastIso() }),
    ], 45));
    renderPage();
    await screen.findByText('bash');

    fireEvent.click(screen.getByTestId('grant-batch-select-all'));
    expect(selectedCount()).toBe('3');
    expect(rowCheckbox(3).checked).toBe(false);

    fireEvent.click(screen.getByTestId('grant-batch-invert'));
    expect(selectedCount()).toBe('0');

    fireEvent.click(rowCheckbox(0));
    expect(selectedCount()).toBe('1');
    fireEvent.click(screen.getByTestId('grant-batch-invert'));
    expect(selectedCount()).toBe('2');
    expect(rowCheckbox(0).checked).toBe(false);
    expect(rowCheckbox(1).checked).toBe(true);
    expect(rowCheckbox(2).checked).toBe(true);

    fireEvent.click(screen.getByTestId('grant-batch-clear'));
    expect(selectedCount()).toBe('0');

    // 翻页 ⇒ 清空选择。
    fireEvent.click(rowCheckbox(1));
    expect(selectedCount()).toBe('1');
    fireEvent.click(document.querySelector('.ant-pagination-next')!.querySelector('button')!);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(selectedCount()).toBe('0'));

    // 提交筛选 ⇒ 清空选择。
    fireEvent.click(rowCheckbox(0));
    expect(selectedCount()).toBe('1');
    const input = screen.getByPlaceholderText('按发起人过滤，如 alice');
    fireEvent.change(input, { target: { value: 'alice' } });
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(selectedCount()).toBe('0'));

    // 点策略态筛选卡（policyState 变化）⇒ 同样清空选择。
    fireEvent.click(rowCheckbox(0));
    expect(selectedCount()).toBe('1');
    fireEvent.click(screen.getByRole('button', { name: /策\s*略\s*已\s*失\s*效/ }));
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(4));
    await waitFor(() => expect(selectedCount()).toBe('0'));
  });

  it('⑦ 防重入：同拍双击批量按钮只开一个确认框；重复 onOk 只跑一轮', async () => {
    let resolveRevoke!: (value: unknown) => void;
    const pending = new Promise((resolve) => { resolveRevoke = resolve; });
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', sessionId: 'sess-1', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-2', sessionId: 'sess-2', toolName: 'git_push' }),
    ]));
    api.revokeSessionGrant.mockReturnValue(pending as never);
    renderPage();
    await screen.findByText('bash');
    fireEvent.click(rowCheckbox(0));
    fireEvent.click(rowCheckbox(1));

    const spy = vi.spyOn(confirmModal, 'confirm');
    const btn = screen.getByTestId('grant-batch-revoke') as HTMLButtonElement;
    fireEvent.click(btn);
    fireEvent.click(btn);
    expect(spy).toHaveBeenCalledTimes(1);
    const props = spy.mock.calls[0][0];

    let first: Promise<void> | undefined;
    let second: Promise<void> | undefined;
    await act(async () => {
      first = props.onOk?.() as Promise<void> | undefined;
      second = props.onOk?.() as Promise<void> | undefined;
    });
    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(1); // 串行：第一项在途
    expect(btn.disabled).toBe(true);

    resolveRevoke(revokeOk());
    await act(async () => { await Promise.all([first, second]); });
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(2);
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  it('⑧ revokeSessionGrant 缺失（旧测试替身）→ 按失败处理，不抛渲染层，结果列出失败原因', async () => {
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-1', toolName: 'bash' }),
    ]));
    const raw = api as unknown as Record<string, unknown>;
    const original = raw.revokeSessionGrant;
    raw.revokeSessionGrant = undefined;
    try {
      renderPage();
      await screen.findByText('bash');
      fireEvent.click(rowCheckbox(0));

      const spy = vi.spyOn(confirmModal, 'confirm');
      fireEvent.click(screen.getByTestId('grant-batch-revoke'));
      await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
      await act(async () => { await spy.mock.calls[0][0].onOk?.(); });

      const result = await screen.findByTestId('grant-batch-result');
      expect(result.getAttribute('data-success')).toBe('0');
      expect(result.getAttribute('data-failed')).toBe('1');
      const failure = screen.getByTestId('grant-batch-failure-aprs-1');
      expect(failure.textContent).toContain('bash');
      expect(failure.textContent).toContain('aprs-1');
      expect(failure.textContent).toContain('撤销失败，授权状态未变更');
      expect(message.success).not.toHaveBeenCalled();
      await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
      expect(screen.getByTestId('grant-batch-retry-failed')).toBeTruthy();
    } finally {
      raw.revokeSessionGrant = original;
    }
  });

  it('⑨ 移动端：每卡 Checkbox 可选；过期行 disabled + title；全选/反选 + 批量撤销', async () => {
    setMobile(true);
    api.getAgentGrantInventory.mockResolvedValue(responseOf([
      itemOf({ approvalKey: 'aprs-m1', sessionId: 'sess-m1', toolName: 'bash' }),
      itemOf({ approvalKey: 'aprs-m2', sessionId: 'sess-m2', toolName: 'git_push' }),
      itemOf({ approvalKey: 'aprs-m-exp', sessionId: 'sess-mexp', toolName: 'rm_rf', expiresAt: pastIso() }),
    ]));
    api.revokeSessionGrant.mockResolvedValue(revokeOk());
    renderPage();

    const list = await screen.findByTestId('grant-mobile-list');
    expect(document.querySelector('.ant-table-content')).toBeNull();
    const cb1 = (await screen.findByTestId('grant-mobile-select-aprs-m1')) as HTMLInputElement;
    const cb2 = screen.getByTestId('grant-mobile-select-aprs-m2') as HTMLInputElement;
    const cbExp = screen.getByTestId('grant-mobile-select-aprs-m-exp') as HTMLInputElement;
    expect(list.contains(cb1)).toBe(true);
    expect(cbExp.disabled).toBe(true);
    expect(checkboxTitle(cbExp)).toBe('该授权已过期，无需撤销');

    fireEvent.click(cb1);
    expect(selectedCount()).toBe('1');
    fireEvent.click(screen.getByTestId('grant-batch-select-all'));
    expect(selectedCount()).toBe('2');
    expect(cb2.checked).toBe(true);
    fireEvent.click(screen.getByTestId('grant-batch-invert'));
    expect(selectedCount()).toBe('0');
    fireEvent.click(cb1);
    fireEvent.click(cb2);
    expect(selectedCount()).toBe('2');

    const spy = vi.spyOn(confirmModal, 'confirm');
    fireEvent.click(screen.getByTestId('grant-batch-revoke'));
    await waitFor(() => expect(spy).toHaveBeenCalledTimes(1));
    await act(async () => { await spy.mock.calls[0][0].onOk?.(); });

    expect(api.revokeSessionGrant).toHaveBeenCalledTimes(2);
    expect(api.revokeSessionGrant).toHaveBeenNthCalledWith(1, 'sess-m1', 'aprs-m1', undefined);
    expect(api.revokeSessionGrant).toHaveBeenNthCalledWith(2, 'sess-m2', 'aprs-m2', undefined);
    await waitFor(() => expect(api.getAgentGrantInventory).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(selectedCount()).toBe('0'));
  });
});

describe('R37 W3 · 选中项到期后点批量撤销：明确本地化提示并清选择，不静默', () => {
  it('grantRevokeBlockReason 按注入时钟判定到期', () => {
    const now = Date.parse('2026-12-10T12:00:00.000Z');
    const row = itemOf({
      approvalKey: 'aprs-expiring',
      expiresAt: new Date(now + 5000).toISOString(),
    });
    expect(grantRevokeBlockReason(row, now)).toBeNull();
    expect(grantRevokeBlockReason(row, now + 5001)).toBe('expired');
  });

  it('选中后跨过 expiresAt（未 reload）：点批量撤销给警告 + 清选择，不发确认也不发撤销请求', async () => {
    let now = Date.parse('2026-12-10T12:00:00.000Z');
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    try {
      api.getAgentGrantInventory.mockResolvedValue(responseOf([
        itemOf({
          approvalKey: 'aprs-expiring',
          toolName: 'bash',
          expiresAt: new Date(now + 5000).toISOString(),
        }),
      ]));
      api.revokeSessionGrant.mockResolvedValue(revokeOk());
      renderPage();
      await screen.findByText('bash');

      expect(rowCheckbox(0).disabled).toBe(false);
      fireEvent.click(rowCheckbox(0));
      expect(selectedCount()).toBe('1');

      // 不 reload，仅时钟推进越过 expiresAt ⇒ 选择集漂移（仍为 1，实际可撤销为 0）。
      now += 10_000;
      const confirmSpy = vi.spyOn(confirmModal, 'confirm');
      fireEvent.click(screen.getByTestId('grant-batch-revoke'));

      await waitFor(() => expect(message.warning).toHaveBeenCalledTimes(1));
      expect(String((message.warning as ReturnType<typeof vi.fn>).mock.calls[0][0])).toContain('均已过期');
      expect(selectedCount()).toBe('0');
      expect(confirmSpy).not.toHaveBeenCalled();
      expect(api.revokeSessionGrant).not.toHaveBeenCalled();
    } finally {
      nowSpy.mockRestore();
    }
  });
});
