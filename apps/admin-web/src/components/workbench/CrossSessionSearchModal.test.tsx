// @vitest-environment jsdom
import type { ReactElement } from 'react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import { CrossSessionSearchModal } from './CrossSessionSearchModal';
import { InlineUserMessageEditor } from './InlineUserMessageEditor';
import {
  EDIT_FORK_MAX_CONTENT_CHARS,
  dateInputToIsoBound,
  isDateRangeInverted,
  shortSessionId,
  splitHighlightedSnippet,
  type EditForkSessionResponse,
  type SessionQueryResult,
} from './sessionQueryTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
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
const mockedToastSuccess = vi.mocked(message.success);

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
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
  }
}

function renderWithTheme(ui: ReactElement, dark = false) {
  return render(
    <ConfigProvider
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
        token: { motion: false },
      }}
    >
      {ui}
    </ConfigProvider>,
  );
}

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeSearchResult(overrides: Partial<SessionQueryResult> = {}): SessionQueryResult {
  return {
    items: [
      {
        sessionId: '11111111-1111-4111-8111-111111111111',
        seq: 4,
        role: 'assistant',
        toolName: null,
        snippet: 'Worker hit [[timeout]] after 30s on checkout queue.',
        createdAt: '2026-12-27T02:15:00.000Z',
      },
    ],
    nextCursor: null,
    total: 1,
    ...overrides,
  };
}

function makeEditForkResponse(
  overrides: Partial<EditForkSessionResponse> = {},
): EditForkSessionResponse {
  return {
    forkedSessionId: '22222222-2222-4222-8222-222222222222',
    parentSessionId: '11111111-1111-4111-8111-111111111111',
    forkedAtStepSeq: 3,
    siblingIndex: 1,
    copiedStepsCount: 2,
    appendedStepSeq: 3,
    title: 'Checkout Incident · fork @3',
    branchOrigin: {
      parentSessionId: '11111111-1111-4111-8111-111111111111',
      forkedAtStepSeq: 3,
      siblingIndex: 1,
    },
    ...overrides,
  };
}

beforeAll(() => {
  stubBrowserApis();
});

beforeEach(async () => {
  vi.clearAllMocks();
  stubBrowserApis();
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
});

/* ── Pure Helper Tests ─────────────────────────────────────────────────────── */

describe('sessionQueryTypes pure helpers', () => {
  it('splits backend [[...]] markers and secondary matches without altering bash [[...]] syntax', () => {
    const segs = splitHighlightedSnippet(
      'if [[ -f deploy.sh ]]; then [[timeout]] 30 && retry TIMEOUT',
      'timeout',
    );
    expect(segs).toEqual([
      { text: 'if [[ -f deploy.sh ]]; then ', highlighted: false },
      { text: 'timeout', highlighted: true },
      { text: ' 30 && retry ', highlighted: false },
      { text: 'TIMEOUT', highlighted: true },
    ]);
  });

  it('highlights backend [[...]] markers directly when query is omitted', () => {
    expect(splitHighlightedSnippet('Found [[needle]] in haystack')).toEqual([
      { text: 'Found ', highlighted: false },
      { text: 'needle', highlighted: true },
      { text: ' in haystack', highlighted: false },
    ]);
  });

  it('keeps XSS strings as plain data segments', () => {
    const segs = splitHighlightedSnippet(
      'Payload: [[<script>alert(1)</script>]] <img src=x onerror=alert(1)>',
      '<script>alert(1)</script>',
    );
    expect(segs).toEqual([
      { text: 'Payload: ', highlighted: false },
      { text: '<script>alert(1)</script>', highlighted: true },
      { text: ' <img src=x onerror=alert(1)>', highlighted: false },
    ]);
  });

  it('validates date bounds and detects inverted ranges', () => {
    const startIso = dateInputToIsoBound('2026-12-20', 'start');
    const endIso = dateInputToIsoBound('2026-12-27', 'end');
    expect(startIso).toBeTruthy();
    expect(endIso).toBeTruthy();
    expect(new Date(startIso as string).getTime()).toBeLessThan(
      new Date(endIso as string).getTime(),
    );
    expect(dateInputToIsoBound('2026-02-31', 'start')).toBeNull();
    expect(isDateRangeInverted('2026-12-27', '2026-12-20')).toBe(true);
    expect(isDateRangeInverted('2026-12-20', '2026-12-27')).toBe(false);
    expect(shortSessionId('11111111-1111-4111-8111-111111111111')).toBe('11111111');
  });
});

