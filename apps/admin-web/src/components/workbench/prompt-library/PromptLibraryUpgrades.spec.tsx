/**
 * 指令片段库增强能力单测：
 * - 内联类型简写解析与校验（select / number / date / boolean / textarea / pattern）；
 * - 内置动态上下文宏识别、自动排除手填表单、剪贴板读取预览与 context 透传；
 * - 编辑器「插入宏」芯片、类型化变量配置与 commitMessage 提交；
 * - 版本历史抽屉（不可变快照列表、行级 Diff、Popconfirm 一键回滚）。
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
import PromptLibraryPopover from './PromptLibraryPopover';
import {
  extractMacroNames,
  extractPlaceholderNames,
  renderSnippetLocally,
  resolveSnippetVariables,
  validateSnippetRegexPattern,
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
    id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
    ownerUserId: 7,
    scope: 'private',
    title: '发布巡检 Playbook',
    description: '带类型化参数与上下文宏',
    content: '默认正文',
    variables: [],
    category: 'ops',
    tags: [],
    employeeId: null,
    slashCommand: '/release-check',
    usageCount: 1,
    isPinned: false,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe('类型化简写解析与上下文宏纯函数', () => {
  it('解析 select / number / date / boolean / textarea / pattern 简写并排除内置宏', () => {
    const content = [
      '日期={{CURRENT_DATE}} 操作人={{USER_NAME}} 剪贴板={{CLIPBOARD}}',
      '环境={{env | select:staging,prod | default=staging | required}}',
      '窗口={{hours | number:min=1:max=168 | default=24}}',
      '发布日={{releaseDate | date}}',
      '演练={{dryRun | boolean | default=true}}',
      '工单={{ticket | text:pattern=^INC-[0-9]+$ | required}}',
      '摘要={{summary | textarea}}',
    ].join('\n');

    expect(extractMacroNames(content)).toEqual([
      'CURRENT_DATE',
      'USER_NAME',
      'CLIPBOARD',
    ]);
    expect(extractPlaceholderNames(content)).toEqual([
      'env',
      'hours',
      'releaseDate',
      'dryRun',
      'ticket',
      'summary',
    ]);

    const resolved = resolveSnippetVariables({ content, variables: [] });
    expect(resolved.find((v) => v.name === 'env')).toMatchObject({
      type: 'select',
      options: ['staging', 'prod'],
      defaultValue: 'staging',
      required: true,
    });
    expect(resolved.find((v) => v.name === 'hours')).toMatchObject({
      type: 'number',
      min: 1,
      max: 168,
      defaultValue: '24',
    });
    expect(resolved.find((v) => v.name === 'ticket')).toMatchObject({
      type: 'text',
      pattern: '^INC-[0-9]+$',
      required: true,
    });
    expect(resolved.find((v) => v.name === 'dryRun')).toMatchObject({
      type: 'boolean',
      defaultValue: 'true',
    });
  });

  it('校验 ReDoS 嵌套量词与类型化取值边界，并按宏上下文单趟渲染', () => {
    expect(validateSnippetRegexPattern('^INC-[0-9]+$')).toBe(true);
    expect(validateSnippetRegexPattern('(a+)+$')).toBe(false);

    const content =
      '{{CURRENT_DATE}} {{USER_NAME}} {{env | select:staging,prod}} {{hours | number:min=1:max=168}} {{CLIPBOARD}}';
    const vars = resolveSnippetVariables({ content, variables: [] });

    const invalid = renderSnippetLocally(content, vars, {
      env: 'dev',
      hours: '999',
    });
    expect(invalid.validationErrors?.map((e) => e.name)).toEqual([
      'env',
      'hours',
    ]);

    const valid = renderSnippetLocally(
      content,
      vars,
      { env: 'prod', hours: '12' },
      {
        now: new Date('2026-12-26T08:00:00.000Z'),
        timezone: 'UTC',
        userName: 'alice',
        clipboard: 'ERR_TIMEOUT',
      },
    );
    expect(valid.validationErrors).toEqual([]);
    expect(valid.rendered).toBe('2026-12-26 alice prod 12 ERR_TIMEOUT');
  });
});

describe('PromptLibraryPopover 类型化控件 / 宏芯片 / 版本历史抽屉', () => {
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

  it('参数弹窗渲染类型化控件与上下文宏芯片条，支持读取剪贴板并透传 context 到 /render', async () => {
    const readTextMock = vi.fn().mockResolvedValue('Error: ECONNREFUSED 5432');
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { readText: readTextMock },
    });

    const snippet = makeSnippet({
      content: [
        '时间 {{CURRENT_DATE}} 操作人 {{USER_NAME}} 剪贴板 {{CLIPBOARD}}',
        '环境 {{env | select:staging,prod | default=staging}}',
        '时长 {{hours | number:min=1:max=168 | default=24}}',
        '日期 {{releaseDate | date | default=2026-12-31}}',
        '演练 {{dryRun | boolean | default=true}}',
        '备注 {{notes | textarea}}',
      ].join('\n'),
    });

    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [snippet],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.render).mockResolvedValue({
      rendered: 'RENDERED_OK',
      missingRequired: [],
      resolvedMacros: {
        CURRENT_DATE: '2026-12-26',
        USER_NAME: 'alice',
        CLIPBOARD: 'Error: ECONNREFUSED 5432',
      },
      validationErrors: [],
    });

    const onInsert = vi.fn();
    render(<PromptLibraryPopover onInsert={onInsert} />);

    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    expect(await screen.findByTestId('prompt-item-macros')).toBeTruthy();

    fireEvent.click(screen.getByTestId('workbench-prefs-library-item'));

    // 上下文宏芯片条显示且排除在手动输入之外
    expect(await screen.findByTestId('prompt-var-macros-strip')).toBeTruthy();
    expect(screen.getByTestId('prompt-var-macro-CURRENT_DATE')).toBeTruthy();
    expect(screen.getByTestId('prompt-var-macro-USER_NAME')).toBeTruthy();
    expect(screen.getByTestId('prompt-var-macro-CLIPBOARD')).toBeTruthy();
    expect(screen.queryByTestId('prompt-var-input-CURRENT_DATE')).toBeNull();
    expect(screen.queryByTestId('prompt-var-input-CLIPBOARD')).toBeNull();

    // 类型化控件存在（date / switch / textarea / select / number）
    const dateInput = screen.getByTestId(
      'prompt-var-input-releaseDate',
    ) as HTMLInputElement;
    expect(dateInput.type).toBe('date');
    expect(dateInput.value).toBe('2026-12-31');
    expect(screen.getByTestId('prompt-var-input-dryRun').getAttribute('role')).toBe(
      'switch',
    );
    expect(screen.getByTestId('prompt-var-input-notes').tagName).toBe(
      'TEXTAREA',
    );
    expect(screen.getByTestId('prompt-var-input-env')).toBeTruthy();
    expect(screen.getByTestId('prompt-var-input-hours')).toBeTruthy();

    // 点击读取剪贴板并展示预览
    fireEvent.click(screen.getByTestId('prompt-var-read-clipboard'));
    expect(await screen.findByTestId('prompt-var-clipboard-preview')).toBeTruthy();
    expect(readTextMock).toHaveBeenCalledTimes(1);

    // 提交渲染 -> 透传 context.clipboard
    fireEvent.click(screen.getByTestId('prompt-var-modal-submit'));
    await waitFor(() => {
      expect(promptSnippetsApi.render).toHaveBeenCalledWith(
        snippet.id,
        expect.objectContaining({
          values: expect.objectContaining({
            env: 'staging',
            hours: '24',
            releaseDate: '2026-12-31',
            dryRun: 'true',
          }),
          context: expect.objectContaining({
            clipboard: 'Error: ECONNREFUSED 5432',
          }),
        }),
        expect.anything(),
      );
    });
    expect(onInsert).toHaveBeenCalledWith('RENDERED_OK');
  });

  it('编辑器支持点击插入宏芯片、配置类型化变量与提交 commitMessage', async () => {
    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [],
      total: 0,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.getMacros).mockResolvedValue({
      macros: [
        {
          name: 'CURRENT_DATE',
          token: '{{CURRENT_DATE}}',
          source: 'system',
          optional: false,
          description: '当前日期',
          descriptionEn: 'Current date',
          example: '2026-12-26',
        },
        {
          name: 'CLIPBOARD',
          token: '{{CLIPBOARD}}',
          source: 'client',
          optional: true,
          description: '剪贴板',
          descriptionEn: 'Clipboard',
          example: 'log',
        },
      ],
      shorthandExamples: [],
      supportedVariableTypes: [
        'text',
        'textarea',
        'select',
        'number',
        'date',
        'boolean',
      ],
    });
    vi.mocked(promptSnippetsApi.create).mockResolvedValue(makeSnippet());

    render(<PromptLibraryPopover onInsert={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));
    fireEvent.click(await screen.findByTestId('workbench-prefs-library-add'));

    fireEvent.change(screen.getByLabelText('标题'), {
      target: { value: '变更检查单' },
    });
    fireEvent.change(screen.getByLabelText('内容'), {
      target: { value: '检查 {{env | select:staging,prod}} 发布' },
    });

    // 点击插入 {{CURRENT_DATE}} 宏芯片
    fireEvent.click(
      await screen.findByTestId('prompt-editor-macro-insert-CURRENT_DATE'),
    );
    expect(
      await screen.findByTestId('prompt-editor-macro-chip'),
    ).toBeTruthy();

    // 检测到内联 select 选项并允许补充 commitMessage
    const optionsInput = (await screen.findByTestId(
      'prompt-editor-var-options-env',
    )) as HTMLInputElement;
    expect(optionsInput.value).toBe('staging, prod');

    fireEvent.change(screen.getByTestId('prompt-editor-commit-message'), {
      target: { value: '初始化变更检查单 v1' },
    });

    fireEvent.click(screen.getByTestId('workbench-prefs-library-save'));

    await waitFor(() => {
      expect(promptSnippetsApi.create).toHaveBeenCalledWith(
        expect.objectContaining({
          title: '变更检查单',
          commitMessage: '初始化变更检查单 v1',
          variables: [
            expect.objectContaining({
              name: 'env',
              type: 'select',
              options: ['staging', 'prod'],
            }),
          ],
        }),
        expect.anything(),
      );
    });
  });

  it('版本历史抽屉展示不可变版本、行级 Diff，并支持 Popconfirm 一键回滚', async () => {
    const snippet = makeSnippet({ title: '上线核对', content: 'v2 正文' });
    const restoredSnippet = makeSnippet({
      title: '上线核对',
      content: 'v1 正文',
    });

    vi.mocked(promptSnippetsApi.list).mockResolvedValue({
      items: [snippet],
      total: 1,
      page: 1,
      pageSize: 100,
    });
    vi.mocked(promptSnippetsApi.listVersions)
      .mockResolvedValueOnce({
        snippetId: snippet.id,
        latestVersion: 2,
        total: 2,
        page: 1,
        pageSize: 50,
        items: [
          {
            id: 'ver-2',
            snippetId: snippet.id,
            version: 2,
            title: '上线核对',
            content: 'v2 正文',
            variables: [],
            slashCommand: '/release-check',
            commitMessage: '更新检查项',
            authorUserId: 7,
            createdAt: NOW,
          },
          {
            id: 'ver-1',
            snippetId: snippet.id,
            version: 1,
            title: '上线核对',
            content: 'v1 正文',
            variables: [],
            slashCommand: '/release-check',
            commitMessage: '初始版本',
            authorUserId: 7,
            createdAt: NOW,
          },
        ],
      })
      .mockResolvedValueOnce({
        snippetId: snippet.id,
        latestVersion: 3,
        total: 3,
        page: 1,
        pageSize: 50,
        items: [
          {
            id: 'ver-3',
            snippetId: snippet.id,
            version: 3,
            title: '上线核对',
            content: 'v1 正文',
            variables: [],
            slashCommand: '/release-check',
            commitMessage: 'Restored from v1: 回退误改',
            authorUserId: 7,
            createdAt: NOW,
          },
        ],
      });

    vi.mocked(promptSnippetsApi.diffVersion).mockResolvedValue({
      snippetId: snippet.id,
      compareTo: 'previous',
      hasChanges: true,
      from: {
        label: 'v1',
        version: 1,
        title: '上线核对',
        slashCommand: '/release-check',
        variables: [],
        createdAt: NOW,
      },
      to: {
        label: 'v2',
        version: 2,
        title: '上线核对',
        slashCommand: '/release-check',
        variables: [],
        createdAt: NOW,
      },
      titleChanged: false,
      slashCommandChanged: false,
      variablesChanged: false,
      stats: { added: 1, removed: 1, unchanged: 0 },
      lines: [
        { kind: 'remove', content: 'v1 正文', oldLineNumber: 1, newLineNumber: null },
        { kind: 'add', content: 'v2 正文', oldLineNumber: null, newLineNumber: 1 },
      ],
      unifiedDiff: '-v1 正文\n+v2 正文',
    });

    vi.mocked(promptSnippetsApi.restoreVersion).mockResolvedValue({
      snippet: restoredSnippet,
      restoredFromVersion: 1,
      newVersion: 3,
      version: {
        id: 'ver-3',
        snippetId: snippet.id,
        version: 3,
        title: '上线核对',
        content: 'v1 正文',
        variables: [],
        slashCommand: '/release-check',
        commitMessage: 'Restored from v1: 回退误改',
        authorUserId: 7,
        createdAt: NOW,
      },
    });

    render(<PromptLibraryPopover onInsert={vi.fn()} />);
    fireEvent.click(screen.getByTestId('workbench-prefs-library-button'));

    // 从列表行点击「版本历史」按钮
    fireEvent.click(
      await screen.findByTestId('workbench-prefs-library-history'),
    );

    expect(await screen.findByTestId('prompt-version-drawer')).toBeTruthy();
    expect(await screen.findByTestId('prompt-version-diff-lines')).toBeTruthy();

    // 切换到历史版本 v1 -> 回滚按钮变为可点击
    fireEvent.click(screen.getByTestId('prompt-version-item-1'));
    const noteInput = await screen.findByTestId('prompt-version-restore-note');
    fireEvent.change(noteInput, { target: { value: '回退误改' } });

    // 点击回滚按钮并在 Popconfirm 中确认
    fireEvent.click(screen.getByTestId('prompt-version-restore-btn'));
    const confirmBtn = await screen.findByRole('button', { name: '确认回滚' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(promptSnippetsApi.restoreVersion).toHaveBeenCalledWith(
        snippet.id,
        1,
        '回退误改',
        expect.anything(),
      );
    });
  });
});
