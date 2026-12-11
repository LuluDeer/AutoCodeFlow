/**
 * 登录成功落地页：普通密码登录与 TOTP 第二段登录共用 completeLogin。
 * 工作台是业务入口、对全角色可见，ADMIN/USER 统一落 /workbench；
 * RoleHomeRedirect 不再等 GET /auth/profile 异步补齐 role（消除双跳）。
 * 同时保留既有 ?redirect= 站内回跳优先级。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import LoginPage from '../pages/LoginPage';
import PrivateRoute from '../components/PrivateRoute';
import { RoleHomeRedirect } from '../layouts/RoleHomeRedirect';
import { authApi } from '../api/auth';
import { useAuthStore } from '../store/auth';

vi.mock('../api/auth', () => ({
  authApi: {
    login: vi.fn(),
    // AUTH-04：登录页挂载时探测 SSO 开关；默认关闭态，不渲染 SSO 按钮
    oidcStatus: vi.fn().mockResolvedValue({ enabled: false }),
    verifyLogin: vi.fn(),
    me: vi.fn(),
    refresh: vi.fn(),
    totpSetup: vi.fn(),
    totpEnable: vi.fn(),
    totpDisable: vi.fn(),
    listSessions: vi.fn(),
    revokeSession: vi.fn(),
    revokeOtherSessions: vi.fn(),
  },
}));

const mockNav = vi.fn();
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom');
  return { ...actual, useNavigate: () => mockNav };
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
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

function renderLogin() {
  return render(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>,
  );
}

function LocationProbe() {
  const location = useLocation();
  return <div data-testid="location">{location.pathname + location.search + location.hash}</div>;
}

function submitLogin(username = 'alice', password = 'pw123456') {
  fireEvent.change(screen.getByLabelText('用户名'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('密码'), { target: { value: password } });
  fireEvent.submit(document.querySelector('form.ant-form')!);
}

function renderHomeRedirect() {
  return render(
    <MemoryRouter initialEntries={['/']}>
      <Routes>
        <Route path="/" element={<RoleHomeRedirect />} />
        <Route path="/login" element={<LocationProbe />} />
        <Route path="/dashboard" element={<LocationProbe />} />
        <Route path="/workbench" element={<LocationProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useAuthStore.getState().logout();
  mockNav.mockReset();
  vi.mocked(authApi.login).mockReset();
  vi.mocked(authApi.verifyLogin).mockReset();
  vi.mocked(authApi.me).mockReset();
  window.history.replaceState({}, '', '/login');
});

afterEach(() => {
  cleanup();
  useAuthStore.getState().logout();
  window.history.replaceState({}, '', '/login');
});

describe('LoginPage 登录成功按角色跳转', () => {
  it('未登录打开员工深链，登录回跳只保留员工目标', async () => {
    const employeeHash = '#workbench?employeeId=ac4da950-a518-4dd8-9c07-46227b4452cf';
    const employeePath = `/workbench${employeeHash}`;
    const loginUrl = `/login?redirect=${encodeURIComponent(employeePath)}`;
    useAuthStore.setState({ _hasHydrated: true });
    render(
      <MemoryRouter initialEntries={[`/workbench/?session=old${employeeHash}&extra=ignored`]}>
        <Routes>
          <Route path="/workbench" element={<PrivateRoute>protected</PrivateRoute>} />
          <Route path="/login" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    expect((await screen.findByTestId('location')).textContent).toBe(loginUrl);

    cleanup();
    window.history.replaceState({}, '', loginUrl);
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'user-at',
      refreshToken: 'user-rt',
    });
    renderLogin();
    submitLogin();

    await waitFor(() => expect(mockNav).toHaveBeenCalledWith(employeePath, { replace: true }));
  });

  it('ADMIN：登录成功跳 /workbench', async () => {
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'admin-at',
      refreshToken: 'admin-rt',
      user: { id: 1, username: 'admin', role: 'admin' },
    } as never);

    renderLogin();
    submitLogin('admin', 'pw123456');

    await waitFor(() =>
      expect(mockNav).toHaveBeenCalledWith('/workbench', { replace: true }),
    );
    expect(useAuthStore.getState().user?.role).toBe('admin');
  });

  it('USER：登录成功跳 /workbench', async () => {
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'user-at',
      refreshToken: 'user-rt',
      user: { id: 2, username: 'alice', role: 'user' },
    } as never);

    renderLogin();
    submitLogin('alice', 'pw123456');

    await waitFor(() =>
      expect(mockNav).toHaveBeenCalledWith('/workbench', { replace: true }),
    );
    expect(useAuthStore.getState().user?.role).toBe('user');
  });

  it('保留站内 ?redirect= 优先于角色首页', async () => {
    window.history.replaceState({}, '', '/login?redirect=/tasks');
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'user-at',
      refreshToken: 'user-rt',
      user: { id: 2, username: 'alice', role: 'user' },
    } as never);

    renderLogin();
    submitLogin('alice', 'pw123456');

    await waitFor(() =>
      expect(mockNav).toHaveBeenCalledWith('/tasks', { replace: true }),
    );
    expect(mockNav).not.toHaveBeenCalledWith('/workbench', { replace: true });
  });

  // 反证：?redirect= 的外部形态必须全部落回角色首页，绝不交给 nav() 导航。
  // 含 /\evil.com —— WHATWG URL 把反斜杠归一化为斜杠，等价于协议相对 URL，
  // 旧的 `startsWith('/') && !startsWith('//')` 判断会放行它。
  it.each([
    'https://evil.example/phish',
    '//evil.example/phish',
    '/\\evil.example/phish',
    '///evil.example/phish',
    'javascript:alert(1)',
  ])('拒绝外部 ?redirect=%s（开放重定向反证）', async (external) => {
    window.history.replaceState({}, '', `/login?redirect=${encodeURIComponent(external)}`);
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'user-at',
      refreshToken: 'user-rt',
      user: { id: 2, username: 'alice', role: 'user' },
    } as never);

    renderLogin();
    submitLogin('alice', 'pw123456');

    await waitFor(() =>
      expect(mockNav).toHaveBeenCalledWith('/workbench', { replace: true }),
    );
    expect(mockNav).not.toHaveBeenCalledWith(external, { replace: true });
  });

  it('ADMIN 响应缺 role：token 存在即落 /workbench，不等 profile（无双跳）', async () => {
    vi.mocked(authApi.login).mockResolvedValue({
      accessToken: 'admin-at',
      refreshToken: 'admin-rt',
      // 后端本次可只回 token；role 由 MainLayout 的 GET /auth/profile 异步补齐
      user: { id: 1, username: 'admin' },
    } as never);

    renderLogin();
    submitLogin('admin', 'pw123456');

    // 登录响应无 role 时先回壳层索引路由 '/'，再由 RoleHomeRedirect 立即跳 /workbench
    await waitFor(() =>
      expect(mockNav).toHaveBeenCalledWith('/', { replace: true }),
    );

    cleanup();
    useAuthStore.setState({ token: 'admin-at', user: { id: 1, username: 'admin' }, profileError: null });
    renderHomeRedirect();
    await waitFor(() =>
      expect(screen.getByTestId('location').textContent).toBe('/workbench'),
    );
    // 无骨架等待
    expect(document.querySelector('.ant-skeleton')).toBeNull();
  });
});

describe('RoleHomeRedirect 落地决策', () => {
  it('token + role=admin → 立即落 /workbench，无骨架', () => {
    useAuthStore.setState({
      token: 'at', user: { id: 1, username: 'admin', role: 'admin' }, profileError: null,
    });
    renderHomeRedirect();
    expect(screen.getByTestId('location').textContent).toBe('/workbench');
    expect(document.querySelector('.ant-skeleton')).toBeNull();
  });

  it('token + role=user → 立即落 /workbench，无骨架', () => {
    useAuthStore.setState({
      token: 'at', user: { id: 2, username: 'alice', role: 'user' }, profileError: null,
    });
    renderHomeRedirect();
    expect(screen.getByTestId('location').textContent).toBe('/workbench');
    expect(document.querySelector('.ant-skeleton')).toBeNull();
  });

  it('token 在但 role 未定（profile 在途）→ 仍立即落 /workbench，不等 profile', () => {
    useAuthStore.setState({
      token: 'at', user: { id: 1, username: 'admin' }, profileError: null,
    });
    renderHomeRedirect();
    expect(screen.getByTestId('location').textContent).toBe('/workbench');
    expect(document.querySelector('.ant-skeleton')).toBeNull();
  });

  it('profileError 兜底 → 仍落 /workbench', () => {
    useAuthStore.setState({
      token: 'at', user: null, profileError: 'Network Error',
    });
    renderHomeRedirect();
    expect(screen.getByTestId('location').textContent).toBe('/workbench');
  });

  it('token 缺失 → 走登录页', () => {
    useAuthStore.setState({ token: null, user: null, profileError: null });
    renderHomeRedirect();
    expect(screen.getByTestId('location').textContent).toBe('/login');
  });
});
