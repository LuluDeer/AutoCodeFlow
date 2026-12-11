/**
 * R10 / AR-01：列表紧凑断点回归。
 *
 * R8 的 `(max-width: 1199px)` 在 1200–1366 会恢复全列，而内容区仍小于
 * `scroll.x`，固定操作列盖住关键列。R10 把紧凑档上提到 `<1440`：
 * 1439 及以下必须紧凑，1440 起必须全列（验收基线）。
 *
 * 同时钉住 jsdom 的默认口径：没有 matchMedia 时返回 false（全列），
 * 否则既有桌面用例会集体退化。
 */
import { describe, it, expect, afterEach } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import {
  LIST_TABLE_COMPACT_MAX_WIDTH,
  LIST_TABLE_COMPACT_QUERY,
  useListTableCompact,
} from '../pages/task-list/useListTableCompact';

function Probe() {
  const compact = useListTableCompact();
  return <div data-testid="compact-probe" data-compact={String(compact)} />;
}

const originalMatchMedia = window.matchMedia;
let viewportWidth = 1024;

function installMatchMedia() {
  window.matchMedia = ((query: string) => ({
    matches: query === LIST_TABLE_COMPACT_QUERY
      ? viewportWidth <= LIST_TABLE_COMPACT_MAX_WIDTH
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
    cleanup();

    viewportWidth = 1439;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('true');
    cleanup();

    viewportWidth = 1440;
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('false');
  });

  it('无 matchMedia（jsdom 默认）时返回全列，既有桌面用例不退化', () => {
    Reflect.deleteProperty(window, 'matchMedia');
    render(<Probe />);
    expect(screen.getByTestId('compact-probe').dataset.compact).toBe('false');
  });
});
