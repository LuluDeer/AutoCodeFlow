/**
 * W15-2：授权复核页面组件测试。
 *
 * mock `api/accessReviews`：
 *  1. 列表渲染：状态 Tag、截止时间、复核项统计与按状态区分的操作；
 *  2. 创建抽屉提交调用创建 API 并刷新列表；
 *  3. 启动 / 完成操作调用对应 API 并刷新；
 *  4. 详情抽屉裁决 keep / revoke 调用对应 API 并刷新详情与列表；
 *  5. 加载失败展示 StateError，重试后恢复为空态。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../../i18n';
import AccessReviewsPage from '../AccessReviewsPage';
import {
  listAccessReviewCampaigns,
  createAccessReviewCampaign,
  getAccessReviewCampaignDetail,
  startAccessReviewCampaign,
  completeAccessReviewCampaign,
  decideAccessReviewItem,
} from '../../../api/accessReviews';
import { message } from '../../../utils/toast';
import { formatDateTime } from '../../../utils/timeFormat';
import accessReviewsZh from '../../../locales/groups/accessReviews.zh';
import accessReviewsEn from '../../../locales/groups/accessReviews.en';
import type {
  AccessReviewCampaign,
  AccessReviewItem,
  AccessReviewItemCounts,
} from '../types';

vi.mock('../../../api/accessReviews', () => ({
  listAccessReviewCampaigns: vi.fn(),
  createAccessReviewCampaign: vi.fn(),
  getAccessReviewCampaignDetail: vi.fn(),
  startAccessReviewCampaign: vi.fn(),
  completeAccessReviewCampaign: vi.fn(),
  cancelAccessReviewCampaign: vi.fn(),
  decideAccessReviewItem: vi.fn(),
}));

const mockedList = vi.mocked(listAccessReviewCampaigns);
const mockedCreate = vi.mocked(createAccessReviewCampaign);
const mockedDetail = vi.mocked(getAccessReviewCampaignDetail);
const mockedStart = vi.mocked(startAccessReviewCampaign);
const mockedComplete = vi.mocked(completeAccessReviewCampaign);
const mockedDecide = vi.mocked(decideAccessReviewItem);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const DUE_AT = '2026-12-31T09:00:00.000Z';

function campaign(overrides: Partial<AccessReviewCampaign> = {}): AccessReviewCampaign {
  return {
    id: 'camp-1',
    name: '2026 Q4 授权复核',
    description: '季度复核',
    status: 'draft',
    dueAt: DUE_AT,
    createdByUserId: 1,
    createdByUsername: 'admin',
    startedAt: null,
    completedAt: null,
    itemCounts: { total: 3, pending: 2, keep: 1, revoke: 0 },
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

function item(overrides: Partial<AccessReviewItem> = {}): AccessReviewItem {
  return {
    id: 'item-1',
    campaignId: 'camp-1',
    grantId: 'grant-1',
    employeeId: 'emp-1',
    employeeName: '数字员工甲',
    userId: 2,
    userName: 'alice',
    capabilitySubset: ['browser'],
    scopeJson: { projectId: 'p-1' },
    expiryAt: '2027-01-01T00:00:00.000Z',
    decision: 'pending',
    decidedByUsername: null,
    decidedAt: null,
    note: null,
    createdAt: '2026-12-20T00:00:00.000Z',
    updatedAt: '2026-12-20T00:00:00.000Z',
    ...overrides,
  };
}

const COUNTS: AccessReviewItemCounts = { total: 2, pending: 1, keep: 1, revoke: 0 };

function pageOf(
  items: AccessReviewCampaign[],
  overrides: { page?: number; pageSize?: number; total?: number } = {},
) {
  const page = overrides.page ?? 1;
  const pageSize = overrides.pageSize ?? 20;
  const total = overrides.total ?? items.length;
  return {
    items,
    total,
    page,
    pageSize,
    totalPages: Math.ceil(total / pageSize),
  };
}

function renderPage() {
  return render(
    <MemoryRouter>
      <AccessReviewsPage />
    </MemoryRouter>,
  );
}

describe('W15-2 AccessReviewsPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    i18n.addResourceBundle('zh', 'translation', accessReviewsZh, true, true);
    i18n.addResourceBundle('en', 'translation', accessReviewsEn, true, true);
    void i18n.changeLanguage('zh');
    vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('渲染复核活动列表：状态 Tag、截止时间、复核项统计与按状态区分的操作', async () => {
    mockedList.mockResolvedValue(
      pageOf([
        campaign(),
        campaign({
          id: 'camp-2',
          name: '2026 Q3 已启动复核',
          status: 'active',
          itemCounts: { total: 4, pending: 1, keep: 2, revoke: 1 },
        }),
        campaign({
          id: 'camp-3',
          name: '2026 Q2 已完成复核',
          status: 'completed',
          itemCounts: { total: 6, pending: 3, keep: 2, revoke: 1 },
        }),
      ]),
    );

    renderPage();

    expect(await screen.findByText('2026 Q4 授权复核')).toBeTruthy();
    expect(screen.getByTestId('access-reviews-page')).toBeTruthy();
    expect(screen.getByTestId('access-reviews-table')).toBeTruthy();
    expect(screen.getAllByText(formatDateTime(DUE_AT)).length).toBeGreaterThan(0);
    expect(screen.getByText('待裁决 2')).toBeTruthy();
    expect(screen.getByText('保留 1')).toBeTruthy();
    expect(screen.getByText('撤销 0')).toBeTruthy();
    expect(screen.getByText(accessReviewsZh['accessReviews.status.draft'])).toBeTruthy();
    expect(screen.getByText(accessReviewsZh['accessReviews.status.active'])).toBeTruthy();
    expect(screen.getByText(accessReviewsZh['accessReviews.status.completed'])).toBeTruthy();

    // draft：启动 / 取消
    expect(screen.getByTestId('access-review-start-camp-1')).toBeTruthy();
    expect(screen.getByTestId('access-review-cancel-camp-1')).toBeTruthy();
    expect(screen.queryByTestId('access-review-detail-camp-1')).toBeNull();
    // active：详情 / 完成 / 取消
    expect(screen.getByTestId('access-review-detail-camp-2')).toBeTruthy();
    expect(screen.getByTestId('access-review-complete-camp-2')).toBeTruthy();
    expect(screen.getByTestId('access-review-cancel-camp-2')).toBeTruthy();
    // completed：只读，仅详情
    expect(screen.getByTestId('access-review-detail-camp-3')).toBeTruthy();
    expect(screen.queryByTestId('access-review-complete-camp-3')).toBeNull();
    expect(screen.queryByTestId('access-review-cancel-camp-3')).toBeNull();

    expect(mockedList).toHaveBeenCalledWith({ page: 1, pageSize: 20 }, expect.any(AbortSignal));
  });

  it('创建抽屉提交表单调用创建 API 并刷新列表', async () => {
    mockedList.mockResolvedValue(pageOf([campaign()]));
    mockedCreate.mockResolvedValue(
      campaign({ id: 'camp-new', name: '2027 Q1 授权复核', status: 'draft' }),
    );

    renderPage();
    await screen.findByText('2026 Q4 授权复核');

    fireEvent.click(screen.getByTestId('access-review-create'));
    const nameInput = await screen.findByLabelText(
      accessReviewsZh['accessReviews.create.name'],
    );
    fireEvent.change(nameInput, { target: { value: '2027 Q1 授权复核' } });
    fireEvent.click(screen.getByTestId('access-review-create-submit'));

    await waitFor(() => {
      expect(mockedCreate).toHaveBeenCalledWith({ name: '2027 Q1 授权复核' });
    });
    await waitFor(() => {
      expect(mockedList).toHaveBeenCalledTimes(2);
    });
  });

  it('启动 / 完成操作调用对应 API 并刷新列表', async () => {
    const draft = campaign();
    const active = campaign({
      id: 'camp-2',
      name: '2026 Q3 已启动复核',
      status: 'active',
    });
    mockedList.mockResolvedValue(pageOf([draft, active]));
    mockedStart.mockResolvedValue(campaign({ ...draft, status: 'active' }));
    mockedComplete.mockResolvedValue(campaign({ ...active, status: 'completed' }));

    renderPage();
    await screen.findByText('2026 Q4 授权复核');

    fireEvent.click(screen.getByTestId('access-review-start-camp-1'));
    await waitFor(() => {
      expect(mockedStart).toHaveBeenCalledWith('camp-1');
    });
    await waitFor(() => {
      expect(mockedList).toHaveBeenCalledTimes(2);
    });

    const completeBtn = await screen.findByTestId('access-review-complete-camp-2');
    await waitFor(() => {
      expect((completeBtn as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(completeBtn);
    await waitFor(() => {
      expect(mockedComplete).toHaveBeenCalledWith('camp-2');
    });
    await waitFor(() => {
      expect(mockedList).toHaveBeenCalledTimes(3);
    });
  });

  it('详情抽屉裁决 keep / revoke 调用 API 并刷新详情与列表', async () => {
    const active = campaign({ id: 'camp-1', status: 'active' });
    mockedList.mockResolvedValue(pageOf([active]));
    const pendingA = item();
    const pendingB = item({
      id: 'item-2',
      employeeName: '数字员工乙',
      userName: 'bob',
      capabilitySubset: ['email'],
    });
    mockedDetail
      .mockResolvedValueOnce({ campaign: active, items: [pendingA, pendingB] })
      .mockResolvedValue({
        campaign: active,
        items: [
          item({
            decision: 'keep',
            decidedByUsername: 'admin',
            decidedAt: '2026-12-25T02:00:00.000Z',
            note: '确认保留',
          }),
          pendingB,
        ],
      });
    mockedDecide.mockResolvedValue({
      item: item({ decision: 'keep', decidedByUsername: 'admin' }),
      counts: COUNTS,
    });

    renderPage();
    await screen.findByText('2026 Q4 授权复核');
    fireEvent.click(screen.getByTestId('access-review-detail-camp-1'));

    await screen.findByTestId('access-review-detail-drawer');
    const keepBtn = await screen.findByTestId('access-review-decide-keep-item-1');
    expect(screen.getByText('数字员工甲')).toBeTruthy();
    expect(screen.getByText('数字员工乙')).toBeTruthy();
    expect(screen.getByText('browser')).toBeTruthy();
    expect(screen.getByText('email')).toBeTruthy();
    expect(
      screen.getAllByText(formatDateTime('2027-01-01T00:00:00.000Z')).length,
    ).toBeGreaterThan(0);

    fireEvent.click(keepBtn);
    await waitFor(() => {
      expect(mockedDecide).toHaveBeenCalledWith('camp-1', 'item-1', { decision: 'keep' });
    });
    await waitFor(() => {
      expect(mockedDetail).toHaveBeenCalledTimes(2);
      expect(mockedList).toHaveBeenCalledTimes(2);
    });

    const revokeBtn = await screen.findByTestId('access-review-decide-revoke-item-2');
    await waitFor(() => {
      expect((revokeBtn as HTMLButtonElement).disabled).toBe(false);
    });
    fireEvent.click(revokeBtn);
    const confirmBtn = await screen.findByRole('button', { name: /确\s*认/ });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedDecide).toHaveBeenCalledWith('camp-1', 'item-2', { decision: 'revoke' });
    });
    await waitFor(() => {
      expect(mockedDetail).toHaveBeenCalledTimes(3);
      expect(mockedList).toHaveBeenCalledTimes(3);
    });
  });

  it('加载失败展示 StateError，重试后恢复为空态', async () => {
    mockedList
      .mockRejectedValueOnce(new Error('access review service unavailable'))
      .mockResolvedValueOnce(pageOf([], { total: 0 }));

    renderPage();

    const errorBlock = await screen.findByTestId('state-error');
    expect(errorBlock.textContent).toContain('access review service unavailable');
    expect(screen.getByText(accessReviewsZh['accessReviews.loadFailed'])).toBeTruthy();
    expect(screen.queryByTestId('access-reviews-table')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /重\s*试|Retry/ }));

    expect(await screen.findByText(accessReviewsZh['accessReviews.empty'])).toBeTruthy();
    expect(screen.getByTestId('access-reviews-table')).toBeTruthy();
    expect(screen.queryByTestId('state-error')).toBeNull();
    expect(mockedList).toHaveBeenCalledTimes(2);
  });

  it('W41-E: 高亮已逾期进行中活动红色徽章，并支持按已逾期筛选', async () => {
    const overdueActive = campaign({
      id: 'camp-overdue',
      name: '已逾期复核活动',
      status: 'active',
      dueAt: '2020-01-01T00:00:00.000Z',
      overdue: true,
    });
    const normalActive = campaign({
      id: 'camp-normal',
      name: '正常复核活动',
      status: 'active',
      dueAt: '2099-01-01T00:00:00.000Z',
      overdue: false,
    });

    mockedList
      .mockResolvedValueOnce(pageOf([overdueActive, normalActive]))
      .mockResolvedValueOnce(pageOf([overdueActive]));

    renderPage();

    expect(await screen.findByText('已逾期复核活动')).toBeTruthy();
    expect(screen.getByTestId('access-review-overdue-badge-camp-overdue')).toBeTruthy();
    expect(screen.queryByTestId('access-review-overdue-badge-camp-normal')).toBeNull();

    const filterGroup = screen.getByTestId('access-review-overdue-filter');
    const overdueOption = Array.from(filterGroup.querySelectorAll('label, span')).find(
      (el) => el.textContent?.trim() === '已逾期',
    );
    expect(overdueOption).toBeTruthy();
    fireEvent.click(overdueOption!);

    await waitFor(() => {
      expect(mockedList).toHaveBeenCalledWith(
        { page: 1, pageSize: 20, overdueOnly: true },
        expect.any(AbortSignal),
      );
    });
    expect(screen.queryByText('正常复核活动')).toBeNull();
    expect(screen.getByText('已逾期复核活动')).toBeTruthy();
  });
});
