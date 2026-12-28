import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { McpServersPage } from '../pages/mcp-servers/McpServersPage';
import type { McpClientView } from '../pages/mcp-servers/types';

// 保留页面、表单校验、请求封装和错误文案转换，只替换 HTTP 传输与 toast 出口。
const { http, toast } = vi.hoisted(() => ({
  http: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
  toast: { success: vi.fn(), error: vi.fn() },
}));
vi.mock('../api/client', () => ({ client: http }));
vi.mock('../utils/toast', () => ({ message: toast }));

const base = '/mcp-servers';
const endpoint = `${base}/demo%2F1`;
const timestamp = '2026-01-10T12:00:00Z';
const server: McpClientView = {
  id: 'demo/1', name: 'Demo', url: 'https://demo.invalid/mcp', enabled: true,
  allowPrivateNetwork: false, hasToken: true, status: 'connected', lastError: null,
  lastConnectedAt: timestamp, createdAt: timestamp, updatedAt: timestamp, createdBy: null,
  toolCount: 2, toolsHash: null, toolsCache: [
    {
      name: 'lookup', description: '查找记录', inputSchema: {
        required: ['query'], properties: { query: { type: 'string', description: '关键词' }, limit: {} },
      },
    },
    { name: 'ping', description: null, inputSchema: {} },
  ],
};

function page(items: McpClientView[], total = items.length) {
  return { items, list: items, page: 1, pageSize: 20, total, totalPages: Math.ceil(total / 20) };
}

function mount() {
  return render(<ConfigProvider theme={{ token: { motion: false } }}><McpServersPage /></ConfigProvider>);
}

// toast 先于 finally 的状态提交；AntD 会忽略 loading 期间的点击。
async function clickAction(name: string | RegExp) {
  const button = await waitFor(() => {
    const current = screen.getByRole<HTMLButtonElement>('button', { name });
    expect(current.disabled || current.classList.contains('ant-btn-loading')).toBe(false);
    return current;
  });
  await act(async () => { fireEvent.click(button); });
}

