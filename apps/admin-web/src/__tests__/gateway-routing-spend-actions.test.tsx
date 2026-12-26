import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import RoutingVariantsPanel from '../pages/llm-gateway/RoutingVariantsPanel';
import SpendCapPanel, {
  type GatewayPolicyCapPayload,
  type ModelPriceView,
  type UpsertModelPricePayload,
} from '../pages/llm-gateway/SpendCapPanel';
import { useAuthStore } from '../store/auth';
import { message } from '../utils/toast';

const client = vi.hoisted(() => ({ get: vi.fn(), put: vi.fn(), post: vi.fn() }));
vi.mock('../api/client', () => ({ client }));
vi.mock('../utils/toast', () => ({ message: { success: vi.fn(), error: vi.fn() } }));

const base = '/ai/llm-gateway';
const user = { id: 3, username: 'operator', role: 'admin' };
const originalUser = useAuthStore.getState().user;
const timestamp = '2026-10-01T12:00:00Z';

beforeEach(() => {
  vi.resetAllMocks();
  useAuthStore.setState({ user });
  if (!globalThis.ResizeObserver) {
    vi.stubGlobal('ResizeObserver', class {
      observe() {}
      unobserve() {}
      disconnect() {}
    });
  }
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ user: originalUser });
  vi.unstubAllGlobals();
});

function mount(panel: ReactElement) {
  render(
    <ConfigProvider virtual={false} theme={{ token: { motion: false } }}>
      {panel}
    </ConfigProvider>,
  );
}

function change(control: HTMLElement, value: string) {
  fireEvent.change(control, { target: { value } });
}

async function choose(control: HTMLElement, name: string) {
  fireEvent.mouseDown(control);
  fireEvent.click(await screen.findByRole('option', { name }));
}

// toast 先于 finally 中的 loading 重置；等 React 提交完成再点重试。
async function failedSave(control: HTMLElement, error: string) {
  await act(async () => { fireEvent.click(control); });
  expect(message.error).toHaveBeenLastCalledWith(error);
}

it('普通用户只能看到权限提示，不请求网关数据', () => {
  useAuthStore.setState({ user: { ...user, role: 'user' } });
  mount(<><RoutingVariantsPanel /><SpendCapPanel /></>);
  expect(screen.getByText('仅管理员可维护模型路由变体')).toBeTruthy();
  expect(screen.getByText('仅管理员可维护模型单价与预算上限')).toBeTruthy();
  expect(client.get).not.toHaveBeenCalled();
});

