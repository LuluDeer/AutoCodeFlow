/**
 * UI-03：MainLayout 侧边栏 IA-v2（五域：工作台 / 执行中心 / SOP 与模板 / 资源 / 系统）
 * 分组 IA + 折叠态测试。
 * 覆盖：五域渲染与页面项归属、分组 aria-expanded 语义、折叠切换持久化到 localStorage、
 * 分组展开态持久化、折叠态下主题按钮仍可用（UI-02 适配）、ADMIN-only 过滤。
 * 断言一律走可见文本 / aria-expanded / 菜单 DOM 顺序，不钉死 class 名或快照。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MainLayout, {
  readCollapsedPreference,
  readMenuOpenKeys,
} from '../layouts/MainLayout';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/auth';

vi.mock('../api/auth', () => ({ authApi: { me: vi.fn() } }));

// 与既有 MainLayout 测试同款浏览器 API shim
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

const user = { id: 1, username: 'alice', role: 'admin' };

beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().setAuth('ui03-access', 'ui03-refresh', user);
  vi.mocked(authApi.me).mockReset().mockRejectedValue(new Error('skip profile'));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAuthStore.getState().logout();
});

function renderLayout(path = '/dashboard') {
  // BELL-01：MainLayout 内 NotificationBell 消费 react-query → 需要 provider
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="*" element={<MainLayout />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

/** 点击折叠按钮（data-testid 稳定定位，tooltip 文案随态变化） */
function clickCollapseToggle() {
  fireEvent.click(screen.getByTestId('sider-toggle'));
}

/**
 * 点击分组标题（antd 可点击节点为 .ant-menu-submenu-title，避开同名词叶子项）。
 * 同时验证分组标题的 aria-expanded 真实翻转——不钉死 class 名。
 */
function clickGroup(label: string) {
  const title = groupTitle(label);
  const before = title.getAttribute('aria-expanded');
  fireEvent.click(title);
  expect(title.getAttribute('aria-expanded')).toBe(before === 'true' ? 'false' : 'true');
}

/** 按可见文本定位域分组标题（IA-v2 四大可折叠域） */
function groupTitle(label: string): HTMLElement {
  const menu = document.querySelector('.ant-menu') as HTMLElement;
  const title = Array.from(menu.querySelectorAll<HTMLElement>('.ant-menu-submenu-title'))
    .find((el) => el.textContent === label);
  expect(title, `未找到侧栏域分组「${label}」`).toBeTruthy();
  return title!;
}

/** 菜单内所有首层可见标题文本（含叶子与分组标题），用于顺序/可达断言 */
function menuTitles(): string[] {
  const menu = document.querySelector('.ant-menu') as HTMLElement;
  return Array.from(menu.querySelectorAll<HTMLElement>('.ant-menu-title-content'))
    .map((el) => el.textContent ?? '');
}

// IA-v2：ADMIN 侧栏 = 工作台（非分组直达）+ 四个可折叠业务域。
const IA_GROUPS = ['执行中心', 'SOP 与模板', '资源', '系统'];

describe('UI-03 侧边栏 IA-v2 五域（工作台 / 执行中心 / SOP 与模板 / 资源 / 系统）', () => {
  it('渲染五大业务域：工作台为一级直达项，其余四域为可折叠分组', () => {
    renderLayout();
    // 工作台是唯一非分组入口，恒可见；其余四域是分组标题、各自带 aria-expanded。
    expect(screen.getByText('工作台')).toBeTruthy();
    for (const group of IA_GROUPS) {
      const title = groupTitle(group);
      expect(title.getAttribute('aria-expanded')).not.toBeNull();
    }
  });

  it('五域名称未被破坏且分组标题与叶子文案同源（可见文本断言）', () => {
    renderLayout();
    const titles = menuTitles();
    for (const domain of ['工作台', ...IA_GROUPS]) {
      expect(titles).toContain(domain);
    }
  });

  it('工作台在侧栏第一位（非分组入口先于「执行中心」域）', () => {
    renderLayout();
    const titles = menuTitles();
    const workbenchIdx = titles.indexOf('工作台');
    const executionIdx = titles.indexOf('执行中心');
    expect(workbenchIdx).toBeGreaterThanOrEqual(0);
    expect(executionIdx).toBeGreaterThanOrEqual(0);
    expect(workbenchIdx).toBeLessThan(executionIdx);
  });

  it('展开四域后全部页面项可见；执行中心默认展开（aria-expanded）', async () => {
    renderLayout();
    // 执行中心默认展开，展开其余域即可见全量页面项。
    expect(groupTitle('执行中心').getAttribute('aria-expanded')).toBe('true');
    for (const group of ['SOP 与模板', '资源', '系统']) {
      clickGroup(group);
    }
    // 新 IA 页面项：执行总览/任务/任务模板/执行记录/执行器/执行器包/应用/
    // 注册中心/用户/项目/审计/通知/设置/SOP/Agent 会话/产物库/待办收件箱/能力治理/能力用量。
    const visible = [
      '工作台', '执行总览', '待办收件箱', '执行记录', '任务', '产物库', 'Agent 会话',
      'SOP', '任务模板', '执行器', '执行器包', '应用', '注册中心',
      '设置', '用户', '通知', '审计', '项目', '能力治理', '能力用量',
    ];
    for (const page of visible) {
      await waitFor(() => {
        expect(menuTitles()).toContain(page);
      });
    }
  });

  it('ADMIN-only 页面项对普通用户隐藏（USER 外壳无分组，只保留平级直达项）', () => {
    useAuthStore.getState().setAuth('ui03-access', 'ui03-refresh', {
      id: 2, username: 'bob', role: 'user',
    });
    renderLayout();
    // USER 外壳是平级直达项，没有 ADMIN 分组；admin-only 子项仍不应出现。
    expect(screen.queryByText('审计')).toBeNull();
    expect(screen.queryByText('用户')).toBeNull();
    expect(screen.queryByText('通知')).toBeNull();
    expect(screen.queryByText('执行器包')).toBeNull();
    expect(document.querySelector('.ant-menu-submenu-title')).toBeNull();
  });
});

