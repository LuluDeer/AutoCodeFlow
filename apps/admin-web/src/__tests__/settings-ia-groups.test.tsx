/**
 * R12 / IA-SETTINGS：设置页两级导航的归属、深链与角色矩阵。
 *
 * 验收口径（与浏览器取证互补，本文件只到 jsdom 单测级）：
 *  ① ADMIN 一级 3 组、二级 Tab 归属与顺序固定；
 *  ② 所有 `?tab=` 深链一个不改：激活项正确、所在组正确、URL 原样保留；
 *  ③ USER 只有 `account` 一个 Tab，且不渲染一级分组（按 tabs 数组推导）；
 *  ④ 点一级分组写 URL 用 replace（不产生多余历史项）。
 *
 * 真实视口几何（无横滚、nav 高度、焦点可见）由
 * `artifacts/verification/client-ui-r12/settings-ia/` 的 Chromium 取证覆盖。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation, useNavigationType } from 'react-router-dom';
import SettingsPage from '../pages/settings/index';
import { configApi } from '../api/config';
import { aiApi } from '../api/ai';
import { agentApi } from '../api/agent';
import { useAuthStore } from '../store/auth';

// 内容子组件不是本文件的被测对象（各自有专属测试）：替换成轻量占位，
// 避免为「导航结构」重复铺设各子页的 API 夹具。
vi.mock('../pages/settings/SecuritySettings', () => ({ default: () => <div data-testid="mock-security" /> }));
vi.mock('../pages/settings/TelemetrySettings', () => ({ default: () => <div data-testid="mock-telemetry" /> }));
vi.mock('../pages/settings/AiProvidersSettings', () => ({ default: () => <div data-testid="mock-ai-providers" /> }));
vi.mock('../pages/settings/ApiKeysSettings', () => ({ default: () => <div data-testid="mock-api-keys" /> }));
vi.mock('../pages/settings/EventSubscriptionsSettings', () => ({ default: () => <div data-testid="mock-events" /> }));
vi.mock('../pages/settings/PriceSettings', () => ({ default: () => <div data-testid="mock-price" /> }));
vi.mock('../pages/settings/web-search/WebSearchSettingsPanel', () => ({ default: () => <div data-testid="mock-web-search" /> }));
vi.mock('../pages/settings/tool-permissions/ToolPermissionPolicyPanel', () => ({ default: () => <div data-testid="mock-tool-permissions" /> }));
vi.mock('../pages/settings/ChannelRoutesPanel', () => ({ default: () => <div data-testid="mock-channel-routes" /> }));
vi.mock('../pages/settings/hooks/AgentHooksAndInstructionsPanel', () => ({ default: () => <div data-testid="mock-agent-hooks" /> }));
vi.mock('../pages/settings/RuntimeOpsPanel', () => ({ default: () => <div data-testid="mock-runtime-ops" /> }));

vi.mock('../api/config', () => ({
  configApi: {
    findAll: vi.fn(),
    findOne: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
    getHistory: vi.fn(),
    rollback: vi.fn(),
    generateExecutorToken: vi.fn(),
    getExecutorToken: vi.fn(),
  },
}));
vi.mock('../api/ai', () => ({
  aiApi: {
    getConfig: vi.fn(),
    saveConfig: vi.fn(),
    testConfig: vi.fn(),
    analyzeApp: vi.fn(),
    suggestSchedule: vi.fn(),
    listProviders: vi.fn(),
    saveProvider: vi.fn(),
    deleteProvider: vi.fn(),
    assignRoute: vi.fn(),
  },
}));
vi.mock('../api/agent', () => ({
  agentApi: {
    getTriggerConfig: vi.fn(),
    saveTriggerConfig: vi.fn(),
  },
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
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const ADMIN_TABS = [
  { key: 'token', label: '执行器 Token', group: '集成与计费' },
  { key: 'ai', label: 'AI 配置', group: '平台配置' },
  { key: 'agent-trigger', label: 'Agent 触发器', group: '平台配置' },
  { key: 'config', label: '系统配置', group: '平台配置' },
  { key: 'web-search', label: '联网搜索', group: '平台配置' },
  { key: 'agent-hooks', label: 'Agent 钩子与指令', group: '平台配置' },
  { key: 'runtime-ops', label: '运行时运维', group: '平台配置' },
  { key: 'security', label: '安全设置', group: '安全与审计' },
  { key: 'api-keys', label: 'API Keys', group: '安全与审计' },
  { key: 'event-subscriptions', label: '事件订阅', group: '集成与计费' },
  { key: 'channel-routes', label: 'IM 渠道路由', group: '集成与计费' },
  { key: 'telemetry', label: 'TTFV 授权', group: '安全与审计' },
  { key: 'tool-permissions', label: '工具权限策略', group: '安全与审计' },
  { key: 'price', label: '价目表', group: '集成与计费' },
] as const;

const GROUP_ORDER: Record<string, string[]> = {
  平台配置: ['系统配置', 'AI 配置', 'Agent 触发器', '联网搜索', 'Agent 钩子与指令', '运行时运维'],
  集成与计费: ['执行器 Token', '事件订阅', '价目表', 'IM 渠道路由'],
  安全与审计: ['安全设置', 'API Keys', 'TTFV 授权', '工具权限策略'],
};

function LocationProbe() {
  const loc = useLocation();
  const navType = useNavigationType();
  return <div data-testid="location-probe">{`${loc.search}|${navType}`}</div>;
}

function renderSettings(initialEntries: string[] = ['/settings']) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={initialEntries}>
        <SettingsPage />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(configApi.findAll).mockReset().mockResolvedValue([] as never);
  vi.mocked(configApi.getExecutorToken)
    .mockReset()
    .mockResolvedValue({ hasToken: false, token: null } as never);
  vi.mocked(configApi.getHistory).mockReset().mockResolvedValue({ data: [], total: 0 } as never);
  vi.mocked(aiApi.getConfig)
    .mockReset()
    .mockResolvedValue({ provider: 'disabled', hasApiKey: false } as never);
  vi.mocked(aiApi.listProviders).mockReset().mockResolvedValue({
    providers: [],
    errors: [],
    routes: {},
  } as never);
  vi.mocked(agentApi.getTriggerConfig).mockReset().mockResolvedValue({
    cronEnabled: false,
    source: 'database',
    cron: '0 5 * * * *',
  } as never);
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
});

afterEach(() => {
  cleanup();
});

const groupRadio = (name: string) =>
  screen.getByRole('radio', { name }) as HTMLInputElement;

const tabLabels = () => screen.getAllByRole('tab').map((el) => el.textContent ?? '');

describe('R12 设置页一级分组：归属与可达', () => {
  it('ADMIN 默认落「集成与计费」，三组各带且只带自己归属的二级 Tab', async () => {
    renderSettings();
    await screen.findAllByRole('tab');

    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe('设置分组');
    expect(groupRadio('集成与计费').checked).toBe(true);
    expect(tabLabels().map((label) => label.replace(/\s/g, ''))).toEqual(
      GROUP_ORDER['集成与计费'].map((label) => label.replace(/\s/g, '')),
    );

    for (const [group, expected] of Object.entries(GROUP_ORDER)) {
      fireEvent.click(groupRadio(group));
      await waitFor(() => expect(groupRadio(group).checked).toBe(true));
      const labels = tabLabels().map((label) => label.replace(/\s/g, ''));
      expect(labels, `${group} 组内 Tab 归属错误`).toEqual(
        expected.map((label) => label.replace(/\s/g, '')),
      );
    }
  });

  it('点一级分组写 ?tab= 组首 key，且导航动作是 REPLACE（不新增历史项）', async () => {
    renderSettings();
    await screen.findAllByRole('tab');

    fireEvent.click(groupRadio('平台配置'));
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toBe('?tab=config|REPLACE');
    });

    fireEvent.click(groupRadio('安全与审计'));
    await waitFor(() => {
      expect(screen.getByTestId('location-probe').textContent).toBe('?tab=security|REPLACE');
    });
  });
});

describe('查找设置和筛选配置', () => {
  it('管理员从默认页面按关键字跳到其他组，保留当前项目且不提前请求配置', async () => {
    renderSettings(['/settings?project=dev']);
    const jump = await screen.findByRole('combobox', { name: '查找设置页' });
    fireEvent.change(jump, { target: { value: '系统配置' } });
    const option = await screen.findByRole('option', { name: '系统配置' });
    expect(configApi.findAll).not.toHaveBeenCalled();
    fireEvent.click(option);
    await waitFor(() => expect(screen.getByTestId('location-probe').textContent).toBe('?project=dev&tab=config|REPLACE'));
    expect(groupRadio('平台配置').checked).toBe(true);
    expect(configApi.findAll).toHaveBeenCalledTimes(1);
  });

  it('只按键或说明筛选，不匹配敏感值；清空筛选恢复全部行', async () => {
    vi.mocked(configApi.findAll).mockResolvedValue([
      { id: 1, key: 'display.Theme', description: '显示主题', value: 'dark' },
      { id: 2, key: 'server.secret', description: null, value: 'hidden-value', isSecret: true },
    ] as never);
    renderSettings(['/settings?tab=config']);
    const input = await screen.findByRole('textbox', { name: '筛选配置键或说明' });
    const search = (value: string) => fireEvent.change(input, { target: { value } });
    for (const term of ['theme', ' 显示 ']) {
      search(term);
      expect(screen.getByText('display.Theme')).toBeTruthy();
      expect(screen.queryByText('server.secret')).toBeNull();
    }
    search('hidden-value');
    expect(screen.getByText(/没有匹配的配置/)).toBeTruthy();
    search('');
    expect(screen.getByText('server.secret')).toBeTruthy();
    expect(screen.queryByText('hidden-value')).toBeNull();
  });
});

describe('R12 设置页 ?tab= 深链', () => {
  it.each(ADMIN_TABS)('?tab=$key 激活「$label」并落在「$group」组，URL 保持 $key', async ({ key, label, group }) => {
    renderSettings([`/settings?tab=${key}`]);

    const tab = await screen.findByRole('tab', { name: label });
    expect(tab.getAttribute('aria-selected')).toBe('true');
    expect(groupRadio(group).checked).toBe(true);
    expect(screen.getByTestId('location-probe').textContent).toContain(`tab=${key}`);
  });
});

describe('R12 设置页 USER 角色', () => {
  it('USER 只渲染 account 一个 Tab，不渲染一级分组（?tab=token 被忽略）', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'dev', role: 'user' } });
    renderSettings(['/settings?tab=token']);

    const tabs = await screen.findAllByRole('tab');
    expect(tabs).toHaveLength(1);
    expect(tabs[0].textContent).toMatch(/安全设置.*API Keys/);
    expect(tabs[0].getAttribute('aria-selected')).toBe('true');
    expect(document.querySelector('.sys-settings-groups')).toBeNull();
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(screen.queryByRole('combobox', { name: '查找设置页' })).toBeNull();
    expect(screen.getByTestId('location-probe').textContent).toContain('tab=token');
  });
});
