import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import PageSkeleton from '../components/PageSkeleton';
import ActionableEmptyState from '../components/feedback/ActionableEmptyState';
import WorkbenchCenter from '../pages/workbench/WorkbenchCenter';
import SopsPage from '../pages/SopsPage';
import ArtifactsPage from '../pages/ArtifactsPage';
import { sopsApi } from '../api/sops';
import { useAllTasksForNames, useApplicationsList, useArtifactsIndex } from '../api/queries';
import { useIsMobile } from '../hooks/useIsMobile';
import { setLanguage } from '../i18n';

vi.mock('../api/sops', () => ({
  sopsApi: {
    list: vi.fn(),
    get: vi.fn(),
    versions: vi.fn(),
    assignments: vi.fn(),
    assignmentMedia: vi.fn(),
    createDraft: vi.fn(),
    updateDraft: vi.fn(),
    publish: vi.fn(),
    assign: vi.fn(),
    deprecate: vi.fn(),
    restore: vi.fn(),
    clarifications: vi.fn(),
    replyClarification: vi.fn(),
    cancelAssignment: vi.fn(),
  },
}));

vi.mock('../api/queries', () => ({
  useArtifactsIndex: vi.fn(),
  useApplicationsList: vi.fn(),
  useAllTasksForNames: vi.fn(),
}));

vi.mock('../hooks/useIsMobile', () => ({
  useIsMobile: vi.fn(),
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
  })) as unknown as typeof window.matchMedia;
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="route-probe">{`${loc.pathname}${loc.search}`}</div>;
}

beforeEach(async () => {
  await setLanguage('zh');
  vi.mocked(useIsMobile).mockReturnValue(false);
  vi.mocked(sopsApi.list).mockReset().mockResolvedValue({ items: [], total: 0 });
  vi.mocked(useApplicationsList).mockReturnValue({ data: [] } as never);
  vi.mocked(useAllTasksForNames).mockReturnValue({ data: { items: [] } } as never);
  vi.mocked(useArtifactsIndex).mockReturnValue({
    data: { items: [], total: 0, page: 1, pageSize: 20, totalPages: 1 },
    isLoading: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: vi.fn(),
  } as never);
});

afterEach(async () => {
  cleanup();
  await setLanguage('zh');
  vi.restoreAllMocks();
});

describe('UX-OPT-7 PageSkeleton 四种同构骨架形态', () => {
  it('table：渲染仿表头 + 默认 5 行错落多列（与 .ant-skeleton 数量守卫兼容）', () => {
    const { container } = render(<PageSkeleton variant="table" />);
    const root = screen.getByTestId('page-skeleton');
    expect(root.getAttribute('data-variant')).toBe('table');
    expect(container.querySelector('.acf-skel-table__head')).toBeTruthy();
    expect(container.querySelectorAll('.acf-skel-table__row').length).toBe(5);
    expect(container.querySelectorAll('.ant-skeleton').length).toBe(5);
    expect(container.querySelectorAll('.acf-motion-shimmer').length).toBeGreaterThan(10);
  });

  it('cards：渲染响应式卡片网格（保持 .ant-card 与 .ant-skeleton 数量对齐）', () => {
    const { container } = render(<PageSkeleton variant="cards" rows={3} />);
    const root = screen.getByTestId('page-skeleton');
    expect(root.getAttribute('data-variant')).toBe('cards');
    expect(root.classList.contains('acf-skel-cards')).toBe(true);
    expect(container.querySelectorAll('.ant-card').length).toBe(3);
    expect(container.querySelectorAll('.ant-skeleton').length).toBe(3);
    expect(container.querySelectorAll('.acf-skel-card__head').length).toBe(3);
  });

  it('detail：渲染顶部标题 + 元信息条 + 双栏内容块', () => {
    const { container } = render(<PageSkeleton variant="detail" rows={4} />);
    const root = screen.getByTestId('page-skeleton');
    expect(root.getAttribute('data-variant')).toBe('detail');
    expect(container.querySelector('.acf-skel-detail__head')).toBeTruthy();
    expect(container.querySelector('.acf-skel-detail__meta')).toBeTruthy();
    expect(container.querySelectorAll('.acf-skel-detail__panel').length).toBe(2);
    expect(container.querySelectorAll('.acf-motion-shimmer').length).toBeGreaterThan(10);
  });

  it('timeline：渲染工作台对话气泡与工具折行占位，直接复用 .acf-motion-shimmer', () => {
    const { container } = render(<PageSkeleton variant="timeline" />);
    const root = screen.getByTestId('page-skeleton');
    expect(root.getAttribute('data-variant')).toBe('timeline');
    expect(container.querySelectorAll('.acf-skel-turn').length).toBe(3);
    expect(container.querySelector('.acf-skel-bubble--user')).toBeTruthy();
    expect(container.querySelector('.acf-skel-turn--assistant')).toBeTruthy();
    expect(container.querySelector('.acf-skel-tool-fold')).toBeTruthy();
    expect(container.querySelectorAll('.acf-motion-shimmer').length).toBeGreaterThan(8);
  });
});