describe('路由变体', () => {
  const path = `${base}/routing-variants/fast%2Fqa`;
  const first = { model: 'primary', weight: 60, enabled: true };

  it('别名请求失败时仍可选择备用别名，手动加载丢弃未保存修改', async () => {
    client.get.mockImplementation(async (url: string) => {
      if (url === `${base}/aliases`) throw new Error('别名不可用');
      if (url === `${base}/routing-variants/balanced`) return { variants: [first] };
      return [];
    });
    mount(<RoutingVariantsPanel />);
    await choose(screen.getByRole('combobox'), 'balanced');
    change(await screen.findByDisplayValue('primary'), 'draft');
    expect(screen.getByDisplayValue('draft')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /加\s*载/ }));
    expect(await screen.findByDisplayValue('primary')).toBeTruthy();
    expect(client.put).not.toHaveBeenCalled();
  });

  it('校验新增行，保存整组时去空格、保留开关并重新读取分流统计', async () => {
    let variants = [first];
    client.get.mockImplementation(async (url: string) => {
      if (url === `${base}/aliases`) return { 'fast/qa': { providerId: 'p', model: 'base' } };
      if (url === path) return { variants };
      if (url === `${base}/routing-stats`) return [
        { variant: '', calls: 8, errors: 1, errorRate: 0.125, lastCalledAt: null },
        { variant: 'primary', calls: variants.length, errorRate: 0, lastCalledAt: timestamp },
      ];
      throw new Error(url);
    });
    client.put.mockImplementation(async (_url, body) => {
      variants = body.variants;
      return { variants };
    });
    mount(<RoutingVariantsPanel />);
    expect(await screen.findByText('共 9 次调用')).toBeTruthy();
    expect(client.get).toHaveBeenCalledWith(`${base}/routing-stats`, expect.objectContaining({
      params: { alias: 'fast/qa' },
    }));
    expect(screen.getByText('（未命中变体 / fallback）')).toBeTruthy();
    expect(screen.getByText('12.50%')).toBeTruthy();
    fireEvent.click(screen.getByText('添加变体'));
    const save = screen.getByText('保存变体');
    const model = screen.getAllByPlaceholderText('变体模型名')[1];
    const weight = screen.getAllByRole('spinbutton')[1];
    fireEvent.click(save);
    expect(message.error).toHaveBeenLastCalledWith('变体模型不能为空');
    change(model, ' primary ');
    fireEvent.click(save);
    expect(message.error).toHaveBeenLastCalledWith('变体模型不能重复');
    change(model, ' canary ');
    change(weight, '41');
    fireEvent.click(save);
    expect(message.error).toHaveBeenLastCalledWith('权重和不能超过 100');
    expect(client.put).not.toHaveBeenCalled();

    change(weight, '40');
    fireEvent.click(screen.getAllByRole('switch')[1]);
    expect(screen.getByText('当前权重和：100 / 100')).toBeTruthy();
    client.put.mockRejectedValueOnce(new Error('路由写入失败'));
    await failedSave(save, '路由写入失败');
    expect(screen.getByDisplayValue(' canary ', { trim: false })).toBeTruthy();
    fireEvent.click(screen.getByText('保存变体'));
    expect(await screen.findByText('共 10 次调用')).toBeTruthy();
    expect(client.put).toHaveBeenLastCalledWith(path, {
      variants: [first, { model: 'canary', weight: 40, enabled: false }],
    });
    expect(message.success).toHaveBeenCalledWith('路由变体已保存');
    fireEvent.click(screen.getAllByRole('button', { name: /删\s*除/ })[0]);
    expect(screen.queryByDisplayValue('primary')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    expect(await screen.findByDisplayValue('primary')).toBeTruthy();
  });

  it('空别名表回退到 fast，读取失败可重试，拒绝保存服务端返回的非法权重', async () => {
    client.get.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('变体不可用'))
      .mockImplementation(async (url: string) => url === `${base}/routing-variants/fast`
        ? { variants: [{ ...first, weight: -1 }] } : []);
    mount(<RoutingVariantsPanel />);
    expect(await screen.findByText('变体不可用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(await screen.findByDisplayValue('primary')).toBeTruthy();
    expect(screen.queryByText('变体不可用')).toBeNull();
    fireEvent.click(screen.getByText('保存变体'));
    expect(message.error).toHaveBeenCalledWith('权重须为 0..100 的整数');
    expect(client.put).not.toHaveBeenCalled();
  });
});