/* ── CrossSessionSearchModal Tests ─────────────────────────────────────────── */

describe('CrossSessionSearchModal', () => {
  it('debounces query input, calls GET /agent/session-query/search with AbortSignal, and jumps to hit', async () => {
    mockedGet.mockResolvedValueOnce(makeSearchResult());
    const onJump = vi.fn();
    const onClose = vi.fn();

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={15}
        activeSessionId="11111111-1111-4111-8111-111111111111"
        sessionTitlesById={{
          '11111111-1111-4111-8111-111111111111': 'Checkout Latency Triage',
        }}
        onClose={onClose}
        onJumpToSessionStep={onJump}
      />,
    );

    expect(screen.getByTestId('cross-session-search-idle')).toBeTruthy();

    fireEvent.change(screen.getByTestId('cross-session-search-input'), {
      target: { value: 'timeout' },
    });

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(1);
    });

    const [url, config] = mockedGet.mock.calls[0];
    expect(url).toBe('/agent/session-query/search');
    expect(config?.params).toEqual({ q: 'timeout', limit: 20 });
    expect(config?.signal).toBeInstanceOf(AbortSignal);
    expect(config?.skipGlobalToast).toBe(true);

    const hit = await screen.findByTestId('cross-session-search-hit');
    expect(hit.textContent).toContain('Checkout Latency Triage');
    expect(hit.textContent).toContain('Current session');
    expect(hit.textContent).toContain('Step #4');

    const mark = hit.querySelector('mark.acf-css-mark');
    expect(mark?.textContent).toBe('timeout');

    fireEvent.click(hit);
    expect(onJump).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 4);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('applies role chips, tool filter, and date range bounds; blocks inverted date range client-side', async () => {
    mockedGet.mockResolvedValue(makeSearchResult());

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={10}
        onClose={vi.fn()}
        onJumpToSessionStep={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByTestId('cross-session-search-input'), {
      target: { value: 'deploy' },
    });
    fireEvent.click(screen.getByTestId('cross-session-role-chip-tool'));
    fireEvent.change(screen.getByTestId('cross-session-search-tool-input'), {
      target: { value: 'run_shell' },
    });
    fireEvent.change(screen.getByTestId('cross-session-search-from-input'), {
      target: { value: '2026-12-20' },
    });
    fireEvent.change(screen.getByTestId('cross-session-search-to-input'), {
      target: { value: '2026-12-27' },
    });

    await waitFor(() => {
      const lastCall = mockedGet.mock.calls[mockedGet.mock.calls.length - 1];
      const params = (lastCall?.[1] as { params?: Record<string, unknown> } | undefined)?.params;
      expect(params?.role).toBe('tool');
      expect(params?.tool).toBe('run_shell');
      expect(typeof params?.from).toBe('string');
      expect(typeof params?.to).toBe('string');
    });

    // Switch role back to "all" -> role param omitted
    fireEvent.click(screen.getByTestId('cross-session-role-chip-all'));
    await waitFor(() => {
      const lastCall = mockedGet.mock.calls[mockedGet.mock.calls.length - 1];
      const params = (lastCall?.[1] as { params?: Record<string, unknown> } | undefined)?.params;
      expect(params?.role).toBeUndefined();
    });

    // Invert date range -> inline warning, no additional API call
    const callsBeforeInvert = mockedGet.mock.calls.length;
    fireEvent.change(screen.getByTestId('cross-session-search-from-input'), {
      target: { value: '2026-12-29' },
    });
    expect(await screen.findByTestId('cross-session-search-date-error')).toBeTruthy();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 30));
    });
    expect(mockedGet.mock.calls.length).toBe(callsBeforeInvert);
  });

  it('aborts superseded requests and discards out-of-order stale responses via useRaceGuard', async () => {
    const first = makeDeferred<SessionQueryResult>();
    const second = makeDeferred<SessionQueryResult>();
    const signals: AbortSignal[] = [];

    mockedGet
      .mockImplementationOnce((_url, cfg) => {
        if (cfg?.signal) signals.push(cfg.signal as AbortSignal);
        return first.promise;
      })
      .mockImplementationOnce((_url, cfg) => {
        if (cfg?.signal) signals.push(cfg.signal as AbortSignal);
        return second.promise;
      });

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={0}
        onClose={vi.fn()}
        onJumpToSessionStep={vi.fn()}
      />,
    );

    const input = screen.getByTestId('cross-session-search-input');
    fireEvent.change(input, { target: { value: 'alpha' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(1);
    });

    fireEvent.change(input, { target: { value: 'beta' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(2);
    });

    // First request's AbortSignal must be aborted when second request starts.
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Resolve second first, then resolve stale first AFTER second.
    await act(async () => {
      second.resolve(
        makeSearchResult({
          items: [
            {
              sessionId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
              seq: 9,
              role: 'user',
              toolName: null,
              snippet: 'Fresh [[beta]] match',
              createdAt: '2026-12-27T03:00:00.000Z',
            },
          ],
          total: 1,
        }),
      );
      await Promise.resolve();
    });

    expect((await screen.findByTestId('cross-session-search-snippet')).textContent).toBe(
      'Fresh beta match',
    );

    // Stale first response resolves late -> must be discarded by raceGuard!
    await act(async () => {
      first.resolve(
        makeSearchResult({
          items: [
            {
              sessionId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
              seq: 1,
              role: 'user',
              toolName: null,
              snippet: 'Stale [[alpha]] match',
              createdAt: '2026-12-27T01:00:00.000Z',
            },
          ],
          total: 1,
        }),
      );
      await Promise.resolve();
    });

    expect(screen.getByTestId('cross-session-search-snippet').textContent).toBe(
      'Fresh beta match',
    );
  });

  it('renders XSS payloads strictly as escaped text inside React <mark> elements', async () => {
    const xssQuery = '<script>alert(1)</script>';
    mockedGet.mockResolvedValueOnce(
      makeSearchResult({
        items: [
          {
            sessionId: '33333333-3333-4333-8333-333333333333',
            seq: 2,
            role: 'tool',
            toolName: 'http_request',
            snippet: `Response body: [[${xssQuery}]] <img src=x onerror=alert(2)>`,
            createdAt: '2026-12-27T04:00:00.000Z',
          },
        ],
        total: 1,
      }),
    );

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={0}
        onClose={vi.fn()}
        onJumpToSessionStep={vi.fn()}
      />,
      true,
    );

    const input = screen.getByTestId('cross-session-search-input');
    fireEvent.change(input, { target: { value: xssQuery } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const snippetEl = await screen.findByTestId('cross-session-search-snippet');
    expect(snippetEl.querySelector('script')).toBeNull();
    expect(snippetEl.querySelector('img')).toBeNull();

    const marks = snippetEl.querySelectorAll('mark.acf-css-mark');
    expect(marks.length).toBe(1);
    expect(marks[0].textContent).toBe(xssQuery);
    expect(snippetEl.textContent).toContain('<img src=x onerror=alert(2)>');
  });

  it('supports cursor pagination Load More, preserves total, and deduplicates hits', async () => {
    mockedGet
      .mockResolvedValueOnce({
        items: [
          {
            sessionId: '11111111-1111-4111-8111-111111111111',
            seq: 5,
            role: 'assistant',
            toolName: null,
            snippet: 'First page [[cache]] hit',
            createdAt: '2026-12-27T04:10:00.000Z',
          },
        ],
        nextCursor: 'cursor-page-2',
        total: 2,
      })
      .mockResolvedValueOnce({
        items: [
          // Duplicate from page 1 should be deduplicated
          {
            sessionId: '11111111-1111-4111-8111-111111111111',
            seq: 5,
            role: 'assistant',
            toolName: null,
            snippet: 'First page [[cache]] hit',
            createdAt: '2026-12-27T04:10:00.000Z',
          },
          {
            sessionId: '22222222-2222-4222-8222-222222222222',
            seq: 2,
            role: 'user',
            toolName: null,
            snippet: 'Second page [[cache]] hit',
            createdAt: '2026-12-27T03:10:00.000Z',
          },
        ],
        nextCursor: null,
        // Backend omits total on cursor pages
      });

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={0}
        onClose={vi.fn()}
        onJumpToSessionStep={vi.fn()}
      />,
    );

    const input = screen.getByTestId('cross-session-search-input');
    fireEvent.change(input, { target: { value: 'cache' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const loadMoreBtn = await screen.findByTestId('cross-session-search-load-more');
    expect(loadMoreBtn.textContent).toContain('1 remaining');

    fireEvent.click(loadMoreBtn);

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(2);
    });
    const secondCallParams = (
      mockedGet.mock.calls[1]?.[1] as { params?: Record<string, unknown> } | undefined
    )?.params;
    expect(secondCallParams?.cursor).toBe('cursor-page-2');

    await waitFor(() => {
      expect(screen.getAllByTestId('cross-session-search-hit').length).toBe(2);
    });
    expect(screen.getByTestId('cross-session-search-summary').textContent).toContain(
      'Showing 2 of 2 matches',
    );
    expect(screen.queryByTestId('cross-session-search-load-more')).toBeNull();
  });

  it('displays inline error and recovers on Retry click', async () => {
    mockedGet
      .mockRejectedValueOnce(new Error('Search index temporarily busy'))
      .mockResolvedValueOnce(makeSearchResult());

    renderWithTheme(
      <CrossSessionSearchModal
        open
        debounceMs={0}
        onClose={vi.fn()}
        onJumpToSessionStep={vi.fn()}
      />,
    );

    const input = screen.getByTestId('cross-session-search-input');
    fireEvent.change(input, { target: { value: 'timeout' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    const alert = await screen.findByTestId('cross-session-search-error');
    expect(alert.textContent).toContain('Search index temporarily busy');

    fireEvent.click(screen.getByTestId('cross-session-search-retry'));
    expect(await screen.findByTestId('cross-session-search-hit')).toBeTruthy();
  });
});

/* ── InlineUserMessageEditor Tests ─────────────────────────────────────────── */

describe('InlineUserMessageEditor', () => {
  it('shows upfront impact banner (EN & ZH) and submits strict BE-12 edit-fork payload', async () => {
    const forkRes = makeEditForkResponse();
    mockedPost.mockResolvedValueOnce(forkRes);
    const onForked = vi.fn();

    renderWithTheme(
      <InlineUserMessageEditor
        sessionId="11111111-1111-4111-8111-111111111111"
        stepSeq={3}
        initialContent="Original prompt"
        subsequentRepliesCount={4}
        onForked={onForked}
      />,
    );

    expect(screen.getByTestId('inline-user-msg-impact-banner').textContent).toContain(
      'Saving starts a new branch · 4 subsequent replies stay preserved on the original session',
    );

    const textarea = screen.getByTestId('inline-user-msg-textarea');
    fireEvent.change(textarea, { target: { value: '  Updated checkout query  ' } });
    fireEvent.click(screen.getByTestId('inline-user-msg-submit'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledTimes(1);
    });

    const [url, body, config] = mockedPost.mock.calls[0];
    expect(url).toBe(
      '/agent/plan-crew/sessions/11111111-1111-4111-8111-111111111111/edit-fork',
    );
    // Strict whitelist check: only editStepSeq and editedContent (no title when omitted)
    expect(body).toEqual({
      editStepSeq: 3,
      editedContent: 'Updated checkout query',
    });
    expect(Object.keys(body as Record<string, unknown>).sort()).toEqual([
      'editStepSeq',
      'editedContent',
    ]);
    expect(config?.skipGlobalToast).toBe(true);

    expect(onForked).toHaveBeenCalledWith(forkRes.forkedSessionId, forkRes);
    expect(mockedToastSuccess).toHaveBeenCalledTimes(1);
  });

  it('supports Cmd+Enter / Ctrl+Enter to fork, Escape to cancel, and ignores IME composing', async () => {
    const forkRes = makeEditForkResponse();
    mockedPost.mockResolvedValue(forkRes);
    const onForked = vi.fn();
    const onCancel = vi.fn();

    renderWithTheme(
      <InlineUserMessageEditor
        sessionId="11111111-1111-4111-8111-111111111111"
        stepSeq={3}
        initialContent="Initial text"
        subsequentRepliesCount={1}
        title="Custom Branch Title"
        onForked={onForked}
        onCancel={onCancel}
      />,
    );

    expect(screen.getByTestId('inline-user-msg-impact-banner').textContent).toContain(
      'Saving starts a new branch · 1 subsequent reply stays preserved on the original session',
    );

    const textarea = screen.getByTestId('inline-user-msg-textarea');

    // IME composing Enter/Escape must NOT submit or cancel
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true, keyCode: 229 });
    fireEvent.keyDown(textarea, { key: 'Escape', keyCode: 229 });
    expect(mockedPost).not.toHaveBeenCalled();
    expect(onCancel).not.toHaveBeenCalled();

    // Ctrl+Enter submits including optional title
    fireEvent.change(textarea, { target: { value: 'Forked via shortcut' } });
    fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true });

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledTimes(1);
    });
    expect(mockedPost.mock.calls[0][1]).toEqual({
      editStepSeq: 3,
      editedContent: 'Forked via shortcut',
      title: 'Custom Branch Title',
    });
    expect(onForked).toHaveBeenCalledWith(forkRes.forkedSessionId, forkRes);

    // Escape cancels editing
    fireEvent.keyDown(textarea, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('preserves draft and shows inline error on API failure; enforces empty & 32k validation', async () => {
    mockedPost.mockRejectedValueOnce(new Error('Target step is not a user message'));
    const onForked = vi.fn();

    renderWithTheme(
      <InlineUserMessageEditor
        sessionId="11111111-1111-4111-8111-111111111111"
        stepSeq={3}
        initialContent="Draft start"
        subsequentRepliesCount={0}
        onForked={onForked}
      />,
    );

    expect(screen.getByTestId('inline-user-msg-impact-banner').textContent).toContain(
      'Saving starts a new branch · Original session stays preserved',
    );

    const textarea = screen.getByTestId('inline-user-msg-textarea') as HTMLTextAreaElement;
    const submitBtn = screen.getByTestId('inline-user-msg-submit') as HTMLButtonElement;

    // Empty content disables submit and rejects Cmd+Enter
    fireEvent.change(textarea, { target: { value: '   ' } });
    expect(submitBtn.disabled).toBe(true);
    fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true });
    expect(await screen.findByTestId('inline-user-msg-error')).toBeTruthy();
    expect(mockedPost).not.toHaveBeenCalled();

    // Over 32,000 chars disables submit
    fireEvent.change(textarea, {
      target: { value: 'a'.repeat(EDIT_FORK_MAX_CONTENT_CHARS + 1) },
    });
    expect(submitBtn.disabled).toBe(true);

    // Valid edit triggers API error -> preserves draft so user does not lose text
    fireEvent.change(textarea, { target: { value: 'Keep my edited draft intact' } });
    fireEvent.click(submitBtn);

    const errAlert = await screen.findByTestId('inline-user-msg-error');
    expect(errAlert.textContent).toContain('Target step is not a user message');
    expect(textarea.value).toBe('Keep my edited draft intact');
    expect(onForked).not.toHaveBeenCalled();
  });

  it('morphs from compact trigger into inline editor in defaultEditing=false mode and supports ZH locale', async () => {
    await setLanguage('zh');

    renderWithTheme(
      <InlineUserMessageEditor
        sessionId="11111111-1111-4111-8111-111111111111"
        stepSeq={5}
        initialContent="原始提问内容"
        subsequentRepliesCount={2}
        defaultEditing={false}
        onForked={vi.fn()}
      />,
    );

    const trigger = screen.getByTestId('inline-user-msg-edit-trigger');
    expect(trigger.textContent).toContain('编辑并分叉');
    expect(screen.queryByTestId('inline-user-msg-editor')).toBeNull();

    fireEvent.click(trigger);

    expect(screen.getByTestId('inline-user-msg-editor')).toBeTruthy();
    expect(screen.getByTestId('inline-user-msg-impact-banner').textContent).toContain(
      '保存将开启全新分支 · 原会话上的 2 条后续回复将完整保留',
    );

    fireEvent.click(screen.getByTestId('inline-user-msg-cancel'));
    expect(screen.queryByTestId('inline-user-msg-editor')).toBeNull();
    expect(screen.getByTestId('inline-user-msg-edit-trigger')).toBeTruthy();
  });
});
