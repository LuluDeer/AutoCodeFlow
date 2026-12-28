/**
 * W5-6 置顶快捷入口面板单测（mock api，内存替身级）。
 *
 * 覆盖：列表渲染（类型标签 + 标题 / 目标标识）、新增置顶调用载荷、上移 / 下移重排
 * 调用顺序。不证明真后端持久化；i18n 资源直接从 workbenchPins bundle 注入，
 * 无需等 barrel 接线。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import i18n from '../i18n';
import { zh, en } from '../locales/groups/bundle/workbenchPins';
import WorkbenchPinsPanel from '../pages/workbench-pins/WorkbenchPinsPanel';
import { createPin, deletePin, listPins, reorderPins } from '../pages/workbench-pins/api';

vi.mock('../pages/workbench-pins/api', () => ({
  listPins: vi.fn(),
  createPin: vi.fn(),
  deletePin: vi.fn(),
  reorderPins: vi.fn(),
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
  })) as typeof window.matchMedia;
}

i18n.addResourceBundle('zh', 'translation', zh, true, true);
i18n.addResourceBundle('en', 'translation', en, true, true);

const PINS = [
  {
    id: 'pin-1',
    userId: 2,
    targetType: 'page' as const,
    targetRef: '/me/todo',
    title: null,
    sortOrder: 0,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
  },
  {
    id: 'pin-2',
    userId: 2,
    targetType: 'task' as const,
    targetRef: '11111111-1111-4111-8111-111111111111',
    title: '我的任务',
    sortOrder: 1,
    createdAt: '2026-12-24T00:00:00Z',
    updatedAt: '2026-12-24T00:00:00Z',
  },
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(listPins).mockResolvedValue({ items: PINS });
});

afterEach(() => {
  cleanup();
});

describe('WorkbenchPinsPanel', () => {
  it('渲染置顶列表：类型标签与标题 / 目标标识可见', async () => {
    render(<WorkbenchPinsPanel />);

    await screen.findByText('/me/todo');
    expect(screen.getAllByText('页面').length).toBeGreaterThan(0);
    expect(screen.getByText('任务')).toBeTruthy();
    expect(screen.getByText('我的任务')).toBeTruthy();
  });

  it('新增置顶：按表单载荷调用 createPin 并刷新列表', async () => {
    vi.mocked(createPin).mockResolvedValueOnce({
      id: 'pin-3',
      userId: 2,
      targetType: 'page',
      targetRef: '/run-presets',
      title: null,
      sortOrder: 2,
      createdAt: '2026-12-24T00:00:00Z',
      updatedAt: '2026-12-24T00:00:00Z',
    });
    vi.mocked(listPins).mockResolvedValue({
      items: [...PINS, {
        id: 'pin-3',
        userId: 2,
        targetType: 'page',
        targetRef: '/run-presets',
        title: null,
        sortOrder: 2,
        createdAt: '2026-12-24T00:00:00Z',
        updatedAt: '2026-12-24T00:00:00Z',
      }],
    });

    render(<WorkbenchPinsPanel />);
    await screen.findByText('/me/todo');

    fireEvent.change(screen.getByLabelText('目标标识'), { target: { value: '/run-presets' } });
    fireEvent.click(screen.getByRole('button', { name: /^置\s*顶$/ }));

    await waitFor(() =>
      expect(createPin).toHaveBeenCalledWith({
        targetType: 'page',
        targetRef: '/run-presets',
        title: undefined,
      }),
    );
    expect(await screen.findByText('/run-presets')).toBeTruthy();
  });

  it('下移：按交换后的 id 顺序调用 reorderPins', async () => {
    vi.mocked(reorderPins).mockResolvedValue({
      items: [PINS[1], PINS[0]],
    });

    render(<WorkbenchPinsPanel />);
    await screen.findByText('/me/todo');

    const moveDownButtons = screen.getAllByRole('button', { name: /下\s*移/ });
    fireEvent.click(moveDownButtons[0]);

    await waitFor(() =>
      expect(reorderPins).toHaveBeenCalledWith({ ids: ['pin-2', 'pin-1'] }),
    );
  });

  it('删除入口存在（Popconfirm 内确认后调用 deletePin）', async () => {
    render(<WorkbenchPinsPanel />);
    await screen.findByText('/me/todo');

    fireEvent.click(screen.getAllByRole('button', { name: /^取消置顶$/ })[0]);
    const confirm = await screen.findByRole('button', { name: /^确认取消置顶$/ });
    fireEvent.click(confirm);

    await waitFor(() => expect(deletePin).toHaveBeenCalledWith('pin-1'));
  });
});
