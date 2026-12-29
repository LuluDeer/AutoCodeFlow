// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import {
  createSavedView,
  listSavedViews,
  updateSavedView,
} from '../../api/savedViews';
import { DEFAULT_PROJECT_ID } from '../../constants/project';
import { setLanguage } from '../../i18n';
import { parseSharedExecutionViewLink } from '../../pages/executions/sharedExecutionViewLink';
import { useAuthStore } from '../../store/auth';
import { message } from '../../utils/toast';
import { StepTagPopover } from '../workbench/StepTagPopover';
import { ServerSavedViewsBar } from './ServerSavedViewsBar';
import {
  normalizeSavedViewSurface,
  resolveStepSeq,
  validateStepTagInput,
  type AgentStepTagDto,
  type SavedFilterViewDto,
} from './savedViewsTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);
const mockedPatch = vi.mocked(client.patch);
const mockedPut = vi.mocked(client.put);
const mockedDelete = vi.mocked(client.delete);

const SESSION_A = 'aaaa1111-1111-4111-8111-111111111111';
const SESSION_B = 'bbbb2222-2222-4222-8222-222222222222';
const PROJECT_UUID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

function stubBrowserApis() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
  if (typeof window.ResizeObserver === 'undefined') {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

function renderWithTheme(ui: ReactElement, dark = false) {
  return render(
    <ConfigProvider
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
      }}
    >
      {ui}
    </ConfigProvider>,
  );
}

function makeView(overrides: Partial<SavedFilterViewDto> = {}): SavedFilterViewDto {
  return {
    id: 'view-1',
    ownerUserId: 1,
    projectId: null,
    scope: 'private',
    surface: 'executions',
    name: 'Failed Last 24h',
    icon: null,
    filtersJson: { statuses: ['failed'], search: 'timeout' },
    sortJson: null,
    pinned: true,
    sortOrder: 0,
    createdAt: '2026-12-27T01:00:00.000Z',
    updatedAt: '2026-12-27T02:00:00.000Z',
    ...overrides,
  };
}

function makeStepTag(overrides: Partial<AgentStepTagDto> = {}): AgentStepTagDto {
  return {
    id: 'tag-1',
    sessionId: SESSION_A,
    stepSeq: 3,
    userId: 1,
    tag: 'needs-review',
    color: 'orange',
    note: 'Retry loop exceeded 3 attempts',
    createdAt: '2026-12-27T02:10:00.000Z',
    ...overrides,
  };
}

beforeAll(() => {
  stubBrowserApis();
});