describe('UX-OPT-7 ActionableEmptyState 起步卡片与键盘可访问性', () => {
  it('复用 StateBlock / .acf-motion-card-lift / .acf-motion-stagger，支持点击与 Tab/Enter/Space', async () => {
    const user = userEvent.setup();
    const first = vi.fn();
    const second = vi.fn();
    const third = vi.fn();

    const { container } = render(
      <ActionableEmptyState
        testId="demo-empty"
        title="暂无记录"
        description="选一张起步卡立即开始"
        startersLabel="起步方式"
        starters={[
          { key: 'a', title: '方式一', description: '说明一', onClick: first, testId: 'starter-a' },
          { key: 'b', title: '方式二', description: '说明二', onClick: second, testId: 'starter-b' },
          { key: 'c', title: '方式三', description: '说明三', onClick: third, disabled: true, testId: 'starter-c' },
        ]}
      />,
    );

    expect(container.querySelector('.acf-fb-state')).toBeTruthy();
    const grid = container.querySelector('.acf-empty-starters');
    expect(grid?.classList.contains('acf-motion-stagger')).toBe(true);
    expect(grid?.getAttribute('data-cols')).toBe('3');

    const btnA = screen.getByTestId('starter-a');
    const btnB = screen.getByTestId('starter-b');
    const btnC = screen.getByTestId('starter-c') as HTMLButtonElement;
    expect(btnA.classList.contains('acf-motion-card-lift')).toBe(true);
    expect(btnC.disabled).toBe(true);

    // Tab 聚焦 + Enter 触发一次
    await user.tab();
    expect(document.activeElement).toBe(btnA);
    await user.keyboard('{Enter}');
    expect(first).toHaveBeenCalledTimes(1);

    // Tab 到第二张 + Space 触发一次
    await user.tab();
    expect(document.activeElement).toBe(btnB);
    await user.keyboard(' ');
    expect(second).toHaveBeenCalledTimes(1);

    // jsdom fireEvent.keyDown Enter/Space 同样生效，禁用卡不触发
    fireEvent.keyDown(btnA, { key: ' ' });
    expect(first).toHaveBeenCalledTimes(2);
    fireEvent.click(btnC);
    fireEvent.keyDown(btnC, { key: 'Enter' });
    expect(third).not.toHaveBeenCalled();
  });
});

