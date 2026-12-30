import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import NotificationTemplatesPage from '../NotificationTemplatesPage';
import {
  NOTIFICATION_TEMPLATE_CHANNELS,
  NOTIFICATION_TEMPLATE_FORMATS,
  notificationTemplatesApi,
  type NotificationTemplateListResponse,
  type NotificationTemplateView,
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

function builtin(
  eventType: string,
  titleTemplate: string,
  bodyTemplate: string,
): NotificationTemplateView {
  return {
    id: null,
    eventType,
    channel: 'all',
    name: `${eventType} default`,
    titleTemplate,
    bodyTemplate,
    format: 'markdown',
    enabled: true,
    isDefault: true,
    source: 'builtin',
    hasBuiltinDefault: true,
    titleTemplateEn: titleTemplate,
    bodyTemplateEn: bodyTemplate,
    updatedBy: null,
    createdAt: null,
    updatedAt: null,
  };
}

function makeFixture(): NotificationTemplateListResponse {
  return {
    items: [
      builtin('task.failed', '[告警] {{taskName}}', '失败正文'),
      builtin('task.succeeded', '[完成] {{taskName}}', '成功正文'),
    ],
    channels: [...NOTIFICATION_TEMPLATE_CHANNELS],
    formats: [...NOTIFICATION_TEMPLATE_FORMATS],
    eventCatalog: [
      {
        eventType: 'task.failed',
        label: '任务执行失败',
        labelEn: 'Task Failed',
        description: 'task failed description',
        descriptionEn: 'task failed description',
        defaultFormat: 'markdown',
        variables: [],
      },
      {
        eventType: 'task.succeeded',
        label: '任务执行成功',
        labelEn: 'Task Succeeded',
        description: 'task succeeded description',
        descriptionEn: 'task succeeded description',
        defaultFormat: 'markdown',
        variables: [],
      },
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

const MODAL_TITLE = '当前模板有未保存的修改';
const DISCARD_BUTTON = '放弃并切换';
const STAY_BUTTON = '留在当前页';

async function openDirtySwitchModal() {
  const titleInput = (await screen.findByTestId(
    'nt-input-title',
  )) as HTMLInputElement;
  fireEvent.change(titleInput, { target: { value: 'unsaved draft title' } });
  const targetEvent = await screen.findByTestId('nt-event-item-task.succeeded');
  fireEvent.click(targetEvent);
  await screen.findByText(MODAL_TITLE);
  return titleInput;
}

describe('NotificationTemplatesPage unsaved guard (R102-P2)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('zh');
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' },
      token: 'tok',
    });
    mockedApi.list.mockResolvedValue(makeFixture());
    mockedApi.preview.mockResolvedValue({
      eventType: 'task.failed',
      channel: 'all',
      format: 'markdown',
      title: 'preview',
      body: 'preview',
      missingVariables: [],
      unknownVariables: [],
      referencedVariables: [],
      valid: true,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it('intercepts switching and prompts when there are unsaved edits; stay keeps the draft', async () => {
    renderPage();
    const titleInput = await openDirtySwitchModal();

    expect(
      screen.getByTestId('nt-event-item-task.failed').getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByTestId('nt-event-item-task.succeeded').getAttribute('aria-pressed'),
    ).toBe('false');

    fireEvent.click(screen.getByRole('button', { name: STAY_BUTTON }));
    expect(titleInput.value).toBe('unsaved draft title');
    expect(
      screen.getByTestId('nt-event-item-task.failed').getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      screen.getByTestId('nt-event-item-task.succeeded').getAttribute('aria-pressed'),
    ).toBe('false');
    // 弹窗已关闭：jsdom 无动画完成事件，antd Modal 保留 DOM 并打上 leave 类。
    expect(document.querySelector('.ant-modal')?.className ?? '').toContain(
      'ant-zoom-leave',
    );
  });

  it('executes the switch only after explicit confirmation', async () => {
    renderPage();
    await openDirtySwitchModal();
    expect(screen.getByRole('button', { name: DISCARD_BUTTON })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: DISCARD_BUTTON }));

    await waitFor(() => {
      expect(
        screen.getByTestId('nt-event-item-task.succeeded').getAttribute('aria-pressed'),
      ).toBe('true');
    });
    const titleInput = screen.getByTestId('nt-input-title') as HTMLInputElement;
    expect(titleInput.value).toBe('[完成] {{taskName}}');
  });

  it('switches immediately without a modal when there are no unsaved edits', async () => {
    renderPage();
    await screen.findByTestId('nt-editor');

    fireEvent.click(await screen.findByTestId('nt-event-item-task.succeeded'));

    await waitFor(() => {
      expect(
        screen.getByTestId('nt-event-item-task.succeeded').getAttribute('aria-pressed'),
      ).toBe('true');
    });
    expect(screen.queryByText(MODAL_TITLE)).toBeNull();
    expect((screen.getByTestId('nt-input-title') as HTMLInputElement).value).toBe(
      '[完成] {{taskName}}',
    );
  });

  it('fails closed when the draft changes while the confirmation dialog is open', async () => {
    renderPage();
    const titleInput = await openDirtySwitchModal();

    // 确认期间发生并发编辑（如后台恢复/程序化改写）：修订号递增，快照失效。
    const bodyInput = screen.getByTestId('nt-input-body') as HTMLTextAreaElement;
    fireEvent.change(bodyInput, { target: { value: 'concurrent edit while modal open' } });

    fireEvent.click(screen.getByRole('button', { name: DISCARD_BUTTON }));

    await waitFor(() => {
      expect(screen.getByText(MODAL_TITLE)).toBeTruthy();
    });
    // assertUnchanged 失败：不清理未保存编辑、不切换目标。
    expect(
      screen.getByTestId('nt-event-item-task.failed').getAttribute('aria-pressed'),
    ).toBe('true');
    expect(titleInput.value).toBe('unsaved draft title');
    expect(bodyInput.value).toBe('concurrent edit while modal open');

    // 再次显式确认（快照已刷新为最新状态）后才执行切换。
    fireEvent.click(screen.getByRole('button', { name: DISCARD_BUTTON }));
    await waitFor(() => {
      expect(
        screen.getByTestId('nt-event-item-task.succeeded').getAttribute('aria-pressed'),
      ).toBe('true');
    });
  });
});
