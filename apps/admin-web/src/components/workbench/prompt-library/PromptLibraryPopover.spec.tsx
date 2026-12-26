/**
 * 指令片段 / 参数化 Playbook 库组件与模板纯函数单测。
 * 覆盖：云端拉取、范围/搜索/分类筛选、本地旧数据一键同步、创建（含 {{var}} 实时高亮）、
 * 变量表单默认值与必填校验 + /render 插入、无变量一键直插、离线回落 localStorage。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  promptSnippetsApi,
  type PromptSnippet,
} from '../../../api/promptSnippets';
import { setLanguage } from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import { loadLibrary, saveLibrary } from './prompt-library';
import PromptLibraryPopover from './PromptLibraryPopover';
import {
  canMutateSnippet,
  extractPlaceholderNames,
  normalizeSlashCommandInput,
  renderSnippetLocally,
  splitTemplateTokens,
  syncVariablesWithContent,
} from './snippet-template';

vi.mock('../../../api/promptSnippets', () => ({
  promptSnippetsApi: {
    list: vi.fn(),
    get: vi.fn(),
    getMacros: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    render: vi.fn(),
    listVersions: vi.fn(),
    diffVersion: vi.fn(),
    restoreVersion: vi.fn(),
    importLocal: vi.fn(),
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

const NOW = '2026-12-26T10:00:00.000Z';

function makeSnippet(overrides: Partial<PromptSnippet> = {}): PromptSnippet {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ownerUserId: 7,
    scope: 'private',
    title: '普通巡检',
    description: '每日检查生产服务健康度',
    content: '请汇总当前核心服务的告警与错误率',
    variables: [],
    category: 'ops',
    tags: [],
    employeeId: null,
    slashCommand: '/daily-check',
    usageCount: 3,
    isPinned: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('snippet-template 纯函数', () => {
  it('提取去重占位符并拆分高亮 token', () => {
    const content = '检查 {{serviceName}} 近 {{ window }} 日志（再次核对 {{serviceName}}）';
    expect(extractPlaceholderNames(content)).toEqual(['serviceName', 'window']);
    const tokens = splitTemplateTokens(content);
    expect(tokens.filter((t) => t.type === 'variable')).toHaveLength(3);
  });

  it('syncVariablesWithContent 保留已有元数据并清理已删除变量', () => {
    const synced = syncVariablesWithContent('核对 {{env}} 和 {{region}}', [
      { name: 'env', label: '环境', defaultValue: 'prod', required: true },
      { name: 'obsolete', label: '废弃' },
    ]);
    expect(synced).toEqual([
      { name: 'env', label: '环境', defaultValue: 'prod', required: true },
      { name: 'region', label: 'region', required: false },
    ]);
  });

  it('normalizeSlashCommandInput 自动补 /、转小写并校验非法格式', () => {
    expect(normalizeSlashCommandInput('')).toEqual({
      normalized: null,
      valid: true,
    });
    expect(normalizeSlashCommandInput('Weekly-Ops')).toEqual({
      normalized: '/weekly-ops',
      valid: true,
    });
    expect(normalizeSlashCommandInput('/bad space')).toEqual({
      normalized: '/bad space',
      valid: false,
    });
  });

  it('renderSnippetLocally 支持默认值、显式覆盖、必填缺失校验与 $& 安全转义', () => {
    const vars = [
      { name: 'service', required: true },
      { name: 'window', defaultValue: '24h', required: true },
    ];
    const missing = renderSnippetLocally(
      '检查 {{service}} 近 {{window}} 告警',
      vars,
      {},
    );
    expect(missing.missingRequired).toEqual(['service']);

    const ok = renderSnippetLocally(
      '检查 {{service}} 近 {{window}} 告警',
      vars,
      { service: 'pay-$&-api' },
    );
    expect(ok.missingRequired).toEqual([]);
    expect(ok.rendered).toBe('检查 pay-$&-api 近 24h 告警');
  });

  it('canMutateSnippet 仅允许属主或管理员编辑团队片段', () => {
    const team = makeSnippet({ ownerUserId: 99, scope: 'team' });
    expect(canMutateSnippet(team, { id: 7, role: 'user' })).toBe(false);
    expect(canMutateSnippet(team, { id: 99, role: 'user' })).toBe(true);
    expect(canMutateSnippet(team, { id: 7, role: 'admin' })).toBe(true);
  });
});

describe('PromptLibraryPopover 云端同步 + 变量表单 + 离线回落', () => {
  beforeEach(() => {
    cleanup();
    localStorage.clear();
    vi.clearAllMocks();
    setLanguage('zh');
    useAuthStore.setState({
      token: 'test-token',
      refreshToken: null,
      user: { id: 7, username: 'alice', role: 'user' },
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('拉取云端片段，展示范围/分类/斜杠徽标，点击无变量片段一键直插并触发 /render 计数', async () => {
    const plain = makeSnippet({
      id: '11111111-1111-4111-8111-111111111111',
      title: '每日巡检',
      content: '列出昨日 P1 告警并给出根因',
      slashCommand: '/daily-ops',
      category: 'ops',
      scope: 'team',
    });
    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [plain],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.render).mockResolvedValue({
      rendered: plain.content,
      missingRequired: [],
    });

    const onInsert = vi.fn();
    render(<PromptLibraryPopover onInsert={onInsert} />);

    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    expect(await screen.findByText('每日巡检')).toBeTruthy();
    expect(screen.getByTestId('prompt-item-slash').textContent).toBe('/daily-ops');

    fireEvent.click(screen.getByTestId('workbench-prefs-library-item'));
    expect(onInsert).toHaveBeenCalledWith('列出昨日 P1 告警并给出根因');
    await waitFor(() => {
      expect(promptSnippetsApi.render).toHaveBeenCalledWith(
        plain.id,
        { values: {} },
        expect.objectContaining({ skipGlobalToast: true }),
      );
    });
  });

  it('点击含 {{var}} 变量的片段：展示参数表单（默认值 + 必填校验），调用 /render 后插入草稿', async () => {
    const playbook = makeSnippet({
      id: '22222222-2222-4222-8222-222222222222',
      title: '服务排障 Playbook',
      content: '排查 {{serviceName}} 最近 {{window}} 的错误日志',
      variables: [
        { name: 'serviceName', label: '目标服务', required: true },
        {
          name: 'window',
          label: '时间窗口',
          defaultValue: '2h',
          required: true,
        },
      ],
      slashCommand: '/triage',
      usageCount: 2,
    });
    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [playbook],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.render).mockResolvedValue({
      rendered: '排查 admin-api 最近 2h 的错误日志',
      missingRequired: [],
    });

    const onInsert = vi.fn();
    render(<PromptLibraryPopover onInsert={onInsert} />);

    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    expect(await screen.findByText('服务排障 Playbook')).toBeTruthy();
    expect(screen.getByTestId('prompt-item-vars').textContent).toContain('2');

    // 点击片段打开参数填写面板
    fireEvent.click(screen.getByTestId('workbench-prefs-library-item'));
    const serviceInput = (await screen.findByTestId(
      'prompt-var-input-serviceName',
    )) as HTMLInputElement;
    const windowInput = screen.getByTestId(
      'prompt-var-input-window',
    ) as HTMLInputElement;
    expect(windowInput.value).toBe('2h');

    // 未填必填字段直接提交 -> 触发前端必填校验，不调用 /render
    fireEvent.click(screen.getByTestId('prompt-var-modal-submit'));
    expect(await screen.findByTestId('prompt-var-error-serviceName')).toBeTruthy();
    expect(promptSnippetsApi.render).not.toHaveBeenCalled();

    // 填写必填项并提交 -> 调用 /render 并插入渲染结果
    fireEvent.change(serviceInput, { target: { value: 'admin-api' } });
    fireEvent.click(screen.getByTestId('prompt-var-modal-submit'));

    await waitFor(() => {
      expect(promptSnippetsApi.render).toHaveBeenCalledWith(
        playbook.id,
        { values: { serviceName: 'admin-api', window: '2h' } },
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(onInsert).toHaveBeenCalledWith('排查 admin-api 最近 2h 的错误日志');
    });
  });

  it('检测到浏览器 localStorage 旧片段时显示一键同步按钮，点击调用 import-local 并清空本地旧数据', async () => {
    saveLibrary([
      {
        id: 'local-1',
        title: '旧周报',
        content: '汇总本周交付与阻塞项',
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    const importedSnippet = makeSnippet({
      id: '33333333-3333-4333-8333-333333333333',
      title: '旧周报',
      content: '汇总本周交付与阻塞项',
      slashCommand: null,
    });
    vi.mocked(promptSnippetsApi.list)
      .mockResolvedValueOnce({ items: [], total: 0, page: 1, pageSize: 100 })
      .mockResolvedValueOnce({
        items: [importedSnippet],
        total: 1,
        page: 1,
        pageSize: 100,
      });
    vi.mocked(promptSnippetsApi.importLocal).mockResolvedValue({
      imported: 1,
      skipped: 0,
      items: [importedSnippet],
    });

    render(<PromptLibraryPopover onInsert={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));

    const syncBtn = await screen.findByTestId('prompt-sync-local-button');
    fireEvent.click(syncBtn);

    await waitFor(() => {
      expect(promptSnippetsApi.importLocal).toHaveBeenCalledWith(
        {
          entries: [
            expect.objectContaining({
              id: 'local-1',
              title: '旧周报',
              content: '汇总本周交付与阻塞项',
            }),
          ],
        },
        expect.anything(),
      );
    });
    await waitFor(() => {
      expect(loadLibrary()).toEqual([]);
      expect(screen.queryByTestId('prompt-sync-banner')).toBeNull();
    });
  });

  it('创建弹窗实时高亮预览 {{var}} 并提交 scope=team / category / slashCommand', async () => {
    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.create).mockResolvedValue(
      makeSnippet({
        id: '44444444-4444-4444-8444-444444444444',
        title: '周度运维播报',
        scope: 'team',
        slashCommand: '/weekly-ops',
        content: '汇总 {{teamName}} 本周 SLA',
      }),
    );

    render(<PromptLibraryPopover onInsert={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    fireEvent.click(await screen.findByTestId('workbench-prefs-library-add'));

    fireEvent.change(screen.getByLabelText('标题'), {
      target: { value: '周度运维播报' },
    });
    fireEvent.change(screen.getByTestId('prompt-editor-slash'), {
      target: { value: 'weekly-ops' },
    });
    fireEvent.change(screen.getByLabelText('内容'), {
      target: { value: '汇总 {{teamName}} 本周 SLA' },
    });

    // 实时高亮预览出现 {{teamName}} 徽标
    const chips = await screen.findAllByTestId('prompt-editor-var-chip');
    expect(chips[0].textContent).toBe('{{teamName}}');

    // 切换为团队共享
    const scopeGroup = screen.getByTestId('prompt-editor-scope');
    fireEvent.click(scopeGroup.querySelectorAll('.ant-segmented-item')[1]);

    fireEvent.click(screen.getByTestId('workbench-prefs-library-save'));

    await waitFor(() => {
      expect(promptSnippetsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '周度运维播报',
          scope: 'team',
          slashCommand: '/weekly-ops',
          content: '汇总 {{teamName}} 本周 SLA',
          variables: [expect.objectContaining({ name: 'teamName' })],
        }),
        expect.anything(),
      );
    });
  });

  it('云端请求失败时平滑回落到 localStorage 并保持可用', async () => {
    saveLibrary([
      {
        id: 'offline-1',
        title: '离线备用片段',
        content: '请用要点总结当前日志异常',
        createdAt: NOW,
        updatedAt: NOW,
      },
    ]);
    vi.mocked(promptSnippetsApi.list).mockRejectedValue(
      new Error('Network Error'),
    );

    const onInsert = vi.fn();
    render(<PromptLibraryPopover onInsert={onInsert} />);

    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    expect(await screen.findByTestId('prompt-offline-banner')).toBeTruthy();
    expect(await screen.findByText('离线备用片段')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-prefs-library-item'));
    expect(onInsert).toHaveBeenCalledWith('请用要点总结当前日志异常');
  });

  it('范围分段筛选、分类筛选与非属主团队片段只读保护生效，并支持英文切换', async () => {
    setLanguage('en');
    const othersTeamSnippet = makeSnippet({
      id: '55555555-5555-4555-8555-555555555555',
      ownerUserId: 99,
      scope: 'team',
      title: 'Shared Release Checklist',
      content: 'Verify release notes and rollback plan',
      category: 'ops',
      slashCommand: '/release',
    });
    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [othersTeamSnippet],
      total: 1,
      page: 1,
      pageSize: 100,
    });

    render(<PromptLibraryPopover onInsert={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    expect(await screen.findByText('Shared Release Checklist')).toBeTruthy();

    // 他人团队片段对普通用户隐藏编辑与删除按钮
    expect(screen.queryByTestId('workbench-prefs-library-edit')).toBeNull();
    expect(screen.queryByTestId('workbench-prefs-library-delete')).toBeNull();

    // 切换范围为团队共享 -> 重新请求 scope='team'
    const scopeFilter = screen.getByTestId('prompt-scope-filter');
    fireEvent.click(scopeFilter.querySelectorAll('.ant-segmented-item')[2]);
    await waitFor(() => {
      expect(promptSnippetsApi.list).toHaveBeenCalledWith(
        expect.objectContaining({ scope: 'team' }),
        expect.anything(),
      );
    });

    // 点击分类标签 ops -> 重新请求 category='ops'
    fireEvent.click(screen.getByTestId('prompt-category-ops'));
    await waitFor(() => {
      expect(promptSnippetsApi.list).toHaveBeenCalledWith(
        expect.objectContaining({ category: 'ops' }),
        expect.anything(),
      );
    });
  });
});
