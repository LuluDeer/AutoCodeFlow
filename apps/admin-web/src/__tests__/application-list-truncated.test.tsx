/**
 * R1-2：应用列表**截断提示**（`X-Result-Truncated`）的接入回归。
 *
 * ## 守的是什么
 *
 * 后端 `GET /applications` 有 500 行硬上限、按 createdAt DESC 截断，且**不改响应
 * 体形状**（信封里仍是裸数组）——截断事实只走响应头。若前端不读这个信号，
 * 用户看到的就是「只有这么多应用」：在做「这个应用能不能删」的判断时，
 * 看不见的行等于不存在。本文件钉住两侧：
 *   ① 有信号（truncated=true）⇒ 页面出现「仅显示前 N 条」提示，且 N 取自
 *      服务端 `limit`（不是前端硬编码的 500）；
 *   ② 无信号（truncated=false / 头缺失）⇒ 提示**不出现**（不许对全量列表假报警）。
 *
 * ## 断言层级
 *
 * jsdom + 组件渲染（真表格、真 i18n 文案）+ 假 api 模块。不覆盖真实 HTTP
 * 响应头的跨域 expose 行为（那是部署面，见交接说明）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import ApplicationListPage from '../pages/ApplicationListPage';
import { applicationsApi, deploymentsApi } from '../api/applications';
import { executorsApi } from '../api/executors';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  applicationsApi: {
    list: vi.fn(),
    // R1-2：带截断信号的读法（页面优先走它）
    listWithTruncation: vi.fn(),
    delete: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    upload: vi.fn(),
  },
  deploymentsApi: { list: vi.fn(), stats: vi.fn().mockResolvedValue([]), deploy: vi.fn() },
  mutexGroupsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../api/executors', () => ({
  executorsApi: { list: vi.fn(), picker: vi.fn() },
}));

// jsdom 缺失 antd 依赖的浏览器 API（对齐既有页面测试先例）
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

const APP = {
  id: 'app-1',
  name: 'refund-sync',
  runtime: 'python',
  version: '1.0.0',
  status: 'active',
} as never;

/** 提示的判定锚点：文案里的「仅显示最近创建的 N 条」，N 必须来自服务端 limit。 */
const TRUNCATED_HINT = (limit: number) => `仅显示最近创建的 ${limit} 条`;

function renderPage() {
  return render(
    <MemoryRouter>
      <ApplicationListPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } as never });
  vi.mocked(applicationsApi.listWithTruncation).mockReset();
  vi.mocked(applicationsApi.list).mockReset();
  vi.mocked(deploymentsApi.stats).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.list).mockReset().mockResolvedValue([] as never);
  vi.mocked(executorsApi.picker)
    .mockReset()
    .mockResolvedValue({ items: [], total: 0, truncated: false, limit: 2000 } as never);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ApplicationListPage 截断提示（R1-2）', () => {
  it('truncated=true → 渲染「仅显示最近创建的 N 条」，N 用服务端 limit（不是硬编码 500）', async () => {
    vi.mocked(applicationsApi.listWithTruncation).mockResolvedValue({
      rows: [APP],
      truncated: true,
      // 故意给非 500 的上限：证明文案跟随服务端，而非前端常量。
      limit: 777,
    } as never);

    renderPage();

    // 主列表照常渲染（提示是附加信息，不遮蔽数据）
    await waitFor(() => expect(screen.getByText('refund-sync')).toBeTruthy());
    await waitFor(() => expect(screen.getByText(new RegExp(TRUNCATED_HINT(777)))).toBeTruthy());
    // 硬编码 500 的假文案不得出现（后端调上限后 UI 不许撒谎）
    expect(screen.queryByText(new RegExp(TRUNCATED_HINT(500)))).toBeNull();
  });

  it('truncated=false → 不渲染任何截断提示（全量列表不假报警）', async () => {
    vi.mocked(applicationsApi.listWithTruncation).mockResolvedValue({
      rows: [APP],
      truncated: false,
      limit: 500,
    } as never);

    renderPage();

    await waitFor(() => expect(screen.getByText('refund-sync')).toBeTruthy());
    expect(screen.queryByText(/仅显示最近创建的/)).toBeNull();
  });

  it('信号通道缺席（api 模块没有 listWithTruncation）→ 退回纯行数组读法，且不显示提示', async () => {
    // 模拟旧构建 / 局部替身：只有 list。页面必须照常渲染，不得因观测通道
    // 缺失而整页失败，也不得凭空说「被截断了」。
    const api = applicationsApi as unknown as Record<string, unknown>;
    const saved = api.listWithTruncation;
    delete api.listWithTruncation;
    vi.mocked(applicationsApi.list).mockResolvedValue([APP] as never);
    try {
      renderPage();
      await waitFor(() => expect(screen.getByText('refund-sync')).toBeTruthy());
      expect(screen.queryByText(/仅显示最近创建的/)).toBeNull();
    } finally {
      api.listWithTruncation = saved;
    }
  });
});