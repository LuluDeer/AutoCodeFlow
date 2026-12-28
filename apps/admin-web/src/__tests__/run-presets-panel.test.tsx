/**
 * W4-3：运行预设面板组件测试。
 *
 * mock `pages/run-presets/api.ts`：列表渲染、保存预设 payload、触发执行调用对齐
 * 后端 DTO。绑定目标（targetKind/targetId）渲染，不弹目标选择器。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  render,
  screen,
  cleanup,
  fireEvent,
  waitFor,
  act,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import i18n from '../i18n';
import RunPresetsPanel from '../pages/run-presets/RunPresetsPanel';
import { runPresetsApi } from '../pages/run-presets/api';
import runPresetsZh from '../locales/groups/runPresets.zh';
import { useAuthStore } from '../store/auth';
import type { RunPreset } from '../pages/run-presets/types';

vi.mock('../pages/run-presets/api', () => ({
  runPresetsApi: {
    list: vi.fn(),
    schemaTemplate: vi.fn(),
    create: vi.fn(),
    get: vi.fn(),
    update: vi.fn(),
    remove: vi.fn(),
    runById: vi.fn(),
    runAdhoc: vi.fn(),
  },
}));

const mocked = vi.mocked(runPresetsApi);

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

const presetRow = (over: Partial<RunPreset> = {}): RunPreset => ({
  id: 'p1111111-1111-4111-8111-111111111111',
  name: '周报生成预设',
  description: null,
  targetKind: 'task_template',
  targetId: 'tpl-11111111-1111-4111-8111-111111111111',
  paramsSchema: [{ name: 'topic', label: '主题', type: 'text' }],
  values: { topic: '迭代周报' },
  visibility: 'team',
  ownerUserId: 1,
  createdAt: '2026-12-24T01:00:00Z',
  updatedAt: '2026-12-24T01:00:00Z',
  ...over,
});

function renderPanel() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <RunPresetsPanel targetKind="task_template" targetId="tpl-11111111-1111-4111-8111-111111111111" />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  i18n.addResourceBundle('zh', 'translation', runPresetsZh, true, true);
  act(() => {
    i18n.changeLanguage('zh');
  });
  useAuthStore.setState({ user: { id: 1, username: 'owner', role: 'user' } });
});

afterEach(() => {
  cleanup();
});

describe('W4-3 RunPresetsPanel', () => {
  it('渲染可见预设列表，团队预设与我的预设分页签', async () => {
    mocked.list.mockResolvedValue({
      items: [
        presetRow(),
        presetRow({ id: 'p2222222-2222-4111-8111-222222222222', ownerUserId: 2, visibility: 'private' }),
      ],
      total: 2,
      page: 1,
      pageSize: 20,
    });
    renderPanel();

    expect(await screen.findByText('周报生成预设')).toBeTruthy();
    expect(mocked.list).toHaveBeenCalledWith({
      targetKind: 'task_template',
      targetId: 'tpl-11111111-1111-4111-8111-111111111111',
    });
  });

  it('保存预设：提交 payload 携带目标、模式与可见性', async () => {
    mocked.list.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
    mocked.create.mockResolvedValue(presetRow());
    renderPanel();

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '保存预设' })).toBeTruthy(),
    );
    fireEvent.click(screen.getByRole('button', { name: '保存预设' }));

    const nameInput = await screen.findByLabelText('预设名称');
    fireEvent.change(nameInput, { target: { value: '新预设' } });
    fireEvent.click(screen.getByTestId('run-preset-form-submit'));

    await waitFor(() => {
      expect(mocked.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: '新预设',
          targetKind: 'task_template',
          targetId: 'tpl-11111111-1111-4111-8111-111111111111',
          visibility: 'private',
          paramsSchema: [],
          values: {},
        }),
      );
    });
  });

  it('触发执行：确认后调用 runById 并展示新建标识', async () => {
    mocked.list.mockResolvedValue({ items: [presetRow()], total: 1, page: 1, pageSize: 20 });
    mocked.runById.mockResolvedValue({ kind: 'task', id: 'task-9999' });
    renderPanel();

    const runButton = await screen.findByRole('button', { name: '生成 / 执行' });
    fireEvent.click(runButton);

    const confirmButton = await screen.findByTestId('run-preset-run-confirm');
    fireEvent.click(confirmButton);

    await waitFor(() => {
      expect(mocked.runById).toHaveBeenCalledWith(presetRow().id, expect.objectContaining({}));
    });
    expect(await screen.findByText(/task-9999/)).toBeTruthy();
  });

  it('非属主不显示编辑 / 删除按钮', async () => {
    useAuthStore.setState({ user: { id: 9, username: 'other', role: 'user' } });
    mocked.list.mockResolvedValue({
      items: [presetRow({ ownerUserId: 2, visibility: 'team' })],
      total: 1,
      page: 1,
      pageSize: 20,
    });
    renderPanel();

    await screen.findByText('周报生成预设');
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull();
    expect(screen.queryByRole('button', { name: '删除' })).toBeNull();
  });
});
