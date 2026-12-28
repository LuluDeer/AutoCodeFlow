import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, describe, expect, it, vi } from 'vitest';
import IncidentPostmortemsPanel from '../pages/incident-postmortems/IncidentPostmortemsPanel';
import type { IncidentPostmortem, ListIncidentPostmortemsQuery } from '../pages/incident-postmortems/types';

// 保留真实 API 路径、分页解析、表格和抽屉；仅用内存响应替换传输层，记录通知。
const client = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
const message = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn(), error: vi.fn() }));
vi.mock('../api/client', () => ({ client }));
vi.mock('../utils/toast', () => ({ message }));

const base = '/incident-postmortems';
const detail = `${base}/pm-1`;
const at = '2026-01-01T10:00:00Z';
const review: IncidentPostmortem = {
  id: 'pm-1', title: '队列积压', severity: 'sev2', status: 'review', summary: '消费者停滞',
  timeline: [{ at, event: '监控报警' }], linkedTaskIds: ['task-1'],
  rootCauses: [{ mechanism: '连接池耗尽', whyGuardrailsFailed: '只监控了 CPU' }],
  guardrails: [{ title: '连接池水位告警' }],
  actionItems: [
    { itemId: 'old', title: '扩大队列', owner: 'ops', dueAt: null, status: 'cancelled' },
    { itemId: 'fix', title: '修复连接泄漏', owner: 'dev', dueAt: at, status: 'done' },
  ],
  createdByUserId: 'ops', createdAt: at, updatedAt: at, publishedAt: null,
};
const published: IncidentPostmortem = { ...review, status: 'published', publishedAt: at };
const page = (...items: IncidentPostmortem[]) => ({ items, total: items.length });
const table = () => within(screen.getByTestId('incident-postmortems-table'));
const drawer = () => within(screen.getByRole('dialog'));
const edit = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });

function mount() {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  render(
    <ConfigProvider virtual={false} theme={{ token: { motion: false } }}>
      <IncidentPostmortemsPanel />
    </ConfigProvider>,
  );
}

async function open(row: IncidentPostmortem) {
  client.get.mockResolvedValueOnce(page(row)).mockResolvedValueOnce(row);
  mount();
  fireEvent.click(await screen.findByTestId('incident-postmortem-open-pm-1'));
  await screen.findByDisplayValue(row.title);
  expect(client.get).toHaveBeenLastCalledWith(detail, { signal: expect.any(AbortSignal) });
}

async function choose(input: HTMLElement, name: string) {
  fireEvent.mouseDown(input);
  const option = await screen.findByRole('option', { name });
  await act(async () => { fireEvent.click(option); });
}