beforeEach(async () => {
  vi.resetAllMocks();
  useAuthStore.setState({
    user: { id: 1, username: 'ops-engineer', role: 'admin' },
  });
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('savedViewsTypes helpers', () => {
  it('normalizes console scope aliases to strict backend surfaces', () => {
    expect(normalizeSavedViewSurface('executions')).toBe('executions');
    expect(normalizeSavedViewSurface('approvals')).toBe('approvals');
    expect(normalizeSavedViewSurface('sessions')).toBe('workbench_sessions');
    expect(normalizeSavedViewSurface('sops')).toBe('tasks');
    expect(normalizeSavedViewSurface('agent_sessions')).toBe('agent_sessions');
    expect(normalizeSavedViewSurface('custom-unknown')).toBe('executions');
  });

  it('resolves integer stepSeq from numbers and stepId strings', () => {
    expect(resolveStepSeq(4, 'step-1')).toBe(4);
    expect(resolveStepSeq(undefined, 7)).toBe(7);
    expect(resolveStepSeq(undefined, '12')).toBe(12);
    expect(resolveStepSeq(undefined, 'step-9')).toBe(9);
    expect(resolveStepSeq(undefined, 0)).toBeNull();
    expect(resolveStepSeq(undefined, 'invalid')).toBeNull();
  });

  it('validates step evidence tag name, characters, color, and note length', () => {
    expect(validateStepTagInput('')).toEqual({ ok: false, reason: 'empty' });
    expect(validateStepTagInput('bad/tag')).toEqual({ ok: false, reason: 'invalidChars' });
    expect(validateStepTagInput('ok-tag', 'not valid!')).toEqual({
      ok: false,
      reason: 'invalidColor',
    });
    expect(validateStepTagInput('ok-tag', 'blue', 'x'.repeat(301))).toEqual({
      ok: false,
      reason: 'noteTooLong',
    });
    expect(validateStepTagInput('  root-cause  ', 'red', '  DB lock  ')).toEqual({
      ok: true,
      normalizedTag: 'root-cause',
      normalizedColor: 'red',
      normalizedNote: 'DB lock',
    });
  });

  it('normalizes default projectId to DEFAULT_PROJECT_ID and strips non-UUID projectId in savedViews API', async () => {
    mockedGet.mockResolvedValue({ items: [], total: 0 });
    mockedPost.mockResolvedValue(makeView());
    mockedPatch.mockResolvedValue(makeView());

    await listSavedViews({ surface: 'executions', projectId: 'default' });
    expect(mockedGet).toHaveBeenLastCalledWith('/saved-views', {
      params: { surface: 'executions', projectId: DEFAULT_PROJECT_ID },
      signal: undefined,
    });

    await listSavedViews({ surface: 'executions', projectId: 'not-a-uuid' });
    expect(mockedGet).toHaveBeenLastCalledWith('/saved-views', {
      params: { surface: 'executions' },
      signal: undefined,
    });

    await createSavedView({
      surface: 'executions',
      name: 'Default Project View',
      projectId: 'default',
    });
    expect(mockedPost).toHaveBeenLastCalledWith(
      '/saved-views',
      expect.objectContaining({ projectId: DEFAULT_PROJECT_ID }),
    );

    await createSavedView({
      surface: 'executions',
      name: 'Invalid Project View',
      projectId: 'proj-9',
    });
    expect(mockedPost).toHaveBeenLastCalledWith(
      '/saved-views',
      expect.objectContaining({ projectId: null }),
    );

    await updateSavedView('view-1', { projectId: 'default' });
    expect(mockedPatch).toHaveBeenLastCalledWith('/saved-views/view-1', {
      projectId: DEFAULT_PROJECT_ID,
    });

    await updateSavedView('view-1', { projectId: 'bad-id' });
    expect(mockedPatch).toHaveBeenLastCalledWith('/saved-views/view-1', {
      projectId: null,
    });
  });
});

describe('ServerSavedViewsBar', () => {
  it('loads pinned private & team views, supports Mine/Team filter, and applies filters on click', async () => {
    const privatePinned = makeView({
      id: 'v-priv',
      scope: 'private',
      name: 'My Timeouts',
      filtersJson: { statuses: ['timeout'] },
      pinned: true,
    });
    const teamPinned = makeView({
      id: 'v-team',
      scope: 'team',
      name: 'Prod Escalations',
      filtersJson: { statuses: ['failed'], runtime: 'docker' },
      pinned: true,
    });
    const teamUnpinned = makeView({
      id: 'v-unpinned',
      scope: 'team',
      name: 'Archived Triage',
      pinned: false,
    });

    mockedGet.mockResolvedValueOnce({
      items: [privatePinned, teamPinned, teamUnpinned],
      total: 3,
    });

    const onApplyFilters = vi.fn();
    renderWithTheme(
      <ServerSavedViewsBar
        scope="executions"
        currentFilters={{ statuses: ['failed'] }}
        onApplyFilters={onApplyFilters}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('server-saved-view-pill-v-priv')).toBeTruthy();
      expect(screen.getByTestId('server-saved-view-pill-v-team')).toBeTruthy();
    });

    // Verified backend query contract
    expect(mockedGet).toHaveBeenCalledWith(
      '/saved-views',
      expect.objectContaining({
        params: { surface: 'executions' },
      }),
    );

    // Unpinned view goes to "More (1)"
    expect(screen.queryByTestId('server-saved-view-pill-v-unpinned')).toBeNull();
    expect(screen.getByTestId('server-saved-views-more-trigger').textContent).toContain('More (1)');

    // Filter to Team only
    fireEvent.click(screen.getByTestId('server-saved-views-scope-team'));
    expect(screen.queryByTestId('server-saved-view-pill-v-priv')).toBeNull();
    expect(screen.getByTestId('server-saved-view-pill-v-team')).toBeTruthy();

    // Filter back to All and apply Team view
    fireEvent.click(screen.getByTestId('server-saved-views-scope-all'));
    fireEvent.click(screen.getByTestId('server-saved-view-apply-v-team'));

    expect(onApplyFilters).toHaveBeenCalledWith(
      { statuses: ['failed'], runtime: 'docker' },
      teamPinned,
    );
    expect(
      screen.getByTestId('server-saved-view-apply-v-team').getAttribute('aria-pressed'),
    ).toBe('true');
  });

  it('toggles pin via PATCH /saved-views/:id and deletes via DELETE /saved-views/:id', async () => {
    const viewA = makeView({ id: 'v-a', name: 'Pinned A', pinned: true });
    const viewB = makeView({ id: 'v-b', name: 'Pinned B', pinned: true });

    mockedGet.mockResolvedValueOnce({ items: [viewA, viewB], total: 2 });
    mockedPatch.mockResolvedValueOnce({ ...viewA, pinned: false });
    mockedDelete.mockResolvedValueOnce({ deleted: true, id: 'v-b' });

    renderWithTheme(
      <ServerSavedViewsBar
        scope="approvals"
        currentFilters={{}}
        onApplyFilters={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('server-saved-view-pill-v-a')).toBeTruthy();
    });

    // Unpin viewA
    fireEvent.click(screen.getByTestId('server-saved-view-pin-v-a'));
    await waitFor(() => {
      expect(mockedPatch).toHaveBeenCalledWith('/saved-views/v-a', { pinned: false });
      expect(screen.queryByTestId('server-saved-view-pill-v-a')).toBeNull();
    });
    expect(screen.getByTestId('server-saved-views-more-trigger').textContent).toContain('More (1)');

    // Delete viewB via Popconfirm
    fireEvent.click(screen.getByTestId('server-saved-view-delete-v-b'));
    const confirmBtn = await screen.findByRole('button', { name: 'Delete' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedDelete).toHaveBeenCalledWith('/saved-views/v-b');
      expect(screen.queryByTestId('server-saved-view-pill-v-b')).toBeNull();
    });
    expect(message.success).toHaveBeenCalled();
  });

  it('saves a new team pinned view via Save Current View popover and maps sessions alias', async () => {
    mockedGet.mockResolvedValueOnce({ items: [], total: 0 });
    const createdView = makeView({
      id: 'v-new',
      scope: 'team',
      surface: 'workbench_sessions',
      name: 'On-Call Triage',
      filtersJson: { status: 'running', q: 'deploy' },
      pinned: true,
    });
    mockedPost.mockResolvedValueOnce(createdView);

    renderWithTheme(
      <ServerSavedViewsBar
        scope="sessions"
        projectId={PROJECT_UUID}
        currentFilters={{ status: 'running', q: 'deploy' }}
        onApplyFilters={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('server-saved-views-empty')).toBeTruthy();
    });

    // Open Save View popover
    fireEvent.click(screen.getByTestId('server-saved-views-save-trigger'));
    await screen.findByTestId('server-saved-views-save-popover');

    // Empty name validation
    fireEvent.click(screen.getByTestId('server-saved-views-save-submit'));
    expect(screen.getByTestId('server-saved-views-form-error').textContent).toContain(
      'Enter a view name',
    );
    expect(mockedPost).not.toHaveBeenCalled();

    // Fill name & switch visibility to Team
    fireEvent.change(screen.getByTestId('server-saved-views-name-input'), {
      target: { value: 'On-Call Triage' },
    });
    fireEvent.click(screen.getByTestId('server-saved-views-vis-team'));
    fireEvent.click(screen.getByTestId('server-saved-views-save-submit'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith('/saved-views', {
        surface: 'workbench_sessions',
        projectId: PROJECT_UUID,
        name: 'On-Call Triage',
        scope: 'team',
        filtersJson: { status: 'running', q: 'deploy' },
        sortJson: null,
        pinned: true,
      });
      expect(screen.getByTestId('server-saved-view-pill-v-new')).toBeTruthy();
    });
  });

  it('renders graceful inline error with retry when list request fails', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('Network down'))
      .mockResolvedValueOnce({ items: [makeView({ id: 'v-ok', name: 'Recovered' })], total: 1 });

    renderWithTheme(
      <ServerSavedViewsBar
        scope="executions"
        currentFilters={{}}
        onApplyFilters={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('server-saved-views-error')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('server-saved-views-retry'));
    await waitFor(() => {
      expect(screen.getByTestId('server-saved-view-pill-v-ok')).toBeTruthy();
    });
  });
});

