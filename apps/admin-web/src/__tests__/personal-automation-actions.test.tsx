import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import PersonalAutomationsPanel from '../pages/personal-automations/PersonalAutomationsPanel';
import type { PersonalAutomation } from '../pages/personal-automations/types';
import { message } from '../utils/toast';

// 保留 API 封装，断言实际 HTTP 方法、编码后的路径和请求体。
const http = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock('../api/client', () => ({ client: http }));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

const base = '/personal-automations';
const path = `${base}/rule%2F1`;
const rule: PersonalAutomation = {
  id: 'rule/1', name: '构建失败提醒', description: '追踪发布任务', ownerUserId: 'me',
  triggerType: 'task_failed', triggerConfig: { taskId: 'build', projectId: 'web', cooldownMs: 0 },
  actionType: 'notify', actionConfig: { title: '构建异常', body: '请查看日志' },
  enabled: true, lastRunAt: null, runCount: 13,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};

function mount() {
  return render(
    <ConfigProvider button={{ autoInsertSpace: false }} virtual={false} theme={{ token: { motion: false } }}>
      <PersonalAutomationsPanel />
    </ConfigProvider>,
  );
}

async function click(name: string | RegExp) {
  const button = await screen.findByRole('button', { name });
  await act(async () => { fireEvent.click(button); });
}

function fill(label: string | RegExp, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

async function choose(label: string, name: string) {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: label }));
  const option = await screen.findByRole('option', { name });
  await act(async () => { fireEvent.click(option); });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  http.get.mockResolvedValue({ items: [rule] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('个人自动化列表与操作', () => {
  it('加载失败后可重试，刷新显示服务端空列表，卸载时取消初次请求', async () => {
    http.get.mockRejectedValueOnce(new Error('规则读取失败'));
    const view = mount();
    expect((await screen.findByRole('alert')).textContent).toContain('规则读取失败');
    expect(http.get).toHaveBeenCalledWith(base, { signal: expect.any(AbortSignal) });
    const { signal } = http.get.mock.calls[0][1];
    await click(/重试/);
    const row = await screen.findByRole('row', { name: /构建失败提醒/ });
    for (const text of ['追踪发布任务', '任务失败', '站内通知', '13']) {
      expect(within(row).getByText(text)).toBeTruthy();
    }
    http.get.mockResolvedValueOnce({ items: [] });
    await click(/刷新/);
    expect(await screen.findByText('暂无个人自动化规则')).toBeTruthy();
    expect(screen.queryByText(rule.name)).toBeNull();
    view.unmount();
    expect(signal.aborted).toBe(true);
  });

  it('停用失败保留原状态，重试停用和重新启用均以刷新结果为准', async () => {
    mount();
    const toggle = () => screen.getByRole('switch', { name: '启用' });
    await screen.findByText(rule.name);
    http.post.mockRejectedValueOnce(new Error('不能停用'));
    fireEvent.click(toggle());
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('不能停用'));
    expect(toggle().getAttribute('aria-checked')).toBe('true');
    expect(http.get).toHaveBeenCalledTimes(1);
    for (const enabled of [false, true]) {
      http.post.mockResolvedValueOnce({ ...rule, enabled });
      http.get.mockResolvedValueOnce({ items: [{ ...rule, enabled }] });
      fireEvent.click(toggle());
      await waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe(String(enabled)));
      expect(http.post).toHaveBeenLastCalledWith(`${path}/toggle`, { enabled });
    }
    expect(http.get).toHaveBeenCalledTimes(3);
  });

  it('区分运行请求失败、已记录的执行失败和成功，只有已记录的运行刷新次数', async () => {
    mount();
    http.post.mockRejectedValueOnce(new Error('执行服务不可用'));
    await click('立即运行');
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('执行服务不可用'));
    expect(http.get).toHaveBeenCalledTimes(1);
    http.post.mockResolvedValueOnce({ status: 'failed', detail: '额度不足' });
    http.get.mockResolvedValueOnce({ items: [{ ...rule, runCount: 14 }] });
    await click('立即运行');
    await screen.findByText('14');
    expect(message.warning).toHaveBeenCalledWith('已记录失败运行：额度不足');
    expect(message.success).not.toHaveBeenCalled();
    http.post.mockResolvedValueOnce({ status: 'ok' });
    http.get.mockResolvedValueOnce({ items: [{ ...rule, runCount: 15 }] });
    await click('立即运行');
    await screen.findByText('15');
    expect(http.post).toHaveBeenLastCalledWith(`${path}/run`);
    expect(message.success).toHaveBeenCalledWith('已执行规则');
  });

  it('从单条规则切换到全部运行记录，不沿用先前的规则 ID', async () => {
    mount();
    await screen.findByText(rule.name);
    http.get.mockResolvedValue({ items: [], total: 0 });
    const query = { params: { page: 1, pageSize: 20, status: undefined }, signal: expect.any(AbortSignal) };
    await click('运行记录');
    await screen.findByText(`运行记录：${rule.name}`);
    expect(http.get).toHaveBeenLastCalledWith(`${path}/runs`, query);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await click('全部运行记录');
    await screen.findByText('暂无运行记录');
    expect(http.get).toHaveBeenLastCalledWith(`${base}/runs`, query);
  });

  it('确认删除失败后保留原行，重试成功才从列表移除', async () => {
    mount();
    const confirmDelete = async () => {
      const attempts = http.delete.mock.calls.length;
      await click('删除');
      await screen.findByText(/删除该规则及其全部运行记录/);
      expect(http.delete).toHaveBeenCalledTimes(attempts);
      const confirm = within(screen.getByRole('tooltip')).getByRole('button', { name: '删除' });
      await act(async () => { fireEvent.click(confirm); });
    };
    http.delete.mockRejectedValueOnce(new Error('删除冲突'));
    await confirmDelete();
    expect(message.error).toHaveBeenCalledWith('删除冲突');
    expect(screen.getByText(rule.name)).toBeTruthy();
    expect(http.get).toHaveBeenCalledTimes(1);
    http.delete.mockResolvedValueOnce(undefined);
    http.get.mockResolvedValueOnce({ items: [] });
    await confirmDelete();
    await screen.findByText('暂无个人自动化规则');
    expect(http.delete).toHaveBeenCalledTimes(2);
    expect(http.delete).toHaveBeenCalledWith(path);
    expect(screen.queryByText(rule.name)).toBeNull();
  });
});

