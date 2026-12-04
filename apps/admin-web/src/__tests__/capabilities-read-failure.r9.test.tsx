/**
 * Round 9 · task-39（运行时审计）缺陷 A：能力注册表**读失败被渲染成「一个能力都没有」**。
 *
 * ## 缺陷现场
 *
 * `GET /capabilities` reject 时：
 *   · `const { data: capabilities = [] } = useQuery(...)` ⇒ 行集退化为 `[]`；
 *   · 表格 `dataSource={capabilities}` + `locale={{ emptyText: t('capabilities.empty') }}`
 *     ⇒ 表体渲染「暂无已登记的能力」；
 *   · 同一屏上方还挂着一条「能力列表加载失败」Alert。
 *
 * 于是页面同时说了两句互相矛盾的话：**「加载失败」** 与 **「一个都没登记」**。
 * 后者是**假事实**——它恰好是本仓反复记录的那一类（R5 的 SOP、R6 的执行页同款）：
 * 「没读到」与「没有」方向相反，前者该重试、后者该去登记。
 *
 * ## 第二层（同一根因）
 *
 * `useDefaultCapabilityKey` 在 `capabilities.length === 0` 时把 key 重置为 `''`
 * ⇒ 点「解析 / 导出」得到 **「请先选择一个能力标识。」**。
 * 但下拉里**一个可选项都没有**（读失败），用户无法「先选一个」——这句提示把
 * 「我们没读到」说成了「你还没选」，指错了下一步。
 *
 * ## 既有约定（本仓同类页面的正确形态）
 *
 * `SopsPage`：`locale={loadError ? { emptyText: null } : ...}`（错误态不渲染空态）。
 * `ApplicationListPage`：`emptyText: shouldShowSkeleton(loading, loadError, ...)`
 * 并在 `loadError` 时改写空态。本页是**唯一的例外**。
 *
 * ## 反证（控制组）
 *
 * ③ 断言**真的读到且为空**时「暂无已登记的能力」**仍然出现**——修法必须区分
 * 「读失败」与「真空」，不能靠删掉空态蒙混过关。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CapabilitiesPage from '../pages/CapabilitiesPage';
import { capabilitiesApi } from '../api/capabilities';
import i18n from '../i18n';

vi.mock('../api/capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/capabilities')>();
  return {
    ...actual,
    capabilitiesApi: {
      list: vi.fn(),
      create: vi.fn(),
      update: vi.fn(),
      remove: vi.fn(),
      resolve: vi.fn(),
      dump: vi.fn(),
      transfer: vi.fn(),
    },
  };
});

vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

vi.mock('../store/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../store/auth')>();
  return {
    ...actual,
    useAuthStore: Object.assign(
      ((selector?: (s: ReturnType<typeof actual.useAuthStore.getState>) => unknown) =>
        selector
          ? selector({ ...actual.useAuthStore.getState(), user: { id: 1, username: 'admin', role: 'admin' } })
          : (undefined as never)) as typeof actual.useAuthStore,
      actual.useAuthStore,
    ),
  };
});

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

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <CapabilitiesPage />
    </QueryClientProvider>,
  );
}

beforeEach(async () => {
  await i18n.changeLanguage('zh');
  vi.mocked(capabilitiesApi.list).mockReset();
});

afterEach(async () => {
  cleanup();
  vi.restoreAllMocks();
  await i18n.changeLanguage('zh');
});

describe('R9-A：能力列表读失败 ≠ 一个能力都没有', () => {
  it('① 读失败时不得渲染「暂无已登记的能力」（假事实），且错误块仍在', async () => {
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('网关超时'));

    renderPage();

    // 错误如实呈现（既有行为，不能为了修空态把它一起删掉）
    expect(await screen.findByText('能力列表加载失败')).toBeTruthy();

    // ❌ 当前实现：表体同时渲染「暂无已登记的能力」——把「没读到」说成「没有」
    expect(screen.queryByText('暂无已登记的能力')).toBeNull();
  });

  it('② 读失败时点「解析」不得报「请先选择一个能力标识」（下拉里没有可选项）', async () => {
    vi.mocked(capabilitiesApi.list).mockRejectedValue(new Error('网关超时'));

    renderPage();
    await screen.findByText('能力列表加载失败');

    fireEvent.click(screen.getByTestId('resolve-submit'));

    // ❌ 当前实现：setResolveError('请先选择一个能力标识。') —— 指错了下一步
    await waitFor(() => {
      expect(screen.queryByText('请先选择一个能力标识。')).toBeNull();
    });
    // 必须给出**正确**的下一步：读失败 ⇒ 重试加载（而不是「去选一个」）
    expect(screen.getByText(/能力列表未加载成功/)).toBeTruthy();
  });

  it('③ 控制组：真的读到且为空时，「暂无已登记的能力」仍然出现', async () => {
    vi.mocked(capabilitiesApi.list).mockResolvedValue([]);

    renderPage();

    expect(await screen.findByText('暂无已登记的能力')).toBeTruthy();
    expect(screen.queryByText('能力列表加载失败')).toBeNull();
  });
});
