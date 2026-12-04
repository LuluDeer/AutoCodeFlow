// @vitest-environment jsdom
/**
 * R5 / task-24 缺陷③：`AiAnalysisTab` 的 report 跨 `appId` 存活
 * （`ApplicationDetailPage.tsx:385`，组件内 `report` state @:390）。
 *
 * ## 复核结论（与任务描述**不一致**，以源码为准）
 *
 * 任务书说「从应用 A 切到 B，AI 分析页仍显示 A 的健康报告」。实测**不成立**：
 * 页面在 `if (loading) return <PageSkeleton/>`（`ApplicationDetailPage.tsx:1602`）
 * 处整棵 Tab 子树卸载，而 `fetchApp` 每次 id 变化都先 `setLoading(true)`
 * ⇒ 换应用时 `AiAnalysisTab` 必然被卸载重建，`report` state 不可能跨 app 存活。
 * 两条最坏路径都验证过：app-2 立即回包、app-2 永不回包（慢网悬挂）——
 * 前者页签重建为空态，后者整页停在骨架屏、AI 页签根本不在 DOM 里。
 *
 * 同理，「A 的迟到响应覆盖 B」也不可达：A 的响应落地时组件已卸载，`setReport`
 * 落在死实例上；应用内连点两次也不可达——antd `<Button loading>` 在
 * `innerLoading` 时 `preventDefault()` 直接吞掉第二次点击
 * （`node_modules/antd/es/button/button.js:183-190`）。
 *
 * ## 那为什么还是改
 *
 * 现状的「不泄漏」是**骨架屏门的副作用，不是契约**：谁把那道门换成局部骨架
 * （或把 Tab 子树提到门之上做并行渲染——R6 正在往这个方向走），泄漏立刻回来，
 * 而**没有任何测试会红**。故把不变量显式化：`<AiAnalysisTab key={app.id}>`。
 * 取舍：**只做 key，不做 `runAnalysis` 序号守卫**——后者守卫的竞态经上述两条
 * 路径均不可达（antd 已挡住重入），而该文件体量棘轮顶格（1376/1376，零余量），
 * 加守卫必须挤掉别处代码；等 R6 把 AI 子域提到页面级 hook 时再随迁。
 *
 * ## 判据
 *
 *  ①（**反证**）源码契约：AI 页签必须以 `app.id` 为 key——去掉 key 立即红；
 *  ②（行为）A 的结论与 criticalTasks 不得出现在 B 的 AI 页签上；
 *  ③（行为）B 分析中让 A 的迟到响应落地 ⇒ 页面仍是 B。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';
import ApplicationDetailPage from '../pages/ApplicationDetailPage';
import { applicationsApi, type Application } from '../api/applications';
import { aiApi, type AppHealthReport } from '../api/ai';
import { useAuthStore } from '../store/auth';

vi.mock('../api/applications', () => ({
  applicationsApi: {
    get: vi.fn(),
    update: vi.fn(),
    syncTasks: vi.fn(),
    getVersionHistory: vi.fn(),
    getReleases: vi.fn(),
    getDeploymentEvents: vi.fn(),
  },
  deploymentsApi: { list: vi.fn() },
}));
vi.mock('../api/tasks', () => ({ tasksApi: { list: vi.fn() } }));
vi.mock('../api/ai', () => ({ aiApi: { analyzeApp: vi.fn() } }));
vi.mock('../pages/AppDeploymentPage', () => ({
  default: () => <div data-testid="app-deployment-mock" />,
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
}
if (!window.matchMedia) {
  window.matchMedia = ((q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const appFixture = (id: string, name: string): Application => ({
  id, name, version: '1.2.0', runtime: 'python', status: 'active',
  description: '演示应用', gitRepo: 'https://github.com/acme/demo.git', gitBranch: 'main',
  gitCommit: 'abcdef1234567890', entrypoint: 'src/main.py',
  createdAt: '2026-09-01T08:00:00Z', updatedAt: '2026-09-07T08:00:00Z',
} as Application);

const reportFixture = (appId: string, appName: string, marker: string): AppHealthReport => ({
  appId,
  appName,
  analysis: marker,
  stats: {
    totalTasks: 7,
    avgSuccessRate: 42,
    avgDuration: 1234,
    criticalTasks: [`${marker}-critical-task`],
  },
});

let navigateTo: (to: string) => void = () => {};
function NavProbe() {
  const nav = useNavigate();
  navigateTo = nav;
  return <span data-testid="nav-probe" />;
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/applications/app-1']}>
      <NavProbe />
      <Routes>
        <Route path="/applications/:id" element={<ApplicationDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 打开「AI 健康分析」页签。 */
async function openAiTab() {
  fireEvent.click(await screen.findByRole('tab', { name: /AI 健康分析/ }));
}

/**
 * 触发一次分析。空态卡片里是「开始分析」，已有报告时页签右上角是「重新分析」——
 * 两者同屏时（空态 + 页签 extra）按名定位会命中多个，故按存在性择一。
 */
