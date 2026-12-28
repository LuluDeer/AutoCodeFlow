import { act, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import dayjs from 'dayjs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { employeeDigestsApi } from '../pages/employee-digests/api';
import { EmployeeDigestsPage } from '../pages/employee-digests/EmployeeDigestsPage';
import type { Digest, Subscription } from '../pages/employee-digests/types';
import { useEmployeeDigestsPage } from '../pages/employee-digests/useEmployeeDigestsPage';
import { showApiError } from '../utils/error';
import { message } from '../utils/toast';

vi.mock('../pages/employee-digests/api', () => ({
  employeeDigestsApi: {
    listAccessibleEmployees: vi.fn(), list: vi.fn(), get: vi.fn(), generate: vi.fn(),
    listSubscriptions: vi.fn(), createSubscription: vi.fn(), updateSubscription: vi.fn(),
    removeSubscription: vi.fn(),
  },
}));
vi.mock('../utils/error', () => ({ showApiError: vi.fn() }));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const api = vi.mocked(employeeDigestsApi, true);
const employee = { id: 'emp-1', name: '质检员', title: null };
const createdAt = '2026-03-09T10:00:00Z';
const weekly = { employeeId: employee.id, periodType: 'weekly' } as const;
const digest: Digest = {
  ...weekly, id: 'digest-1', periodLabel: '2026-W10', triggerSource: 'cron', status: 'ready',
  periodStart: '2026-03-02', periodEnd: '2026-03-09', contentMarkdown: '# 周报正文',
  generatedBy: 'system', createdAt, deliveredAt: createdAt, error: null,
  metrics: {
    createdCount: 5, completedCount: 3, failedCount: 1, activeCount: 1, successRate: 75,
    proactiveReportCount: 2, urgentReportCount: 1, highlightTitles: ['回归完成'], blockerSummaries: ['缺少样本'],
  },
};
const plan = { ...weekly, weekday: 5, notifyEnabled: true, enabled: true };
const sub: Subscription = {
  ...plan, id: 'sub-1', hour: 9, minute: 15, timezone: 'Asia/Shanghai', createdByUserId: 1,
  lastDeliveredPeriodLabel: null, createdAt, updatedAt: createdAt,
};

beforeEach(() => {
  vi.resetAllMocks();
  api.listAccessibleEmployees.mockResolvedValue([employee]);
  api.list.mockResolvedValue({ data: [digest], page: 1, pageSize: 20, total: 1 });
  api.get.mockResolvedValue(digest);
  let rows = [sub];
  api.listSubscriptions.mockImplementation(async () => ({ data: rows }));
  api.createSubscription.mockImplementation(async body => {
    const created = { ...sub, ...body, id: 'sub-2' };
    rows = [...rows, created];
    return created;
  });
  api.updateSubscription.mockImplementation(async (id, patch) => {
    rows = rows.map(row => row.id === id ? { ...row, ...patch } : row);
    return rows.find(row => row.id === id)!;
  });
  api.removeSubscription.mockImplementation(async id => { rows = rows.filter(row => row.id !== id); });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderPage() {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  return render(<ConfigProvider theme={{ token: { motion: false } }}><EmployeeDigestsPage /></ConfigProvider>);
}

it('汇总表展示员工和指标，查看详情加载亮点、阻塞和正文', async () => {
  const { unmount } = renderPage();
  expect(await screen.findByText('2026-W10')).toBeTruthy();
  expect(screen.getByText(employee.name)).toBeTruthy();
  expect(screen.getByText(/成功率 75%/)).toBeTruthy();
  expect(api.listSubscriptions).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: /查\s*看/ }));
  const drawer = within(await screen.findByRole('dialog'));
  expect(api.get).toHaveBeenCalledWith(digest.id);
  for (const text of ['质检员 · 2026-W10', '回归完成', '缺少样本', '# 周报正文']) {
    expect(drawer.getByText(text)).toBeTruthy();
  }
  unmount();
});

