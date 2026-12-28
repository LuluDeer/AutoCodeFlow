// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { parse, type AtRule, type Declaration, type Rule } from 'postcss';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../api/client';
import type { OpsBriefingSummary } from '../api/opsBriefing';
import OpsBriefingQuickBanner from '../components/dashboard/OpsBriefingQuickBanner';
import { setLanguage } from '../i18n';
import { useAuthStore } from '../store/auth';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.get);

const SAMPLE_ATTENTION_SUMMARY: OpsBriefingSummary = {
  generatedAt: '2026-12-26T18:30:00.000Z',
  windowHours: 24,
  healthScore: 74,
  healthLevel: 'attention',
  executions: {
    total: 40,
    succeeded: 34,
    failed: 5,
    running: 1,
    passRatePct: 86.5,
    topFailingTasks: [],
  },
  approvals: {
    pendingCount: 6,
    oldestPendingMinutes: 135,
  },
  sessions: {
    totalInWindow: 18,
    runningCount: 4,
    waitingApprovalCount: 2,
    failedCount: 1,
  },
  integrations: {
    unhealthyMcpCount: 1,
    failingSubscriptionsCount: 1,
    deadLetterCount: 2,
    expiringCredentialsCount: 1,
  },
  actionItems: [],
  degradedSections: [],
};

const SAMPLE_HEALTHY_SUMMARY: OpsBriefingSummary = {
  generatedAt: '2026-12-26T19:00:00.000Z',
  windowHours: 24,
  healthScore: 98,
  healthLevel: 'healthy',
  executions: {
    total: 25,
    succeeded: 25,
    failed: 0,
    running: 0,
    passRatePct: 100,
    topFailingTasks: [],
  },
  approvals: {
    pendingCount: 0,
    oldestPendingMinutes: null,
  },
  sessions: {
    totalInWindow: 10,
    runningCount: 3,
    waitingApprovalCount: 0,
    failedCount: 0,
  },
  integrations: {
    unhealthyMcpCount: 0,
    failingSubscriptionsCount: 0,
    deadLetterCount: 0,
    expiringCredentialsCount: 0,
  },
  actionItems: [],
  degradedSections: [],
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-pathname">{loc.pathname}</div>;
}

function renderBanner(props?: { windowHours?: number }) {
  return render(
    <MemoryRouter initialEntries={['/dashboard']}>
      <LocationProbe />
      <Routes>
        <Route
          path="/dashboard"
          element={<OpsBriefingQuickBanner windowHours={props?.windowHours} />}
        />
        <Route path="/ops-briefing" element={<div data-testid="ops-briefing-dest">Ops Briefing</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('OpsBriefingQuickBanner', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('zh');
    useAuthStore.setState({
      token: 'test-token',
      refreshToken: null,
      user: { id: 1, username: 'admin', role: 'admin' },
    });
    // 关闭 rAF 过渡让 AnimatedNumber 在单测中稳定落到终值
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      configurable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  });

  afterEach(() => {
    cleanup();
    useAuthStore.setState({ token: null, refreshToken: null, user: null });
    setLanguage('zh');
  });

  it('静默探测 24h 运维简报摘要并渲染 4 项 AnimatedNumber 指标，点击直达 /ops-briefing', async () => {
    mockedGet.mockResolvedValueOnce(SAMPLE_ATTENTION_SUMMARY);

    renderBanner();

    const banner = await screen.findByTestId('ops-briefing-quick-banner');
    expect(banner.getAttribute('data-health-level')).toBe('attention');

    expect(mockedGet).toHaveBeenCalledTimes(1);
    expect(mockedGet).toHaveBeenCalledWith(
      '/ops-briefing/summary',
      expect.objectContaining({
        params: { windowHours: 24 },
        skipGlobalToast: true,
        skipRetry: true,
        signal: expect.any(AbortSignal),
      }),
    );

    expect(screen.getByTestId('ops-briefing-pulse-status').textContent).toContain('需关注');
    expect(screen.getByTestId('ops-briefing-pulse-score').textContent).toBe('74/100');
    expect(screen.getByTestId('ops-briefing-pulse-pass-rate').textContent).toBe('86.5%');
    expect(screen.getByTestId('ops-briefing-pulse-approvals').textContent).toBe('6');
    // 集成隐患 = unhealthyMcp(1) + failingSubscriptions(1) + deadLetter(2) + expiringCredentials(1) = 5
    expect(screen.getByTestId('ops-briefing-pulse-integrations').textContent).toBe('5');

    fireEvent.click(banner);
    await waitFor(() => {
      expect(screen.getByTestId('current-pathname').textContent).toBe('/ops-briefing');
    });
    expect(screen.getByTestId('ops-briefing-dest')).toBeTruthy();
  });

  it('支持英文语言切换并正确展示健康态（healthy）与整数通过率', async () => {
    setLanguage('en');
    mockedGet.mockResolvedValueOnce(SAMPLE_HEALTHY_SUMMARY);

    renderBanner();

    const banner = await screen.findByTestId('ops-briefing-quick-banner');
    expect(banner.getAttribute('data-health-level')).toBe('healthy');
    expect(screen.getByText('Ops Briefing Pulse')).toBeTruthy();
    expect(screen.getByTestId('ops-briefing-pulse-status').textContent).toContain('Healthy');
    expect(screen.getByTestId('ops-briefing-pulse-score').textContent).toBe('98/100');
    expect(screen.getByTestId('ops-briefing-pulse-pass-rate').textContent).toBe('100%');
    expect(screen.getByTestId('ops-briefing-pulse-approvals').textContent).toBe('0');
    expect(screen.getByTestId('ops-briefing-pulse-integrations').textContent).toBe('0');
  });

  it('接口 403/404/500 或网络异常时严格 fail-open 隐藏不抛错', async () => {
    mockedGet.mockRejectedValueOnce({ statusCode: 403, message: 'Forbidden' });

    renderBanner();

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('ops-briefing-quick-banner')).toBeNull();
  });

  it('返回空对象或非预期数据结构时严格 fail-open 隐藏不抛错', async () => {
    mockedGet.mockResolvedValueOnce({} as unknown as OpsBriefingSummary);

    renderBanner();

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledTimes(1);
    });
    expect(screen.queryByTestId('ops-briefing-quick-banner')).toBeNull();
  });

  it('非管理员角色直接静默跳过请求并隐藏，不触发 403 探测', async () => {
    useAuthStore.setState({
      token: 'user-token',
      refreshToken: null,
      user: { id: 2, username: 'member', role: 'user' },
    });

    renderBanner();

    await act(async () => {
      await Promise.resolve();
    });

    expect(mockedGet).not.toHaveBeenCalled();
    expect(screen.queryByTestId('ops-briefing-quick-banner')).toBeNull();
  });

  it('组件卸载时取消在途探测请求，避免卸载后 setState 泄漏', () => {
    let capturedSignal: AbortSignal | undefined;
    mockedGet.mockImplementationOnce((_url, config) => {
      capturedSignal = config?.signal as AbortSignal | undefined;
      return new Promise(() => {
        /* 保持 pending 验证卸载 abort */
      });
    });

    const { unmount } = renderBanner();
    expect(capturedSignal).toBeDefined();
    expect(capturedSignal?.aborted).toBe(false);

    unmount();
    expect(capturedSignal?.aborted).toBe(true);
  });
});