describe('网关花费与预算', () => {
  const limits = { allowedModels: ['primary'], requestsPerMinute: 18, maxConcurrentRequests: 3, enabled: false };
  const noCap = { spendCapPeriod: null, spendCapMicroUsd: null };
  const key = { apiKeyId: 7, name: 'ci-key', keyPrefix: 'ci_', scope: 'trigger' };

  beforeEach(() => {
    let policy: GatewayPolicyCapPayload = { ...limits, ...noCap };
    const prices: ModelPriceView[] = [];
    client.get.mockImplementation(async (url, config) => {
      if (url === `${base}/prices`) return [...prices];
      if (url === `${base}/policies`) return [{ ...key, ...policy }];
      if (url === `${base}/spend`) return [{
        ...key, period: config.params?.period ?? null, capMicroUsd: policy.spendCapMicroUsd,
        spendMicroUsd: config.params?.period === 'month' ? 123 : 456, callCount: 9,
      }];
      throw new Error(url);
    });
    client.post.mockImplementation(async (_url, price: UpsertModelPricePayload) => {
      const row = { ...price, id: 'price-1', effectiveFrom: timestamp };
      prices.push(row);
      return row;
    });
    client.put.mockImplementation(async (_url, body: GatewayPolicyCapPayload) => {
      policy = body;
      return { ...key, ...policy };
    });
  });

  it('新增单价失败不清空表单，重试成功后展示新单价并重置表单', async () => {
    client.post.mockRejectedValueOnce(new Error('单价冲突'));
    mount(<SpendCapPanel />);
    await screen.findByText('编辑上限');
    change(screen.getByLabelText('提供方 ID'), 'provider-a');
    change(screen.getByLabelText('模型名'), 'model-x');
    change(screen.getByLabelText(/^输入单价/), '0');
    change(screen.getByLabelText(/^输出单价/), '28');
    await failedSave(screen.getByText('保存单价'), '单价冲突');
    expect(screen.getByDisplayValue('model-x')).toBeTruthy();
    expect(message.success).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('保存单价'));
    expect(await screen.findByRole('cell', { name: 'model-x' })).toBeTruthy();
    expect(client.post).toHaveBeenLastCalledWith(`${base}/prices`, {
      provider: 'provider-a', model: 'model-x', inputMicroUsdPer1k: 0, outputMicroUsdPer1k: 28,
    });
    expect(message.success).toHaveBeenCalledWith('模型单价已保存');
    expect(screen.queryByDisplayValue('model-x')).toBeNull();
  });

  it('预算保存失败保留弹窗，重试和清除上限均不改变原有策略', async () => {
    client.put.mockRejectedValueOnce(new Error('预算冲突'));
    mount(<SpendCapPanel />);
    fireEvent.click(await screen.findByText('编辑上限'));
    const dialog = within(await screen.findByRole('dialog'));
    await choose(dialog.getByRole('combobox'), '按月（UTC+8）');
    change(dialog.getByRole('spinbutton'), '900');
    await failedSave(dialog.getByText('保存上限'), '预算冲突');
    expect(dialog.getByDisplayValue('900')).toBeTruthy();
    fireEvent.click(dialog.getByText('保存上限'));
    const clear = await screen.findByText('清除上限');
    expect(client.put).toHaveBeenLastCalledWith(`${base}/policies/7`, {
      ...limits, spendCapPeriod: 'month', spendCapMicroUsd: 900,
    });
    expect(message.success).toHaveBeenCalledWith('Key 预算上限已保存');
    expect(screen.getAllByText('900')).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('编辑上限'));
    const reopened = within(await screen.findByRole('dialog'));
    change(reopened.getByDisplayValue('900'), '800');
    fireEvent.click(reopened.getByRole('button', { name: /cancel/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(client.put).toHaveBeenCalledTimes(2);
    fireEvent.click(clear);
    await waitFor(() => expect(screen.queryByText('清除上限')).toBeNull());
    expect(client.put).toHaveBeenLastCalledWith(`${base}/policies/7`, { ...limits, ...noCap });
    expect(screen.queryByText('900')).toBeNull();
  });

  it('加载失败后重试，切换窗口并刷新时保留查询周期', async () => {
    client.get.mockRejectedValueOnce(new Error('单价不可用'));
    mount(<SpendCapPanel />);
    expect(await screen.findByText('单价不可用')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /重\s*试/ }));
    expect(await screen.findByText('456')).toBeTruthy();
    expect(screen.queryByText('单价不可用')).toBeNull();
    await choose(screen.getByRole('combobox'), '按月（UTC+8）');
    expect(await screen.findByText('123')).toBeTruthy();
    client.get.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /刷\s*新/ }));
    await waitFor(() => expect(client.get).toHaveBeenCalledWith(`${base}/spend`, expect.objectContaining({
      params: { period: 'month' },
    })));
  });
});
