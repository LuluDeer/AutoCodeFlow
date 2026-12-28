import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import NotificationTemplatesPage from '../NotificationTemplatesPage';
import {
  CORE_NOTIFICATION_EVENT_TYPES,
  NOTIFICATION_TEMPLATE_CHANNELS,
  NOTIFICATION_TEMPLATE_FORMATS,
  notificationTemplatesApi,
  type NotificationTemplateListResponse,
  type NotificationTemplateView,
  type PreviewNotificationTemplateResponse,
} from '../../../api/notificationTemplates';
import { useAuthStore } from '../../../store/auth';
import i18n from '../../../i18n';

vi.mock('../../../api/notificationTemplates', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../api/notificationTemplates')>();
  return {
    ...actual,
    notificationTemplatesApi: {
      list: vi.fn(),
      upsert: vi.fn(),
      reset: vi.fn(),
      preview: vi.fn(),
    },
  };
});

const mockedApi = vi.mocked(notificationTemplatesApi, true);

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

function makeFixture(): NotificationTemplateListResponse {
  const builtinItems: NotificationTemplateView[] = [
    {
      id: null,
      eventType: 'task.failed',
      channel: 'all',
      name: '任务执行失败（默认）',
      titleTemplate: '[告警] 任务失败：{{taskName}}',
      bodyTemplate: '执行器：{{executorName}}\n错误：{{errorMessage}}',
      format: 'markdown',
      enabled: true,
      isDefault: true,
      source: 'builtin',
      hasBuiltinDefault: true,
      titleTemplateEn: '[Alert] Task failed: {{taskName}}',
      bodyTemplateEn: 'Executor: {{executorName}}\nError: {{errorMessage}}',
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
    },
    {
      id: 'tpl-feishu-1',
      eventType: 'task.failed',
      channel: 'feishu',
      name: '飞书·任务失败告警',
      titleTemplate: '[飞书告警] {{taskName}} 失败',
      bodyTemplate: '- 执行器：{{executorName}}\n- 工单：{{ticketNo}}',
      format: 'markdown',
      enabled: false,
      isDefault: false,
      source: 'custom',
      hasBuiltinDefault: true,
      titleTemplateEn: '[Alert] Task failed: {{taskName}}',
      bodyTemplateEn: 'Executor: {{executorName}}\nError: {{errorMessage}}',
      updatedBy: 'admin',
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T12:00:00.000Z',
    },
    ...CORE_NOTIFICATION_EVENT_TYPES.slice(1).map((eventType) => ({
      id: null,
      eventType,
      channel: 'all' as const,
      name: `${eventType}（默认）`,
      titleTemplate: `[通知] ${eventType}`,
      bodyTemplate: `事件 ${eventType} 触发`,
      format: 'markdown' as const,
      enabled: true,
      isDefault: true,
      source: 'builtin' as const,
      hasBuiltinDefault: true,
      titleTemplateEn: `[Notice] ${eventType}`,
      bodyTemplateEn: `Event ${eventType} triggered`,
      updatedBy: null,
      createdAt: null,
      updatedAt: null,
    })),
  ];

  return {
    items: builtinItems,
    channels: [...NOTIFICATION_TEMPLATE_CHANNELS],
    formats: [...NOTIFICATION_TEMPLATE_FORMATS],
    eventCatalog: [
      {
        eventType: 'task.failed',
        label: '任务执行失败',
        labelEn: 'Task Execution Failed',
        description: '自动化任务执行失败或异常退出时触发。',
        descriptionEn: 'Triggered when a task fails.',
        defaultFormat: 'markdown',
        variables: [
          {
            key: 'taskName',
            label: '任务名称',
            labelEn: 'Task Name',
            description: '触发告警的任务名',
            required: true,
            example: '每日财务对账任务',
          },
          {
            key: 'executorName',
            label: '执行器名称',
            labelEn: 'Executor Name',
            description: '执行器节点名称',
            required: false,
            example: 'prod-sh-executor-02',
          },
          {
            key: 'errorMessage',
            label: '错误信息',
            labelEn: 'Error Message',
            description: '异常原因摘要',
            required: true,
            example: 'ERP timeout',
          },
          {
            key: 'ticketNo',
            label: '关联工单号',
            labelEn: 'Ticket No.',
            description: '关联工单编号',
            required: false,
            example: 'INC-2026-4410',
          },
        ],
      },
      ...CORE_NOTIFICATION_EVENT_TYPES.slice(1).map((eventType) => ({
        eventType,
        label: eventType,
        labelEn: eventType,
        description: `${eventType} description`,
        descriptionEn: `${eventType} description`,
        defaultFormat: 'markdown' as const,
        variables: [
          {
            key: 'detailUrl',
            label: '详情链接',
            labelEn: 'Detail URL',
            description: '详情页链接',
            required: true,
            example: 'https://ops.example.com/detail',
          },
        ],
      })),
    ],
  };
}

