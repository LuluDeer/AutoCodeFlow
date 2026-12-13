/**
 * R10 / AR-01：列表紧凑断点回归。
 *
 * R8 的 `(max-width: 1199px)` 在 1200–1366 会恢复全列，而内容区仍小于
 * `scroll.x`，固定操作列盖住关键列。R10 把紧凑档上提到 `<1440`：
 * 1439 及以下必须紧凑，1440 起必须全列（验收基线）。
 * AR-381-06 再补第二档：1023 及以下（769–1023）为「窄屏列集合」，
 * 1024 起回到紧凑档、1440 起全列。
 *
 * 同时钉住 jsdom 的默认口径：没有 matchMedia 时返回 false（全列），
 * 否则既有桌面用例会集体退化。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  LIST_TABLE_COMPACT_MAX_WIDTH,
  LIST_TABLE_COMPACT_QUERY,
  LIST_TABLE_NARROW_HIDDEN_KEYS,
  LIST_TABLE_NARROW_MAX_WIDTH,
  LIST_TABLE_NARROW_QUERY,
  useListTableCompact,
  useListTableNarrow,
} from '../pages/task-list/useListTableCompact';

function Probe() {
  const compact = useListTableCompact();
  const narrow = useListTableNarrow();
  return (
    <div
      data-testid="compact-probe"
      data-compact={String(compact)}
      data-narrow={String(narrow)}
    />
  );
}

const originalMatchMedia = window.matchMedia;
let viewportWidth = 1024;

function installMatchMedia() {
  window.matchMedia = ((query: string) => ({
    matches: query === LIST_TABLE_COMPACT_QUERY
      ? viewportWidth <= LIST_TABLE_COMPACT_MAX_WIDTH
      : query === LIST_TABLE_NARROW_QUERY
        ? viewportWidth <= LIST_TABLE_NARROW_MAX_WIDTH
        : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

afterEach(() => {
  cleanup();
  if (originalMatchMedia) window.matchMedia = originalMatchMedia;
  else Reflect.deleteProperty(window, 'matchMedia');
});

describe('R10 列表紧凑断点', () => {
  it('媒体查询与断点常量是 1439（不是 R8 的 1199）', () => {
    expect(LIST_TABLE_COMPACT_QUERY).toBe('(max-width: 1439px)');
    expect(LIST_TABLE_COMPACT_MAX_WIDTH).toBe(1439);
  });

  it('1439 及以下返回紧凑，1440 起返回全列', () => {
    installMatchMedia();

    viewportWidth = 1024;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('true');
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('false');
    cleanup();

    viewportWidth = 1439;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('true');
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('false');
    cleanup();

    viewportWidth = 1440;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('false');
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('false');
  });

  it('无 matchMedia（jsdom 默认）时返回全列，既有桌面用例不退化', () => {
    Reflect.deleteProperty(window, 'matchMedia');
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('false');
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('false');
  });
});

describe('AR-381-06 列表窄屏第二档（769–1023）', () => {
  it('媒体查询与断点常量是 1023（1024 起回到紧凑档）', () => {
    expect(LIST_TABLE_NARROW_QUERY).toBe('(max-width: 1023px)');
    expect(LIST_TABLE_NARROW_MAX_WIDTH).toBe(1023);
  });

  it('1023 及以下 narrow=true，1024 起 narrow=false 且仍 compact=true', () => {
    installMatchMedia();

    viewportWidth = 769;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('true');
    cleanup();

    viewportWidth = 820;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('true');
    cleanup();

    viewportWidth = 1023;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('true');
    cleanup();

    viewportWidth = 1024;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.narrow).toBe('false');
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('true');
  });

  it('窄屏列集合：每页只额外收起一个低优先列，任务列保留上次执行', () => {
    expect(LIST_TABLE_NARROW_HIDDEN_KEYS).toEqual({
      tasks: [],
      executions: ['startTime'],
      applications: ['lastDeployedAt'],
      users: ['createdAt'],
      employees: ['updatedAt'],
    });
  });
});
