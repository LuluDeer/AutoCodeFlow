import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as agentEvals from '../api/agentEvals';
import DatasetDetailPanel from '../pages/agent-evals/DatasetDetailPanel';
import type { EvalCase, EvalDataset, EvalRun, EvalRunDetail } from '../pages/agent-evals/types';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';

vi.mock('../api/agentEvals');
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const api = vi.mocked(agentEvals);
const time = '2026-06-01T10:00:00Z';
const dates = { createdAt: time, updatedAt: time };
const dataset: EvalDataset = {
  ...dates, id: 'd1', name: '退款回归', description: '检查退款时效', scope: 'team',
  caseCount: 1, createdByUserId: '17', latestRun: null,
};
const item: EvalCase = {
  ...dates, id: 'c1', datasetId: dataset.id, input: '何时到账？', expectedOutput: '三个工作日',
  rubric: null, weight: 3, orderIndex: 2,
};
const run: EvalRun = {
  ...dates, id: 'r1', datasetId: dataset.id, status: 'running', mode: 'manual',
  startedAt: time, completedAt: null, totalCases: 1, settledCases: 0, passedCases: 0,
  failedCases: 0, passRate: null, note: null, createdByUserId: '17',
};
const result = {
  ...dates, id: 'result1', runId: run.id, caseId: item.id, inputSnapshot: item.input,
  expectedSnapshot: item.expectedOutput, rubricSnapshot: null, weight: item.weight,
  actualOutput: null, passed: null, score: null, note: null, settledAt: null,
};
const detail: EvalRunDetail = { ...run, results: [result] };
const completed: EvalRun = {
  ...run, status: 'completed', settledCases: 1, failedCases: 1, passRate: 0, completedAt: time,
};
const runs = { items: [run], total: 1, page: 1, pageSize: 10, totalPages: 1 };

const button = (name: string | RegExp) => screen.getByRole('button', { name });
const openTab = (name: string) => fireEvent.click(screen.getByRole('tab', { name }));

function mount(userId = 17) {
  useAuthStore.setState({ user: { id: userId, username: 'reviewer', role: 'user' } });
  const callbacks = { onClose: vi.fn(), onChanged: vi.fn() };
  render(
    <ConfigProvider theme={{ token: { motion: false } }} button={{ autoInsertSpace: false }}>
      <DatasetDetailPanel datasetId={dataset.id} {...callbacks} />
    </ConfigProvider>,
  );
  return callbacks;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  api.getEvalDataset.mockResolvedValue(dataset);
  api.listEvalCases.mockResolvedValue({ items: [item], total: 1 });
  api.listEvalRuns.mockResolvedValue(runs);
  api.getEvalDatasetStats.mockResolvedValue({ datasetId: dataset.id, items: [] });
  api.getEvalRun.mockResolvedValue(detail);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  useAuthStore.setState({ user: null });
});