it('手动生成未选员工不能提交，取消后打开空白订阅表单', async () => {
  const { unmount } = renderPage();
  fireEvent.click(await screen.findByText('立即生成'));
  const modal = within(await screen.findByRole('dialog'));
  expect(modal.getByRole('button', { name: /生\s*成/ }).hasAttribute('disabled')).toBe(true);
  fireEvent.click(modal.getByRole('button', { name: /关\s*闭/ }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.generate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText('新建订阅'));
  expect(await screen.findByText('新建订阅计划')).toBeTruthy();
  expect(screen.getByRole('button', { name: /保\s*存/ }).hasAttribute('disabled')).toBe(true);
  unmount();
});

it('切换到订阅后回填周报时间，编辑通知开关后刷新表格', async () => {
  const { unmount } = renderPage();
  fireEvent.click(screen.getByRole('tab', { name: '订阅计划' }));
  expect(await screen.findByText('09:15')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: /编\s*辑/ }));
  const modal = within(await screen.findByRole('dialog'));
  expect(modal.getByText('编辑订阅计划')).toBeTruthy();
  expect(modal.getByText('周五')).toBeTruthy();
  fireEvent.click(modal.getAllByRole('switch')[0]);
  fireEvent.click(modal.getByRole('button', { name: /保\s*存/ }));
  await waitFor(() => expect(api.listSubscriptions).toHaveBeenCalledTimes(2));
  expect(api.updateSubscription).toHaveBeenCalledWith(sub.id, { ...plan, hour: 9, minute: 15, notifyEnabled: false });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(screen.getAllByRole('switch').map(s => s.getAttribute('aria-checked'))).toEqual(['false', 'true']);
  unmount();
});

it('翻页、切换员工和周期时重置页码并取消旧请求，卸载清理信号', async () => {
  const { result, unmount } = renderHook(useEmployeeDigestsPage);
  expect(result.current.list.status).toBe('loading');
  await waitFor(() => expect(result.current.list).toEqual({ status: 'ready', items: [digest], total: 1 }));
  expect(result.current.employeeName('unknown')).toBe('unknown');
  const first = api.list.mock.calls[0][1];
  await act(async () => result.current.onPageChange(2));
  expect(first?.aborted).toBe(true);
  expect(api.list.mock.calls[1][0].page).toBe(2);
  await act(async () => result.current.onEmployeeFilter(employee.id));
  expect(result.current.page).toBe(1);
  await act(async () => result.current.onPageChange(3));
  await act(async () => result.current.onPeriodFilter('weekly'));
  expect(api.list).toHaveBeenLastCalledWith({ ...weekly, page: 1, pageSize: 20 }, expect.any(AbortSignal));
  unmount();
  expect(api.listAccessibleEmployees.mock.calls[0][0]?.aborted).toBe(true);
  expect(api.list.mock.lastCall?.[1]?.aborted).toBe(true);
});

it('员工、列表及详情失败分别报错；重载恢复，生成失败保留弹窗，成功刷新并打开新正文', async () => {
  const error = new Error('服务不可用');
  api.listAccessibleEmployees.mockRejectedValueOnce(error);
  api.list.mockRejectedValueOnce(error);
  api.get.mockRejectedValueOnce(error);
  const { result } = renderHook(useEmployeeDigestsPage);
  await waitFor(() => expect(result.current.list).toEqual({ status: 'error', message: '加载失败' }));
  expect(result.current.employees).toEqual([]);
  await act(() => result.current.onReloadDigests());
  expect(result.current.list.status).toBe('ready');
  await act(() => result.current.onOpenDetail(digest.id));
  expect(result.current.detailOpen).toBe(false);
  act(() => result.current.onGenerate());
  api.generate.mockRejectedValueOnce(error);
  await act(() => result.current.onSubmitGenerate(weekly));
  expect(result.current).toMatchObject({ generateOpen: true, savingGenerate: false, detail: null });
  expect(showApiError).toHaveBeenCalledTimes(4);
  expect(showApiError).toHaveBeenCalledWith(error);
  const generated = { ...digest, contentMarkdown: '# 最新汇总' };
  api.generate.mockResolvedValueOnce(generated);
  api.list.mockResolvedValueOnce({ data: [generated], total: 1, page: 1, pageSize: 20 });
  await act(() => result.current.onSubmitGenerate({ ...weekly, periodLabel: '' }));
  expect(api.generate).toHaveBeenLastCalledWith({ ...weekly, periodLabel: undefined });
  expect(result.current).toMatchObject({ generateOpen: false, detailOpen: true, detail: generated, list: { items: [generated] } });
  act(() => result.current.onCloseDetail());
  expect(result.current.detailOpen).toBe(false);
});

