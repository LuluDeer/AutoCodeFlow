/**
 * R31 · P4 会话栏消费真实 kind / updatedAt。
 *
 * 覆盖：
 *  · 纯函数：recent 按 updatedAt 优先倒序；缺失/为 null 回退 createdAt；
 *    相同时间保持原始顺序（稳定）；非法 updatedAt / 缺失时间落底；
 *    created / title 口径不变。
 *  · kind：筛选值覆盖后端真实 kind + 旧数据缺失 kind 归一为 chat（显示与筛选共用），
 *    组件筛选下拉确实按真实 kind 过滤、行内显示本地化 kind 文案。
 *  · 组件：默认 recent 渲染顺序由 updatedAt 决定（不再是服务端/created 顺序）。
 *
 * 验收级别：单测 / 内存替身（jsdom + antd Select；不触网、不启后端）。
 * 真实 API/浏览器路径不在本切片内（R30 后端投影由 API 侧单测覆盖）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../i18n';
import WorkbenchSessionRail, { type WorkbenchSessionRailProps } from '../components/workbench/WorkbenchSessionRail';
import { sortSessionListItems } from '../components/workbench/session-list-preferences';
import {
  SESSION_KIND_COVERAGE,
  SESSION_KIND_FILTERS,
  SESSION_KIND_VALUES,
  sessionKindOf,
} from '../components/workbench/session-rail-r31';
import type { WorkbenchSessionListItem } from '../pages/workbench/types-public';
import { formatDateTime, formatRelativeTime } from '../utils/timeFormat';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

function renderRail(
  list: WorkbenchSessionListItem[],
  overrides: Partial<WorkbenchSessionRailProps> = {},
) {
  const props: WorkbenchSessionRailProps = {
    sessions: list,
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

function renderedKindLabels(): string[] {
  return screen.getAllByTestId('workbench-rail-session').map(
    (row) => row.querySelector('.cxwb-session-state')?.textContent?.trim() ?? '',
  );
}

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

beforeEach(async () => {
  await setLanguage('zh');
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  window.localStorage.clear();
});

describe('R31 sortSessionListItems：recent 消费 updatedAt', () => {
  const LIST: WorkbenchSessionListItem[] = [
    { sessionId: 'u1', title: '旧创建但刚更新', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-06-01T00:00:00.000Z' },
    { sessionId: 'u2', title: '新创建但很久没更新', status: 'succeeded', createdAt: '2026-05-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
    { sessionId: 'u3', title: '缺 updatedAt 回退 createdAt', status: 'succeeded', createdAt: '2026-03-01T00:00:00.000Z' },
    { sessionId: 'u4', title: 'updatedAt 为 null 回退 createdAt', status: 'succeeded', createdAt: '2026-04-01T00:00:00.000Z', updatedAt: null },
  ];

  it('updatedAt 优先于 createdAt 倒序，输入不被修改', () => {
    const output = sortSessionListItems(LIST, 'recent');
    expect(output.map((item) => item.title)).toEqual([
      '旧创建但刚更新',
      'updatedAt 为 null 回退 createdAt',
      '缺 updatedAt 回退 createdAt',
      '新创建但很久没更新',
    ]);
    expect(output).not.toBe(LIST);
    expect(LIST.map((item) => item.sessionId)).toEqual(['u1', 'u2', 'u3', 'u4']);
    // created 口径保持 createdAt 倒序（不被 updatedAt 影响）
    expect(sortSessionListItems(LIST, 'created').map((item) => item.title)).toEqual([
      '新创建但很久没更新',
      'updatedAt 为 null 回退 createdAt',
      '缺 updatedAt 回退 createdAt',
      '旧创建但刚更新',
    ]);
  });

  it('相同 updatedAt 保持原始相对顺序（即使 createdAt 顺序相反）', () => {
    const tied: WorkbenchSessionListItem[] = [
      { sessionId: 't1', title: 'first', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' },
      { sessionId: 't2', title: 'second', status: 'succeeded', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' },
      { sessionId: 't3', title: 'third', status: 'succeeded', createdAt: '2026-02-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' },
    ];
    expect(sortSessionListItems(tied, 'recent').map((item) => item.title))
      .toEqual(['first', 'second', 'third']);
  });

  it('非法 updatedAt / 缺失时间落底并保持相对顺序；旧数据无字段回退 createdAt', () => {
    const invalid: WorkbenchSessionListItem[] = [
      { sessionId: 'i1', title: '坏 updatedAt（createdAt 合法）', status: 'succeeded', createdAt: '2026-05-01T00:00:00.000Z', updatedAt: 'not-a-date' },
      { sessionId: 'i2', title: '合法 updatedAt', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
      { sessionId: 'i3', title: '双缺', status: 'succeeded', createdAt: null },
      { sessionId: 'i4', title: 'createdAt 非法', status: 'succeeded', createdAt: 'bad-date' },
      { sessionId: 'i5', title: '较旧但合法', status: 'succeeded', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-01-15T00:00:00.000Z' },
    ];
    expect(sortSessionListItems(invalid, 'recent').map((item) => item.title)).toEqual([
      '合法 updatedAt',
      '较旧但合法',
      '坏 updatedAt（createdAt 合法）',
      '双缺',
      'createdAt 非法',
    ]);

    // 旧后端/旧夹具：全部没有 updatedAt → 回退 createdAt 倒序（非法仍在底、顺序稳定）
    const legacy = invalid.slice(1).map((item) => ({ ...item, updatedAt: undefined }));
    expect(sortSessionListItems(legacy, 'recent').map((item) => item.title)).toEqual([
      '较旧但合法',
      '合法 updatedAt',
      '双缺',
      'createdAt 非法',
    ]);
    expect(sortSessionListItems(legacy, 'recent').map((item) => item.title))
      .toEqual(sortSessionListItems(legacy, 'created').map((item) => item.title));
  });
});

describe('R31 会话 kind 口径', () => {
  it('筛选值覆盖后端真实 kind，且类型守卫对齐前端 WorkbenchSessionKind', () => {
    expect([...SESSION_KIND_VALUES]).toEqual(['chat', 'sop_authoring', 'plan', 'employee_chat']);
    expect([...SESSION_KIND_FILTERS]).toEqual(['all', 'chat', 'sop_authoring', 'plan', 'employee_chat']);
    // 前端 WorkbenchSessionKind 的每个成员都必须有筛选项（coverage 值 ⊆ SESSION_KIND_VALUES）
    for (const value of Object.values(SESSION_KIND_COVERAGE)) {
      expect(SESSION_KIND_VALUES).toContain(value);
    }
    expect(Object.keys(SESSION_KIND_COVERAGE).sort()).toEqual(['chat', 'plan', 'sop_authoring']);
    expect(SESSION_KIND_VALUES).toContain('employee_chat');
  });

  it('sessionKindOf：缺失/空白回退 chat，真实 kind 原样保留', () => {
    expect(sessionKindOf({ kind: undefined })).toBe('chat');
    expect(sessionKindOf({ kind: null })).toBe('chat');
    expect(sessionKindOf({ kind: '   ' })).toBe('chat');
    for (const kind of SESSION_KIND_VALUES) {
      expect(sessionKindOf({ kind })).toBe(kind);
    }
    expect(sessionKindOf({ kind: 'custom_kind' })).toBe('custom_kind');
  });
});

describe('R31 WorkbenchSessionRail：真实 kind / updatedAt 消费', () => {
  const KIND_ROWS: WorkbenchSessionListItem[] = [
    { sessionId: 'k-chat', title: 'Chat row', status: 'succeeded', kind: 'chat', createdAt: '2026-04-04T00:00:00.000Z', updatedAt: '2026-04-04T00:00:00.000Z' },
    { sessionId: 'k-sop', title: 'SOP row', status: 'succeeded', kind: 'sop_authoring', createdAt: '2026-04-03T00:00:00.000Z', updatedAt: '2026-04-03T00:00:00.000Z' },
    { sessionId: 'k-plan', title: 'Plan row', status: 'succeeded', kind: 'plan', createdAt: '2026-04-02T00:00:00.000Z', updatedAt: '2026-04-02T00:00:00.000Z' },
    { sessionId: 'k-emp', title: 'Employee row', status: 'succeeded', kind: 'employee_chat', createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-04-01T00:00:00.000Z' },
    { sessionId: 'k-legacy', title: 'Legacy row', status: 'succeeded', createdAt: '2026-03-01T00:00:00.000Z', updatedAt: '2026-03-01T00:00:00.000Z' },
  ];

  it('行内显示真实 kind 文案（不再恒为「对话」）；缺 kind 的旧数据回退「对话」', () => {
    renderRail(KIND_ROWS);
    expect(renderedKindLabels()).toEqual(['对话', '起草 SOP', '计划', '员工', '对话']);
  });

  it('筛选下拉覆盖真实 kind；旧数据按 chat 参与「对话」筛选，真实 kind 各自可筛', async () => {
    renderRail(KIND_ROWS);
    fireEvent.click(screen.getByTestId('workbench-rail-filter-toggle'));
    expect(screen.getByTestId('workbench-rail-kind')).toBeTruthy();

    const kindRoot = screen.getByTestId('workbench-rail-kind');
    fireEvent.mouseDown(
      (kindRoot.querySelector('.ant-select-selector') as HTMLElement | null)
      ?? (kindRoot.querySelector('.ant-select-content') as HTMLElement | null)
      ?? kindRoot,
    );
    for (const label of ['对话', '起草 SOP', '计划', '员工']) {
      expect(await screen.findByText(label, { selector: '.ant-select-item-option-content' })).toBeTruthy();
    }

    // 选「对话」：chat 行 + 缺 kind 的旧数据行都在，其它真实 kind 被筛掉
    fireEvent.click(screen.getByText('对话', { selector: '.ant-select-item-option-content' }));
    await waitFor(() => expect(renderedTitles()).toEqual(['Chat row', 'Legacy row']));
    expect(renderedKindLabels()).toEqual(['对话', '对话']);

    await chooseOption('workbench-rail-kind', '起草 SOP');
    await waitFor(() => expect(renderedTitles()).toEqual(['SOP row']));
    await chooseOption('workbench-rail-kind', '计划');
    await waitFor(() => expect(renderedTitles()).toEqual(['Plan row']));
    await chooseOption('workbench-rail-kind', '员工');
    await waitFor(() => expect(renderedTitles()).toEqual(['Employee row']));
  });

  it('默认渲染顺序按 updatedAt（而非 createdAt / 服务端顺序）', () => {
    renderRail([
      { sessionId: 'o1', title: 'created-old updated-new', status: 'succeeded', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-05-01T00:00:00.000Z' },
      { sessionId: 'o2', title: 'created-new updated-old', status: 'succeeded', createdAt: '2026-04-01T00:00:00.000Z', updatedAt: '2026-02-01T00:00:00.000Z' },
      { sessionId: 'o3', title: 'no updatedAt', status: 'succeeded', createdAt: '2026-03-01T00:00:00.000Z' },
    ]);
    expect(renderedTitles()).toEqual([
      'created-old updated-new',
      'no updatedAt',
      'created-new updated-old',
    ]);
  });

  it('行内相对时间与 title 绝对时间都用 updatedAt（与最近更新排序同源）', () => {
    const createdAt = '2026-01-01T00:00:00.000Z';
    const updatedAt = '2026-06-01T00:00:00.000Z';
    renderRail([
      { sessionId: 'time-1', title: 'old created updated recently', status: 'succeeded', createdAt, updatedAt },
    ]);
    const row = screen.getByTestId('workbench-rail-session');
    const time = row.querySelector('.cxwb-session-time') as HTMLElement | null;
    expect(time).not.toBeNull();
    expect(time?.textContent).toBe(formatRelativeTime(updatedAt));
    expect(time?.textContent).not.toBe(formatRelativeTime(createdAt));
    expect(time?.getAttribute('title')).toBe(formatDateTime(updatedAt));
    expect(time?.getAttribute('title')).not.toBe(formatDateTime(createdAt));
  });

  it('updatedAt 缺失或 null 时行时间回退 createdAt', () => {
    const createdAt = '2026-03-01T00:00:00.000Z';
    renderRail([
      { sessionId: 'time-2', title: 'missing updatedAt', status: 'succeeded', createdAt },
      { sessionId: 'time-3', title: 'null updatedAt', status: 'succeeded', createdAt, updatedAt: null },
    ]);
    for (const row of screen.getAllByTestId('workbench-rail-session')) {
      const time = row.querySelector('.cxwb-session-time') as HTMLElement | null;
      expect(time?.textContent).toBe(formatRelativeTime(createdAt));
      expect(time?.getAttribute('title')).toBe(formatDateTime(createdAt));
    }
  });
});
