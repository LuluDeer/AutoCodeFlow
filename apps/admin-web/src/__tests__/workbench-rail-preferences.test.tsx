/**
 * R30 中台线 I1：会话栏「排序 + 行密度」本地视图偏好。
 *
 * 覆盖：
 *  · 纯函数：归一化 / localStorage 坏值·异常回落 / 三种排序口径 / 不改入参；
 *  · 组件：筛选菜单里选择后即时生效、刷新（重挂载）后保持、坏值回落默认；
 *  · 既有契约：进行中/最近分组、搜索、清除筛选、续页入口、data-testid 与 aria。
 *
 * 验收级别：单测 / 内存替身（jsdom + antd Select；不触网、不启后端）。
 * R31 契约：列表条目带 updatedAt；「最近更新」= 按 updatedAt ?? createdAt 倒序，
 * 缺失 updatedAt 的旧后端/旧夹具回退 createdAt（不再保留服务端返回顺序）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchSessionRail, {
  type WorkbenchSessionRailProps,
} from '../components/workbench/WorkbenchSessionRail';
import {
  DEFAULT_SESSION_ROW_DENSITY,
  DEFAULT_SESSION_SORT,
  SESSION_LIST_PREFERENCES_KEY,
  loadSessionListPreferences,
  normalizeSessionRowDensity,
  normalizeSessionSort,
  saveSessionListPreferences,
  sortSessionListItems,
  type SessionListPreferences,
} from '../components/workbench/session-list-preferences';
import type { WorkbenchSessionListItem } from '../pages/workbench/types-public';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

// 输入/服务端返回顺序：a、b（进行中）→ c、d、e（最近）。
// R31：updatedAt 与 createdAt 故意不同序，recent 不再等于服务端顺序。
const SESSIONS: WorkbenchSessionListItem[] = [
  { sessionId: 's-1', title: 'Beta task', status: 'running', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-02-15T00:00:00.000Z' },
  { sessionId: 's-2', title: 'zeta task', status: 'waiting_input', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' },
  { sessionId: 's-3', title: 'Gamma task', status: 'succeeded', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-01-15T00:00:00.000Z' },
  { sessionId: 's-4', title: 'delta task', status: 'failed', createdAt: null, updatedAt: '2026-03-01T00:00:00.000Z' },
  { sessionId: 's-5', title: 'epsilon task', status: 'cancelled', createdAt: 'not-a-date' },
];

const SERVER_ORDER = ['Beta task', 'zeta task', 'Gamma task', 'delta task', 'epsilon task'];
// 纯函数排序作用于整个列表（分组前）；*_ORDER 是组件分组后的可见顺序。
const SORTED_RECENT_ALL = ['zeta task', 'delta task', 'Beta task', 'Gamma task', 'epsilon task'];
const SORTED_CREATED_ALL = ['zeta task', 'Gamma task', 'Beta task', 'delta task', 'epsilon task'];
const SORTED_TITLE_ALL = ['Beta task', 'delta task', 'epsilon task', 'Gamma task', 'zeta task'];
const RECENT_ORDER = ['zeta task', 'Beta task', 'delta task', 'Gamma task', 'epsilon task'];
const CREATED_ORDER = ['zeta task', 'Beta task', 'Gamma task', 'delta task', 'epsilon task'];
const TITLE_ORDER = ['Beta task', 'zeta task', 'delta task', 'epsilon task', 'Gamma task'];

function renderRail(overrides: Partial<WorkbenchSessionRailProps> = {}) {
  const props: WorkbenchSessionRailProps = {
    sessions: SESSIONS,
    state: 'ready',
    error: null,
    activeId: null,
    onNew: vi.fn(),
    onStarter: vi.fn(),
    onRestore: vi.fn(),
    onReload: vi.fn(),
    ...overrides,
  };
  return render(<WorkbenchSessionRail {...props} />);
}

function renderedTitles(): string[] {
  return screen.getAllByTestId('workbench-rail-session').map((row) => row.getAttribute('title') ?? '');
}

function storedPreferences(): SessionListPreferences | null {
  const raw = window.localStorage.getItem(SESSION_LIST_PREFERENCES_KEY);
  return raw ? (JSON.parse(raw) as SessionListPreferences) : null;
}

/** antd v6 Select 在 jsdom 下：mouseDown 根/触发层展开，再点 portal 里的选项。 */
async function chooseOption(selectTestId: string, optionText: string): Promise<void> {
  const root = screen.getByTestId(selectTestId);
  const target =
    (root.querySelector('.ant-select-selector') as HTMLElement | null)
    ?? (root.querySelector('.ant-select-content') as HTMLElement | null)
    ?? root;
  fireEvent.mouseDown(target);
  const option = await screen.findByText(optionText, { selector: '.ant-select-item-option-content' });
  fireEvent.click(option);
}