describe('ServerSavedViewsBar copyable team execution views', () => {
  const viewId = '926f523d-49b4-47d8-a166-01b61dab8144';
  const otherProject = '3de9abe2-932b-4cdc-a211-2f12c9b212bf';
  const makeTeamView = (changes: Partial<SavedFilterViewDto> = {}) => makeView({
    id: viewId, projectId: PROJECT_UUID, scope: 'team', name: 'Shift handoff',
    filtersJson: { q: 'saved-filter-value', executor: '', status: 'failed', page: 2, pageSize: 20 },
    ...changes,
  });
  const visibleCopyButton = (id: string) => `server-saved-view-copy-link-${id}`;

  function clipboardStubs({ rejected = false } = {}) {
    const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
    const execCommand = Object.getOwnPropertyDescriptor(document, 'execCommand');
    const writeText = vi.fn<(text: string) => Promise<void>>();
    if (rejected) writeText.mockRejectedValue(new DOMException('Clipboard denied', 'NotAllowedError'));
    else writeText.mockResolvedValue(undefined);
    const fallback = vi.fn(() => false);
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    Object.defineProperty(document, 'execCommand', { configurable: true, value: fallback });
    return {
      writeText,
      fallback,
      restore() {
        if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
        else Reflect.deleteProperty(navigator, 'clipboard');
        if (execCommand) Object.defineProperty(document, 'execCommand', execCommand);
        else Reflect.deleteProperty(document, 'execCommand');
      },
    };
  }

  function renderTeamView(view: SavedFilterViewDto, scope = 'executions', projectId: string | null = PROJECT_UUID) {
    useAuthStore.setState({ user: { id: 2, username: 'incoming-operator', role: 'user' } });
    mockedGet.mockResolvedValueOnce({ items: [view], total: 1 });
    const onApplyFilters = vi.fn();
    const onActiveViewChange = vi.fn();
    renderWithTheme(
      <ServerSavedViewsBar
        scope={scope}
        projectId={projectId}
        currentFilters={{ q: 'current-unsaved-filter' }}
        onApplyFilters={onApplyFilters}
        onActiveViewChange={onActiveViewChange}
      />,
    );
    return { onApplyFilters, onActiveViewChange };
  }

  async function findViewRow(view: SavedFilterViewDto) {
    if (!view.pinned) fireEvent.click(await screen.findByTestId('server-saved-views-more-trigger'));
    return screen.findByTestId(`server-saved-view-${view.pinned ? 'pill' : 'unpinned'}-${view.id}`);
  }

  function expectNoCopySideEffects(
    callbacks: ReturnType<typeof renderTeamView>, reads: number, location: string, historyLength: number,
  ) {
    expect(callbacks.onApplyFilters).not.toHaveBeenCalled();
    expect(callbacks.onActiveViewChange).not.toHaveBeenCalled();
    expect(mockedGet).toHaveBeenCalledTimes(reads);
    expect(mockedPost).not.toHaveBeenCalled();
    expect(mockedPatch).not.toHaveBeenCalled();
    expect(mockedPut).not.toHaveBeenCalled();
    expect(mockedDelete).not.toHaveBeenCalled();
    expect(window.location.href).toBe(location);
    expect(window.history.length).toBe(historyLength);
  }

  it.each([
    ['pinned', true, 'en', 'Copy view link: Shift handoff', 'Team view link copied'],
    ['More', false, 'zh', '复制视图链接: Shift handoff', '已复制团队视图链接'],
  ] as const)('copies the %s row as a non-owner without applying or modifying it', async (_place, pinned, lang, label, success) => {
    const stubs = clipboardStubs();
    const previous = window.location.href;
    window.history.replaceState(window.history.state, '', `/executions?project=${PROJECT_UUID}&q=other#old`);
    try {
      await setLanguage(lang);
      const view = makeTeamView({ pinned });
      const callbacks = renderTeamView(view);
      const row = await findViewRow(view);
      const copy = within(row).getByRole('button', { name: label });
      const reads = mockedGet.mock.calls.length;
      const location = window.location.href;
      const historyLength = window.history.length;
      const apply = pinned ? within(row).getByTestId(`server-saved-view-apply-${view.id}`) : null;
      if (apply) expect(apply.getAttribute('aria-pressed')).toBe('false');
      expect((within(row).getByTestId(`server-saved-view-pin-${view.id}`) as HTMLButtonElement).disabled).toBe(true);
      expect(within(row).queryByTestId(`server-saved-view-delete-${view.id}`)).toBeNull();

      fireEvent.click(copy);

      await waitFor(() => expect(message.success).toHaveBeenCalledExactlyOnceWith(success));
      expect(message.error).not.toHaveBeenCalled();
      expect(stubs.writeText).toHaveBeenCalledTimes(1);
      expect(stubs.fallback).not.toHaveBeenCalled();
      const url = new URL(stubs.writeText.mock.calls[0][0]);
      expect([url.origin, url.pathname, url.hash, url.username, url.password]).toEqual([window.location.origin, '/executions', '', '', '']);
      expect([...url.searchParams].sort()).toEqual([['project', PROJECT_UUID], ['savedView', viewId]]);
      expect(parseSharedExecutionViewLink(url.searchParams)).toEqual({ kind: 'shared', projectId: PROJECT_UUID, savedViewId: viewId });
      expectNoCopySideEffects(callbacks, reads, location, historyLength);
      if (apply) expect(apply.getAttribute('aria-pressed')).toBe('false');
    } finally {
      stubs.restore();
      window.history.replaceState(window.history.state, '', previous);
    }
  });

  it.each([
    ['private', 'executions', PROJECT_UUID, { scope: 'private' }],
    ['global', 'executions', PROJECT_UUID, { projectId: null }],
    ['no current project', 'executions', null, {}],
    ['wrong current project', 'executions', otherProject, {}],
    ['invalid current project', 'executions', 'bad-project', { projectId: 'bad-project' }],
    ['default project ID', 'executions', DEFAULT_PROJECT_ID, { projectId: DEFAULT_PROJECT_ID }],
    ['default project alias', 'executions', 'default', { projectId: DEFAULT_PROJECT_ID }],
    ['invalid view ID', 'executions', PROJECT_UUID, { id: 'bad-view' }],
    ['invalid saved filters', 'executions', PROJECT_UUID, { filtersJson: { q: '', executor: '', status: 'unknown', page: 1, pageSize: 20 } }],
    ['other row surface', 'executions', PROJECT_UUID, { surface: 'tasks' }],
    ['other host surface', 'tasks', PROJECT_UUID, {}],
    ['unknown raw scope', 'unknown', PROJECT_UUID, {}],
  ] as const)('leaves the %s row visible without a copy action', async (_label, scope, projectId, changes) => {
    const view = makeTeamView(changes);
    renderTeamView(view, scope, projectId);
    const row = await findViewRow(view);
    expect(within(row).getByRole('button', { name: view.name })).toBeTruthy();
    expect(within(row).queryByTestId(visibleCopyButton(view.id))).toBeNull();
    expect(within(row).queryByRole('button', { name: `Copy view link: ${view.name}` })).toBeNull();
  });

  it('reports a copy failure when both browser clipboard paths fail, without side effects', async () => {
    const stubs = clipboardStubs({ rejected: true });
    try {
      const view = makeTeamView();
      const callbacks = renderTeamView(view);
      const row = await findViewRow(view);
      const reads = mockedGet.mock.calls.length;
      const location = window.location.href;
      const historyLength = window.history.length;

      fireEvent.click(within(row).getByRole('button', { name: `Copy view link: ${view.name}` }));

      await waitFor(() => expect(message.error).toHaveBeenCalledExactlyOnceWith('Could not copy team view link'));
      expect(stubs.writeText).toHaveBeenCalledTimes(1);
      expect(stubs.fallback).toHaveBeenCalledExactlyOnceWith('copy');
      expect(message.success).not.toHaveBeenCalled();
      expectNoCopySideEffects(callbacks, reads, location, historyLength);
    } finally {
      stubs.restore();
    }
  });
});