function fill(field: HTMLElement, value: string) {
  fireEvent.change(field, { target: { value } });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  http.get.mockResolvedValue(page([server]));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('MCP 服务器管理', () => {
  it('翻页中止上一页请求，并在列表区域呈现加载失败原因', async () => {
    http.get.mockResolvedValueOnce(page([server], 21)).mockRejectedValueOnce(new Error('列表暂不可用'));
    mount();
    expect(await screen.findByText(server.url)).toBeTruthy();
    expect(screen.getByText('已配置 Token')).toBeTruthy();
    expect(screen.getByText('已连接')).toBeTruthy();
    expect(http.get).toHaveBeenCalledWith(base, {
      params: { page: 1, pageSize: 20 }, signal: expect.any(AbortSignal), skipGlobalToast: true,
    });
    const { signal } = http.get.mock.calls[0][1];
    fireEvent.click(screen.getByText('2', { selector: 'a' }));
    expect(http.get).toHaveBeenCalledTimes(2);
    expect(await screen.findByText('列表暂不可用')).toBeTruthy();
    expect(screen.getByText('加载 MCP 服务器列表失败')).toBeTruthy();
    expect(signal.aborted).toBe(true);
    expect(http.get).toHaveBeenLastCalledWith(base, expect.objectContaining({ params: { page: 2, pageSize: 20 } }));
    expect(screen.queryByText(server.name)).toBeNull();
  });

  it('登记先校验协议，保存失败保留草稿，重试成功后刷新列表', async () => {
    const added = { ...server, name: 'New', url: 'https://new.invalid/mcp', id: 'new' };
    http.post.mockRejectedValueOnce(new Error('名称重复')).mockResolvedValueOnce(added);
    http.get.mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([added]));
    mount();
    fireEvent.click(await screen.findByText('登记服务器'));
    const form = within(await screen.findByRole('dialog'));
    const url = form.getByLabelText('Streamable HTTP 端点');
    fill(url, 'file:///invalid');
    await clickAction(/保\s*存/);
    expect(await form.findByText('仅支持 http:// 或 https://')).toBeTruthy();
    expect(await form.findByText('必填项')).toBeTruthy();
    expect(http.post).not.toHaveBeenCalled();
    fill(form.getByLabelText('名称'), ' New ');
    fill(url, `${added.url} `);
    fill(form.getByLabelText('Bearer Token'), ' fake-test-value ');
    await clickAction(/保\s*存/);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('名称重复'));
    expect(form.getByLabelText<HTMLInputElement>('名称').value).toBe(' New ');
    expect(http.get).toHaveBeenCalledTimes(1);
    await clickAction(/保\s*存/);
    expect(await screen.findByText('New')).toBeTruthy();
    expect(http.post).toHaveBeenLastCalledWith(base, {
      name: 'New', url: added.url, bearerToken: 'fake-test-value', enabled: true, allowPrivateNetwork: false,
    });
    expect(toast.success).toHaveBeenCalledWith('已登记 MCP 服务器');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('编辑回填非敏感字段，留空 Token 不随更新请求发送', async () => {
    const changed = { ...server, name: 'Updated', allowPrivateNetwork: true };
    http.patch.mockResolvedValue(changed);
    http.get.mockResolvedValueOnce(page([server])).mockResolvedValueOnce(page([changed]));
    mount();
    await clickAction('edit');
    const form = within(await screen.findByRole('dialog'));
    expect(form.getByDisplayValue(server.url)).toBeTruthy();
    expect(form.getByLabelText<HTMLInputElement>('Bearer Token').value).toBe('');
    expect(form.getByText(/留空表示保留原有 Token/)).toBeTruthy();
    fill(form.getByDisplayValue(server.name), ' Updated ');
    fireEvent.click(form.getByLabelText('允许私网 / 回环目标'));
    fireEvent.click(form.getByRole('button', { name: /保\s*存/ }));
    expect(await screen.findByText('Updated')).toBeTruthy();
    expect(http.patch.mock.calls[0]).toStrictEqual([endpoint, {
      name: 'Updated', url: server.url, enabled: true, allowPrivateNetwork: true,
    }]);
    expect(toast.success).toHaveBeenCalledWith('已保存修改');
  });

  it('停用失败不改变开关，重试仅提交 enabled 并展示刷新后的状态', async () => {
    const disabled = { ...server, enabled: false };
    http.patch.mockRejectedValueOnce(new Error('无法停用')).mockResolvedValueOnce(disabled);
    http.get.mockResolvedValueOnce(page([server])).mockResolvedValueOnce(page([disabled]));
    mount();
    fireEvent.click(await screen.findByRole('switch', { checked: true }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('无法停用'));
    expect(http.get).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('switch', { checked: true }));
    expect(await screen.findByRole('switch', { checked: false })).toBeTruthy();
    expect(http.patch).toHaveBeenLastCalledWith(endpoint, { enabled: false });
    expect(toast.success).toHaveBeenCalledWith('启用状态已更新');
  });

  it('连接失败、请求异常和重连成功均刷新；展示诊断和拉取的工具数', async () => {
    const failed: McpClientView = {
      ...server, status: 'error', lastError: '握手失败', lastConnectedAt: null, hasToken: false,
    };
    http.get.mockResolvedValueOnce(page([server])).mockResolvedValueOnce(page([failed]))
      .mockResolvedValueOnce(page([{ ...failed, status: 'disconnected' }]));
    http.post.mockResolvedValueOnce({ ok: false, lastError: failed.lastError })
      .mockRejectedValueOnce(new Error('请求超时')).mockResolvedValueOnce({ ok: true, toolCount: 2 });
    mount();
    await clickAction('reload');
    expect(await screen.findByText('连接失败')).toBeTruthy();
    expect(screen.getByText('失败原因')).toBeTruthy();
    expect(screen.queryByText('已配置 Token')).toBeNull();
    expect(toast.error).toHaveBeenCalledWith('握手失败');
    await clickAction('reload');
    expect(await screen.findByText('未连接')).toBeTruthy();
    expect(toast.error).toHaveBeenCalledWith('请求超时');
    await clickAction('reload');
    expect(await screen.findByText('已连接')).toBeTruthy();
    expect(http.post).toHaveBeenCalledWith(`${endpoint}/connect`);
    expect(toast.success).toHaveBeenCalledWith('连接成功，共拉取 2 个工具');
    expect(http.get).toHaveBeenCalledTimes(4);
  });

  it('删除需要二次确认，失败保留行，重试成功才移除', async () => {
    http.delete.mockRejectedValueOnce(new Error('仍在使用')).mockResolvedValueOnce(undefined);
    http.get.mockResolvedValueOnce(page([server])).mockResolvedValueOnce(page([]));
    mount();
    await clickAction('delete');
    expect(await screen.findByText(/保存凭据也会一并清理/)).toBeTruthy();
    expect(http.delete).not.toHaveBeenCalled();
    await clickAction(/确\s*认/);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('仍在使用'));
    expect(screen.getByText(server.name)).toBeTruthy();
    await clickAction('delete');
    await clickAction(/确\s*认/);
    await waitFor(() => expect(http.get).toHaveBeenCalledTimes(2));
    const refreshed = within(await screen.findByRole('table'));
    expect(refreshed.queryByText(server.name)).toBeNull();
    expect(toast.success).toHaveBeenCalledWith('已删除');
    expect(http.delete).toHaveBeenLastCalledWith(endpoint);
  });

  it('工具明细从缓存展示必填、可选和无参数的 schema', async () => {
    mount();
    await clickAction('unordered-list');
    const drawer = within(await screen.findByRole('dialog'));
    expect(drawer.getByText('工具明细 · Demo')).toBeTruthy();
    expect(drawer.getByText('查找记录')).toBeTruthy();
    const required = drawer.getByRole('row', { name: /query.*string.*关键词/ });
    expect(within(required).getByRole('img', { name: 'check' })).toBeTruthy();
    expect(within(drawer.getByRole('row', { name: /limit/ })).queryByRole('img')).toBeNull();
    expect(drawer.getByText('该工具无显式参数')).toBeTruthy();
    expect(http.get).toHaveBeenCalledTimes(1);
    fireEvent.click(drawer.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('缓存为空时提示先测试连接，不发送没有工具名的试调', async () => {
    http.get.mockResolvedValue(page([{ ...server, toolsCache: [], toolCount: 0, status: 'disconnected' }]));
    mount();
    await clickAction('unordered-list');
    expect(await screen.findByText(/尚未拉取到工具/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /close/i }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await clickAction('play-circle');
    fireEvent.click(await screen.findByRole('button', { name: /调\s*用/ }));
    expect(http.post).not.toHaveBeenCalled();
  });

  it('试调拦截非法参数；区分请求失败、远端截断错误和正常结果', async () => {
    http.post.mockRejectedValueOnce(new Error('调用超时'))
      .mockResolvedValueOnce({ isError: true, truncated: true, content: 'bad query' })
      .mockResolvedValueOnce({ isError: false, truncated: false, content: 'found' });
    mount();
    await clickAction('play-circle');
    const dialog = within(await screen.findByRole('dialog'));
    const args = dialog.getByRole('textbox');
    const run = () => clickAction(/调\s*用/);
    fill(args, '{');
    await run();
    expect(toast.error).toHaveBeenCalledWith('参数不是合法 JSON');
    fill(args, '[]');
    await run();
    expect(toast.error).toHaveBeenCalledWith(expect.stringContaining('参数必须是 JSON 对象'));
    expect(http.post).not.toHaveBeenCalled();
    fill(args, '{"query":"foo"}');
    await run();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('调用超时'));
    expect(http.post).toHaveBeenCalledWith(`${endpoint}/invoke`, { toolName: 'lookup', args: { query: 'foo' } });
    expect(http.get).toHaveBeenCalledTimes(1);
    await run();
    expect(http.post).toHaveBeenCalledTimes(2);
    expect(await dialog.findByText('bad query')).toBeTruthy();
    expect(dialog.getByText('远端返回错误')).toBeTruthy();
    expect(dialog.getByText('结果已截断')).toBeTruthy();
    await run();
    expect(http.post).toHaveBeenCalledTimes(3);
    expect(await dialog.findByText('found')).toBeTruthy();
    expect(dialog.getByText('远端返回正常')).toBeTruthy();
    expect(dialog.queryByText('结果已截断')).toBeNull();
    expect(http.get).toHaveBeenCalledTimes(3);
    fireEvent.click(dialog.getByRole('button', { name: /取\s*消/ }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});