describe('UX-OPT-7 高频页面落地：WorkbenchCenter / SopsPage / ArtifactsPage', () => {
  it('WorkbenchCenter：详情首屏加载态渲染 timeline 骨架，空态起步组挂 .acf-motion-stagger，detailRetrying 保留行内 Spin', () => {
    const commonProps = {
      live: false,
      running: false,
      sending: false,
      actingKey: null,
      starterPrompt: '',
      starterCadence: 'once' as const,
      seedToken: 0,
      onSend: vi.fn(),
      onCancel: vi.fn(),
      onDecide: vi.fn(),
      onRetry: vi.fn(),
    };

    const { rerender, container } = render(
      <MemoryRouter>
        <WorkbenchCenter {...commonProps} detail={null} sessionId={null} />
      </MemoryRouter>,
    );
    const suggest = screen.getByTestId('workbench-center-empty');
    expect(suggest.classList.contains('cxwb-suggest')).toBe(true);
    expect(suggest.classList.contains('acf-motion-stagger')).toBe(true);
    expect(screen.getByTestId('workbench-empty-start')).toBeTruthy();

    // 会话详情首屏加载：timeline 骨架替代裸 Spin
    rerender(
      <MemoryRouter>
        <WorkbenchCenter {...commonProps} detail={null} sessionId="sess-12345678" />
      </MemoryRouter>,
    );
    const loadingBox = screen.getByTestId('workbench-detail-loading');
    const skeleton = screen.getByTestId('page-skeleton');
    expect(loadingBox.contains(skeleton)).toBe(true);
    expect(skeleton.getAttribute('data-variant')).toBe('timeline');
    expect(loadingBox.querySelector('.ant-spin')).toBeNull();

    // 错误重试态：保留 detailError 与 detailRetrying 行内小 Spin
    rerender(
      <MemoryRouter>
        <WorkbenchCenter
          {...commonProps}
          detail={null}
          sessionId="sess-12345678"
          detailError={new Error('HTTP 500')}
          detailRetrying
          onRetryDetail={vi.fn()}
        />
      </MemoryRouter>,
    );
    expect(screen.getByTestId('workbench-detail-error')).toBeTruthy();
    const retrying = screen.getByTestId('workbench-detail-retrying');
    expect(retrying.querySelector('.ant-spin')).toBeTruthy();
    expect(container.querySelector('[data-testid="page-skeleton"]')).toBeNull();
  });

  it('SopsPage：真正零数据空态展示 3 张起步引导卡，保留「暂无 SOP」文案并可分别触发新建/录屏/工作台', async () => {
    render(
      <MemoryRouter initialEntries={['/sops']}>
        <Routes>
          <Route path="/sops" element={<SopsPage />} />
          <Route path="/sops/from-video" element={<LocationProbe />} />
          <Route path="/workbench" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('sops-empty-starters')).toBeTruthy();
    expect(screen.getByText('暂无 SOP')).toBeTruthy();
    expect(screen.getByTestId('sops-starter-new-draft')).toBeTruthy();
    expect(screen.getByTestId('sops-starter-from-video')).toBeTruthy();
    expect(screen.getByTestId('sops-starter-workbench')).toBeTruthy();

    // 点「新建空白 SOP」打开草稿弹窗
    fireEvent.click(screen.getByTestId('sops-starter-new-draft'));
    await waitFor(() => expect(screen.getByText('保存草稿')).toBeTruthy());
  });

  it('SopsPage：录屏提取卡片跳 /sops/from-video，工作台起草卡片跳 /workbench', async () => {
    render(
      <MemoryRouter initialEntries={['/sops']}>
        <Routes>
          <Route path="/sops" element={<SopsPage />} />
          <Route path="/sops/from-video" element={<LocationProbe />} />
          <Route path="/workbench" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByTestId('sops-starter-from-video'));
    expect((await screen.findByTestId('route-probe')).textContent).toBe('/sops/from-video');

    cleanup();
    render(
      <MemoryRouter initialEntries={['/sops']}>
        <Routes>
          <Route path="/sops" element={<SopsPage />} />
          <Route path="/workbench" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByTestId('sops-starter-workbench'));
    expect((await screen.findByTestId('route-probe')).textContent).toBe('/workbench');
  });

  it('SopsPage：英文语言下三张起步卡片与标题全部完整翻译', async () => {
    await setLanguage('en');
    render(
      <MemoryRouter initialEntries={['/sops']}>
        <SopsPage />
      </MemoryRouter>,
    );

    expect(await screen.findByText('No SOPs yet')).toBeTruthy();
    expect(screen.getByText('Create blank SOP')).toBeTruthy();
    expect(screen.getByText('Extract SOP from video')).toBeTruthy();
    expect(screen.getByText('Draft with Workbench')).toBeTruthy();
  });

  it('ArtifactsPage：零产物空态渲染 2 张起步卡并保留原描述，筛选无结果仍走筛选空态', async () => {
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <Routes>
          <Route path="/artifacts" element={<ArtifactsPage />} />
          <Route path="/workbench" element={<LocationProbe />} />
          <Route path="/executions" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    expect(await screen.findByTestId('artifacts-empty-starters')).toBeTruthy();
    expect(screen.getByText(/还没有任何执行产物/)).toBeTruthy();

    // 卡片 1：前往工作台
    fireEvent.click(screen.getByTestId('artifacts-starter-workbench'));
    expect((await screen.findByTestId('route-probe')).textContent).toBe('/workbench');

    // 卡片 2：查看执行记录
    cleanup();
    render(
      <MemoryRouter initialEntries={['/artifacts']}>
        <Routes>
          <Route path="/artifacts" element={<ArtifactsPage />} />
          <Route path="/executions" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByTestId('artifacts-starter-executions'));
    expect((await screen.findByTestId('route-probe')).textContent).toBe('/executions');

    // 筛选无结果：不展示起步卡，保留清除筛选空态
    cleanup();
    render(
      <MemoryRouter initialEntries={['/artifacts?q=nonexistent']}>
        <ArtifactsPage />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/该筛选条件下没有产物/)).toBeTruthy();
    expect(screen.queryByTestId('artifacts-empty-starters')).toBeNull();
  });
});

describe('UX-OPT-7 样式契约守卫（ux-skeleton-empty.css）', () => {
  const css = readFileSync(join(__dirname, '..', 'styles', 'ux-skeleton-empty.css'), 'utf-8');

  it('严禁 transition: all，具备完整 prefers-reduced-motion 与暗色双主题覆写', () => {
    expect(css).not.toMatch(/transition(?:-property)?\s*:[^;]*\ball\b/i);
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(css).toContain("html[data-theme='dark']");
    expect(css).not.toMatch(/#fff(?:fff)?\b|\bwhite\b/i);
  });
});