function openFilterPanel(): HTMLElement {
  const toggle = screen.getByTestId('workbench-rail-filter-toggle');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(toggle);
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  return screen.getByTestId('workbench-rail-filter-panel');
}

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('session-list-preferences 纯函数', () => {
  it('归一化：合法值原样返回，未知/脏值回落默认', () => {
    expect(DEFAULT_SESSION_SORT).toBe('recent');
    expect(DEFAULT_SESSION_ROW_DENSITY).toBe('comfortable');
    for (const value of ['recent', 'created', 'title'] as const) {
      expect(normalizeSessionSort(value)).toBe(value);
    }
    for (const bad of [undefined, null, '', 'updated', 'TITLE', 0, 1, true, {}, []]) {
      expect(normalizeSessionSort(bad)).toBe('recent');
    }
    for (const value of ['compact', 'comfortable'] as const) {
      expect(normalizeSessionRowDensity(value)).toBe(value);
    }
    for (const bad of [undefined, null, '', 'cozy', 'COMPACT', 0, false, {}, []]) {
      expect(normalizeSessionRowDensity(bad)).toBe('comfortable');
    }
  });

  it('读取：空存储 / 坏 JSON / 非对象 / 字段坏值都回落默认，合法值可读回', () => {
    expect(loadSessionListPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });

    window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, '{not json');
    expect(loadSessionListPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });

    for (const bad of ['null', '[]', '"title"', '42', 'true']) {
      window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, bad);
      expect(loadSessionListPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });
    }

    window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, '{"sort":"bogus","density":"cozy"}');
    expect(loadSessionListPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });

    window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, '{"sort":"created"}');
    expect(loadSessionListPreferences()).toEqual({ sort: 'created', density: 'comfortable' });

    window.localStorage.setItem(
      SESSION_LIST_PREFERENCES_KEY,
      JSON.stringify({ sort: 'title', density: 'compact' }),
    );
    expect(loadSessionListPreferences()).toEqual({ sort: 'title', density: 'compact' });
  });

  it('读取/写入异常静默：getItem 抛错回落默认，setItem 抛错仍返回归一化结果', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(loadSessionListPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });
    vi.restoreAllMocks();

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('quota');
    });
    expect(saveSessionListPreferences({ sort: 'title', density: 'compact' })).toEqual({
      sort: 'title',
      density: 'compact',
    });
  });

  it('保存：往返一致，非法输入被归一化后落盘', () => {
    expect(saveSessionListPreferences({ sort: 'created', density: 'compact' })).toEqual({
      sort: 'created',
      density: 'compact',
    });
    expect(storedPreferences()).toEqual({ sort: 'created', density: 'compact' });
    expect(loadSessionListPreferences()).toEqual({ sort: 'created', density: 'compact' });

    expect(
      saveSessionListPreferences({ sort: 'nope' as never, density: 'huge' as never }),
    ).toEqual({ sort: 'recent', density: 'comfortable' });
    expect(storedPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });
  });

  it('排序 recent：按 updatedAt 倒序；缺失 updatedAt 回退 createdAt；返回新数组且不改入参', () => {
    const input = [...SESSIONS];
    const output = sortSessionListItems(input, 'recent');
    expect(output.map((item) => item.title)).toEqual(SORTED_RECENT_ALL);
    expect(output).not.toBe(input);
    expect(input.map((item) => item.title)).toEqual(SERVER_ORDER);

    // 旧后端/旧夹具：没有 updatedAt → 回退 createdAt 倒序（效果同 created）
    const legacy = SESSIONS.map((item) => ({ ...item, updatedAt: undefined }));
    expect(sortSessionListItems(legacy, 'recent').map((item) => item.title))
      .toEqual(SORTED_CREATED_ALL);

    // updatedAt 显式为 null 同样回退 createdAt（按 createdAt 排，而不是落底）
    const nullUpdated = [
      { sessionId: 'n1', title: 'null updated', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: null },
      { sessionId: 'n2', title: 'valid updated', status: 'succeeded', createdAt: '2025-01-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
    ];
    expect(sortSessionListItems(nullUpdated, 'recent').map((item) => item.title))
      .toEqual(['valid updated', 'null updated']);
  });

  it('排序 created：按 createdAt 倒序；非法/缺失时间落底并保持相对顺序；不改入参', () => {
    const input = [...SESSIONS];
    const output = sortSessionListItems(input, 'created');
    expect(output.map((item) => item.title)).toEqual(SORTED_CREATED_ALL);
    expect(input.map((item) => item.title)).toEqual(SERVER_ORDER);
    // 相同时间戳稳定：同 createdAt 的两条保持原始相对顺序
    const tie = [
      { sessionId: 'x1', title: 'first', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z' },
      { sessionId: 'x2', title: 'second', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z' },
    ];
    expect(sortSessionListItems(tie, 'created').map((item) => item.title)).toEqual(['first', 'second']);
  });

  it('排序 title：按 fallbackTitle 本地化升序，忽略大小写；相同标题保持相对顺序', () => {
    const output = sortSessionListItems(SESSIONS, 'title');
    expect(output.map((item) => item.title)).toEqual(SORTED_TITLE_ALL);

    const noTitle = [
      { sessionId: 'zzzzzzzz-1', title: null, kind: 'chat', status: 'succeeded' },
      { sessionId: 'aaaaaaaa-2', title: 'Aardvark', kind: 'chat', status: 'succeeded' },
    ];
    // 无标题回退为「kind · sessionId 前 8 位」，与有标题行同一比较口径
    expect(sortSessionListItems(noTitle, 'title').map((item) => item.sessionId)).toEqual([
      'aaaaaaaa-2',
      'zzzzzzzz-1',
    ]);

    const tied = [
      { sessionId: 't-1', title: 'Same', status: 'succeeded' },
      { sessionId: 't-2', title: 'Same', status: 'succeeded' },
    ];
    expect(sortSessionListItems(tied, 'title').map((item) => item.sessionId)).toEqual(['t-1', 't-2']);
  });
});

describe('会话栏排序/行密度偏好（组件）', () => {
  it('默认视图：按最近更新（updatedAt）排序与既有分组，筛选菜单内出现排序与行密度控件', () => {
    renderRail();
    expect(renderedTitles()).toEqual(RECENT_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('recent');
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('comfortable');

    // 既有 data-testid / aria 语义都在
    expect(screen.getByTestId('workbench-rail-count')).toBeTruthy();
    expect(screen.getByTestId('workbench-session-list')).toBeTruthy();
    expect(screen.getByTestId('workbench-new-session')).toBeTruthy();
    expect(screen.getByPlaceholderText('搜索标题或会话 ID')).toBeTruthy();
    expect(screen.getAllByText('进行中').length).toBeGreaterThan(0);
    expect(screen.getByText('最近会话')).toBeTruthy();

    const panel = openFilterPanel();
    expect(panel).toBeTruthy();
    expect(screen.getByLabelText('按状态筛选')).toBeTruthy();
    expect(screen.getByLabelText('按类型筛选')).toBeTruthy();
    expect(screen.getByTestId('workbench-rail-sort')).toBeTruthy();
    expect(screen.getByTestId('workbench-rail-density')).toBeTruthy();
    expect(screen.getByLabelText('会话排序')).toBeTruthy();
    expect(screen.getByLabelText('行密度')).toBeTruthy();
    // R33：排序旁必须诚实标注「仅已加载页内」，不留「全局排序」的误读。
    expect(screen.getByTestId('workbench-rail-sort-scope').textContent).toBe('仅已加载页内');
    expect(screen.queryByTestId('workbench-rail-sort-scope-more')).toBeNull();
  });

  it('hasMore：旁注说明本地排序只覆盖已加载条数（不伪造全局排序）', () => {
    renderRail({ hasMore: true, total: 42, onLoadMore: vi.fn() });
    openFilterPanel();

    expect(screen.getByTestId('workbench-rail-sort-scope').textContent).toBe('仅已加载页内');
    expect(screen.getByTestId('workbench-rail-sort-scope-more').textContent).toBe(
      '本地排序仅覆盖已加载的 5 条；加载更多后范围随之扩大',
    );
    // 底座仍是服务端分页：已加载条数来自当前页，不冒充 total。
    expect(screen.getByTestId('workbench-rail-sort-scope-more').textContent).not.toContain('42');
  });

  it('选择排序即时生效（三种口径可区分）并写入 localStorage，重挂载后保持', async () => {
    renderRail();
    openFilterPanel();

    await chooseOption('workbench-rail-sort', '标题 A–Z');
    await waitFor(() => expect(renderedTitles()).toEqual(TITLE_ORDER));
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('title');
    expect(storedPreferences()).toEqual({ sort: 'title', density: 'comfortable' });

    await chooseOption('workbench-rail-sort', '创建时间');
    await waitFor(() => expect(renderedTitles()).toEqual(CREATED_ORDER));
    expect(storedPreferences()).toEqual({ sort: 'created', density: 'comfortable' });

    await chooseOption('workbench-rail-sort', '最近更新');
    await waitFor(() => expect(renderedTitles()).toEqual(RECENT_ORDER));
    expect(storedPreferences()).toEqual({ sort: 'recent', density: 'comfortable' });

    await chooseOption('workbench-rail-sort', '标题 A–Z');
    await waitFor(() => expect(renderedTitles()).toEqual(TITLE_ORDER));

    // 「刷新」：卸载后按 localStorage 重新挂载，不打开菜单也保持偏好
    cleanup();
    renderRail();
    expect(renderedTitles()).toEqual(TITLE_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('title');
    expect(screen.queryByTestId('workbench-rail-filter-panel')).toBeNull();
  });

  it('行密度：紧凑/舒适即时切换内联样式，写入 localStorage 并在重挂载后保持', async () => {
    renderRail();
    openFilterPanel();

    await chooseOption('workbench-rail-density', '紧凑');
    await waitFor(() =>
      expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('compact'),
    );
    const compactRows = screen.getAllByTestId('workbench-rail-session');
    expect(compactRows[0].style.padding).toBe('2px 10px');
    expect(compactRows[0].style.minHeight).toBe('0px');
    expect(storedPreferences()).toEqual({ sort: 'recent', density: 'compact' });

    await chooseOption('workbench-rail-density', '舒适');
    await waitFor(() =>
      expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('comfortable'),
    );
    // 舒适 = 不覆盖既有 CSS（恢复默认外观），紧凑的内联覆盖被移除
    const comfyRows = screen.getAllByTestId('workbench-rail-session');
    expect(comfyRows[0].style.padding).toBe('');
    expect(comfyRows[0].style.minHeight).toBe('');

    await chooseOption('workbench-rail-density', '紧凑');
    await waitFor(() => expect(storedPreferences()?.density).toBe('compact'));
    cleanup();
    renderRail();
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('compact');
    expect(screen.getAllByTestId('workbench-rail-session')[0].style.padding).toBe('2px 10px');
  });

  it('localStorage 坏值/不可用时回落默认：不崩溃，仍按最近更新排序渲染', () => {
    window.localStorage.setItem(SESSION_LIST_PREFERENCES_KEY, '{"sort":');
    renderRail();
    expect(renderedTitles()).toEqual(RECENT_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('recent');
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('comfortable');
    cleanup();

    window.localStorage.setItem(
      SESSION_LIST_PREFERENCES_KEY,
      JSON.stringify({ sort: 'bogus', density: 'cozy' }),
    );
    renderRail();
    expect(renderedTitles()).toEqual(RECENT_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('comfortable');
    cleanup();

    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
      throw new Error('denied');
    });
    expect(() => renderRail()).not.toThrow();
    expect(renderedTitles()).toEqual(RECENT_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('recent');
  });

  it('排序后既有搜索 / 清除筛选 / 分组 / 续页入口仍工作，排序不触发续页请求', async () => {
    const onLoadMore = vi.fn();
    renderRail({ hasMore: true, loadingMore: false, onLoadMore });
    expect(screen.getByTestId('workbench-session-load-more')).toBeTruthy();

    openFilterPanel();
    await chooseOption('workbench-rail-sort', '标题 A–Z');
    await waitFor(() => expect(renderedTitles()).toEqual(TITLE_ORDER));
    // 排序不是筛选：不改变 filterActive，不自动翻页
    expect(onLoadMore).not.toHaveBeenCalled();

    // 搜索仍按标题/ID 过滤，且结果沿用当前排序
    const search = screen.getByPlaceholderText('搜索标题或会话 ID');
    fireEvent.change(search, { target: { value: 'task' } });
    expect(renderedTitles()).toEqual(TITLE_ORDER);
    fireEvent.change(search, { target: { value: 's-2' } });
    expect(renderedTitles()).toEqual(['zeta task']);
    // 既有筛选态自动续页仍由 filterActive 驱动（与排序无关）
    await waitFor(() => expect(onLoadMore).toHaveBeenCalled());
    cleanup();

    // 无命中 → 清除筛选只清搜索/状态/类型，不重置排序偏好（不带 hasMore，避免 loading 空态）
    renderRail();
    openFilterPanel();
    await chooseOption('workbench-rail-sort', '标题 A–Z');
    await waitFor(() => expect(renderedTitles()).toEqual(TITLE_ORDER));
    const search2 = screen.getByPlaceholderText('搜索标题或会话 ID');
    fireEvent.change(search2, { target: { value: 'zzz-no-match' } });
    expect(screen.getByText('没有匹配的会话')).toBeTruthy();
    fireEvent.click(screen.getByTestId('workbench-rail-clear-filters'));
    expect(renderedTitles()).toEqual(TITLE_ORDER);
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-sort')).toBe('title');
    expect(screen.getByTestId('workbench-rail').getAttribute('data-rail-density')).toBe('comfortable');
  });

  it('分组语义保留：进行中在前、最近在后；每组内按当前排序', async () => {
    renderRail();
    openFilterPanel();
    await chooseOption('workbench-rail-sort', '创建时间');
    await waitFor(() => expect(renderedTitles()).toEqual(CREATED_ORDER));

    const groupLabels = Array.from(document.querySelectorAll('.cxwb-group-label span:first-child'))
      .map((node) => node.textContent);
    expect(groupLabels).toEqual(['进行中', '最近会话']);

    const rows = screen.getAllByTestId('workbench-rail-session');
    // 前两条是进行中（createdAt 倒序），后三条是最近（合法时间在前、非法落底）
    expect(rows.slice(0, 2).map((row) => row.getAttribute('title'))).toEqual(['zeta task', 'Beta task']);
    expect(rows.slice(2).map((row) => row.getAttribute('title')))
      .toEqual(['Gamma task', 'delta task', 'epsilon task']);
  });
});