// 错误通知先于 finally 清除 loading；AntD 即使未设置 disabled 也会拦截 loading 时的点击。
async function clickAction(testId: string) {
  const button = await waitFor(() => {
    const current = screen.getByTestId(testId);
    expect(current.matches(':disabled, .ant-btn-loading')).toBe(false);
    return current;
  });
  await act(async () => { fireEvent.click(button); });
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe('事故复盘列表与详情', () => {
  it('加载失败可重试，翻页后切换状态回到首页，并叠加等级筛选', async () => {
    client.get.mockRejectedValueOnce(new Error('列表不可用'))
      .mockResolvedValueOnce({ ...page(review), total: 21 })
      .mockResolvedValueOnce({ ...page(published), total: 21 })
      .mockResolvedValueOnce(page(review))
      .mockResolvedValueOnce(page());
    mount();
    const error = await screen.findByTestId('state-error');
    expect(error.textContent).toContain('列表不可用');
    fireEvent.click(within(error).getByText(/重\s*试/));
    await screen.findByText(review.title);
    const query = (params: ListIncidentPostmortemsQuery) => expect(client.get).toHaveBeenLastCalledWith(base, {
      params: { page: 1, pageSize: 20, ...params }, signal: expect.any(AbortSignal),
    });
    fireEvent.click(screen.getByText('2'));
    await table().findByText('已发布');
    query({ page: 2 });
    const [status, severity] = screen.getAllByRole('combobox');
    await choose(status, '评审中');
    await table().findByText('评审中');
    query({ status: 'review' });
    await choose(severity, 'Sev1 重大');
    await table().findByText('暂无事故复盘');
    query({ status: 'review', severity: 'sev1' });
  });

  it('从列表发布失败保留入口，重试成功后重新拉取已发布行', async () => {
    client.get.mockResolvedValueOnce(page(review)).mockResolvedValueOnce(page(published));
    client.post.mockRejectedValueOnce(new Error('尚未获批')).mockResolvedValueOnce(published);
    mount();
    const publish = 'incident-postmortem-publish-pm-1';
    await clickAction(publish);
    expect(message.error).toHaveBeenCalledWith('尚未获批');
    expect(client.get).toHaveBeenCalledTimes(1);
    expect(message.success).not.toHaveBeenCalled();
    await clickAction(publish);
    expect(client.post).toHaveBeenCalledTimes(2);
    await table().findByText('已发布');
    expect(client.post.mock.calls).toEqual([[`${detail}/publish`], [`${detail}/publish`]]);
    expect(message.success).toHaveBeenCalledWith('操作成功');
    expect(screen.queryByTestId('incident-postmortem-publish-pm-1')).toBeNull();
  });

  it('新建草稿后刷新列表并自动打开新记录的详情', async () => {
    const draft: IncidentPostmortem = {
      ...review, id: 'pm-2', title: '任务延迟', status: 'draft', severity: 'sev3', summary: null,
      timeline: [], guardrails: [], rootCauses: [], linkedTaskIds: [], actionItems: [],
    };
    client.get.mockResolvedValueOnce(page()).mockResolvedValueOnce(page(draft)).mockResolvedValueOnce(draft);
    client.post.mockResolvedValueOnce(draft);
    mount();
    await screen.findByText('暂无事故复盘');
    fireEvent.click(screen.getByTestId('incident-postmortem-create'));
    edit(await screen.findByLabelText('事故标题'), ' 任务延迟 ');
    fireEvent.click(screen.getByTestId('incident-postmortem-create-submit'));
    await screen.findByTestId('incident-postmortem-save');
    expect(client.post).toHaveBeenCalledWith(base, { title: draft.title, severity: 'sev3', status: 'draft' });
    expect(client.get.mock.calls.map(([url]) => url)).toEqual([base, base, `${base}/pm-2`]);
    expect(table().getByText('草稿')).toBeTruthy();
    expect(drawer().getByDisplayValue(draft.title)).toBeTruthy();
  });

  it('详情重试后校验标题，保存失败保留编辑内容，成功后同步列表和正文', async () => {
    const saved = { ...review, title: '队列延迟', summary: null };
    client.get.mockResolvedValueOnce(page(review)).mockRejectedValueOnce(new Error('详情不可用'))
      .mockResolvedValueOnce(review).mockResolvedValueOnce(page(saved));
    client.patch.mockRejectedValueOnce(new Error('写入冲突')).mockResolvedValueOnce(saved);
    mount();
    fireEvent.click(await screen.findByText(/详\s*情/));
    const error = await screen.findByTestId('state-error');
    expect(error.textContent).toContain('详情不可用');
    fireEvent.click(within(error).getByText(/重\s*试/));
    const title = await screen.findByDisplayValue(review.title);
    const save = 'incident-postmortem-save';
    edit(title, '  ');
    await clickAction(save);
    expect(message.warning).toHaveBeenCalledWith('请输入事故标题');
    expect(client.patch).not.toHaveBeenCalled();
    edit(title, ' 队列延迟 ');
    edit(drawer().getByDisplayValue('消费者停滞'), '  ');
    await clickAction(save);
    expect(message.error).toHaveBeenCalledWith('写入冲突');
    expect((title as HTMLInputElement).value).toBe(' 队列延迟 ');
    expect(table().getByText(review.title)).toBeTruthy();
    await clickAction(save);
    expect(client.patch).toHaveBeenCalledTimes(2);
    await table().findByText(saved.title);
    expect(client.patch).toHaveBeenLastCalledWith(detail, {
      title: saved.title, severity: 'sev2', status: 'review', summary: null,
      timeline: review.timeline, rootCauses: review.rootCauses, guardrails: review.guardrails,
      linkedTaskIds: ['task-1'],
    });
    expect(drawer().getByDisplayValue(saved.title)).toBeTruthy();
    expect(client.get.mock.calls.map(([url]) => url)).toEqual([base, detail, detail, base]);
    expect(message.success).toHaveBeenCalledTimes(1);
  });

  it('详情发布须二次确认，发布后正文只读且列表同步', async () => {
    await open(review);
    client.post.mockResolvedValueOnce(published);
    client.get.mockResolvedValueOnce(page(published));
    fireEvent.click(screen.getByTestId('incident-postmortem-publish'));
    await screen.findByText(/确认发布？/);
    expect(client.post).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    await screen.findByText(/已发布的复盘正文只读/);
    expect(client.post).toHaveBeenCalledWith(`${detail}/publish`);
    expect(drawer().getByDisplayValue(review.title).hasAttribute('disabled')).toBe(true);
    expect(drawer().getByDisplayValue('消费者停滞').hasAttribute('disabled')).toBe(true);
    expect(screen.queryByTestId('incident-postmortem-save')).toBeNull();
    expect(screen.queryByTestId('incident-postmortem-publish')).toBeNull();
    await table().findByText('已发布');
  });

  it('已发布仍可新增和完成行动项，列表与详情同步进度且忽略已取消项', async () => {
    const item = { title: '补充告警', owner: 'alice', dueAt: null, linkedTaskId: 'task-2', status: 'open' } as const;
    const added = { ...published, actionItems: [...published.actionItems, { ...item, itemId: 'new' }] };
    const done: IncidentPostmortem = {
      ...published, actionItems: [...published.actionItems, { ...item, itemId: 'new', status: 'done' }],
    };
    await open(published);
    client.post.mockResolvedValueOnce(added);
    client.patch.mockResolvedValueOnce(done);
    client.get.mockResolvedValueOnce(page(added)).mockResolvedValueOnce(page(done));
    const progress = (value: string) => waitFor(() => {
      expect(drawer().getByRole('progressbar').getAttribute('aria-valuenow')).toBe(value);
      expect(table().getByRole('progressbar').getAttribute('aria-valuenow')).toBe(value);
    });
    await progress('100');
    const add = drawer().getByText('新建复盘');
    fireEvent.click(add);
    await waitFor(() => expect(drawer().getByPlaceholderText('负责人').getAttribute('aria-invalid')).toBe('true'));
    expect(client.post).not.toHaveBeenCalled();
    edit(drawer().getByPlaceholderText('行动项标题'), ' 补充告警 ');
    edit(drawer().getByPlaceholderText('负责人'), ' alice ');
    edit(drawer().getByPlaceholderText('可选：既有任务 id'), ' task-2 ');
    fireEvent.click(add);
    const row = await screen.findByTestId('incident-postmortem-item-new');
    expect(client.post).toHaveBeenCalledWith(`${detail}/action-items`, item);
    expect(row.textContent).toContain('alice · task-2');
    expect((drawer().getByPlaceholderText('行动项标题') as HTMLInputElement).value).toBe('');
    await progress('50');
    await choose(within(row).getByRole('combobox'), '已完成');
    await progress('100');
    expect(client.patch).toHaveBeenCalledWith(`${detail}/action-items/new`, { status: 'done' });
    expect(row.textContent).toContain('已完成');
    expect(message.success).toHaveBeenCalledTimes(2);
  });
});
