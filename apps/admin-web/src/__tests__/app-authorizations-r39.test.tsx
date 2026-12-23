/**
 * R39 · 第三方应用授权（同意页 + 我的授权）回归。
 *
 * 替身层级：mock 页面局部 api 模块与 toast/modal 出口，只证明页面装配、请求参数、
 * 整页跳转与撤销后的本地状态，不证明真实 HTTP / 后端契约（那条路径属后端 spec）。
 *
 * 钉住的核心不变量：
 *  ① scope 文案直接来自后端 label（前端不维护权限词表，也不渲染原始 scope key）；
 *  ② 「允许」提交到 /oauth/authorize 的请求体与查询串参数逐字对应，成功后交给
 *    window.location.assign 做整页回跳；
 *  ③ 应用无效时 fail-closed：只给原因，不出现「允许」按钮；
 *  ④ 撤销成功后该行标已撤销，且不再提供撤销按钮。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import AppAuthorizeConsentPage from '../pages/app-authorizations/ConsentPage';
import MyAuthorizationsPage from '../pages/app-authorizations/MyAuthorizationsPage';
import { appAuthzApi, type AuthorizeView, type MyAuthorizationItem } from '../pages/app-authorizations/api';
import { message } from '../utils/toast';
import { Modal as confirmModal } from '../utils/modal';

vi.mock('../pages/app-authorizations/api', () => ({
  appAuthzApi: {
    loadConsent: vi.fn(),
    submitDecision: vi.fn(),
    listAuthorizations: vi.fn(),
    revokeAuthorization: vi.fn(),
  },
}));
vi.mock('../utils/toast', () => ({
  message: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));
vi.mock('../utils/modal', () => ({ Modal: { confirm: vi.fn() } }));

const api = vi.mocked(appAuthzApi, true);

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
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

const REDIRECT_URI = 'https://app.example.com/cb';
const CODE_CHALLENGE = 'abc-demo-challenge';
const CONSENT_URL =
  '/oauth/authorize?client_id=cli_123' +
  `&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
  '&response_type=code' +
  `&scope=${encodeURIComponent('executions:read tasks:trigger')}` +
  '&state=st-1' +
  `&code_challenge=${CODE_CHALLENGE}` +
  '&code_challenge_method=S256';

const viewOf = (over: Partial<AuthorizeView> = {}): AuthorizeView => ({
  appName: '报表机器人',
  clientId: 'cli_123',
  redirectUri: REDIRECT_URI,
  state: 'st-1',
  scopes: [
    { key: 'executions:read', label: '读取你的执行日志' },
    { key: 'tasks:trigger', label: '触发你的任务' },
  ],
  riskNotes: ['可读取执行日志中的任务参数'],
  ...over,
});

// jsdom 不实现导航：用可写桩承接 window.location.assign，断言回跳地址。
const locationStub = { assign: vi.fn(), href: 'http://localhost/oauth/authorize' };

beforeEach(() => {
  vi.clearAllMocks();
  Object.defineProperty(window, 'location', { writable: true, configurable: true, value: locationStub });
});

afterEach(() => cleanup());

function renderConsent() {
  return render(
    <MemoryRouter initialEntries={[CONSENT_URL]}>
      <AppAuthorizeConsentPage />
    </MemoryRouter>,
  );
}

describe('第三方应用授权同意页', () => {
  it('逐条渲染后端给的权限 label 与风险提示', async () => {
    api.loadConsent.mockResolvedValue(viewOf());
    renderConsent();

    expect(await screen.findByText('报表机器人')).toBeTruthy();
    expect(screen.getByTestId('consent-scope-executions:read').textContent).toBe('读取你的执行日志');
    expect(screen.getByTestId('consent-scope-tasks:trigger').textContent).toBe('触发你的任务');
    expect(screen.getByTestId('consent-risk-notes').textContent).toContain('可读取执行日志中的任务参数');
    // 原始 scope key 不得作为可见文案出现（否则说明前端没走 label）。
    expect(screen.queryByText('executions:read')).toBeNull();
  });

  it('点允许：按查询串参数提交决定，并整页跳回 redirectTo', async () => {
    api.loadConsent.mockResolvedValue(viewOf());
    api.submitDecision.mockResolvedValue({ redirectTo: `${REDIRECT_URI}?code=code-1&state=st-1` });
    renderConsent();

    fireEvent.click(await screen.findByTestId('consent-allow'));

    await waitFor(() =>
      expect(locationStub.assign).toHaveBeenCalledWith(`${REDIRECT_URI}?code=code-1&state=st-1`),
    );
    expect(api.submitDecision).toHaveBeenCalledWith({
      clientId: 'cli_123',
      redirectUri: REDIRECT_URI,
      scopes: ['executions:read', 'tasks:trigger'],
      state: 'st-1',
      codeChallenge: CODE_CHALLENGE,
      decision: 'allow',
    });
  });

  it('应用不存在时 fail-closed：给一句人话且不出现允许按钮', async () => {
    api.loadConsent.mockRejectedValue({ errorCode: 'APP_CLIENT_NOT_FOUND', message: 'app client not found' });
    renderConsent();

    expect(await screen.findByTestId('consent-error')).toBeTruthy();
    expect(screen.getByText(/该应用未在本平台登记或已下线/)).toBeTruthy();
    expect(screen.queryByTestId('consent-allow')).toBeNull();
    expect(screen.queryByTestId('consent-deny')).toBeNull();
  });
});

describe('我的授权', () => {
  const rowOf = (over: Partial<MyAuthorizationItem> = {}): MyAuthorizationItem => ({
    id: 'authz-1',
    appName: '报表机器人',
    clientId: 'cli_123',
    scopes: ['executions:read'],
    grantedAt: '2026-12-20T08:00:00Z',
    lastUsedAt: null,
    revokedAt: null,
    ...over,
  });

  it('撤销后该行置「已撤销」，撤销按钮消失', async () => {
    api.listAuthorizations.mockResolvedValue({ items: [rowOf()], total: 1 });
    api.revokeAuthorization.mockResolvedValue(undefined);
    // 确认框替身：直接执行 onOk，语义等价于用户点了「撤销」。
    vi.mocked(confirmModal.confirm).mockImplementation((cfg) => {
      void (cfg.onOk as (() => Promise<void>) | undefined)?.();
      return { destroy: () => {}, update: () => {} } as never;
    });

    render(
      <MemoryRouter>
        <MyAuthorizationsPage />
      </MemoryRouter>,
    );

    fireEvent.click(await screen.findByTestId('authz-revoke-authz-1'));

    await waitFor(() => expect(api.revokeAuthorization).toHaveBeenCalledWith('authz-1'));
    await waitFor(() => expect(screen.getByTestId('authz-status-authz-1').textContent).toBe('已撤销'));
    expect(screen.queryByTestId('authz-revoke-authz-1')).toBeNull();
    expect(message.success).toHaveBeenCalled();
  });
});
