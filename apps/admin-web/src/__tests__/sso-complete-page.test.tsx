/**
 * AUTH-04：SsoCompletePage 渲染回归——fragment 成功路径写 store 并跳转、
 * error 码分支呈现指引、StrictMode 双跑幂等（fragment 只消费一次）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import SsoCompletePage, { resolveErrorHint } from '../pages/SsoCompletePage';
import { useAuthStore } from '../store/auth';
import { authApi } from '../api/auth';
import { saveSsoEmployeeReturn, takeSsoEmployeeReturn } from '../routes/login-return';

const navMock = vi.fn();
vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router-dom')>();
  return { ...actual, useNavigate: () => navMock };
});
vi.mock('../api/auth', () => ({
  authApi: { me: vi.fn().mockResolvedValue({ id: 7, username: 'alice', role: 'user' }) },
}));

// jsdom 缺失 antd 依赖的浏览器 API（对齐 task-templates-page.test 先例）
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

const renderPage = () =>
  render(
    <MemoryRouter>
      <SsoCompletePage />
    </MemoryRouter>,
  );

beforeEach(() => {
  sessionStorage.clear();
  navMock.mockReset();
  vi.mocked(authApi.me).mockClear();
  useAuthStore.setState({ token: null, refreshToken: null, user: null });
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('SsoCompletePage（AUTH-04）', () => {
  const employeePath = '/workbench#workbench?employeeId=ac4da950-a518-4dd8-9c07-46227b4452cf';

  it('SSO 登录完成后回到发起页签的员工深链，并消费回跳地址', () => {
    saveSsoEmployeeReturn(employeePath);
    window.location.hash = '#access_token=at-1&refresh_token=rt-1&username=alice';
    renderPage();

    expect(navMock).toHaveBeenCalledWith(employeePath, { replace: true });
    expect(takeSsoEmployeeReturn()).toBeNull();
  });

  it('SSO 失败后返回登录页，仍可用密码登录回到原员工', () => {
    saveSsoEmployeeReturn(employeePath);
    window.location.hash = '#error=account_not_linked';
    renderPage();

    fireEvent.click(screen.getByRole('button', { name: '返回登录页' }));
    expect(navMock).toHaveBeenCalledWith(`/login?redirect=${encodeURIComponent(employeePath)}`, { replace: true });
  });

  it('成功 fragment：写 store（token/user）并跳工作台，且拉 profile 补全', () => {
    window.location.hash = '#access_token=at-1&refresh_token=rt-1&username=alice';
    renderPage();

    expect(navMock).toHaveBeenCalledWith('/workbench', { replace: true });
    const state = useAuthStore.getState();
    expect(state.token).toBe('at-1');
    expect(state.refreshToken).toBe('rt-1');
    expect(state.user?.username).toBe('alice');
    // profile 拉取成功后补全 id/role（不重跳）
    expect(authApi.me).toHaveBeenCalled();
  });

  it('error fragment：呈现稳定错误指引，不写 store 不跳转', () => {
    window.location.hash = '#error=account_not_linked';
    renderPage();

    expect(navMock).not.toHaveBeenCalledWith('/workbench', expect.anything());
    expect(useAuthStore.getState().token).toBeNull();
    // 未绑定文案（zh 渲染）+ 返回登录按钮
    expect(screen.getByText(/未绑定任何平台账号/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '返回登录页' }));
    expect(navMock).toHaveBeenCalledWith('/login', { replace: true });
  });

  it('fragment 消费后从地址栏抹掉（防历史残留）', () => {
    window.location.hash = '#error=state_invalid';
    renderPage();
    expect(window.location.hash).toBe('');
  });

  it('缺少 token 的 fragment → missing 错误分支', async () => {
    window.location.hash = '#username=alice';
    renderPage();
    expect(await screen.findByText('回调参数缺失，请从登录页重新发起')).toBeTruthy();
  });

  // DEEP-AUDIT 收尾：IdP 侧错误（#error=idp_error:<原始码>）的映射三态
  describe('idp_error 前缀错误映射', () => {
    it('idp_error:access_denied → 「IdP 侧取消授权」指引', () => {
      // 与 admin-api oidc.controller fail() 一致：码经 encodeURIComponent 入 fragment
      window.location.hash = `#error=${encodeURIComponent('idp_error:access_denied')}`;
      renderPage();
      expect(screen.getByText(/您在身份提供方（IdP）侧取消了授权/)).toBeTruthy();
    });

    it('已知 IdP 码逐个命中映射（login_required / server_error / invalid_scope）', () => {
      const cases: Array<[string, RegExp]> = [
        ['login_required', /要求重新登录/],
        ['server_error', /身份提供方内部错误/],
        ['invalid_scope', /授权范围被身份提供方拒绝/],
      ];
      for (const [code, pattern] of cases) {
        cleanup();
        window.location.hash = `#error=${encodeURIComponent(`idp_error:${code}`)}`;
        renderPage();
        expect(screen.getByText(pattern)).toBeTruthy();
      }
    });

    it('未知 IdP 码 → generic 兜底并附原始码', () => {
      window.location.hash = `#error=${encodeURIComponent('idp_error:not_allowed_realm')}`;
      renderPage();
      expect(
        screen.getByText(/单点登录失败（身份提供方返回：not_allowed_realm）/),
      ).toBeTruthy();
    });

    it('resolveErrorHint 纯函数：平台稳定码/idp 前缀/未知码三分支', () => {
      expect(resolveErrorHint('state_invalid').key).toBe('sso.error.state');
      expect(resolveErrorHint('idp_error:consent_required').key).toBe(
        'sso.error.idp.consentRequired',
      );
      const unknown = resolveErrorHint('idp_error:keycloak_weird');
      expect(unknown.key).toBe('sso.error.idpUnknown');
      expect(unknown.params).toEqual({ code: 'keycloak_weird' });
      expect(resolveErrorHint('totally-unknown').key).toBe('sso.error.generic');
    });
  });
});