describe('UI-03 折叠态与持久化', () => {
  it('折叠按钮切换折叠态并写入 localStorage', async () => {
    renderLayout();
    clickCollapseToggle();
    await waitFor(() => expect(readCollapsedPreference()).toBe(true));
    // 再点展开
    clickCollapseToggle();
    await waitFor(() => expect(readCollapsedPreference()).toBe(false));
  });

  it('初始折叠态从 localStorage 恢复', () => {
    localStorage.setItem('autoflow-sider-collapsed', 'true');
    renderLayout();
    // 折叠态下 logo 文本隐藏
    expect(screen.queryByText('AutoCodeFlow')).toBeNull();
    expect(readCollapsedPreference()).toBe(true);
  });

  it('769–991px 桌面窄屏自动折叠为 80px 图标栏，且不写用户偏好', async () => {
    // E 组审计：769–991 仍走桌面壳层，220px 侧栏把内容区压到 549px。
    // useIsMobile 的 768 查询必须为 false；仅 991 查询命中。
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('max-width: 991px'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as unknown as MediaQueryList);
    renderLayout();
    await waitFor(() => {
      expect(screen.getByTestId('sider-toggle').getAttribute('aria-expanded')).toBe('false');
    });
    expect(screen.queryByText('AutoCodeFlow')).toBeNull();
    // 自动折叠是运行态，不得污染用户的持久化偏好。
    expect(readCollapsedPreference()).toBe(false);
  });

  it('readMenuOpenKeys 过滤非法残留键并回退默认展开（执行中心 g-adm-exec）', () => {
    const validKeys = ['g-adm-exec', 'g-adm-sop', 'g-adm-res', 'g-adm-sys'];
    // 无持久化 → 默认展开业务主域「执行中心」
    expect(readMenuOpenKeys(validKeys)).toEqual(['g-adm-exec']);
    // 合法新键保留、已下线旧键与非法类型（数字）被过滤
    localStorage.setItem('autoflow-menu-open-keys', JSON.stringify(['g-adm-exec', 'g-adm-sop', 'g-ghost', 42]));
    expect(readMenuOpenKeys(validKeys)).toEqual(['g-adm-exec', 'g-adm-sop']);
    // 坏 JSON → 回退默认展开键
    localStorage.setItem('autoflow-menu-open-keys', 'not-json{');
    expect(readMenuOpenKeys(validKeys)).toEqual(['g-adm-exec']);
  });

  it('分组展开/收起持久化到 localStorage（执行中心默认展开，aria-expanded 同步）', async () => {
    renderLayout();
    // 默认展开执行中心。深链所属分组的自动展开只改内存态，不写持久化——
    // 持久化层只反映用户动作。
    expect(groupTitle('执行中心').getAttribute('aria-expanded')).toBe('true');
    expect(readMenuOpenKeys(['g-adm-exec', 'g-adm-sop', 'g-adm-res', 'g-adm-sys']))
      .toEqual(['g-adm-exec']);
    // 点击收起执行中心 → 持久化不再含默认展开键
    clickGroup('执行中心');
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('autoflow-menu-open-keys') || '[]');
      expect(saved).not.toContain('g-adm-exec');
    });
    // 再次点击展开 → 持久化重新包含默认展开键
    clickGroup('执行中心');
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem('autoflow-menu-open-keys') || '[]');
      expect(saved).toContain('g-adm-exec');
    });
  });

  it('折叠态下主题切换按钮仍可用（UI-02 排布适配）', async () => {
    renderLayout();
    clickCollapseToggle();
    await waitFor(() => expect(readCollapsedPreference()).toBe(true));
    const themeBtn = screen.getByTestId('theme-toggle');
    expect(themeBtn).toBeTruthy();
    // 折叠态下按钮 aria-label 仍随主题态可读
    expect(themeBtn.getAttribute('aria-label')).toContain('切换主题');
  });

  // WEB-2：命令面板改成「打开才挂载」的 lazy chunk——⌘K 必须仍能在
  // 面板挂载之前唤起它（热键监听常驻 MainLayout，面板内 hotkeys={false}）。
  it("WEB-2: Ctrl+K 在命令面板未挂载时也能唤起（lazy chunk）", async () => {
    renderLayout();
    fireEvent.keyDown(window, { key: 'k', code: 'KeyK', ctrlKey: true, bubbles: true });
    expect(await screen.findByRole('dialog', {}, { timeout: 3000 })).toBeTruthy();
  });

  it('侧栏过滤框按标题/路由路径即时筛选并自动展开匹配分组，不污染持久化且折叠时隐藏', async () => {
    renderLayout('/workbench');
    const filter = screen.getByTestId('sider-nav-filter') as HTMLInputElement;
    expect(filter.getAttribute('aria-label')).toBe('筛选菜单');

    // 按路由路径关键词匹配管理域深层页面，自动展开所属分组
    fireEvent.change(filter, { target: { value: 'scim' } });
    await waitFor(() => {
      expect(menuTitles()).toContain('SCIM 目录同步');
    });
    // 筛选展开不污染用户持久化分组展开态
    expect(localStorage.getItem('autoflow-menu-open-keys')).toBeNull();

    // 无命中时展示空态提示
    fireEvent.change(filter, { target: { value: 'no-such-route-xyz' } });
    expect(screen.getByText('未找到匹配结果')).toBeTruthy();

    // 点击清空按钮恢复全量导航
    fireEvent.click(screen.getByTestId('sider-nav-filter-clear'));
    expect(filter.value).toBe('');
    expect(document.activeElement).toBe(filter);
    expect(menuTitles()).toContain('工作台');

    // 折叠侧栏后隐藏过滤框
    clickCollapseToggle();
    await waitFor(() => {
      expect(screen.queryByTestId('sider-nav-filter')).toBeNull();
    });
  });

  it('筛选结果可用键盘进入，临时收起命中分组不改写未过滤的菜单偏好', () => {
    localStorage.setItem('autoflow-menu-open-keys', JSON.stringify(['g-adm-res']));
    renderLayout('/workbench');
    const filter = screen.getByRole('textbox', { name: '筛选菜单' });
    fireEvent.change(filter, { target: { value: 'scim' } });
    fireEvent.keyDown(filter, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(groupTitle('系统'));
    clickGroup('系统');
    expect(readMenuOpenKeys(['g-adm-res', 'g-adm-sys'])).toEqual(['g-adm-res']);
    fireEvent.keyDown(filter, { key: 'Escape' });
    expect(groupTitle('资源').getAttribute('aria-expanded')).toBe('true');
    expect(groupTitle('系统').getAttribute('aria-expanded')).toBe('false');
  });

  it('顶栏控件统一 32px 几何、分组分隔符就位，用户头像显式绿底保证 AA 对比度', () => {
    renderLayout('/workbench');
    const themeBtn = screen.getByTestId('theme-toggle');
    const langBtn = screen.getByTestId('lang-toggle');
    const notifyBtn = screen.getByTestId('notify-bell');
    const userTrigger = screen.getByTestId('user-dropdown-trigger');

    for (const el of [themeBtn, langBtn, notifyBtn]) {
      expect(el.style.width).toBe('32px');
      expect(el.style.height).toBe('32px');
    }
    expect(userTrigger.style.height).toBe('32px');
    expect(document.querySelectorAll('.acf-header-divider').length).toBeGreaterThanOrEqual(3);

    const avatar = userTrigger.querySelector('.ant-avatar') as HTMLElement | null;
    expect(avatar).toBeTruthy();
    expect(avatar!.style.backgroundColor).toBe('rgb(21, 128, 61)');
  });

  it('/workbench 路由主内容区全幅无内边距且锁定视口余高；其余路由保留常规画布留白', () => {
    renderLayout('/workbench');
    const wbMain = document.getElementById('main-content') as HTMLElement;
    expect(wbMain.className).toContain('acf-content-fullbleed');
    expect(wbMain.style.padding).toBe('0px');
    expect(wbMain.style.overflow).toBe('hidden');
    expect(wbMain.closest('.acf-workbench-layout')).toBeTruthy();
    expect(wbMain.style.minHeight).toMatch(/^0(px)?$/);
    expect(wbMain.style.flex).toBe('1 1 0px');

    cleanup();
    renderLayout('/dashboard');
    const dashMain = document.getElementById('main-content') as HTMLElement;
    expect(dashMain.className).not.toContain('acf-content-fullbleed');
    expect(dashMain.style.padding).toBe('20px 24px');
    expect(dashMain.style.overflow).toBe('auto');
    expect(dashMain.style.height).toBe('');
  });
});