it('创建者编辑用例，保存规范化字段并重新读取列表；新建表单不沿用上次输入', async () => {
  const { onChanged } = mount();
  await screen.findByText(item.input);
  expect(screen.getByText('检查退款时效')).toBeTruthy();
  expect(screen.getByText('团队')).toBeTruthy();
  const updated = { ...item, input: '周末何时到账？' };
  api.updateEvalCase.mockResolvedValue(updated);
  api.listEvalCases.mockResolvedValue({ items: [updated], total: 1 });
  fireEvent.click(button('编辑'));
  const input = await screen.findByDisplayValue(item.input);
  fireEvent.change(input, { target: { value: ` ${updated.input} ` } });
  fireEvent.click(button('保存'));

  await screen.findByRole('cell', { name: updated.input });
  expect(api.updateEvalCase).toHaveBeenCalledWith(item.id, {
    input: updated.input, expectedOutput: item.expectedOutput, rubric: null, weight: 3, orderIndex: 2,
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
  fireEvent.click(button('新建用例'));
  const editor = within(await screen.findByRole('dialog'));
  expect(editor.getByLabelText('用例输入')).toHaveProperty('value', '');
  fireEvent.click(editor.getByRole('button', { name: '取消' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(api.createEvalCase).not.toHaveBeenCalled();
});

it('删除最后一条用例需确认，删除后列表为空且不能运行', async () => {
  const { onChanged } = mount();
  await screen.findByText(item.input);
  api.listEvalCases.mockResolvedValue({ items: [], total: 0 });
  api.getEvalDataset.mockResolvedValue({ ...dataset, caseCount: 0 });
  fireEvent.click(button('删除'));
  const prompt = within(await screen.findByRole('tooltip'));
  expect(api.deleteEvalCase).not.toHaveBeenCalled();
  // R103-Q3：dangerPopconfirm 自带 ConfigProvider（默认 autoInsertSpace=true），
  // 两字中文按钮文案渲染为「删 除」；用 \s* 同时兼容两种形态，断言意图不变。
  fireEvent.click(prompt.getByRole('button', { name: /删\s*除/ }));
  await screen.findByText('暂无评测用例');
  expect(api.deleteEvalCase).toHaveBeenCalledWith(item.id);
  expect(button('发起运行')).toHaveProperty('disabled', true);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it('发起失败不打开详情；重试成功后提交未通过的结果，已完成状态禁止再次提交', async () => {
  api.createEvalRun.mockRejectedValueOnce(new Error('评测繁忙')).mockResolvedValue(detail);
  api.submitEvalResult.mockResolvedValue({
    ...completed, results: [{ ...result, actualOutput: '立即到账', passed: false, settledAt: time }],
  });
  const { onChanged } = mount();
  await screen.findByText(dataset.name);
  fireEvent.click(button('发起运行'));
  await waitFor(() => expect(message.error).toHaveBeenCalledWith('评测繁忙'));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onChanged).not.toHaveBeenCalled();

  // AntD 的 loading 图标可能晚于错误提示或完成状态消失，届时按钮才恢复原可访问名称。
  const retry = await screen.findByRole('button', { name: '发起运行' });
  expect(retry).toHaveProperty('disabled', false);
  fireEvent.click(retry);
  const drawer = within(await screen.findByRole('dialog'));
  await drawer.findByText('待提交');
  expect(api.createEvalRun).toHaveBeenCalledTimes(2);
  expect(api.createEvalRun).toHaveBeenCalledWith(dataset.id, {});
  expect(api.getEvalRun).toHaveBeenCalledWith(run.id, expect.any(AbortSignal));
  expect(onChanged).toHaveBeenCalledTimes(1);
  fireEvent.change(drawer.getByLabelText('实际输出'), { target: { value: ' 立即到账 ' } });
  fireEvent.click(drawer.getByRole('radio', { name: '未通过' }));
  fireEvent.click(button('提交结果'));
  await drawer.findByText('已完成');
  expect(api.submitEvalResult).toHaveBeenCalledWith(run.id, result.id, {
    actualOutput: '立即到账', passed: false, score: null, note: null,
  });
  expect(await drawer.findByRole('button', { name: '提交结果' })).toHaveProperty('disabled', true);
  expect(api.getEvalDatasetStats).toHaveBeenCalledTimes(3);
  expect(onChanged).toHaveBeenCalledTimes(2);
});

it('运行列表取消后刷新状态，移除取消入口', async () => {
  const { onChanged } = mount();
  await screen.findByText(dataset.name);
  openTab('运行记录');
  await screen.findByText('0 / 1');
  const cancelled: EvalRun = { ...run, status: 'cancelled', completedAt: time };
  api.cancelEvalRun.mockResolvedValue(cancelled);
  api.listEvalRuns.mockResolvedValue({ ...runs, items: [cancelled] });
  fireEvent.click(button('取消运行'));
  const prompt = within(await screen.findByRole('tooltip'));
  expect(api.cancelEvalRun).not.toHaveBeenCalled();
  fireEvent.click(prompt.getByRole('button', { name: '取消运行' }));
  await screen.findByText('已取消');
  expect(api.cancelEvalRun).toHaveBeenCalledWith(run.id);
  expect(within(screen.getByRole('tabpanel')).queryByText('取消运行')).toBeNull();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it.each([
  { tab: '评测用例', action: '删除', retained: item.input },
  { tab: '运行记录', action: '取消运行', retained: '运行中' },
])('$action 失败时保留原记录，提示错误且不通知上层刷新', async ({ tab, action, retained }) => {
  api.deleteEvalCase.mockRejectedValueOnce(new Error('删除失败'));
  api.cancelEvalRun.mockRejectedValueOnce(new Error('取消运行失败'));
  const { onChanged } = mount();
  await screen.findByText(dataset.name);
  openTab(tab);
  fireEvent.click(button(action));
  const prompt = within(await screen.findByRole('tooltip'));
  fireEvent.click(prompt.getByRole('button', { name: action === '删除' ? /删\s*除/ : action }));
  await waitFor(() => expect(message.error).toHaveBeenCalledWith(`${action}失败`));
  expect(within(screen.getByRole('tabpanel')).getByText(retained)).toBeTruthy();
  expect(message.success).not.toHaveBeenCalled();
  expect(onChanged).not.toHaveBeenCalled();
});

it('其他成员可查看团队用例和运行记录，列表不提供维护用例或取消他人运行的入口', async () => {
  const { onClose } = mount(42);
  await screen.findByText(item.input);
  expect(screen.queryByRole('button', { name: /新建用例|编辑|删除/ })).toBeNull();
  expect(button('发起运行')).toHaveProperty('disabled', true);
  openTab('运行记录');
  await screen.findByText('运行中');
  expect(screen.queryByRole('button', { name: '取消运行' })).toBeNull();
  fireEvent.click(button('查看详情'));
  const drawer = within(await screen.findByRole('dialog'));
  await drawer.findByText(item.input);
  fireEvent.click(drawer.getByRole('button', { name: /close/i }));
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  fireEvent.click(button('关闭详情'));
  expect(onClose).toHaveBeenCalledOnce();
});

it('运行列表翻页后按状态筛选回到第一页，刷新保留筛选', async () => {
  api.listEvalRuns.mockResolvedValue({ ...runs, total: 11, totalPages: 2 });
  mount();
  await screen.findByText(dataset.name);
  openTab('运行记录');
  const panel = within(screen.getByRole('tabpanel'));
  fireEvent.click(panel.getByText('2'));
  await waitFor(() => expect(api.listEvalRuns).toHaveBeenLastCalledWith(
    { datasetId: dataset.id, page: 2, pageSize: 10, status: undefined }, expect.any(AbortSignal),
  ));
  api.listEvalRuns.mockResolvedValue({ ...runs, items: [completed] });
  fireEvent.mouseDown(screen.getByRole('combobox', { name: '按状态过滤' }));
  fireEvent.click(await screen.findByText('已完成'));
  await screen.findByText('1 / 1');
  const filter = { datasetId: dataset.id, page: 1, pageSize: 10, status: 'completed' };
  expect(api.listEvalRuns).toHaveBeenLastCalledWith(filter, expect.any(AbortSignal));
  api.listEvalRuns.mockResolvedValue({ ...runs, items: [], total: 0 });
  fireEvent.click(panel.getByRole('button', { name: /刷新/ }));
  await screen.findByText('暂无运行记录');
  expect(api.listEvalRuns).toHaveBeenLastCalledWith(filter, undefined);
});

it('详情、用例、运行、趋势可各自重试，顶部刷新重新加载全部数据', async () => {
  api.getEvalDataset.mockRejectedValueOnce(new Error('详情不可用'));
  api.listEvalCases.mockRejectedValueOnce(new Error('用例不可用'));
  api.listEvalRuns.mockRejectedValueOnce(new Error('运行不可用'));
  api.getEvalDatasetStats.mockRejectedValueOnce(new Error('趋势不可用'));
  mount();
  async function retry(text: string) {
    const alert = within(await screen.findByRole('alert'));
    expect(alert.getByText(text)).toBeTruthy();
    await act(async () => { fireEvent.click(alert.getByRole('button', { name: /重试/ })); });
  }
  await retry('详情不可用');
  await retry('用例不可用');
  await screen.findByText(item.input);
  openTab('运行记录');
  await retry('运行不可用');
  await screen.findByText('运行中');
  openTab('通过率趋势');
  await retry('趋势不可用');
  await screen.findByText('暂无已完成的运行');
  api.getEvalDataset.mockResolvedValue({ ...dataset, name: '最新退款回归' });
  fireEvent.click(button(/刷新/));
  await screen.findByText('最新退款回归');
  for (const load of [api.getEvalDataset, api.listEvalCases, api.listEvalRuns, api.getEvalDatasetStats]) {
    expect(load).toHaveBeenCalledTimes(3);
  }
});
