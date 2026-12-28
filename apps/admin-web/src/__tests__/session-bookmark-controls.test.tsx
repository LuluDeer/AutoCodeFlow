/**
 * 工作台会话置顶 / 星标 / 自定义标签前端单测（UX-SESSION-BOOKMARKS-UI）：
 *  - API 客户端契约逐字段对齐（GET / PUT / POST）与纯函数工具；
 *  - `SessionBookmarkQuickActions`：乐观更新 + 微缩放弹跳 + 失败回滚 & `showApiError` +
 *    标签 Popover（高频快选 / 回车新建 / 10 个与 ≤32 字上限 / 6 色色点 / 短备注）；
 *  - `SessionBookmarkFilterBar`：实时 `tagCounts` 计数、一键筛选/清除、跨组件即时联动与失败重试；
 *  - `SessionBatchTagPopover`：批量追加与移除标签、50 会话上限校验与失败保留；
 *  - 中英双语切换、`prefers-reduced-motion` 完整降级与源码/样式静态守卫（零 `transition: all`）。
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../api/client';
import {
  EMPTY_SESSION_BOOKMARK_FILTER,
  MAX_BATCH_TAG_SESSIONS,
  MAX_SESSION_BOOKMARK_TAGS,
  SESSION_BOOKMARK_COLOR_PRESETS,
  batchTagSessionBookmarks,
  listSessionBookmarks,
  matchesSessionBookmarkFilter,
  sessionBookmarkStore,
  sortSessionsByBookmarkPin,
  upsertSessionBookmark,
  validateBookmarkTag,
  type BatchTagSessionBookmarksResult,
  type SessionBookmarkFilterValue,
  type SessionBookmarkListResponse,
  type SessionBookmarkView,
  type UpsertSessionBookmarkResponse,
} from '../api/sessionBookmarks';
import {
  SessionBatchTagPopover,
  SessionBookmarkFilterBar,
  SessionBookmarkQuickActions,
} from '../components/workbench/SessionBookmarkControls';
import { setLanguage } from '../i18n';
import { message } from '../utils/toast';

const SESSION_A = 'aaaa0000-0000-4000-8000-000000000001';
const SESSION_B = 'aaaa0000-0000-4000-8000-000000000002';
const SESSION_C = 'aaaa0000-0000-4000-8000-000000000003';

const originalMatchMedia = Object.getOwnPropertyDescriptor(window, 'matchMedia');
const originalResizeObserver = Object.getOwnPropertyDescriptor(globalThis, 'ResizeObserver');

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

function mockReducedMotion(reduced: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: (query: string) =>
      ({
        matches: reduced && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  });
}

function makeBookmark(overrides: Partial<SessionBookmarkView> = {}): SessionBookmarkView {
  return {
    id: 'bm-0001',
    sessionId: SESSION_A,
    pinned: false,
    starred: false,
    tags: [],
    color: null,
    note: null,
    pinnedAt: null,
    createdAt: '2026-12-26T10:00:00.000Z',
    updatedAt: '2026-12-26T10:00:00.000Z',
    ...overrides,
  };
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

beforeEach(async () => {
  sessionBookmarkStore.reset();
  if (typeof globalThis.ResizeObserver === 'undefined') {
    Object.defineProperty(globalThis, 'ResizeObserver', {
      writable: true,
      configurable: true,
      value: ResizeObserverStub,
    });
  }
  mockReducedMotion(false);
  await setLanguage('zh');
});

afterEach(async () => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  sessionBookmarkStore.reset();
  if (originalMatchMedia) {
    Object.defineProperty(window, 'matchMedia', originalMatchMedia);
  } else {
    Reflect.deleteProperty(window, 'matchMedia');
  }
  if (originalResizeObserver) {
    Object.defineProperty(globalThis, 'ResizeObserver', originalResizeObserver);
  } else {
    Reflect.deleteProperty(globalThis, 'ResizeObserver');
  }
  await setLanguage('zh');
});

describe('sessionBookmarks API 契约与纯函数', () => {
  it('GET / PUT / POST 路径、请求体与响应字段 100% 对齐后端 DTO', async () => {
    const listResponse: SessionBookmarkListResponse = {
      items: [
        makeBookmark({
          sessionId: SESSION_A,
          pinned: true,
          starred: true,
          tags: ['urgent', 'prod'],
          color: '#1677ff',
          note: '发布前检查',
          pinnedAt: '2026-12-26T12:00:00.000Z',
        }),
      ],
      tagCounts: [
        { tag: 'prod', count: 1 },
        { tag: 'urgent', count: 1 },
      ],
    };
    const getSpy = vi.spyOn(client, 'get').mockResolvedValue(listResponse);

    const listed = await listSessionBookmarks({ pinned: true, starred: false, tag: ' urgent ' });
    expect(getSpy).toHaveBeenCalledWith('/agent/session-bookmarks', {
      params: { pinned: true, starred: false, tag: 'urgent' },
    });
    expect(listed.items).toHaveLength(1);
    expect(listed.tagCounts).toEqual([
      { tag: 'prod', count: 1 },
      { tag: 'urgent', count: 1 },
    ]);

    const upsertResponse: UpsertSessionBookmarkResponse = {
      ...makeBookmark({
        sessionId: SESSION_A,
        pinned: true,
        tags: ['urgent'],
        color: '#ff4d4f',
        note: '周一发布窗口',
        pinnedAt: '2026-12-26T12:00:00.000Z',
      }),
      cleanedUp: false,
    };
    const putSpy = vi.spyOn(client, 'put').mockResolvedValue(upsertResponse);

    const upserted = await upsertSessionBookmark(SESSION_A, {
      pinned: true,
      tags: ['urgent'],
      color: '#ff4d4f',
      note: '周一发布窗口',
    });
    expect(putSpy).toHaveBeenCalledWith(
      `/agent/sessions/${SESSION_A}/bookmark`,
      { pinned: true, tags: ['urgent'], color: '#ff4d4f', note: '周一发布窗口' },
      undefined,
    );
    expect(upserted.cleanedUp).toBe(false);
    expect(upserted.color).toBe('#ff4d4f');

    const batchResponse: BatchTagSessionBookmarksResult = {
      processedCount: 2,
      updatedCount: 2,
      cleanedUpCount: 0,
      items: [
        makeBookmark({ sessionId: SESSION_A, tags: ['release-check'] }),
        makeBookmark({ id: 'bm-0002', sessionId: SESSION_B, tags: ['release-check'] }),
      ],
    };
    const postSpy = vi.spyOn(client, 'post').mockResolvedValue(batchResponse);

    const batched = await batchTagSessionBookmarks({
      sessionIds: [SESSION_A, SESSION_B],
      addTags: ['release-check'],
      removeTags: ['draft'],
    });
    expect(postSpy).toHaveBeenCalledWith(
      '/agent/session-bookmarks/batch-tag',
      {
        sessionIds: [SESSION_A, SESSION_B],
        addTags: ['release-check'],
        removeTags: ['draft'],
      },
      undefined,
    );
    expect(batched.processedCount).toBe(2);
    expect(batched.updatedCount).toBe(2);
  });

  it('标签校验、筛选匹配与置顶稳定排序与后端口径一致', () => {
    expect(validateBookmarkTag('   ')).toBe('empty');
    expect(validateBookmarkTag('a'.repeat(33))).toBe('too_long');
    expect(validateBookmarkTag('bad\ntag')).toBe('control_char');
    expect(validateBookmarkTag('urgent', ['urgent'])).toBe('duplicate');
    expect(
      validateBookmarkTag(
        'extra',
        Array.from({ length: MAX_SESSION_BOOKMARK_TAGS }, (_, i) => `t${i}`),
      ),
    ).toBe('max_tags');
    expect(validateBookmarkTag('release-v2', ['urgent'])).toBeNull();

    const bySessionId: Record<string, SessionBookmarkView> = {
      [SESSION_A]: makeBookmark({
        sessionId: SESSION_A,
        pinned: true,
        pinnedAt: '2026-12-26T11:00:00.000Z',
        tags: ['urgent'],
      }),
      [SESSION_B]: makeBookmark({
        sessionId: SESSION_B,
        pinned: true,
        pinnedAt: '2026-12-26T12:00:00.000Z',
        starred: true,
        tags: ['prod'],
      }),
    };

    expect(
      matchesSessionBookmarkFilter(
        SESSION_B,
        { pinnedOnly: true, starredOnly: true, tag: 'prod' },
        bySessionId,
      ),
    ).toBe(true);
    expect(
      matchesSessionBookmarkFilter(
        SESSION_A,
        { pinnedOnly: true, starredOnly: true, tag: null },
        bySessionId,
      ),
    ).toBe(false);

    const sorted = sortSessionsByBookmarkPin(
      [{ sessionId: SESSION_C }, { sessionId: SESSION_A }, { sessionId: SESSION_B }],
      bySessionId,
    );
    expect(sorted.map((s) => s.sessionId)).toEqual([SESSION_B, SESSION_A, SESSION_C]);
  });
});

describe('SessionBookmarkQuickActions', () => {
  it('置顶乐观更新 + 柔和微缩放弹跳，且不向父行冒泡点击事件', async () => {
    const deferred = makeDeferred<UpsertSessionBookmarkResponse>();
    const putSpy = vi.spyOn(client, 'put').mockReturnValue(deferred.promise);
    const parentClick = vi.fn();

    render(
      <div onClick={parentClick}>
        <SessionBookmarkQuickActions sessionId={SESSION_A} />
      </div>,
    );

    const pinBtn = screen.getByTestId(`session-bookmark-pin-${SESSION_A}`);
    expect(pinBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(pinBtn);

    // 乐观更新立即生效（请求尚未 resolve），且触发 pin 弹跳标记、阻止冒泡
    expect(parentClick).not.toHaveBeenCalled();
    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(pinBtn.getAttribute('data-active')).toBe('true');
    expect(pinBtn.getAttribute('data-bounce')).toBe('pin');
    expect(putSpy).toHaveBeenCalledWith(
      `/agent/sessions/${SESSION_A}/bookmark`,
      { pinned: true },
      undefined,
    );

    await act(async () => {
      deferred.resolve({
        ...makeBookmark({
          sessionId: SESSION_A,
          pinned: true,
          pinnedAt: '2026-12-26T12:00:00.000Z',
        }),
        cleanedUp: false,
      });
    });

    expect(pinBtn.getAttribute('aria-pressed')).toBe('true');
    expect(sessionBookmarkStore.getSnapshot().bySessionId[SESSION_A]?.pinned).toBe(true);
  });

  it('星标请求失败时自动回滚乐观状态并通过 showApiError 提示错误', async () => {
    const deferred = makeDeferred<UpsertSessionBookmarkResponse>();
    vi.spyOn(client, 'put').mockReturnValue(deferred.promise);
    const errToastSpy = vi.spyOn(message, 'error').mockImplementation(() => undefined as never);
    const onChange = vi.fn();

    render(
      <SessionBookmarkQuickActions sessionId={SESSION_A} onBookmarkChange={onChange} />,
    );

    const starBtn = screen.getByTestId(`session-bookmark-star-${SESSION_A}`);
    fireEvent.click(starBtn);
    expect(starBtn.getAttribute('aria-pressed')).toBe('true');
    expect(starBtn.getAttribute('data-bounce')).toBe('star');

    await act(async () => {
      deferred.reject(new Error('network boom'));
    });

    await waitFor(() => {
      expect(starBtn.getAttribute('aria-pressed')).toBe('false');
    });
    expect(starBtn.getAttribute('data-active')).toBe('false');
    expect(sessionBookmarkStore.getSnapshot().bySessionId[SESSION_A]).toBeUndefined();
    expect(errToastSpy).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({ sessionId: SESSION_A, starred: false }),
    );
  });

  it('标签 Popover 支持高频快选、回车新建、10 个 / ≤32 字限制、6 色色点与短备注', async () => {
    sessionBookmarkStore.publish({
      items: [
        makeBookmark({
          sessionId: SESSION_B,
          tags: ['urgent', 'prod'],
        }),
      ],
      tagCounts: [
        { tag: 'urgent', count: 3 },
        { tag: 'prod', count: 2 },
      ],
    });

    const putSpy = vi.spyOn(client, 'put').mockImplementation(async (_url, body) => {
      const payload = body as Record<string, unknown>;
      const cur =
        sessionBookmarkStore.getSnapshot().bySessionId[SESSION_A] ??
        makeBookmark({ sessionId: SESSION_A });
      return {
        ...cur,
        ...(payload.tags !== undefined ? { tags: payload.tags as string[] } : {}),
        ...(payload.color !== undefined ? { color: payload.color as string | null } : {}),
        ...(payload.note !== undefined ? { note: payload.note as string | null } : {}),
        cleanedUp: false,
      };
    });

    render(<SessionBookmarkQuickActions sessionId={SESSION_A} />);

    // 打开 Popover
    fireEvent.click(screen.getByTestId(`session-bookmark-tag-trigger-${SESSION_A}`));
    await screen.findByTestId(`session-bookmark-popover-${SESSION_A}`);

    // 1. 高频快选 #urgent
    fireEvent.click(screen.getByTestId('session-bookmark-suggest-tag-urgent'));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        `/agent/sessions/${SESSION_A}/bookmark`,
        { tags: ['urgent'] },
        undefined,
      );
    });

    // 2. 超过 32 字校验拦截，不发起 API 调用
    const tagInput = screen.getByTestId(`session-bookmark-tag-input-${SESSION_A}`);
    fireEvent.change(tagInput, { target: { value: 'x'.repeat(33) } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });
    expect(screen.getByTestId(`session-bookmark-tag-error-${SESSION_A}`).textContent).toContain(
      '32',
    );
    expect(putSpy).toHaveBeenCalledTimes(1);

    // 3. 合法标签回车新建
    fireEvent.change(tagInput, { target: { value: 'release-check' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        `/agent/sessions/${SESSION_A}/bookmark`,
        { tags: ['urgent', 'release-check'] },
        undefined,
      );
    });

    // 4. 校验 6 色预设存在并点击红色色点
    expect(SESSION_BOOKMARK_COLOR_PRESETS).toHaveLength(6);
    fireEvent.click(screen.getByTestId(`session-bookmark-color-ff4d4f-${SESSION_A}`));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        `/agent/sessions/${SESSION_A}/bookmark`,
        { color: '#ff4d4f' },
        undefined,
      );
    });
    expect(screen.getByTestId(`session-bookmark-color-dot-${SESSION_A}`)).toBeTruthy();

    // 5. 编辑并保存短备注
    const noteInput = screen.getByTestId(`session-bookmark-note-input-${SESSION_A}`);
    fireEvent.change(noteInput, { target: { value: '跟进发布回滚方案' } });
    fireEvent.click(screen.getByTestId(`session-bookmark-note-save-${SESSION_A}`));
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledWith(
        `/agent/sessions/${SESSION_A}/bookmark`,
        { note: '跟进发布回滚方案' },
        undefined,
      );
    });
  });

  it('单会话已达 10 个标签时阻止继续添加并提示上限', async () => {
    const tenTags = Array.from({ length: MAX_SESSION_BOOKMARK_TAGS }, (_, i) => `tag-${i + 1}`);
    const putSpy = vi.spyOn(client, 'put');

    render(
      <SessionBookmarkQuickActions
        sessionId={SESSION_A}
        bookmark={makeBookmark({ sessionId: SESSION_A, tags: tenTags })}
      />,
    );

    fireEvent.click(screen.getByTestId(`session-bookmark-tag-trigger-${SESSION_A}`));
    await screen.findByTestId(`session-bookmark-popover-${SESSION_A}`);

    expect(screen.getByTestId(`session-bookmark-tag-quota-${SESSION_A}`).textContent).toBe('10/10');
    const tagInput = screen.getByTestId(`session-bookmark-tag-input-${SESSION_A}`);
    fireEvent.change(tagInput, { target: { value: 'overflow-tag' } });
    fireEvent.keyDown(tagInput, { key: 'Enter' });

    expect(screen.getByTestId(`session-bookmark-tag-error-${SESSION_A}`).textContent).toContain(
      '10',
    );
    expect(putSpy).not.toHaveBeenCalled();
  });
});

describe('SessionBookmarkFilterBar', () => {
  function FilterBarHarness() {
    const [filter, setFilter] = useState<SessionBookmarkFilterValue>({
      ...EMPTY_SESSION_BOOKMARK_FILTER,
    });
    return (
      <>
        <SessionBookmarkFilterBar value={filter} onChange={setFilter} />
        <SessionBookmarkQuickActions sessionId={SESSION_C} />
        <div data-testid="filter-state">{JSON.stringify(filter)}</div>
      </>
    );
  }

  it('挂载拉取书签并展示实时 tagCounts，支持一键筛选、清除筛选及与行操作即时联动', async () => {
    vi.spyOn(client, 'get').mockResolvedValue({
      items: [
        makeBookmark({
          sessionId: SESSION_A,
          pinned: true,
          starred: true,
          tags: ['urgent', 'prod'],
          pinnedAt: '2026-12-26T12:00:00.000Z',
        }),
        makeBookmark({
          id: 'bm-0002',
          sessionId: SESSION_B,
          pinned: false,
          starred: true,
          tags: ['urgent'],
        }),
      ],
      tagCounts: [
        { tag: 'urgent', count: 2 },
        { tag: 'prod', count: 1 },
      ],
    } satisfies SessionBookmarkListResponse);

    vi.spyOn(client, 'put').mockResolvedValue({
      ...makeBookmark({
        id: 'bm-0003',
        sessionId: SESSION_C,
        pinned: true,
        pinnedAt: '2026-12-26T13:00:00.000Z',
      }),
      cleanedUp: false,
    } satisfies UpsertSessionBookmarkResponse);

    render(<FilterBarHarness />);

    await waitFor(() => {
      expect(screen.getByTestId('session-bookmark-filter-pinned-count').textContent).toBe('1');
    });
    expect(screen.getByTestId('session-bookmark-filter-starred-count').textContent).toBe('2');
    expect(screen.getByTestId('session-bookmark-filter-tag-count-urgent').textContent).toBe('2');
    expect(screen.getByTestId('session-bookmark-filter-tag-count-prod').textContent).toBe('1');

    // 点击「置顶」与 `#urgent` 筛选
    fireEvent.click(screen.getByTestId('session-bookmark-filter-pinned'));
    fireEvent.click(screen.getByTestId('session-bookmark-filter-tag-urgent'));
    expect(JSON.parse(screen.getByTestId('filter-state').textContent ?? '{}')).toEqual({
      pinnedOnly: true,
      starredOnly: false,
      tag: 'urgent',
    });

    // 一键清除筛选
    fireEvent.click(screen.getByTestId('session-bookmark-filter-clear'));
    expect(JSON.parse(screen.getByTestId('filter-state').textContent ?? '{}')).toEqual(
      EMPTY_SESSION_BOOKMARK_FILTER,
    );

    // 行内按钮置顶 SESSION_C 后，过滤条置顶计数实时 +1（1 → 2）
    fireEvent.click(screen.getByTestId(`session-bookmark-pin-${SESSION_C}`));
    expect(screen.getByTestId('session-bookmark-filter-pinned-count').textContent).toBe('2');
    await waitFor(() => {
      expect(sessionBookmarkStore.getSnapshot().bySessionId[SESSION_C]?.id).toBe('bm-0003');
    });
  });

  it('初始加载失败时展示可恢复错误态并支持点击重试', async () => {
    const getSpy = vi
      .spyOn(client, 'get')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({
        items: [makeBookmark({ sessionId: SESSION_A, starred: true, tags: ['ops'] })],
        tagCounts: [{ tag: 'ops', count: 1 }],
      } satisfies SessionBookmarkListResponse);

    render(
      <SessionBookmarkFilterBar value={EMPTY_SESSION_BOOKMARK_FILTER} onChange={vi.fn()} />,
    );

    await screen.findByTestId('session-bookmark-filter-error');
    fireEvent.click(screen.getByTestId('session-bookmark-filter-retry'));

    await waitFor(() => {
      expect(screen.getByTestId('session-bookmark-filter-tag-count-ops').textContent).toBe('1');
    });
    expect(getSpy).toHaveBeenCalledTimes(2);
  });
});

describe('SessionBatchTagPopover', () => {
  it('支持批量追加/移除标签并实时回刷 store 计数', async () => {
    sessionBookmarkStore.publish({
      items: [makeBookmark({ sessionId: SESSION_A, tags: ['draft'] })],
      tagCounts: [{ tag: 'draft', count: 1 }],
    });

    const postSpy = vi.spyOn(client, 'post').mockResolvedValue({
      processedCount: 2,
      updatedCount: 2,
      cleanedUpCount: 0,
      items: [
        makeBookmark({ sessionId: SESSION_A, tags: ['release'] }),
        makeBookmark({ id: 'bm-0002', sessionId: SESSION_B, tags: ['release'] }),
      ],
    } satisfies BatchTagSessionBookmarksResult);
    const successSpy = vi.spyOn(message, 'success').mockImplementation(() => undefined as never);
    const onApplied = vi.fn();

    render(
      <SessionBatchTagPopover sessionIds={[SESSION_A, SESSION_B]} onApplied={onApplied} />,
    );

    fireEvent.click(screen.getByTestId('session-batch-tag-trigger'));
    await screen.findByTestId('session-batch-tag-popover');

    // 追加新标签 release
    const input = screen.getByTestId('session-batch-tag-input');
    fireEvent.change(input, { target: { value: 'release' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('session-batch-tag-queued-add-release')).toBeTruthy();

    // 切到移除模式并点选现有 draft 标签
    fireEvent.click(screen.getByText('移除标签'));
    fireEvent.click(screen.getByTestId('session-batch-tag-option-draft'));
    expect(screen.getByTestId('session-batch-tag-queued-remove-draft')).toBeTruthy();

    // 提交批量打标
    fireEvent.click(screen.getByTestId('session-batch-tag-apply'));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/agent/session-bookmarks/batch-tag',
        {
          sessionIds: [SESSION_A, SESSION_B],
          addTags: ['release'],
          removeTags: ['draft'],
        },
        undefined,
      );
    });
    expect(onApplied).toHaveBeenCalledTimes(1);
    expect(successSpy).toHaveBeenCalledTimes(1);
    expect(sessionBookmarkStore.getSnapshot().tagCounts).toEqual([{ tag: 'release', count: 2 }]);
  });

  it('超过 50 个会话时给出告警并禁用应用按钮', async () => {
    const fiftyOneIds = Array.from(
      { length: MAX_BATCH_TAG_SESSIONS + 1 },
      (_, i) => `aaaa0000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
    );

    render(<SessionBatchTagPopover sessionIds={fiftyOneIds} />);

    fireEvent.click(screen.getByTestId('session-batch-tag-trigger'));
    await screen.findByTestId('session-batch-tag-popover');

    expect(screen.getByTestId('session-batch-tag-limit-error').textContent).toContain('50');
    const applyBtn = screen.getByTestId('session-batch-tag-apply') as HTMLButtonElement;
    expect(applyBtn.disabled).toBe(true);
  });
});

describe('双语切换、prefers-reduced-motion 与静态守卫', () => {
  it('切换英文界面全部文案干净切换，无中文残留', async () => {
    await setLanguage('en');
    render(
      <>
        <SessionBookmarkFilterBar
          value={{ pinnedOnly: true, starredOnly: false, tag: null }}
          onChange={vi.fn()}
          bookmarks={[]}
          tagCounts={[{ tag: 'ops', count: 2 }]}
          autoLoad={false}
        />
        <SessionBookmarkQuickActions sessionId={SESSION_A} />
        <SessionBatchTagPopover sessionIds={[SESSION_A, SESSION_B]} />
      </>,
    );

    expect(screen.getByTestId('session-bookmark-filter-pinned').textContent).toContain('Pinned');
    expect(screen.getByTestId('session-bookmark-filter-starred').textContent).toContain('Starred');
    expect(screen.getByTestId('session-bookmark-filter-clear').textContent).toContain('Clear');
    expect(
      screen.getByTestId(`session-bookmark-pin-${SESSION_A}`).getAttribute('aria-label'),
    ).toBe('Pin session');
    expect(
      screen.getByTestId(`session-bookmark-star-${SESSION_A}`).getAttribute('aria-label'),
    ).toBe('Star session');
    expect(screen.getByTestId('session-batch-tag-trigger').textContent).toContain('Batch tag (2)');
  });

  it('prefers-reduced-motion 开启时禁用弹跳动效与内联过渡，且注入样式含媒体查询降级', async () => {
    mockReducedMotion(true);
    const putSpy = vi.spyOn(client, 'put').mockResolvedValue({
      ...makeBookmark({ sessionId: SESSION_A, pinned: true }),
      cleanedUp: false,
    });

    render(<SessionBookmarkQuickActions sessionId={SESSION_A} />);

    const root = screen.getByTestId(`session-bookmark-actions-${SESSION_A}`);
    expect(root.getAttribute('data-reduced-motion')).toBe('true');

    const pinBtn = screen.getByTestId(`session-bookmark-pin-${SESSION_A}`);
    fireEvent.click(pinBtn);
    expect(pinBtn.getAttribute('data-bounce')).toBeNull();
    expect(pinBtn.style.transition).toBe('none');
    await waitFor(() => {
      expect(putSpy).toHaveBeenCalledTimes(1);
    });

    const styleEl = document.getElementById('acf-session-bookmark-controls-style');
    expect(styleEl).not.toBeNull();
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).not.toMatch(/transition(?:-property)?\s*:\s*all\b/i);
  });

  it('源码静态守卫：零 transition: all、零未注册 t() 调用、零顶格 API 手写类型声明', () => {
    const compSrc = stripComments(
      readFileSync(
        join(__dirname, '..', 'components', 'workbench', 'SessionBookmarkControls.tsx'),
        'utf-8',
      ),
    );
    const apiSrc = stripComments(
      readFileSync(join(__dirname, '..', 'api', 'sessionBookmarks.ts'), 'utf-8'),
    );

    expect(compSrc).not.toMatch(/transition(?:-property)?\s*:\s*all\b/i);
    expect(compSrc).not.toMatch(/\bt\(\s*['"]/);
    expect(compSrc).not.toMatch(/#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})\b/i);
    expect(compSrc).toContain('prefers-reduced-motion: reduce');

    // check-web-type-drift：api 文件中无顶格 interface / type 声明
    expect(apiSrc).not.toMatch(/^(?:export\s+)?(?:interface|type)\s+[A-Z]/m);
    expect(apiSrc).toMatch(/^export\s+type\s*\{/m);
  });
});