describe('StepTagPopover', () => {
  it('loads step tags, attaches preset and custom tag with note, and removes URL-encoded tag', async () => {
    const existingTag = makeStepTag({
      id: 't-existing',
      stepSeq: 3,
      tag: 'hotfix v2',
      color: 'blue',
      note: null,
    });
    const otherStepTag = makeStepTag({
      id: 't-other',
      stepSeq: 8,
      tag: 'regression',
      color: 'magenta',
    });

    mockedGet.mockResolvedValueOnce({
      sessionId: SESSION_A,
      items: [existingTag, otherStepTag],
    });

    const presetSaved = makeStepTag({
      id: 't-preset',
      stepSeq: 3,
      tag: 'root-cause',
      color: 'red',
      note: null,
    });
    const customSaved = makeStepTag({
      id: 't-custom',
      stepSeq: 3,
      tag: 'db-timeout',
      color: 'purple',
      note: 'PG pool saturated at 10:02 UTC',
    });

    mockedPut
      .mockResolvedValueOnce(presetSaved)
      .mockResolvedValueOnce(customSaved);
    mockedDelete.mockResolvedValueOnce({ deleted: true });

    const onTagsChange = vi.fn();

    renderWithTheme(
      <StepTagPopover
        sessionId={SESSION_A}
        stepId="step-3"
        onTagsChange={onTagsChange}
      />,
    );

    // Open popover
    fireEvent.click(screen.getByTestId('step-tag-trigger'));

    // Fetches session tags and only shows stepSeq === 3
    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        `/saved-views/step-tags/sessions/${SESSION_A}`,
        expect.anything(),
      );
      expect(screen.getByTestId('step-tag-chip-hotfix v2')).toBeTruthy();
    });
    expect(screen.queryByTestId('step-tag-chip-regression')).toBeNull();

    // Attach structured preset "root-cause"
    fireEvent.click(screen.getByTestId('step-tag-preset-root-cause'));
    await waitFor(() => {
      expect(mockedPut).toHaveBeenCalledWith(
        `/saved-views/step-tags/sessions/${SESSION_A}/steps/3`,
        { tag: 'root-cause', color: 'red', note: null },
      );
      expect(screen.getByTestId('step-tag-chip-root-cause')).toBeTruthy();
    });
    expect(onTagsChange).toHaveBeenCalled();

    // Attach custom tag with color + note
    fireEvent.change(screen.getByTestId('step-tag-custom-input'), {
      target: { value: 'db-timeout' },
    });
    fireEvent.click(screen.getByTestId('step-tag-color-purple'));
    fireEvent.change(screen.getByTestId('step-tag-note-input'), {
      target: { value: 'PG pool saturated at 10:02 UTC' },
    });
    fireEvent.click(screen.getByTestId('step-tag-custom-submit'));

    await waitFor(() => {
      expect(mockedPut).toHaveBeenLastCalledWith(
        `/saved-views/step-tags/sessions/${SESSION_A}/steps/3`,
        {
          tag: 'db-timeout',
          color: 'purple',
          note: 'PG pool saturated at 10:02 UTC',
        },
      );
      expect(screen.getByTestId('step-tag-note-db-timeout').textContent).toContain(
        'PG pool saturated at 10:02 UTC',
      );
    });

    // Remove tag containing space -> verify encodeURIComponent in path
    fireEvent.click(screen.getByTestId('step-tag-remove-hotfix v2'));
    await waitFor(() => {
      expect(mockedDelete).toHaveBeenCalledWith(
        `/saved-views/step-tags/sessions/${SESSION_A}/steps/3/hotfix%20v2`,
      );
      expect(screen.queryByTestId('step-tag-chip-hotfix v2')).toBeNull();
    });
  });

  it('searches tagged steps across sessions and navigates on hit click in dark mode', async () => {
    const crossSessionHit = makeStepTag({
      id: 'hit-1',
      sessionId: SESSION_B,
      stepSeq: 11,
      tag: 'root-cause',
      color: 'red',
      note: 'Found nil pointer in worker restart',
    });

    mockedGet
      .mockResolvedValueOnce({
        items: [crossSessionHit],
        tagCatalog: [
          { tag: 'root-cause', count: 4 },
          { tag: 'audit-evidence', count: 2 },
        ],
      })
      .mockResolvedValueOnce({
        items: [crossSessionHit],
        tagCatalog: [{ tag: 'root-cause', count: 4 }],
      });

    const onSelectStep = vi.fn();

    renderWithTheme(
      <StepTagPopover
        sessionId={SESSION_A}
        stepId={3}
        initialTags={[]}
        onSelectStep={onSelectStep}
      />,
      true,
    );

    fireEvent.click(screen.getByTestId('step-tag-trigger'));
    await screen.findByTestId('step-tag-popover-content');

    // Switch to "Search tagged steps" tab
    fireEvent.click(screen.getByTestId('step-tag-tab-search'));

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        '/saved-views/step-tags/search',
        expect.objectContaining({
          params: { limit: 100 },
        }),
      );
      expect(screen.getByTestId('step-tag-catalog-root-cause')).toBeTruthy();
      expect(screen.getByTestId('step-tag-search-hit-hit-1')).toBeTruthy();
    });

    // Click catalog chip to filter by "root-cause"
    fireEvent.click(screen.getByTestId('step-tag-catalog-root-cause'));
    await waitFor(() => {
      expect(mockedGet).toHaveBeenLastCalledWith(
        '/saved-views/step-tags/search',
        expect.objectContaining({
          params: { tag: 'root-cause', limit: 100 },
        }),
      );
    });

    // Click cross-session hit -> invokes onSelectStep
    fireEvent.click(screen.getByTestId('step-tag-search-hit-hit-1'));
    expect(onSelectStep).toHaveBeenCalledWith(crossSessionHit);
  });

  it('aborts in-flight requests and resets stale search results when sessionId changes', async () => {
    let resolveTagsA!: (value: unknown) => void;
    let resolveSearchPending!: (value: unknown) => void;
    let tagsSignalA: AbortSignal | undefined;
    let searchSignalPending: AbortSignal | undefined;
    let searchCallCount = 0;

    const hitFromA = makeStepTag({
      id: 'hit-session-a',
      sessionId: SESSION_A,
      stepSeq: 3,
      tag: 'stale-a-tag',
    });

    mockedGet.mockImplementation((url, config) => {
      const sig = (config as { signal?: AbortSignal } | undefined)?.signal;
      if (url === `/saved-views/step-tags/sessions/${SESSION_A}`) {
        tagsSignalA = sig;
        return new Promise((resolve) => {
          resolveTagsA = resolve;
        });
      }
      if (url === '/saved-views/step-tags/search') {
        searchCallCount += 1;
        if (searchCallCount === 1) {
          return Promise.resolve({
            items: [hitFromA],
            tagCatalog: [{ tag: 'stale-a-tag', count: 1 }],
          });
        }
        searchSignalPending = sig;
        return new Promise((resolve) => {
          resolveSearchPending = resolve;
        });
      }
      return Promise.resolve({ sessionId: SESSION_B, items: [] });
    });

    const { rerender } = renderWithTheme(
      <StepTagPopover sessionId={SESSION_A} stepId={3} />,
    );

    fireEvent.click(screen.getByTestId('step-tag-trigger'));
    await screen.findByTestId('step-tag-popover-content');

    // First search populates Session A hits
    fireEvent.click(screen.getByTestId('step-tag-tab-search'));
    await waitFor(() => {
      expect(screen.getByTestId('step-tag-search-hit-hit-session-a')).toBeTruthy();
    });

    // Rendering the first results can precede the button leaving its Ant loading state.
    const submit = screen.getByTestId('step-tag-search-submit');
    await waitFor(() => {
      expect(submit.matches(':disabled, .ant-btn-loading')).toBe(false);
    });
    fireEvent.click(submit);
    await waitFor(() => {
      expect(searchSignalPending).toBeDefined();
    });
    expect(tagsSignalA?.aborted).toBe(false);
    expect(searchSignalPending?.aborted).toBe(false);

    // Switch to Session B -> aborts Session A in-flight calls and clears Session A search results
    rerender(
      <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
        <StepTagPopover sessionId={SESSION_B} stepId={3} />
      </ConfigProvider>,
    );

    expect(tagsSignalA?.aborted).toBe(true);
    expect(searchSignalPending?.aborted).toBe(true);
    expect(screen.queryByTestId('step-tag-search-hit-hit-session-a')).toBeNull();

    // Even if stale Session A search & tags resolve late, they must not bleed into Session B
    resolveSearchPending({
      items: [makeStepTag({ id: 'late-search-a', sessionId: SESSION_A, stepSeq: 3, tag: 'late-search' })],
      tagCatalog: [],
    });
    resolveTagsA({
      sessionId: SESSION_A,
      items: [makeStepTag({ id: 'late-a', sessionId: SESSION_A, stepSeq: 3, tag: 'late-bleed' })],
    });
    await Promise.resolve();
    expect(screen.queryByTestId('step-tag-search-hit-late-search-a')).toBeNull();
    fireEvent.click(screen.getByTestId('step-tag-tab-tags'));
    expect(screen.queryByTestId('step-tag-chip-late-bleed')).toBeNull();
  });
});