async function runAnalysis() {
  // 空态卡片与页签 extra 都可能提供入口，且渲染是异步的 ⇒ 等一个出现。
  const btn = await waitFor(() => {
    // 空态卡片是「开始分析」，已有报告时页签 extra 是「重新分析」——两者同屏，
    // 按名择一（精确名匹配会因 antd 把图标并入可访问名而落空，用正则）。
    const el = screen.queryByRole('button', { name: /开始分析/ })
      ?? screen.queryByRole('button', { name: /重新分析/ });
    expect(el, '找不到分析入口').toBeTruthy();
    return el as HTMLElement;
  });
  fireEvent.click(btn);
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  useAuthStore.setState({ user: { id: 1, username: 'root', role: 'admin' } });
  vi.mocked(applicationsApi.get).mockImplementation(async (id: string) => (
    id === 'app-2' ? appFixture('app-2', 'other-app-b') : appFixture('app-1', 'demo-app-a')
  ) as never);
  vi.mocked(applicationsApi.getVersionHistory).mockResolvedValue([] as never);
  vi.mocked(applicationsApi.getReleases).mockResolvedValue({ data: [], total: 0, page: 1 } as never);
  vi.mocked(applicationsApi.getDeploymentEvents).mockResolvedValue({ data: [], total: 0, page: 1 } as never);
  vi.mocked(aiApi.analyzeApp).mockReset();
});

afterEach(() => { cleanup(); });

describe('R5/task-24③：AI 分析报告必须随 appId 重置', () => {
  it('① 源码契约：AI 页签按 app.id 加 key（反证点）', () => {
    const src = readFileSync(join(__dirname, '..', 'pages', 'ApplicationDetailPage.tsx'), 'utf-8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/^\s*\/\/.*$/gm, '');
    // 断言的是**渲染点**本身，不是别处出现过的 `key=`：页签 children 必须被
    // app.id 键控，否则换应用时三个局部 state（report/loading/error）会跟人走。
    expect(src).toMatch(/<AiAnalysisTab\s+key=\{app\.id\}/);
  });

  it('② 应用 A 的结论不得出现在应用 B 的 AI 页签上', async () => {
    vi.mocked(aiApi.analyzeApp).mockResolvedValue(
      reportFixture('app-1', 'demo-app-a', 'A-CONCLUSION-MARKER') as never,
    );

    renderPage();
    await screen.findAllByText('demo-app-a');
    await openAiTab();
    // 触发 A 的分析
    await runAnalysis();
    await screen.findByText('A-CONCLUSION-MARKER');
    expect(screen.getByText('A-CONCLUSION-MARKER-critical-task')).toBeTruthy();

    // 同路由切到应用 B
    await act(async () => { navigateTo('/applications/app-2'); });
    // 探针：主实体重新取数期间整棵 Tab 子树被 PageSkeleton 替换 ⇒ 组件已卸载。
    // 这正是当前「报告不跨 appId 存活」的**唯一**保证（见文件头注）。
    console.log('SKELETON-AFTER-NAV:', !!document.querySelector('[data-testid="page-skeleton"]'));
    await screen.findAllByText('other-app-b');
    await openAiTab();

    // ① A 的报告（结论 + 低成功率任务名）必须消失
    await waitFor(() => expect(screen.queryByText('A-CONCLUSION-MARKER')).toBeNull());
    expect(screen.queryByText('A-CONCLUSION-MARKER-critical-task')).toBeNull();
  }, 20_000);

  it('③ A 的迟到响应不得覆盖 B 的分析结果', async () => {
    let releaseA: (r: AppHealthReport) => void = () => {};
    vi.mocked(aiApi.analyzeApp).mockImplementation((appId: string) => {
      if (appId === 'app-1') {
        return new Promise<AppHealthReport>((resolve) => {
          releaseA = resolve;
        }) as never;
      }
      return Promise.resolve(reportFixture('app-2', 'other-app-b', 'B-CONCLUSION-MARKER')) as never;
    });

    renderPage();
    await screen.findAllByText('demo-app-a');
    await openAiTab();

    // A 的分析：悬而未决
    await runAnalysis();
    await waitFor(() => expect(aiApi.analyzeApp).toHaveBeenCalledWith('app-1'));

    // 切到 B，并让 B 的分析先完成
    await act(async () => { navigateTo('/applications/app-2'); });
    await screen.findAllByText('other-app-b');
    await openAiTab();
    await runAnalysis();
    await screen.findByText('B-CONCLUSION-MARKER');

    // A 的响应晚到
    await act(async () => { releaseA(reportFixture('app-1', 'demo-app-a', 'A-LATE-MARKER')); });

    // ② 页面仍是 B
    expect(screen.getByText('B-CONCLUSION-MARKER')).toBeTruthy();
    expect(screen.queryByText('A-LATE-MARKER')).toBeNull();
  }, 20_000);
});