describe('UX-OPT-ENTERPRISE-POLISH：ux-enterprise-pages.css 纪律与页面挂载校验', () => {
  const stylesPath = join(__dirname, '..', 'styles', 'ux-enterprise-pages.css');
  const css = readFileSync(stylesPath, 'utf-8');

  it('零 transition: all、零布局属性过渡，且完整具备暗色主题、<=768px 响应式与 reduced-motion 降级', () => {
    const root = parse(css, { from: 'ux-enterprise-pages.css' });
    const forbiddenTransitions: string[] = [];
    let hasMobileBreakpoint = false;
    let hasReducedMotion = false;
    let hasDarkTheme = false;

    root.walkAtRules((atRule: AtRule) => {
      if (atRule.name.toLowerCase() === 'media') {
        if (/max-width\s*:\s*768px/i.test(atRule.params)) hasMobileBreakpoint = true;
        if (/prefers-reduced-motion\s*:\s*reduce/i.test(atRule.params)) hasReducedMotion = true;
      }
    });

    root.walkRules((rule: Rule) => {
      if (/data-theme=['"]?dark['"]?/i.test(rule.selector)) hasDarkTheme = true;
      const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
      for (const decl of decls) {
        const prop = decl.prop.toLowerCase();
        if (prop === 'transition' && /\ball\b/i.test(decl.value)) {
          forbiddenTransitions.push(`${rule.selector} -> transition: ${decl.value}`);
        }
        if (prop === 'transition-property') {
          const props = decl.value.split(',').map((p) => p.trim().toLowerCase());
          for (const p of props) {
            if (/^(all|left|right|top|bottom|inset|width|height|margin|padding|flex|grid)/.test(p)) {
              forbiddenTransitions.push(`${rule.selector} -> transition-property: ${p}`);
            }
          }
        }
      }
    });

    expect(forbiddenTransitions).toEqual([]);
    expect(hasMobileBreakpoint).toBe(true);
    expect(hasReducedMotion).toBe(true);
    expect(hasDarkTheme).toBe(true);
    expect(css).toContain('width: 100vw !important');
  });

  it('4 个 Wave 44–48 治理新页均已挂载 ux-enterprise-pages.css', () => {
    const targetPages = [
      join(__dirname, '..', 'pages', 'notification-templates', 'NotificationTemplatesPage.tsx'),
      join(__dirname, '..', 'pages', 'evidence-packs', 'EvidencePacksPage.tsx'),
      join(__dirname, '..', 'pages', 'inbound-triggers', 'InboundTriggersPage.tsx'),
      join(__dirname, '..', 'pages', 'sandbox-policies', 'SandboxPoliciesPage.tsx'),
    ];
    for (const pagePath of targetPages) {
      const content = readFileSync(pagePath, 'utf-8');
      expect(content).toContain("import '../../styles/ux-enterprise-pages.css';");
    }
  });
});