describe('个人自动化编辑器', () => {
  it('回填已有配置，保存出错不丢输入，重试时去除首尾空白并保留 0 冷却窗', async () => {
    mount();
    await click('编辑');
    await screen.findByDisplayValue(rule.name);
    expect(screen.getByDisplayValue('build')).toBeTruthy();
    expect(screen.getByDisplayValue('请查看日志')).toBeTruthy();
    fill('规则名称', ' 发布异常 ');
    fill('描述', '   ');
    fill(/任务 ID/, ' deploy ');
    fill(/项目 ID/, ' api ');
    fill(/通知标题/, ' 告警 ');
    fill(/通知正文/, ' 立即处理 ');
    http.patch.mockRejectedValueOnce(new Error('保存冲突'));
    await click('保存');
    await waitFor(() => expect(message.error).toHaveBeenCalledWith('保存冲突'));
    expect(screen.getByLabelText<HTMLTextAreaElement>(/通知正文/).value).toBe(' 立即处理 ');
    expect(http.get).toHaveBeenCalledTimes(1);
    const updated = {
      name: '发布异常', description: null, triggerType: 'task_failed',
      triggerConfig: { taskId: 'deploy', projectId: 'api', cooldownMs: 0 },
      actionType: 'notify', actionConfig: { title: '告警', body: '立即处理' },
    };
    http.patch.mockResolvedValueOnce({ ...rule, ...updated });
    http.get.mockResolvedValueOnce({ items: [{ ...rule, ...updated }] });
    await click('保存');
    await screen.findByText(updated.name);
    expect(http.patch).toHaveBeenLastCalledWith(path, updated);
    expect(http.post).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('新建时拦截空名称、无效 cron 和缺失任务，补全后只提交选中动作的配置', async () => {
    mount();
    await screen.findByText(rule.name);
    await click('新建规则');
    await click('保存');
    expect(message.error).toHaveBeenCalledWith('请填写规则名称');
    fill('规则名称', '夜间巡检');
    await choose('触发类型', '定时');
    fill(/Cron 表达式/, '0 2');
    await click('保存');
    expect(message.error).toHaveBeenCalledWith(expect.stringContaining('5 或 6 段 cron'));
    fill(/Cron 表达式/, ' 0 2 * * * ');
    http.get.mockRejectedValueOnce(new Error('任务列表不可用'));
    await choose('动作类型', 'Run task');
    await screen.findByText('无法加载任务列表，请手动粘贴任务 ID。');
    await click('保存');
    expect(message.error).toHaveBeenCalledWith('运行任务动作必须填写任务 ID');
    expect(http.post).not.toHaveBeenCalled();
    fill('任务 ID', ' task-8 ');
    const payload = {
      name: '夜间巡检', description: null, triggerType: 'schedule', triggerConfig: { cron: '0 2 * * *' },
      actionType: 'run_task', actionConfig: { taskId: 'task-8' },
    };
    const created = { ...rule, ...payload, id: 'new' };
    http.post.mockResolvedValueOnce(created);
    http.get.mockResolvedValueOnce({ items: [created, rule] });
    await click('保存');
    await screen.findByText(payload.name);
    expect(http.post).toHaveBeenCalledWith(base, payload);
    expect(http.patch).not.toHaveBeenCalled();
  });

  it('中文模板只预填，手填员工和提示词后才可创建，保留模板冷却窗', async () => {
    mount();
    await screen.findByText(rule.name);
    const recipe = {
      id: 'summary', name: '提及摘要', nameEn: 'Summary', description: '提取要点', descriptionEn: 'Extract',
      triggerType: 'mention', triggerConfig: { keyword: '旧词', cooldownMs: 3000 },
      actionType: 'run_employee', actionConfig: {}, category: 'employee', requiresWebhookToken: false,
    };
    http.get.mockResolvedValueOnce({ items: [recipe] }).mockRejectedValueOnce(new Error('员工列表不可用'));
    await click(/Start from Recipe/);
    await click('使用模板 提及摘要');
    await screen.findByLabelText('数字员工 ID');
    expect(http.get).toHaveBeenCalledWith(`${base}/recipes`, { signal: expect.any(AbortSignal) });
    expect(http.get).toHaveBeenCalledWith('/employee-desk', { params: { page: 1, pageSize: 100 } });
    expect(screen.getByDisplayValue('旧词')).toBeTruthy();
    await click('保存');
    expect(message.error).toHaveBeenCalledWith('请为该动作选择数字员工');
    fill('数字员工 ID', ' emp-2 ');
    await click('保存');
    expect(message.error).toHaveBeenCalledWith('数字员工动作必须填写 Prompt 模板');
    expect(http.post).not.toHaveBeenCalled();
    fill(/关键词/, ' 发布 ');
    fill('Prompt 模板', ' 总结');
    await click(/插入 .*event.title/);
    fireEvent.click(screen.getByRole('checkbox', { name: /摘要通知/ }));
    const payload = {
      name: recipe.name, description: recipe.description, triggerType: 'mention',
      triggerConfig: { keyword: '发布', cooldownMs: 3000 }, actionType: 'run_employee',
      actionConfig: { employeeId: 'emp-2', promptTemplate: '总结 {{event.title}}', notifySummary: true },
    };
    const created = { ...rule, ...payload, id: 'summary-1' };
    http.post.mockResolvedValueOnce(created);
    http.get.mockResolvedValueOnce({ items: [created, rule] });
    await click('保存');
    await screen.findByRole('row', { name: /提及摘要/ });
    expect(http.post).toHaveBeenCalledWith(base, payload);
  });
});
