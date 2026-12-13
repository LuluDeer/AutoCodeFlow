/**
 * R355 团队记忆升格 v1 · 切片 B 组件单测（单测 / 内存替身级）。
 *
 * 覆盖契约 §2.2：
 *  · 私人记忆行「申请升格」：sensitive 不提供入口；确认弹窗 reason ≤500；
 *    提交 payload / 成功提示；
 *  · 团队记忆 Tab：按需请求、内容/敏感级/时间、空态、无 grant 空态；
 *  · 员工详情「记忆升格」面板：申请人/预览/理由/时间/状态、pending 行批准与
 *    拒绝（note ≤500）、刷新、空态、错误态、非 ADMIN 不渲染。
 *
 * HTTP 边界全部 mock；不证明真实后端持久化与浏览器路径（由 C/D 切片覆盖）。
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import EmployeeMemoryDrawer from '../components/workbench/EmployeeMemoryDrawer';
import EmployeeMemoryPromotionsPanel from '../pages/employee-detail/EmployeeMemoryPromotionsPanel';
import {
  approveMemoryPromotion,
  createMemory,
  deleteMemory,
  listMemoryPromotions,
  listMemories,
  listTeamMemories,
  rejectMemoryPromotion,
  requestMemoryPromotion,
  type MemoryPromotionItemDto,
  type MemoryResponseDto,
  type TeamMemoryResponseDto,
} from '../api/memories';
import type { EmployeeDeskItem } from '../api/employee-desk';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';
import { useAuthStore } from '../store/auth';

vi.mock('../api/memories', () => ({
  listMemories: vi.fn(),
  createMemory: vi.fn(),
  deleteMemory: vi.fn(),
  listTeamMemories: vi.fn(),
  requestMemoryPromotion: vi.fn(),
  listMemoryPromotions: vi.fn(),
  approveMemoryPromotion: vi.fn(),
  rejectMemoryPromotion: vi.fn(),
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false,
    media: q,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    removeEventListener: () => {},
    addEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const EMPLOYEE = {
  employeeId: 'emp-1',
  name: '财务小美',
  title: '财务',
  avatar: null,
  currentVersion: { id: 'ver-1', version: 3, publishedAt: '2026-12-01T00:00:00.000Z' },
  grant: { id: 'grant-1', expiresAt: null },
  capabilities: [],
  threadCount: 0,
  lastActiveAt: null,
} as unknown as EmployeeDeskItem;

const PRIVATE_INTERNAL: MemoryResponseDto = {
  id: '11111111-1111-4111-8111-111111111111',
  employeeId: 'emp-1',
  scope: 'private',
  content: '每周五下午汇总周报',
  sensitivity: 'internal',
  createdAt: '2026-12-10T08:00:00.000Z',
};

const PRIVATE_SENSITIVE: MemoryResponseDto = {
  id: '22222222-2222-4222-8222-222222222222',
  employeeId: 'emp-1',
  scope: 'private',
  content: '客户报价底线',
  sensitivity: 'sensitive',
  createdAt: '2026-12-09T08:00:00.000Z',
};

const TEAM_MEMORY: TeamMemoryResponseDto = {
  id: '33333333-3333-4333-8333-333333333333',
  employeeId: 'emp-1',
  scope: 'team',
  content: '团队周会固定在周一上午',
  sensitivity: 'public',
  createdAt: '2026-12-08T08:00:00.000Z',
  promotedFrom: PRIVATE_INTERNAL.id,
};

const PROMOTION_PENDING: MemoryPromotionItemDto = {
  id: 'req-1',
  memoryId: PRIVATE_INTERNAL.id,
  employeeId: 'emp-1',
  requesterUserId: 7,
  requesterUsername: 'alice',
  teamId: '44444444-4444-4444-8444-444444444444',
  status: 'pending',
  reason: '团队都需要这条信息',
  decisionNote: null,
  decidedAt: null,
  decidedBy: null,
  promotedMemoryId: null,
  memoryContent: PRIVATE_INTERNAL.content,
  memorySensitivity: 'internal',
  createdAt: '2026-12-10T10:00:00.000Z',
  updatedAt: '2026-12-10T10:00:00.000Z',
};

const PROMOTION_APPROVED: MemoryPromotionItemDto = {
  ...PROMOTION_PENDING,
  id: 'req-2',
  status: 'approved',
  reason: null,
  promotedMemoryId: TEAM_MEMORY.id,
};

function privatePage(data: MemoryResponseDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 };
}

function teamPage(data: TeamMemoryResponseDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 };
}

function promotionPage(data: MemoryPromotionItemDto[], total = data.length) {
  return { data, total, page: 1, pageSize: 20 };
}

function renderDrawer() {
  return render(<EmployeeMemoryDrawer employee={EMPLOYEE} open onClose={vi.fn()} />);
}

function renderPanel() {
  return render(<EmployeeMemoryPromotionsPanel employeeId="emp-1" />);
}

beforeEach(async () => {
  await setLanguage('zh');
  cleanup();
  vi.mocked(listMemories).mockReset();
  vi.mocked(createMemory).mockReset();
  vi.mocked(deleteMemory).mockReset();
  vi.mocked(listTeamMemories).mockReset();
  vi.mocked(requestMemoryPromotion).mockReset();
  vi.mocked(listMemoryPromotions).mockReset();
  vi.mocked(approveMemoryPromotion).mockReset();
  vi.mocked(rejectMemoryPromotion).mockReset();
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

describe('私人记忆 · 申请升格', () => {
  it('非 sensitive 行才有入口；reason ≤500；提交 payload 并提示成功', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(listMemories).mockResolvedValue(privatePage([PRIVATE_INTERNAL, PRIVATE_SENSITIVE]));
    vi.mocked(requestMemoryPromotion).mockResolvedValue({
      ...PROMOTION_PENDING,
    } as never);

    renderDrawer();
    const items = await screen.findAllByTestId('employee-memory-item');
    expect(items).toHaveLength(2);
    // sensitive 永不可升格：两个私人行只有 1 个入口。
    expect(screen.getAllByTestId('employee-memory-promote')).toHaveLength(1);

    fireEvent.click(screen.getByTestId('employee-memory-promote'));
    const dialog = await screen.findByTestId('employee-memory-promote-dialog');
    const reason = (await screen.findByTestId('employee-memory-promote-reason')) as HTMLTextAreaElement;
    expect(dialog.textContent).toContain('批准后');
    expect(reason.maxLength).toBe(500);

    fireEvent.change(reason, { target: { value: '  值得共享  ' } });
    fireEvent.click(screen.getByTestId('employee-memory-promote-confirm'));

    await waitFor(() =>
      expect(requestMemoryPromotion).toHaveBeenCalledWith('emp-1', PRIVATE_INTERNAL.id, {
        reason: '值得共享',
      }),
    );
    expect(successSpy).toHaveBeenCalledWith('已提交升格申请，等待管理员审批');
  });

  it('提交失败：toast 提示且弹窗保留，便于重试', async () => {
    const errorSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    vi.mocked(listMemories).mockResolvedValue(privatePage([PRIVATE_INTERNAL]));
    vi.mocked(requestMemoryPromotion).mockRejectedValue(new Error('409'));

    renderDrawer();
    await screen.findByTestId('employee-memory-item');
    fireEvent.click(screen.getByTestId('employee-memory-promote'));
    await screen.findByTestId('employee-memory-promote-dialog');
    fireEvent.click(screen.getByTestId('employee-memory-promote-confirm'));

    await waitFor(() => expect(errorSpy).toHaveBeenCalled());
    expect(screen.getByTestId('employee-memory-promote-dialog')).toBeTruthy();
    expect(requestMemoryPromotion).toHaveBeenCalledTimes(1);
  });
});

describe('团队记忆 Tab', () => {
  it('切换到团队 Tab 才请求；展示内容 / 敏感级 / 时间', async () => {
    vi.mocked(listMemories).mockResolvedValue(privatePage([], 0));
    vi.mocked(listTeamMemories).mockResolvedValue(teamPage([TEAM_MEMORY]));

    renderDrawer();
    await screen.findByTestId('employee-memory-empty');
    expect(listTeamMemories).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('employee-memory-tab-team'));

    expect(await screen.findByTestId('employee-memory-team-item')).toBeTruthy();
    expect(listTeamMemories).toHaveBeenCalledWith('emp-1', { page: 1, pageSize: 20 });
    expect(screen.getByText(TEAM_MEMORY.content)).toBeTruthy();
    expect(screen.getByText('公开')).toBeTruthy();
    expect(screen.getByTestId('employee-memory-team-total').textContent).toBe('共 1 条');
  });

  it('团队空态：没有团队记忆时给出可解释文案', async () => {
    vi.mocked(listMemories).mockResolvedValue(privatePage([], 0));
    vi.mocked(listTeamMemories).mockResolvedValue(teamPage([], 0));

    renderDrawer();
    await screen.findByTestId('employee-memory-empty');
    fireEvent.click(screen.getByTestId('employee-memory-tab-team'));

    const empty = await screen.findByTestId('employee-memory-team-empty');
    expect(empty.textContent).toContain('还没有团队记忆');
    expect(empty.textContent).toContain('管理员审批后共享');
  });

  it('无 grant（403 EMPLOYEE_GRANT_MISSING）渲染专属空态而不是通用错误', async () => {
    vi.mocked(listMemories).mockResolvedValue(privatePage([], 0));
    vi.mocked(listTeamMemories).mockRejectedValue({ errorCode: 'EMPLOYEE_GRANT_MISSING' });

    renderDrawer();
    await screen.findByTestId('employee-memory-empty');
    fireEvent.click(screen.getByTestId('employee-memory-tab-team'));

    const noGrant = await screen.findByTestId('employee-memory-team-no-grant');
    expect(noGrant.textContent).toContain('暂无权查看团队记忆');
    expect(screen.queryByTestId('employee-memory-team-error')).toBeNull();
  });
});

describe('员工详情 · 记忆升格面板', () => {
  it('渲染申请人 / 记忆预览 / 理由 / 申请时间 / 状态；pending 行提供批准与拒绝', async () => {
    vi.mocked(listMemoryPromotions).mockResolvedValue(
      promotionPage([PROMOTION_PENDING, PROMOTION_APPROVED]),
    );

    renderPanel();

    const rows = await screen.findAllByTestId('employee-memory-promotion-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('alice')).toBeTruthy();
    expect(within(rows[0]).getByText(PRIVATE_INTERNAL.content)).toBeTruthy();
    expect(within(rows[0]).getByText('团队都需要这条信息')).toBeTruthy();
    expect(screen.getAllByTestId('employee-memory-promotion-status')[0].textContent).toBe('待审批');
    expect(screen.getAllByTestId('employee-memory-promotion-status')[1].textContent).toBe('已批准');
    expect(screen.getAllByTestId('employee-memory-promotion-approve')).toHaveLength(1);
    expect(screen.getAllByTestId('employee-memory-promotion-reject')).toHaveLength(1);
  });

  it('批准：note ≤500，payload 带 decisionNote，成功后刷新列表并提示', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(listMemoryPromotions)
      .mockResolvedValueOnce(promotionPage([PROMOTION_PENDING]))
      .mockResolvedValueOnce(promotionPage([PROMOTION_APPROVED]));
    vi.mocked(approveMemoryPromotion).mockResolvedValue({
      requestId: PROMOTION_PENDING.id,
      status: 'approved',
      promotedMemoryId: TEAM_MEMORY.id,
    } as never);

    renderPanel();
    await screen.findByTestId('employee-memory-promotion-row');
    fireEvent.click(screen.getByTestId('employee-memory-promotion-approve'));

    const note = (await screen.findByTestId('employee-memory-promotion-note')) as HTMLTextAreaElement;
    expect(note.maxLength).toBe(500);
    fireEvent.change(note, { target: { value: '  同意共享  ' } });
    fireEvent.click(screen.getByTestId('employee-memory-promotion-decision-confirm'));

    await waitFor(() =>
      expect(approveMemoryPromotion).toHaveBeenCalledWith('emp-1', PROMOTION_PENDING.id, {
        decisionNote: '同意共享',
      }),
    );
    expect(successSpy).toHaveBeenCalledWith('已批准，团队记忆已生成');
    await waitFor(() => expect(listMemoryPromotions).toHaveBeenCalledTimes(2));
  });

  it('拒绝：不生成团队记忆，payload 带 decisionNote，成功后刷新并提示', async () => {
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.mocked(listMemoryPromotions).mockResolvedValue(promotionPage([PROMOTION_PENDING]));
    vi.mocked(rejectMemoryPromotion).mockResolvedValue({
      requestId: PROMOTION_PENDING.id,
      status: 'rejected',
    } as never);

    renderPanel();
    await screen.findByTestId('employee-memory-promotion-row');
    fireEvent.click(screen.getByTestId('employee-memory-promotion-reject'));

    const note = (await screen.findByTestId('employee-memory-promotion-note')) as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: '暂不共享' } });
    fireEvent.click(screen.getByTestId('employee-memory-promotion-decision-confirm'));

    await waitFor(() =>
      expect(rejectMemoryPromotion).toHaveBeenCalledWith('emp-1', PROMOTION_PENDING.id, {
        decisionNote: '暂不共享',
      }),
    );
    expect(approveMemoryPromotion).not.toHaveBeenCalled();
    expect(successSpy).toHaveBeenCalledWith('已拒绝该升格申请');
  });

  it('空态与刷新按钮：点击刷新重新请求', async () => {
    vi.mocked(listMemoryPromotions).mockResolvedValue(promotionPage([], 0));

    renderPanel();
    const empty = await screen.findByTestId('employee-memory-promotions-empty');
    expect(empty.textContent).toContain('暂无升格申请');
    // antd Table 在 loading 时仍会渲染 emptyText，先等刷新按钮退出 loading 再点。
    await waitFor(() =>
      expect(screen.getByTestId('employee-memory-promotions-refresh').className).not.toContain(
        'ant-btn-loading',
      ),
    );
    fireEvent.click(screen.getByTestId('employee-memory-promotions-refresh'));
    await waitFor(() => expect(listMemoryPromotions).toHaveBeenCalledTimes(2));
  });

  it('错误态：显示错误并可重试', async () => {
    vi.mocked(listMemoryPromotions)
      .mockRejectedValueOnce(new Error('injected 500'))
      .mockResolvedValueOnce(promotionPage([PROMOTION_PENDING]));

    renderPanel();
    const errorBox = await screen.findByTestId('employee-memory-promotions-error');
    expect(errorBox.textContent).toContain('记忆升格申请加载失败');
    fireEvent.click(within(errorBox).getByRole('button', { name: /重\s*试/ }));
    expect(await screen.findByTestId('employee-memory-promotion-row')).toBeTruthy();
  });

  it('非 ADMIN 不渲染、不请求', () => {
    useAuthStore.setState({ user: { id: 2, username: 'bob', role: 'user' } });
    renderPanel();
    expect(screen.queryByTestId('employee-memory-promotions')).toBeNull();
    expect(listMemoryPromotions).not.toHaveBeenCalled();
  });
});

/** R10-06：375 视口记忆升格表卡片化。 */
describe('R10-06 记忆升格移动卡片', () => {
  it('≤768px 渲染卡片、无表格，申请人/预览/理由/时间/状态/操作可达', async () => {
    const original = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 768px)',
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
    try {
      vi.mocked(listMemoryPromotions).mockResolvedValue(promotionPage([PROMOTION_PENDING]));

      renderPanel();

      const cards = await screen.findAllByTestId('memory-promotion-mobile-card');
      expect(cards).toHaveLength(1);
      expect(document.querySelector('.ant-table')).toBeNull();

      expect(within(cards[0]).getByText('alice')).toBeTruthy();
      expect(within(cards[0]).getByText(PRIVATE_INTERNAL.content)).toBeTruthy();
      expect(within(cards[0]).getByText('团队都需要这条信息')).toBeTruthy();
      expect(within(cards[0]).getByText('待审批')).toBeTruthy();
      expect(within(cards[0]).getByTestId('employee-memory-promotion-approve')).toBeTruthy();
      expect(within(cards[0]).getByTestId('employee-memory-promotion-reject')).toBeTruthy();
    } finally {
      window.matchMedia = original;
    }
  });
});