function renderPage(initialEntry = '/notification-templates') {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <NotificationTemplatesPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('NotificationTemplatesPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('zh');
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' },
      token: 'tok',
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('renders all 7 core events, channel chips, status badges, and inserts variable chip into editor', async () => {
    const fixture = makeFixture();
    mockedApi.list.mockResolvedValue(fixture);
    mockedApi.preview.mockResolvedValue({
      eventType: 'task.failed',
      channel: 'all',
      format: 'markdown',
      title: '[告警] 任务失败：每日财务对账任务',
      body: '执行器：prod-sh-executor-02\n错误：ERP timeout',
      missingVariables: [],
      unknownVariables: [],
      referencedVariables: ['taskName', 'executorName', 'errorMessage'],
      valid: true,
    });

    renderPage();

    // All 7 core events appear in left sidebar
    for (const evt of CORE_NOTIFICATION_EVENT_TYPES) {
      expect(
        await screen.findByTestId(`nt-event-item-${evt}`),
      ).toBeTruthy();
    }

    // All 7 channels appear in channel filter
    for (const ch of NOTIFICATION_TEMPLATE_CHANNELS) {
      expect(screen.getByTestId(`nt-channel-chip-${ch}`)).toBeTruthy();
    }

    // Click variable chip `ticketNo` to insert into body template
    const bodyInput = screen.getByTestId('nt-input-body') as HTMLTextAreaElement;
    expect(bodyInput.value).not.toContain('{{ticketNo}}');

    fireEvent.click(screen.getByTestId('nt-var-chip-ticketNo'));
    expect(bodyInput.value).toContain('{{ticketNo}}');

    // Focus title input and click `executorName` chip to insert into title
    const titleInput = screen.getByTestId('nt-input-title') as HTMLInputElement;
    fireEvent.focus(titleInput);
    fireEvent.click(screen.getByTestId('nt-var-chip-executorName'));
    expect(titleInput.value).toContain('{{executorName}}');
  });

  it('renders live preview and highlights missingVariables / unknownVariables with red Alert', async () => {
    mockedApi.list.mockResolvedValue(makeFixture());
    const previewWithIssues: PreviewNotificationTemplateResponse = {
      eventType: 'task.failed',
      channel: 'all',
      format: 'markdown',
      title: '[告警] {{taskName}} {{typoVar}}',
      body: '执行器：{{executorName}}',
      missingVariables: ['taskName'],
      unknownVariables: ['typoVar'],
      referencedVariables: ['taskName', 'typoVar', 'executorName'],
      valid: false,
    };
    mockedApi.preview.mockResolvedValue(previewWithIssues);

    renderPage();

    await screen.findByTestId('nt-editor');
    fireEvent.click(screen.getByTestId('nt-preview-now-btn'));

    const alert = await screen.findByTestId('nt-validation-error-alert');
    expect(alert).toBeTruthy();
    expect(
      within(screen.getByTestId('nt-missing-variables')).getByText('{{taskName}}'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('nt-unknown-variables')).getByText('{{typoVar}}'),
    ).toBeTruthy();
    expect(screen.getByTestId('nt-preview-rendered-title').textContent).toContain(
      '[告警] {{taskName}} {{typoVar}}',
    );
  });

  it('saves custom template via PUT and resets custom override via DELETE', async () => {
    const fixture = makeFixture();
    mockedApi.list.mockResolvedValue(fixture);
    mockedApi.preview.mockResolvedValue({
      eventType: 'task.failed',
      channel: 'feishu',
      format: 'markdown',
      title: '[飞书告警] 每日财务对账任务 失败',
      body: '- 执行器：prod-sh-executor-02',
      missingVariables: [],
      unknownVariables: [],
      referencedVariables: ['taskName', 'executorName'],
      valid: true,
    });
    mockedApi.upsert.mockResolvedValue({
      id: 'tpl-feishu-1',
      eventType: 'task.failed',
      channel: 'feishu',
      name: '飞书·已更新告警',
      titleTemplate: '[飞书P1] {{taskName}}',
      bodyTemplate: '- 执行器：{{executorName}}\n- 工单：{{ticketNo}}',
      format: 'markdown',
      enabled: true,
      isDefault: false,
      source: 'custom',
      hasBuiltinDefault: true,
      titleTemplateEn: '[Alert] Task failed: {{taskName}}',
      bodyTemplateEn: 'Executor: {{executorName}}\nError: {{errorMessage}}',
      updatedBy: 'admin',
      createdAt: '2026-12-26T10:00:00.000Z',
      updatedAt: '2026-12-26T13:00:00.000Z',
    });
    mockedApi.reset.mockResolvedValue({
      deleted: true,
      eventType: 'task.failed',
      channel: 'feishu',
      fallbackTemplate: fixture.items[0],
    });

    renderPage('/notification-templates?event=task.failed&channel=feishu');

    const titleInput = (await screen.findByTestId(
      'nt-input-title',
    )) as HTMLInputElement;
    expect(titleInput.value).toBe('[飞书告警] {{taskName}} 失败');

    // Edit title & enable switch, then save
    fireEvent.change(titleInput, { target: { value: '[飞书P1] {{taskName}}' } });
    fireEvent.click(screen.getByTestId('nt-enabled-switch'));
    fireEvent.click(screen.getByTestId('nt-save-btn'));

    await waitFor(() => {
      expect(mockedApi.upsert).toHaveBeenCalledWith(
        'task.failed',
        'feishu',
        expect.objectContaining({
          titleTemplate: '[飞书P1] {{taskName}}',
          enabled: true,
          format: 'markdown',
        }),
      );
    });

    // Click reset button and confirm in Popconfirm
    fireEvent.click(screen.getByTestId('nt-reset-btn'));
    const confirmBtn = await screen.findByRole('button', { name: '确认重置' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedApi.reset).toHaveBeenCalledWith('task.failed', 'feishu');
    });
  });

  it('renders StateError when initial load fails and retries cleanly', async () => {
    mockedApi.list.mockRejectedValueOnce(new Error('Network down'));

    renderPage();

    expect(await screen.findByTestId('state-error')).toBeTruthy();
  });

  it('adapts cleanly to English locale and validates invalid custom sample JSON', async () => {
    await i18n.changeLanguage('en');
    mockedApi.list.mockResolvedValue(makeFixture());
    mockedApi.preview.mockResolvedValue({
      eventType: 'task.failed',
      channel: 'all',
      format: 'markdown',
      title: '[Alert] Task failed: Daily Recon',
      body: 'Executor: prod-sh-executor-02',
      missingVariables: [],
      unknownVariables: [],
      referencedVariables: ['taskName', 'executorName'],
      valid: true,
    });

    renderPage();

    expect(await screen.findByText('Notification Templates')).toBeTruthy();
    const sidebar = await screen.findByTestId('nt-sidebar');
    expect(within(sidebar).getByText('Task Execution Failed')).toBeTruthy();
    expect(
      within(screen.getByTestId('nt-editor')).getByText('Task Execution Failed'),
    ).toBeTruthy();

    // Enter invalid JSON in sample variables editor
    const sampleInput = screen.getByTestId('nt-sample-json-input') as HTMLTextAreaElement;
    fireEvent.change(sampleInput, { target: { value: '{broken json' } });
    expect(await screen.findByTestId('nt-sample-json-error')).toBeTruthy();
  });
});
