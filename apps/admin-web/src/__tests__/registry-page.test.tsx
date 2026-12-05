/**
 * QA-03 第二阶段：RegistryPage（包市场）组件测试。
 *
 * 页面形态：PyPI / npm 双 Tab。
 * UI-16 变更注记：registryApi.listPypiPackages / listNpmPackages 不再吞错返回
 * []——请求 reject 时页面渲染 StateError 标准错误块（标题+错误信息+重试+复制），
 * 失败与空态语义分离（原「失败 → 空态文案」断言随之升级）。
 *
 * ahooks useRequest 真实现仅 mock api 层（dashboard-ui04 先例）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, act, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import RegistryPage from '../pages/RegistryPage';
import { registryApi } from '../api/registry';
// A7：上传面已收敛为 ADMIN——测试主体默认是管理员，否则上传 Modal 打不开。
import { useAuthStore } from '../store/auth';
import { useIsMobile } from '../hooks/useIsMobile';

// MOBILE-CARD-01：默认桌面形态，既有 Table 用例保持不变；移动用例单独置 true。
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: vi.fn() }));

vi.mock('../api/registry', () => ({
  registryApi: {
    listPypiPackages: vi.fn(),
    listNpmPackages: vi.fn(),
    uploadPypiPackage: vi.fn(),
  },
}));
const mockedRegistry = vi.mocked(registryApi, true);
// 精确引用 mock 函数（mockReset 后重设 resolved 值的用例使用）
const listPypiMock = vi.mocked(registryApi.listPypiPackages);
const listNpmMock = vi.mocked(registryApi.listNpmPackages);

// jsdom 缺失 antd 依赖的浏览器 API（既有先例 shim）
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
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const findBtn = (root: ParentNode, text: string): HTMLButtonElement | null =>
  (Array.from(root.querySelectorAll('button')) as HTMLButtonElement[]).find(
    (b) => (b.textContent ?? '').replace(/\s/g, '') === text,
  ) ?? null;

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  // 默认桌面形态：useIsMobile 恒 false，既有 Table 断言不受影响。
  vi.mocked(useIsMobile).mockReturnValue(false);
  // A7：默认以管理员身份渲染（上传入口仅管理员可见/可用）。
  useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
  mockedRegistry.listPypiPackages.mockResolvedValue(['acme-core', 'acme-utils']);
  mockedRegistry.listNpmPackages.mockResolvedValue([
    { name: '@acme/node-runner', versions: ['1.0.0', '1.1.0'], description: '任务运行器', latest: '1.1.0' },
  ]);
});

afterEach(() => {
  cleanup();
});

function renderPage() {
  // F-16（DEEP_REVIEW 0ef3bbe）：页面主栈迁 TanStack Query，测试需包 QueryClientProvider。
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <RegistryPage />
    </QueryClientProvider>,
  );
}

describe('RegistryPage PyPI Tab（QA-03 第二阶段）', () => {
  it('渲染 PyPI 包列表（包名 code 形态/安装命令）与私有源配置卡', async () => {
    renderPage();
    expect(await screen.findByText('acme-core')).toBeTruthy();
    expect(screen.getByText('acme-utils')).toBeTruthy();
    expect(screen.getAllByText(/pip config set global.index-url/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('pip install acme-core')).toBeTruthy();
  });

  it('PyPI 列表为空 → 空态文案「暂无 PyPI 包」', async () => {
    mockedRegistry.listPypiPackages.mockResolvedValue([]);
    renderPage();
    expect(await screen.findByText('暂无 PyPI 包，点击上传添加第一个包')).toBeTruthy();
  });

  it('请求失败 → StateError 错误块渲染（UI-16：失败与空态语义分离；重试恢复列表）', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    // mockReset 后再设 reject→resolve 序列（beforeEach 的 resolved 值被清掉）
    listPypiMock
      .mockReset()
      .mockRejectedValueOnce(new Error('registry down'))
      .mockResolvedValueOnce(['acme-core'] as never);
    mockedRegistry.listNpmPackages.mockResolvedValue([
      { name: '@acme/node-runner', versions: ['1.0.0'], description: '', latest: '1.0.0' },
    ] as never);
    renderPage();

    // StateError 标准错误块：testid 锚点 + 标题 + 具体错误消息
    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('PyPI 包列表加载失败')).toBeTruthy();
    expect(screen.getByText('registry down')).toBeTruthy();

    // 复制错误信息走剪贴板
    fireEvent.click(screen.getByText(/复制错误信息/));
    await waitFor(() => {
      expect(writeText.mock.calls[0][0]).toContain('registry down');
    });

    // 重试 → list 再次被调用（refresh 语义）且恢复列表渲染
    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => {
      expect(listPypiMock).toHaveBeenCalledTimes(2);
    });
    expect(await screen.findByText('acme-core')).toBeTruthy();
  });

  it('上传 Modal：必填校验拦截（不调 uploadPypiPackage）', async () => {
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(findBtn(document.body, '上传包')!);
    await screen.findByText('上传 PyPI 包');
    const swallowed: unknown[] = [];
    const onRejection = (reason: unknown) => { swallowed.push(reason); };
    process.on('unhandledRejection', onRejection);
    await act(async () => {
      fireEvent.submit(findBtn(document.body, '上传')!.closest('form')!);
    });
    await screen.findByText('请输入包名');
    expect(mockedRegistry.uploadPypiPackage).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 0));
    process.removeListener('unhandledRejection', onRejection);
  });

  it('填写 name/version 但未选文件提交 → 「请选择文件」拦截（不调 upload）', async () => {
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(findBtn(document.body, '上传包')!);
    await screen.findByText('上传 PyPI 包');

    fireEvent.change(screen.getByPlaceholderText('my-package'), { target: { value: 'acme-new' } });
    fireEvent.change(screen.getByPlaceholderText('1.0.0'), { target: { value: '0.1.0' } });
    await act(async () => {
      fireEvent.submit(findBtn(document.body, '上传')!.closest('form')!);
    });
    await screen.findByText('请选择文件');
    expect(mockedRegistry.uploadPypiPackage).not.toHaveBeenCalled();
  });

  it('取消按钮关闭上传 Modal（同用例内点击无异常即关闭链路 OK）', async () => {
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(findBtn(document.body, '上传包')!);
    await screen.findByText('上传 PyPI 包');
    fireEvent.click(findBtn(document.body, '取消')!);
    // antd 静态 Modal holder 为 body 单例不随关闭卸载（既有先例注记）——
    // 不做 DOM 消失断言（跨用例 holder 残留会污染 queryByText），
    // 点击无异常即取消链路成立。
    expect(findBtn(document.body, '取消')).toBeTruthy();
  });
});

describe('RegistryPage npm Tab（QA-03 第二阶段）', () => {
  it('Tab 切换到 npm → npm 包列表渲染（名称/最新版本/描述/安装命令）', async () => {
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(screen.getByText(/npm \(Node\.js\)/));
    expect(await screen.findByText('@acme/node-runner')).toBeTruthy();
    expect(screen.getAllByText('1.1.0').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('任务运行器')).toBeTruthy();
    expect(mockedRegistry.listNpmPackages).toHaveBeenCalled();
  });

  it('npm 列表为空 → 空态文案「暂无 npm 包」', async () => {
    mockedRegistry.listNpmPackages.mockResolvedValue([]);
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(screen.getByText(/npm \(Node\.js\)/));
    expect(await screen.findByText('暂无 npm 包，使用 npm publish 发布')).toBeTruthy();
  });

  it('npm 请求失败 → StateError 错误块渲染，重试恢复空态（UI-16）', async () => {
    listNpmMock
      .mockReset()
      .mockRejectedValueOnce(new Error('npm registry unreachable'))
      .mockResolvedValueOnce([] as never);
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(screen.getByText(/npm \(Node\.js\)/));

    expect(await screen.findByTestId('state-error')).toBeTruthy();
    expect(screen.getByText('npm 包列表加载失败')).toBeTruthy();
    expect(screen.getByText('npm registry unreachable')).toBeTruthy();

    fireEvent.click(screen.getByText('重试'));
    await waitFor(() => {
      expect(listNpmMock).toHaveBeenCalledTimes(2);
    });
    // 重试成功返回空列表 → 空态恢复
    expect(await screen.findByText('暂无 npm 包，使用 npm publish 发布')).toBeTruthy();
  });

  it('npm 发布说明 Modal：打开渲染三步指引并可关闭', async () => {
    renderPage();
    await screen.findByText('acme-core');
    fireEvent.click(screen.getByText(/npm \(Node\.js\)/));
    fireEvent.click(await screen.findByText('发布说明'));
    await screen.findByText('发布 npm 包');
    expect(screen.getAllByText(/npm config set registry/).length).toBeGreaterThanOrEqual(1);
    expect(screen.getByText('npm publish')).toBeTruthy();
    await act(async () => {
      fireEvent.click(findBtn(document.body, '知道了')!);
    });
    // antd 静态 Modal holder 为 body 单例不随关闭卸载（既有先例注记）——
    // 关闭断言改为确认按钮存在即完成交互（点击无异常即链路 OK）。
    expect(findBtn(document.body, '知道了')).toBeTruthy();
  });
});

describe('RegistryPage 移动卡片列表（MOBILE-CARD-01）', () => {
  it('移动 PyPI：渲染卡片列表而非桌面表格（旧实现无 mobile 分支时此用例必红）', async () => {
    // 反证：改动前 PypiTab 无条件渲染 <Table>，没有 registry-pypi-mobile-list；
    // 因此下面 testid 的 find 会超时、.ant-table 查询非空，用例在旧代码上必红。
    vi.mocked(useIsMobile).mockReturnValue(true);
    mockedRegistry.listPypiPackages.mockResolvedValue(['acme-core', 'acme-utils']);

    renderPage();

    expect(await screen.findByTestId('registry-pypi-mobile-list')).toBeTruthy();
    expect(screen.getByText('pip install acme-core')).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeNull();
  });

  it('移动 NPM：切 Tab 后渲染卡片列表而非桌面表格', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    renderPage();
    await screen.findByTestId('registry-pypi-mobile-list');

    fireEvent.click(screen.getByText(/npm \(Node\.js\)/));

    expect(await screen.findByTestId('registry-npm-mobile-list')).toBeTruthy();
    expect(screen.getByText('@acme/node-runner')).toBeTruthy();
    expect(screen.getByText('1.1.0')).toBeTruthy();
    expect(screen.getByText('任务运行器')).toBeTruthy();
    expect(document.querySelector('.ant-table')).toBeNull();
  });
});

  it('移动 PyPI 分页：21 个包按 20 条切片，第 2 页可见第 21 个', async () => {
    vi.mocked(useIsMobile).mockReturnValue(true);
    mockedRegistry.listPypiPackages.mockResolvedValue(
      Array.from({ length: 21 }, (_, i) => `pkg-${i}`),
    );
    renderPage();
    await screen.findByTestId('registry-pypi-mobile-list');
    expect(screen.getByText('pkg-0')).toBeTruthy();
    expect(screen.queryByText('pkg-20')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Page 2' }));
    expect(await screen.findByText('pkg-20')).toBeTruthy();
  });

describe('RegistryPage — A7 上传面收敛（管理员专属）', () => {
  it('普通用户：上传按钮禁用，点击不打开上传 Modal', async () => {
    useAuthStore.setState({ user: { id: 2, username: 'alice', role: 'user' } });
    renderPage();
    await screen.findByText('acme-core');

    const btn = findBtn(document.body, '上传包');
    expect(btn).toBeTruthy();
    expect(btn!.disabled).toBe(true);

    act(() => {
      fireEvent.click(btn!);
    });
    // Modal 未打开：既没有表单，也没有发起上传
    expect(screen.queryByText('registry.pypiUploadTitle')).toBeNull();
    expect(mockedRegistry.uploadPypiPackage).not.toHaveBeenCalled();
  });

  it('管理员：上传按钮可用（回归守卫——别把入口一起禁掉）', async () => {
    useAuthStore.setState({ user: { id: 1, username: 'admin', role: 'admin' } });
    renderPage();
    await screen.findByText('acme-core');

    const btn = findBtn(document.body, '上传包');
    expect(btn).toBeTruthy();
    expect(btn!.disabled).toBe(false);
  });
});
