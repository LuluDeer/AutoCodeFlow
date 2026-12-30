import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { kbIngestApi } from '../api/kbIngest';
import * as api from '../api/kbIngestSchedules';
import KbIngestSchedulesPanel from '../pages/kb-ingest-schedules/KbIngestSchedulesPanel';
import type { KbIngestSchedule, KbIngestScheduleRun } from '../pages/kb-ingest-schedules/types';
import { message } from '../utils/toast';

vi.mock('../api/kbIngest', () => ({ kbIngestApi: { listSources: vi.fn() } }));
vi.mock('../api/kbIngestSchedules', () => ({
  listKbIngestSchedules: vi.fn(),
  createKbIngestSchedule: vi.fn(),
  updateKbIngestSchedule: vi.fn(),
  deleteKbIngestSchedule: vi.fn(),
  runKbIngestScheduleNow: vi.fn(),
  listKbIngestScheduleRuns: vi.fn(),
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const time = '2026-10-01T10:00:00Z';
const schedule: KbIngestSchedule = {
  id: 'plan-1', sourceId: 'source-1', sourceTitle: '发布手册',
  sourceUrl: 'https://example.org/releases', intervalMinutes: 60, enabled: true,
  nextRunAt: time, lastRunAt: null, lastStatus: null, lastError: null,
  createdByUserId: 'user-1', createdAt: time, updatedAt: time,
};
const run: KbIngestScheduleRun = {
  id: 'run-1', scheduleId: schedule.id, sourceId: schedule.sourceId,
  status: 'failed', startedAt: time, finishedAt: time, createdAt: time,
  documentsUpserted: 0, errorMessage: '网页请求超时',
};

function page<T extends KbIngestSchedule | KbIngestScheduleRun = KbIngestSchedule>(...items: T[]) {
  return { items, total: items.length, page: 1, pageSize: 20, totalPages: 1 };
}

const list = vi.mocked(api.listKbIngestSchedules);
const update = vi.mocked(api.updateKbIngestSchedule);
const create = vi.mocked(api.createKbIngestSchedule);

async function renderPanel() {
  await act(async () => {
    render(
      <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }}>
        <KbIngestSchedulesPanel />
      </ConfigProvider>,
    );
  });
}

// API 夹具均立即 resolve/reject；让事件和随后的一次回读在同一个 act 内完成。
async function click(element: HTMLElement) {
  await act(async () => { fireEvent.click(element); });
}

beforeAll(() => {
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
});
afterAll(() => { vi.unstubAllGlobals(); });

beforeEach(() => {
  vi.resetAllMocks();
  list.mockResolvedValue(page(schedule));
});

describe('采集定时同步计划', () => {
  it('加载失败可重试，恢复后显示来源、间隔和未运行状态', async () => {
    list.mockRejectedValueOnce(new Error('计划查询超时'));
    await renderPanel();
    const alert = within(screen.getByRole('alert'));
    expect(alert.getByText('计划查询超时')).toBeTruthy();
    await click(alert.getByRole('button', { name: /重\s*试/ }));

    expect(list).toHaveBeenCalledTimes(2);
    expect(list).toHaveBeenLastCalledWith({ page: 1, pageSize: 20 }, undefined);
    expect(screen.queryByRole('alert')).toBeNull();
    const row = within(screen.getByRole('row', { name: /发布手册/ }));
    expect(row.getByText('https://example.org/releases')).toBeTruthy();
    expect(row.getByText('60 分钟')).toBeTruthy();
    expect(row.getByText('尚未运行')).toBeTruthy();
  });

  it('新建时阻止空来源，去掉粘贴 ID 的空白后保存，并从列表回读新计划', async () => {
    list.mockResolvedValueOnce(page());
    vi.mocked(kbIngestApi.listSources).mockResolvedValue({ items: [{
      id: schedule.sourceId, title: '发布手册', url: 'https://example.org/releases',
      status: 'pending', lastFetchedAt: null, contentHash: null, docId: null,
      errorMessage: null, createdByUserId: 'user-1', createdAt: time, updatedAt: time,
    }] });
    create.mockResolvedValue(schedule);
    await renderPanel();
    expect(screen.getByText('暂无采集定时同步计划')).toBeTruthy();
    await click(screen.getByText('新建计划'));
    const editor = within(screen.getByRole('dialog'));
    const save = editor.getByRole('button', { name: '保存' });
    await click(save);
    expect(message.warning).toHaveBeenCalledWith('请选择或填写网页来源 ID');
    expect(create).not.toHaveBeenCalled();
    expect(kbIngestApi.listSources).toHaveBeenCalledOnce();

    fireEvent.change(editor.getByRole('combobox'), { target: { value: '  source-1  ' } });
    await click(save);
    expect(create).toHaveBeenCalledWith({ sourceId: 'source-1', intervalMinutes: 60, enabled: true });
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('发布手册')).toBeTruthy();
  });

  it('编辑时来源只读，保存失败保留改动，重试后表格同步间隔和开关', async () => {
    const changes = { intervalMinutes: 25, enabled: false };
    const edited = { ...schedule, ...changes };
    update.mockRejectedValueOnce(new Error('写入失败')).mockResolvedValue(edited);
    list.mockResolvedValueOnce(page(schedule)).mockResolvedValue(page(edited));
    await renderPanel();
    await click(screen.getByRole('button', { name: '编辑' }));
    const editor = within(screen.getByRole('dialog'));
    expect(editor.getByText('source-1')).toBeTruthy();
    expect(editor.queryByRole('combobox')).toBeNull();
    const save = editor.getByRole('button', { name: '保存' });
    fireEvent.change(editor.getByRole('spinbutton'), { target: { value: '25' } });
    await click(editor.getByRole('switch'));
    await click(save);
    expect(message.error).toHaveBeenCalledWith('写入失败');
    expect(list).toHaveBeenCalledOnce();
    expect(editor.getByDisplayValue('25')).toBeTruthy();
    expect(editor.getByRole('switch', { checked: false })).toBeTruthy();

    await click(save);
    expect(update).toHaveBeenNthCalledWith(1, schedule.id, changes);
    expect(update).toHaveBeenNthCalledWith(2, schedule.id, changes);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('25 分钟')).toBeTruthy();
    expect(screen.getByRole('switch', { checked: false })).toBeTruthy();
  });

  it('行内停用只提交 enabled，重新启用失败时仍保留已停用状态', async () => {
    const disabled = { ...schedule, enabled: false };
    update.mockResolvedValueOnce(disabled).mockRejectedValueOnce(new Error('启用失败'));
    list.mockResolvedValueOnce(page(schedule)).mockResolvedValue(page(disabled));
    await renderPanel();
    await click(screen.getByRole('switch', { name: '启用', checked: true }));
    expect(update).toHaveBeenCalledWith(schedule.id, { enabled: false });
    expect(list).toHaveBeenCalledTimes(2);
    await click(screen.getByRole('switch', { name: '启用', checked: false }));
    expect(update).toHaveBeenLastCalledWith(schedule.id, { enabled: true });
    expect(message.error).toHaveBeenCalledWith('启用失败');
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('switch', { checked: false }).hasAttribute('disabled')).toBe(false);
  });

  it('立即运行返回失败记录时提示警告并回读错误；历史查询重试后展示两次运行结果', async () => {
    vi.mocked(api.runKbIngestScheduleNow).mockResolvedValue({ run });
    list.mockResolvedValueOnce(page(schedule)).mockResolvedValue(page({
      ...schedule, lastRunAt: time, lastStatus: run.status, lastError: run.errorMessage,
    }));
    const history = vi.mocked(api.listKbIngestScheduleRuns);
    history.mockRejectedValueOnce(new Error('历史查询失败')).mockResolvedValue(page(run, {
      ...run, id: 'run-0', status: 'ok', documentsUpserted: 13, errorMessage: null,
    }));
    await renderPanel();
    await click(screen.getByText('立即运行'));
    expect(api.runKbIngestScheduleNow).toHaveBeenCalledWith(schedule.id);
    expect(message.warning).toHaveBeenCalledWith('同步失败，请查看运行记录中的错误信息');
    expect(message.success).not.toHaveBeenCalled();
    expect(screen.getByText('网页请求超时')).toBeTruthy();
    await click(screen.getByText('运行记录'));
    const drawer = within(screen.getByRole('dialog'));
    expect(drawer.getByText('历史查询失败')).toBeTruthy();
    await click(drawer.getByRole('button', { name: /重\s*试/ }));
    expect(history).toHaveBeenCalledTimes(2);
    expect(history).toHaveBeenLastCalledWith(schedule.id, { page: 1, pageSize: 20 });
    expect(drawer.getByRole('row', { name: /失败.*网页请求超时/ })).toBeTruthy();
    expect(drawer.getByRole('row', { name: /成功.*13/ })).toBeTruthy();
  });

  it('缺少标题和网址时显示来源 ID；运行请求失败不刷新，重试成功后才更新最近状态', async () => {
    const fallback = { ...schedule, sourceTitle: null, sourceUrl: null };
    list.mockResolvedValueOnce(page(fallback)).mockResolvedValue(page({
      ...fallback, lastRunAt: time, lastStatus: 'ok',
    }));
    vi.mocked(api.runKbIngestScheduleNow)
      .mockRejectedValueOnce(new Error('同步服务不可用'))
      .mockResolvedValue({ run: { ...run, status: 'ok', errorMessage: null } });
    await renderPanel();
    const row = within(screen.getByRole('row', { name: /source-1/ }));
    await click(row.getByText('立即运行'));
    expect(message.error).toHaveBeenCalledWith('同步服务不可用');
    expect(list).toHaveBeenCalledOnce();
    expect(row.getByText('尚未运行')).toBeTruthy();
    await click(row.getByText('立即运行'));
    expect(message.success).toHaveBeenCalledWith('已执行同步');
    expect(list).toHaveBeenCalledTimes(2);
    expect(screen.getByText('成功')).toBeTruthy();
    expect(screen.queryByText('尚未运行')).toBeNull();
  });

  it('只有二次确认才删除计划，随后列表变为空态', async () => {
    vi.mocked(api.deleteKbIngestSchedule).mockResolvedValue(undefined);
    list.mockResolvedValueOnce(page(schedule)).mockResolvedValue(page());
    await renderPanel();
    const trigger = screen.getByRole('button', { name: '删除' });
    await click(trigger);
    expect(screen.getByText(/历史运行记录也会一并删除/)).toBeTruthy();
    expect(api.deleteKbIngestSchedule).not.toHaveBeenCalled();
    const confirm = screen.getAllByRole('button', { name: /删\s*除/ }).find((b) => b !== trigger);
    if (!confirm) throw new Error('未显示二次确认按钮');
    await click(confirm);
    expect(api.deleteKbIngestSchedule).toHaveBeenCalledWith(schedule.id);
    expect(screen.queryByText('发布手册')).toBeNull();
    expect(screen.getByText('暂无采集定时同步计划')).toBeTruthy();
  });
});
