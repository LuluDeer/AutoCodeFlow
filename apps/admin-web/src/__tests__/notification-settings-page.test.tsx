/**
 * QA-03 第一阶段：NotificationSettingsPage 主页面补测（静默规则 Tab 已有
 * notification-silences.test.tsx 专项，本文件补既有测试未覆盖的主页面面）。
 *
 * 覆盖核心交互：
 *  1) 渠道 Tab 渲染（启用/禁用 Tag、Tab 切换、禁用渠道的 Alert 提示）；
 *  2) 渠道启停开关（updateChannel 调用 + toast 文案）；
 *  3) 权限渲染（非管理员：不渲染「静默规则」Tab 且不发起 ADMIN-only 请求
 *     ——FEAT-01 既有语义回归；管理员：渲染）；
 *  4) 全局测试发送（必填校验失败拦截 / 成功 → 成功 Alert / 失败 → 错误
 *     Alert 文案拼接）。
 *
 * 隔离 api 层：client + silencesApi 全 mock（对齐 notification-silences 先例）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import NotificationSettingsPage from '../pages/NotificationSettingsPage';
import { client } from '../api/client';
import { silencesApi } from '../api/notifications';
import { useAuthStore } from '../store/auth';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../api/client', () => ({
  client: { get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));
vi.mock('../api/notifications', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/notifications')>();
  return {
    ...actual,
    silencesApi: { list: vi.fn(), create: vi.fn(), remove: vi.fn() },
  };
});
const mockedClient = vi.mocked(client, true);
const mockedSilences = vi.mocked(silencesApi, true);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const channelsFixture = [
  { key: 'email', name: '邮件', enabled: true, config: {}, description: 'SMTP 邮件通知' },
  { key: 'slack', name: 'Slack', enabled: false, config: {}, description: 'Slack Webhook' },
];

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  mockedClient.get.mockReset().mockImplementation((url: string) => {
    if (String(url) === '/notification/channels') return Promise.resolve(channelsFixture);
    return Promise.resolve([]);
  });
  mockedClient.patch.mockReset();
  mockedClient.post.mockReset();
  mockedSilences.list.mockReset();
});

afterEach(() => {
  cleanup();
});

// F-16（DEEP_REVIEW 0ef3bbe）：页面主栈迁 TanStack Query，测试需包 QueryClientProvider。
function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/notifications']}>
        <NotificationSettingsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('渠道 Tab 渲染与启停（QA-03）', () => {
  // 2026-10-23：全渠道禁用 = 平台不会发出任何告警。此前页面只有一排灰标签，
  // 运维很容易以为"通知配好了"。这条用例钉住顶部告警条的两个边界。
  describe('全渠道禁用告警（2026-10-23）', () => {
    it('全部渠道禁用 → 顶部出现「没有任何可用的告警渠道」', async () => {
      mockedClient.get.mockImplementation((url: string) => {
        if (String(url) === '/notification/channels') {
          return Promise.resolve([
            { key: 'email', name: '邮件', enabled: false, config: {}, description: '' },
            { key: 'slack', name: 'Slack', enabled: false, config: {}, description: '' },
          ]);
        }
        return Promise.resolve([]);
      });
      renderPage();
      expect(await screen.findByTestId('notif-all-disabled')).toBeTruthy();
      expect(screen.getByText('当前没有任何可用的告警渠道')).toBeTruthy();
    });

    it('只要有一个渠道启用 → 不出现该告警', async () => {
      renderPage();
      // channelsFixture 里 email enabled=true
      expect(await screen.findByText('启用此通知渠道：')).toBeTruthy();
      expect(screen.queryByTestId('notif-all-disabled')).toBeNull();
    });
  });

  it('统计启用数时排除静默规则，切换后开关对应目标渠道', async () => {
    renderPage();
    // 邮件 Tab 默认激活（activeTab 初始 'email'）
    expect(await screen.findByText('启用此通知渠道：')).toBeTruthy();
    expect(screen.getByText('已启用 1 / 2')).toBeTruthy();
    expect(screen.getByRole('tab', { name: /邮件.*已启用/ }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('switch', { name: '启用邮件通知' }).getAttribute('aria-checked')).toBe('true');

    // 切到 Slack（禁用渠道）→ 面板为 Alert 提示而非表单
    fireEvent.click(screen.getByRole('tab', { name: /Slack.*已禁用/ }));
    expect(await screen.findByText('此通知渠道已禁用，启用后可配置推送参数')).toBeTruthy();
    expect(screen.getByRole('switch', { name: '启用Slack通知' }).getAttribute('aria-checked')).toBe('false');
    expect(mockedClient.patch).not.toHaveBeenCalled();
    expect(mockedSilences.list).not.toHaveBeenCalled();
  });

  it('关闭邮件渠道开关 → PATCH /notification/channels/email {enabled:false} + 禁用 toast', async () => {
    mockedClient.patch.mockResolvedValue(channelsFixture[0]);
renderPage();
    await screen.findByText('启用此通知渠道：');

    // 当前 enabled=true → 开关为开
    const switches = document.querySelectorAll('button.ant-switch');
    expect(switches.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(switches[0]);

    await waitFor(() => {
      expect(mockedClient.patch).toHaveBeenCalledWith('/notification/channels/email', { enabled: false });
    });
    expect(await screen.findByText('已禁用 邮件')).toBeTruthy();
  });
});

// ── UI-15：请求级失败（reject）反馈断言 ──
describe('渠道启停与测试发送请求失败（UI-15）', () => {
  it('渠道开关 PATCH reject → 错误 toast，不再静默', async () => {
    mockedClient.patch.mockRejectedValue(
      Object.assign(new Error('bad'), { response: { data: { message: '渠道配置锁定' } } }),
    );
renderPage();
    await screen.findByText('启用此通知渠道：');

    const switches = document.querySelectorAll('button.ant-switch');
    fireEvent.click(switches[0]);

    await waitFor(() => {
      expect(mockedClient.patch).toHaveBeenCalledWith('/notification/channels/email', { enabled: false });
    });
    expect(await screen.findByText('渠道配置锁定')).toBeTruthy();
  });

  it('全局测试发送 POST reject → 错误 Alert（UI-15 onError 补齐）', async () => {
    mockedClient.post.mockRejectedValue(new Error('gateway timeout'));
renderPage();
    await screen.findByText('启用此通知渠道：');

    fireEvent.click(screen.getByLabelText('邮件'));
    fireEvent.change(screen.getByPlaceholderText('测试通知'), { target: { value: '演练标题' } });
    fireEvent.change(screen.getByPlaceholderText('这是一条测试通知...'), { target: { value: '演练内容' } });
    fireEvent.click(findBtn(document.body, '发送测试通知')!);

    await waitFor(() => {
      expect(mockedClient.post).toHaveBeenCalled();
    });
    expect(await screen.findByText('发送失败：gateway timeout')).toBeTruthy();
  });
});

describe('权限渲染（QA-03 / FEAT-01 回归）', () => {
  it('管理员：渲染「静默规则」Tab', async () => {
    mockedSilences.list.mockResolvedValue([]);
renderPage();
    expect(await screen.findByRole('tab', { name: /静默规则/ })).toBeTruthy();
  });

  it('非管理员：不渲染「静默规则」Tab 且不发起 silences 请求', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
renderPage();
    await screen.findByText('启用此通知渠道：');
    expect(screen.queryByRole('tab', { name: /静默规则/ })).toBeNull();
    expect(mockedSilences.list).not.toHaveBeenCalled();
  });
});

describe('全局测试发送（QA-03）', () => {
  it('必填缺失 → 校验拦截，不发起 POST /notification/test', async () => {
renderPage();
    await screen.findByText('启用此通知渠道：');

    fireEvent.click(findBtn(document.body, '发送测试通知')!);
    await screen.findByText('请选择至少一个渠道');
    expect(screen.getByText('请输入测试标题')).toBeTruthy();
    expect(screen.getByText('请输入测试内容')).toBeTruthy();
    expect(mockedClient.post).not.toHaveBeenCalled();
  });

  it('发送成功 → POST /notification/test 载荷正确 + 成功 Alert', async () => {
    mockedClient.post.mockResolvedValue({ success: true, message: 'ok' });
renderPage();
    await screen.findByText('启用此通知渠道：');

    // 勾选邮件渠道
    fireEvent.click(screen.getByLabelText('邮件'));
    fireEvent.change(screen.getByPlaceholderText('测试通知'), { target: { value: '演练标题' } });
    fireEvent.change(screen.getByPlaceholderText('这是一条测试通知...'), { target: { value: '演练内容' } });
    fireEvent.click(findBtn(document.body, '发送测试通知')!);

    await waitFor(() => {
      expect(mockedClient.post).toHaveBeenCalledWith('/notification/test', {
        channels: ['email'],
        title: '演练标题',
        content: '演练内容',
      });
    });
    expect(await screen.findByText('测试通知已发送到所选渠道')).toBeTruthy();
  });

  it('发送失败 → 错误 Alert 拼接响应 message', async () => {
    mockedClient.post.mockResolvedValue({ success: false, message: 'SMTP 未配置' });
renderPage();
    await screen.findByText('启用此通知渠道：');

    fireEvent.click(screen.getByLabelText('邮件'));
    fireEvent.change(screen.getByPlaceholderText('测试通知'), { target: { value: '演练标题' } });
    fireEvent.change(screen.getByPlaceholderText('这是一条测试通知...'), { target: { value: '演练内容' } });
    fireEvent.click(findBtn(document.body, '发送测试通知')!);

    await waitFor(() => {
      expect(mockedClient.post).toHaveBeenCalled();
    });
    expect(await screen.findByText('发送失败：SMTP 未配置')).toBeTruthy();
  });
});

// ─── FEAT-10: 渠道级消息模板编辑（可折叠 TextArea + 变量说明）────────────────
describe('FEAT-10 渠道消息模板', () => {
  it('未配置模板时面板折叠态渲染，展开后出现标题/内容模板输入', async () => {
renderPage();
    await screen.findByText('启用此通知渠道：');

    // 折叠态：inner Card 标题 + 提示
    expect(await screen.findByText('消息模板（可选）')).toBeTruthy();
    expect(screen.getByText('未配置模板 — 使用系统默认内容格式。')).toBeTruthy();

    // 展开
    fireEvent.click(screen.getByRole('button', { name: '展开' }));
    expect(await screen.findByText('标题模板')).toBeTruthy();
    expect(screen.getByText('内容模板')).toBeTruthy();
  });

  it('填写模板并保存 → PATCH config 携带 titleTemplate/contentTemplate', async () => {
    mockedClient.patch.mockResolvedValue(channelsFixture[0]);
renderPage();
    await screen.findByText('启用此通知渠道：');
    fireEvent.click(screen.getByRole('button', { name: '展开' }));

    fireEvent.change(await screen.findByPlaceholderText('例如：[{{level}}] 任务 {{taskName}} 执行失败'), {
      target: { value: '[{{level}}] {{taskName}}' },
    });
    fireEvent.click(findBtn(document.body, '保存模板')!);

    await waitFor(() => {
      expect(mockedClient.patch).toHaveBeenCalledWith('/notification/channels/email', {
        config: { titleTemplate: '[{{level}}] {{taskName}}', contentTemplate: '' },
      });
    });
    expect(await screen.findByText('模板已保存')).toBeTruthy();
  });

  it('已配置模板的渠道展开渲染（预填模板值）', async () => {
    mockedClient.get.mockImplementation((url: string) => {
      if (String(url) === '/notification/channels') {
        return Promise.resolve([
          {
            key: 'dingtalk',
            name: '钉钉',
            enabled: true,
            config: { titleTemplate: '[{{level}}] {{task}}', contentTemplate: '' },
            description: '钉钉群机器人',
          },
        ]);
      }
      return Promise.resolve([]);
    });
renderPage();
    // 无邮件渠道时直接选中第一项，开关不能误操作不存在的邮件渠道。
    expect((await screen.findByRole('tab', { name: /钉钉/ })).getAttribute('aria-selected')).toBe('true');

    // 已配置 → 默认展开（无「展开」按钮），TextArea 预填已保存模板
    expect(screen.queryByRole('button', { name: '展开' })).toBeNull();
    const titleArea = (await screen.findByPlaceholderText(
      '例如：[{{level}}] 任务 {{taskName}} 执行失败',
    )) as HTMLTextAreaElement;
    expect(titleArea.value).toBe('[{{level}}] {{task}}');
    fireEvent.click(screen.getByRole('button', { name: '收起' }));
    expect(await screen.findByText('已配置自定义模板。')).toBeTruthy();
    expect(screen.queryByText('未配置模板 — 使用系统默认内容格式。')).toBeNull();
  });
});

// ─── NF-05 UI 半场：飞书 / 自定义 webhook 渠道配置面 ─────────────────────────
// 后端 channelDefaults 已有 6 渠道；此处验证管理台对 feishu（config 形状
// `{ webhookUrl, secret? }`，secret 可选）与 webhook（config 形状 `{ url }`）
// 两个渠道渲染出可编辑配置表单，以及全局测试发送面板出现飞书选项。
describe('NF-05 飞书与 webhook 渠道配置面', () => {
  const singleChannel = (channel: (typeof channelsFixture)[number]) => {
    mockedClient.get.mockImplementation((url: string) => {
      if (String(url) === '/notification/channels') return Promise.resolve([channel]);
      return Promise.resolve([]);
    });
  };

  it('feishu Tab 渲染 Webhook URL 与加签密钥输入，加签密钥可留空保存', async () => {
    singleChannel({ key: 'feishu', name: 'Feishu', enabled: true, config: {}, description: '飞书自定义机器人' });
renderPage();
    // fixture 只含飞书渠道，而 activeTab 默认 'email' —— 先点击 Tab 挂载面板
    fireEvent.click(await screen.findByRole('tab', { name: /飞书/ }));

    // 两个配置输入均可经 label 查到；webhookUrl 带飞书官方前缀占位符
    const webhookUrl = (await screen.findByLabelText('Webhook 地址')) as HTMLInputElement;
    expect(webhookUrl.placeholder).toBe('https://open.feishu.cn/open-apis/bot/v2/hook/...');
    expect(screen.getByLabelText('加签密钥')).toBeTruthy();

    // secret 为可选字段（后端加签密钥可选）：仅填 webhookUrl 即可保存
    fireEvent.change(webhookUrl, { target: { value: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc' } });
    fireEvent.click(findBtn(document.body, '保存')!);
    await waitFor(() => {
      expect(mockedClient.patch).toHaveBeenCalledWith(
        '/notification/channels/feishu',
        expect.objectContaining({
          config: expect.objectContaining({ webhookUrl: 'https://open.feishu.cn/open-apis/bot/v2/hook/abc' }),
        }),
      );
    });
  });

  it('webhook Tab 渲染 URL 输入（config 形状对齐后端 `{ url }`）', async () => {
    singleChannel({ key: 'webhook', name: 'Webhook', enabled: true, config: {}, description: '通用 HTTP webhook' });
renderPage();
    fireEvent.click(await screen.findByRole('tab', { name: /Webhook/ }));

    const url = (await screen.findByLabelText('URL 地址')) as HTMLInputElement;
    expect(url.placeholder).toBe('https://example.com/hooks/...');
  });

  it('全局测试发送面板出现飞书渠道选项（value=feishu）', async () => {
renderPage();
    await screen.findByText('启用此通知渠道：');

    const feishu = screen.getByLabelText('飞书') as HTMLInputElement;
    expect(feishu.type).toBe('checkbox');
    expect(feishu.value).toBe('feishu');
  });

  it('P1-19 顶部告警配置说明块：指向任务级告警规则并跳转任务列表', async () => {
renderPage();
    // 旧实现：通知设置页只配渠道连通性，告警规则在任务表单里但此处无任何指向
    expect(await screen.findByText('这里配置通知渠道，任务告警规则在任务中设置')).toBeTruthy();
    const link = screen.getByRole('link', { name: /前往任务列表/ }) as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/tasks');
  });
});

// ─── 本轮 UX 打磨回归：渠道启停 Switch 防连点（在途互斥，防 PATCH 乱序）───
describe('渠道启停防连点', () => {
  it('PATCH 在途期间连点：两次点击只发一次 PATCH', async () => {
    // definite assignment：resolve 函数在 mockImplementation 同步闭包内赋值（TS 闭包赋值不改窄化，? 调用会报 never）
    let resolvePatch!: () => void;
    mockedClient.patch.mockImplementation(
      () => new Promise((resolve) => { resolvePatch = () => resolve(channelsFixture[0]); }) as never,
    );
    renderPage();
    await screen.findByText('启用此通知渠道：');

    const switches = document.querySelectorAll('button.ant-switch');
    expect(switches.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(switches[0]);
    await waitFor(() => expect(mockedClient.patch).toHaveBeenCalledTimes(1));

    // 在途期间 handler 互斥（switch loading），第二次点击不再发 PATCH
    fireEvent.click(switches[0]);
    expect(mockedClient.patch).toHaveBeenCalledTimes(1);

    resolvePatch();
  });
});