it('复制和下载详情 Markdown；剪贴板拒绝时给出手动复制提示', async () => {
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const createObjectURL = vi.fn(() => 'blob:report');
  const revokeObjectURL = vi.fn();
  vi.stubGlobal('URL', { createObjectURL, revokeObjectURL });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  const { result } = renderHook(useEmployeeDigestsPage);
  await act(() => result.current.onOpenDetail(digest.id));
  await result.current.onCopy();
  expect(writeText).toHaveBeenCalledWith(digest.contentMarkdown);
  expect(message.success).toHaveBeenCalledWith('已复制到剪贴板');
  await result.current.onCopy();
  expect(message.error).toHaveBeenCalledWith('复制失败，请手动复制');
  result.current.onDownload();
  expect(createObjectURL).toHaveBeenCalledWith(expect.objectContaining({ type: 'text/markdown;charset=utf-8' }));
  expect(click.mock.contexts[0]).toMatchObject({ href: 'blob:report', download: '2026-W10.md' });
  expect(revokeObjectURL).toHaveBeenCalledWith('blob:report');
});

it('订阅列表重试后新建默认周报，编辑指定时间，分别切换启用和通知并删除', async () => {
  api.listSubscriptions.mockRejectedValueOnce(new Error('offline'));
  const { result } = renderHook(useEmployeeDigestsPage);
  await act(async () => result.current.onActiveTabChange('subscriptions'));
  expect(result.current).toMatchObject({ subsError: '加载失败', subsLoading: false });
  await act(() => result.current.onRetrySubs());
  expect(result.current).toMatchObject({ subs: [sub], subsError: null });
  act(() => result.current.onOpenSubModal(null));
  await act(() => result.current.onSubmitSub({ ...plan, time: null }));
  expect(api.createSubscription).toHaveBeenCalledWith({ ...plan, hour: 17, minute: 0 });
  const created = result.current.subs[1];
  expect(created).toMatchObject({ id: 'sub-2', hour: 17, minute: 0 });
  act(() => result.current.onOpenSubModal(created));
  await act(() => result.current.onSubmitSub({ ...plan, time: dayjs().hour(13).minute(45) }));
  expect(api.updateSubscription).toHaveBeenCalledWith(created.id, { ...plan, hour: 13, minute: 45 });
  expect(result.current).toMatchObject({ editingSub: null, subModalOpen: false, savingSub: false });
  expect(result.current.subs[1]).toMatchObject({ hour: 13, minute: 45 });
  await act(() => result.current.onToggleEnabled(created, false));
  expect(api.updateSubscription).toHaveBeenLastCalledWith(created.id, { enabled: false });
  await act(() => result.current.onToggleNotify(created, false));
  expect(api.updateSubscription).toHaveBeenLastCalledWith(created.id, { notifyEnabled: false });
  expect(result.current.subs[1]).toMatchObject({ enabled: false, notifyEnabled: false });
  await act(() => result.current.onRemoveSub(created));
  expect(api.removeSubscription).toHaveBeenCalledWith(created.id);
  expect(result.current.subs).toEqual([sub]);
});

it('编辑失败保留原计划，取消时清空；开关和删除失败不刷新或假报成功', async () => {
  const error = new Error('无权限');
  api.updateSubscription.mockRejectedValue(error);
  api.removeSubscription.mockRejectedValue(error);
  const { result } = renderHook(useEmployeeDigestsPage);
  await act(async () => result.current.onActiveTabChange('subscriptions'));
  act(() => result.current.onOpenSubModal(sub));
  await act(() => result.current.onSubmitSub({ ...plan, time: null }));
  expect(result.current).toMatchObject({ editingSub: sub, subModalOpen: true, savingSub: false });
  act(() => result.current.onCloseSubModal());
  expect(result.current).toMatchObject({ editingSub: null, subModalOpen: false });
  await act(() => result.current.onToggleNotify(sub, false));
  await act(() => result.current.onToggleEnabled(sub, false));
  await act(() => result.current.onRemoveSub(sub));
  expect(showApiError).toHaveBeenCalledTimes(4);
  expect(message.success).not.toHaveBeenCalled();
  expect(api.listSubscriptions).toHaveBeenCalledTimes(1);
  expect(result.current.subs).toEqual([sub]);
});
