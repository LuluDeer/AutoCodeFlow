// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../api/client';
import * as compliancePostureApiModule from '../api/compliancePosture';
import { setLanguage } from '../i18n';
import CompliancePostureCard, {
  type CompliancePostureCardProps,
  type CompliancePostureReport,
} from '../pages/evidence-packs/CompliancePostureCard';
import { useThemeStore } from '../theme/store';
import * as clipboardUtil from '../utils/clipboard';
import { message as toastMessage } from '../utils/toast';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  if (typeof window.matchMedia !== 'function') {
    Object.defineProperty(window, 'matchMedia', {
      writable: true,
      value: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
  }
});

vi.mock('../api/compliancePosture', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/compliancePosture')>();
  return {
    ...actual,
    getCompliancePosture: vi.fn(),
  };
});

const mockedApi = vi.mocked(compliancePostureApiModule, true);

const SAMPLE_SHA256 =
  'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';

const SAMPLE_SERVER_MARKDOWN = [
  '# 企业治理合规就绪报告',
  '',
  '- 总分: 82 / 100（B 级）',
  '- 审计就绪: 否',
  '- 未达标: 出站内容安全护栏',
].join('\n');

const SAMPLE_REPORT_10_CONTROLS: CompliancePostureReport = {
  generatedAt: '2026-12-26T19:45:00.000Z',
  overallScore: 82,
  grade: 'B',
  auditReady: false,
  summary: {
    totalControls: 10,
    passCount: 7,
    warnCount: 2,
    failCount: 1,
    degradedCount: 0,
    maxPossibleScore: 100,
    earnedScore: 82,
    topRisks: ['出站内容安全护栏尚未开启拦截规则', '2 项凭据将在 14 天内到期'],
  },
  parameters: {
    expiringWithinDays: 14,
    staleApprovalHours: 24,
    mcpStaleProbeHours: 24,
  },
  controls: [
    {
      id: 'sandbox_isolation_coverage',
      category: 'execution_isolation',
      title: '沙箱隔离策略覆盖',
      status: 'pass',
      weight: 12,
      score: 12,
      scoreRatio: 100,
      summary: '已启用全局严格沙箱基线且全部开启 fail-closed 保护',
      metrics: { enabledPolicies: 4 },
      recommendations: [],
      dataSources: ['sandbox_policies'],
      degradedReason: null,
    },
    {
      id: 'outbound_guardrail_enabled',
      category: 'content_security',
      title: '出站内容安全护栏',
      status: 'fail',
      weight: 12,
      score: 0,
      scoreRatio: 0,
      summary: '当前未配置任何启用的出站脱敏/防泄露护栏规则',
      metrics: { activeRules: 0 },
      recommendations: ['前往安全护栏页面启用 PII 与密钥出站拦截基线'],
      dataSources: ['guardrail_rules'],
      degradedReason: null,
    },
    {
      id: 'credential_hygiene',
      category: 'identity_credentials',
      title: '凭据与密钥健康度',
      status: 'warn',
      weight: 10,
      score: 6,
      scoreRatio: 60,
      summary: '发现 2 个凭据将在 14 天内临期',
      metrics: { expiringCount: 2 },
      recommendations: ['及时轮换临期凭据并撤销闲置密钥'],
      dataSources: ['user_credentials', 'api_keys'],
      degradedReason: null,
    },
    {
      id: 'mcp_probe_health',
      category: 'integration_security',
      title: 'MCP 外部服务探活健康',
      status: 'pass',
      weight: 8,
      score: 8,
      scoreRatio: 100,
      summary: '全部 3 个已启用 MCP 服务近 24 小时探活正常',
      metrics: { healthyServers: 3 },
      recommendations: [],
      dataSources: ['mcp_servers'],
      degradedReason: null,
    },
    {
      id: 'budget_cap_and_alerts',
      category: 'cost_governance',
      title: 'AI 预算上限与告警',
      status: 'pass',
      weight: 10,
      score: 10,
      scoreRatio: 100,
      summary: '已配置全局与项目级 AI 花费硬上限及 80% 预警',
      metrics: { activeCaps: 5 },
      recommendations: [],
      dataSources: ['spend_caps'],
      degradedReason: null,
    },
    {
      id: 'approval_policy_coverage',
      category: 'human_in_the_loop',
      title: '人工审批策略与时效',
      status: 'pass',
      weight: 10,
      score: 10,
      scoreRatio: 100,
      summary: '无超过 24 小时滞留的待审批工单',
      metrics: { stalePending: 0 },
      recommendations: [],
      dataSources: ['agent_approvals'],
      degradedReason: null,
    },
    {
      id: 'kill_switch_readiness',
      category: 'emergency_control',
      title: '应急停机熔断就绪度',
      status: 'pass',
      weight: 8,
      score: 8,
      scoreRatio: 100,
      summary: 'Kill-Switch 控制面健康，当前无未解除的异常熔断',
      metrics: { globalPaused: false },
      recommendations: [],
      dataSources: ['kill_switches'],
      degradedReason: null,
    },
    {
      id: 'high_risk_tool_boundary_guard',
      category: 'human_in_the_loop',
      title: '高危工具权限边界防护',
      status: 'warn',
      weight: 10,
      score: 8,
      scoreRatio: 80,
      summary: '1 项高危终端执行工具尚未显式设置审批要求',
      metrics: { unguardedHighRiskTools: 1 },
      recommendations: ['在工具权限策略页为高危写入工具配置 require_approval'],
      dataSources: ['tool_permission_rules'],
      degradedReason: null,
    },
    {
      id: 'data_retention_governance',
      category: 'audit_compliance',
      title: '数据保留与清理治理',
      status: 'pass',
      weight: 10,
      score: 10,
      scoreRatio: 100,
      summary: '已为审计日志与会话记录配置合规保留周期',
      metrics: { policiesConfigured: 4 },
      recommendations: [],
      dataSources: ['data_retention_policies'],
      degradedReason: null,
    },
    {
      id: 'audit_chain_and_evidence_readiness',
      category: 'audit_compliance',
      title: '审计哈希链与证据就绪',
      status: 'pass',
      weight: 10,
      score: 10,
      scoreRatio: 100,
      summary: '审计哈希链连续完整，近 30 天已归档 3 份封存证据包',
      metrics: { sealedPacks: 3 },
      recommendations: [],
      dataSources: ['audit_logs', 'evidence_packs'],
      degradedReason: null,
    },
  ],
  markdownReport: SAMPLE_SERVER_MARKDOWN,
  reportSha256: SAMPLE_SHA256,
};

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-route">{`${loc.pathname}${loc.search}`}</div>;
}

function renderCard(options?: {
  dark?: boolean;
  props?: CompliancePostureCardProps;
}) {
  const isDark = options?.dark === true;
  useThemeStore.getState().setMode(isDark ? 'dark' : 'light');
  return render(
    <ConfigProvider
      theme={{
        algorithm: isDark
          ? antdTheme.darkAlgorithm
          : antdTheme.defaultAlgorithm,
      }}
    >
      <MemoryRouter initialEntries={['/evidence-packs']}>
        <LocationProbe />
        <Routes>
          <Route
            path="/evidence-packs"
            element={<CompliancePostureCard {...options?.props} />}
          />
          <Route
            path="*"
            element={<div data-testid="remediation-destination">Destination</div>}
          />
        </Routes>
      </MemoryRouter>
    </ConfigProvider>,
  );
}

describe('CompliancePostureCard (INNOV-22)', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    vi.spyOn(toastMessage, 'success').mockImplementation(() => undefined as never);
    vi.spyOn(toastMessage, 'error').mockImplementation(() => undefined as never);
    await act(async () => {
      await setLanguage('zh');
    });
    useThemeStore.getState().setMode('light');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanup();
  });

  it('API 客户端按约定路径 GET /evidence-packs/compliance-posture 传参并透传 AbortSignal', async () => {
    const getSpy = vi
      .spyOn(client, 'get')
      .mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS)
      .mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS)
      .mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS);

    const actual = await vi.importActual<typeof import('../api/compliancePosture')>(
      '../api/compliancePosture',
    );
    const controller = new AbortController();

    const defaultRes = await actual.getCompliancePosture();
    expect(defaultRes.overallScore).toBe(82);
    expect(getSpy).toHaveBeenNthCalledWith(
      1,
      '/evidence-packs/compliance-posture',
      undefined,
    );

    await actual.getCompliancePosture(controller.signal);
    expect(getSpy).toHaveBeenNthCalledWith(
      2,
      '/evidence-packs/compliance-posture',
      { signal: controller.signal },
    );

    await actual.getCompliancePosture(
      { expiringWithinDays: 30, includeMarkdown: true },
      controller.signal,
    );
    expect(getSpy).toHaveBeenNthCalledWith(
      3,
      '/evidence-packs/compliance-posture',
      {
        params: { expiringWithinDays: 30, includeMarkdown: true },
        signal: controller.signal,
      },
    );

    getSpy.mockRestore();
  });

  it('展示加载骨架并在响应后渲染总分环、B 级徽章、SHA-256 指纹与按风险优先排序的 10 项治理控制点矩阵', async () => {
    let resolveReq!: (v: CompliancePostureReport) => void;
    mockedApi.getCompliancePosture.mockImplementationOnce(
      () =>
        new Promise<CompliancePostureReport>((res) => {
          resolveReq = res;
        }),
    );

    renderCard();

    expect(screen.getByTestId('compliance-posture-loading')).toBeTruthy();

    await act(async () => {
      resolveReq(SAMPLE_REPORT_10_CONTROLS);
    });

    await waitFor(() => {
      expect(screen.queryByTestId('compliance-posture-loading')).toBeNull();
    });

    expect(screen.getByTestId('compliance-posture-score-value').textContent).toBe('82');
    const gradeBadge = await screen.findByTestId('compliance-posture-grade-badge');
    expect(gradeBadge.getAttribute('data-grade')).toBe('B');
    expect(gradeBadge.textContent).toContain('良好可控');

    expect(screen.getByTestId('compliance-posture-counts').textContent).toContain('控制点 10');
    expect(screen.getByTestId('compliance-posture-counts').textContent).toContain('通过 7');
    expect(screen.getByTestId('compliance-posture-counts').textContent).toContain('告警 2');
    expect(screen.getByTestId('compliance-posture-counts').textContent).toContain('未达标 1');

    // 优先风险摘要展示
    expect(screen.getByTestId('compliance-posture-top-risks').textContent).toContain(
      '出站内容安全护栏尚未开启拦截规则',
    );

    // 10 项控制点按 fail → warn → pass 优先排序
    const matrix = screen.getByTestId('compliance-posture-matrix');
    const statusTags = within(matrix).getAllByTestId(/^compliance-control-status-/);
    expect(statusTags).toHaveLength(10);
    expect(statusTags[0].getAttribute('data-testid')).toBe(
      'compliance-control-status-outbound_guardrail_enabled',
    );
    expect(statusTags[0].textContent).toContain('未达标');
    expect(statusTags[1].getAttribute('data-testid')).toBe(
      'compliance-control-status-credential_hygiene',
    );
    expect(statusTags[1].textContent).toContain('告警');
    expect(statusTags[2].getAttribute('data-testid')).toBe(
      'compliance-control-status-high_risk_tool_boundary_guard',
    );
    expect(statusTags[3].textContent).toContain('通过');

    // 分类标签已本地化，不泄露原始 snake_case
    expect(matrix.textContent).toContain('内容安全');
    expect(matrix.textContent).not.toContain('content_security');

    // SHA-256 指纹短码展示并支持点击复制完整哈希
    const copySpy = vi.spyOn(clipboardUtil, 'copyText').mockResolvedValue(true);
    fireEvent.click(screen.getByTestId('compliance-posture-sha-btn'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(SAMPLE_SHA256);
    });
    copySpy.mockRestore();
  });

  it('正确渲染 A / C / D 等级徽章与审计就绪态', async () => {
    const gradeAReport: CompliancePostureReport = {
      ...SAMPLE_REPORT_10_CONTROLS,
      overallScore: 96,
      grade: 'A',
      auditReady: true,
      summary: {
        ...SAMPLE_REPORT_10_CONTROLS.summary,
        failCount: 0,
        warnCount: 0,
        passCount: 10,
        topRisks: [],
      },
      controls: SAMPLE_REPORT_10_CONTROLS.controls.map((c) => ({
        ...c,
        status: 'pass',
        score: c.weight ?? 10,
        recommendations: [],
      })),
    };
    mockedApi.getCompliancePosture.mockResolvedValueOnce(gradeAReport);

    const { unmount } = renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-grade-badge').getAttribute('data-grade')).toBe('A');
    });
    expect(screen.getByTestId('compliance-posture-audit-ready-tag').textContent).toContain(
      '审计就绪',
    );
    unmount();

    const gradeDReport: CompliancePostureReport = {
      ...SAMPLE_REPORT_10_CONTROLS,
      overallScore: 42,
      grade: 'D',
      auditReady: false,
    };
    mockedApi.getCompliancePosture.mockResolvedValueOnce(gradeDReport);
    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-grade-badge').getAttribute('data-grade')).toBe('D');
    });
    expect(screen.getByTestId('compliance-posture-grade-badge').textContent).toContain('高风险缺口');
  });

  it('支持按未达标 / 告警 / 通过筛选控制点矩阵，并支持空筛选一键重置', async () => {
    mockedApi.getCompliancePosture.mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS);

    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-matrix')).toBeTruthy();
    });

    const filterGroup = screen.getByTestId('compliance-posture-status-filter');
    fireEvent.click(within(filterGroup).getByText('未达标 (1)'));

    await waitFor(() => {
      const rows = within(screen.getByTestId('compliance-posture-matrix')).getAllByTestId(
        /^compliance-control-status-/,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].getAttribute('data-testid')).toBe(
        'compliance-control-status-outbound_guardrail_enabled',
      );
    });

    fireEvent.click(within(filterGroup).getByText('告警 (2)'));
    await waitFor(() => {
      const rows = within(screen.getByTestId('compliance-posture-matrix')).getAllByTestId(
        /^compliance-control-status-/,
      );
      expect(rows).toHaveLength(2);
    });

    fireEvent.click(within(filterGroup).getByText('全部 (10)'));
    await waitFor(() => {
      const rows = within(screen.getByTestId('compliance-posture-matrix')).getAllByTestId(
        /^compliance-control-status-/,
      );
      expect(rows).toHaveLength(10);
    });
  });

  it('支持一键跳转对应治理修复页面，并拦截非法外链/脚本路径', async () => {
    const reportWithUnsafe: CompliancePostureReport = {
      ...SAMPLE_REPORT_10_CONTROLS,
      controls: [
        ...SAMPLE_REPORT_10_CONTROLS.controls,
        {
          id: 'custom_unsafe_control',
          title: '外部非法路径测试项',
          status: 'fail',
          weight: 5,
          score: 0,
          summary: '包含非法外部跳转链接',
          remediationRoute: 'javascript:alert(1)',
        },
      ],
    };
    mockedApi.getCompliancePosture.mockResolvedValueOnce(reportWithUnsafe);

    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-control-action-custom_unsafe_control')).toBeTruthy();
    });

    const unsafeBtn = screen.getByTestId(
      'compliance-control-action-custom_unsafe_control',
    ) as HTMLButtonElement;
    expect(unsafeBtn.disabled).toBe(true);

    // 点击「出站内容安全护栏」的「去修复」→ 跳转 /guardrails
    fireEvent.click(
      screen.getByTestId('compliance-control-action-outbound_guardrail_enabled'),
    );

    await waitFor(() => {
      expect(screen.getByTestId('current-route').textContent).toBe('/guardrails');
    });
  });

  it('高危工具边界控制点一键跳转到 /settings?tab=tool-permissions', async () => {
    mockedApi.getCompliancePosture.mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS);

    renderCard();

    await waitFor(() => {
      expect(
        screen.getByTestId('compliance-control-action-high_risk_tool_boundary_guard'),
      ).toBeTruthy();
    });

    fireEvent.click(
      screen.getByTestId('compliance-control-action-high_risk_tool_boundary_guard'),
    );

    await waitFor(() => {
      expect(screen.getByTestId('current-route').textContent).toBe(
        '/settings?tab=tool-permissions',
      );
    });
  });

  it('一键复制服务端 Markdown 报告并支持在线预览弹窗，服务端缺失时自动生成完整 Markdown', async () => {
    const copySpy = vi.spyOn(clipboardUtil, 'copyText').mockResolvedValue(true);
    mockedApi.getCompliancePosture.mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS);

    const { unmount } = renderCard();

    // 按钮在 posture 加载完成前是 disabled，必须等可用再点，否则 CI 分片慢时点击被吞
    await waitFor(() => {
      expect(
        (screen.getByTestId('compliance-posture-copy-md-btn') as HTMLButtonElement).disabled,
      ).toBe(false);
    });

    // 复制服务端 markdownReport
    fireEvent.click(screen.getByTestId('compliance-posture-copy-md-btn'));
    await waitFor(
      () => {
        expect(copySpy).toHaveBeenCalledWith(SAMPLE_SERVER_MARKDOWN);
        expect(screen.getByTestId('compliance-posture-copy-md-btn').textContent).toContain(
          '已复制报告',
        );
      },
      { timeout: 5000 },
    );

    // 打开预览弹窗展示完整报告
    fireEvent.click(screen.getByTestId('compliance-posture-preview-md-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-markdown-pre').textContent).toBe(
        SAMPLE_SERVER_MARKDOWN,
      );
    });

    unmount();
    copySpy.mockClear();

    // 服务端 markdownReport=null 时本地兜底生成结构化 Markdown
    mockedApi.getCompliancePosture.mockResolvedValueOnce({
      ...SAMPLE_REPORT_10_CONTROLS,
      markdownReport: null,
    });
    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-matrix')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('compliance-posture-copy-md-btn'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledTimes(1);
    });
    const fallbackMd = copySpy.mock.calls[0][0];
    expect(fallbackMd).toContain('# 企业治理合规就绪报告');
    expect(fallbackMd).toContain('82 / 100');
    expect(fallbackMd).toContain('出站内容安全护栏');
    expect(fallbackMd).toContain('/guardrails');

    copySpy.mockRestore();
  });

  it('控制点降级（degraded）时展示非阻塞告警条且继续渲染其余控制点', async () => {
    const degradedReport: CompliancePostureReport = {
      ...SAMPLE_REPORT_10_CONTROLS,
      controls: SAMPLE_REPORT_10_CONTROLS.controls.map((c) =>
        c.id === 'mcp_probe_health'
          ? {
              ...c,
              status: 'degraded',
              score: 0,
              degradedReason: 'mcp_servers query timeout',
            }
          : c,
      ),
    };
    mockedApi.getCompliancePosture.mockResolvedValueOnce(degradedReport);

    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-degraded-alert')).toBeTruthy();
    });
    expect(screen.getByTestId('compliance-posture-degraded-alert').textContent).toContain(
      'MCP 外部服务探活健康',
    );
    expect(
      screen.getByTestId('compliance-control-status-mcp_probe_health').textContent,
    ).toContain('降级');
    expect(screen.getByTestId('compliance-posture-counts').textContent).toContain('降级 1');
  });

  it('接口异常时展示错误状态并支持点击重试恢复，刷新按钮可主动复评', async () => {
    mockedApi.getCompliancePosture
      .mockRejectedValueOnce(new Error('Posture service unavailable'))
      .mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS)
      .mockResolvedValueOnce({ ...SAMPLE_REPORT_10_CONTROLS, overallScore: 91, grade: 'A' });

    renderCard();

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-error')).toBeTruthy();
    });

    const retryBtn = within(screen.getByTestId('compliance-posture-error')).getByRole(
      'button',
      { name: /重试/ },
    );
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.queryByTestId('compliance-posture-error')).toBeNull();
      expect(screen.getByTestId('compliance-posture-score-value').textContent).toBe('82');
    });

    fireEvent.click(screen.getByTestId('compliance-posture-refresh-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-score-value').textContent).toBe('91');
      expect(
        screen.getByTestId('compliance-posture-grade-badge').getAttribute('data-grade'),
      ).toBe('A');
    });
  });

  it('支持英文语言切换与暗色主题渲染', async () => {
    await act(async () => {
      await setLanguage('en');
    });
    mockedApi.getCompliancePosture.mockResolvedValueOnce(SAMPLE_REPORT_10_CONTROLS);

    renderCard({ dark: true });

    await waitFor(() => {
      expect(screen.getByText('Enterprise Compliance Posture')).toBeTruthy();
    });

    await waitFor(() => {
      expect(screen.getByTestId('compliance-posture-grade-badge').textContent).toContain(
        'Strong Posture',
      );
    });
    expect(screen.getByTestId('compliance-posture-copy-md-btn').textContent).toContain(
      'Copy Report (MD)',
    );
    expect(
      screen.getByTestId('compliance-control-status-outbound_guardrail_enabled').textContent,
    ).toContain('Non-Compliant');
    expect(
      screen.getByTestId('compliance-control-action-outbound_guardrail_enabled').textContent,
    ).toContain('Remediate');
    expect(screen.getByText('Outbound Security Guardrails')).toBeTruthy();
    expect(screen.getByText('Content Security')).toBeTruthy();
  });

  it('源码守卫：零 transition: all、零未注册 t() 调用，且 API 模块仅 export type 重导出', () => {
    const cardSrc = readFileSync(
      resolve(__dirname, '../pages/evidence-packs/CompliancePostureCard.tsx'),
      'utf-8',
    );
    expect(cardSrc).not.toMatch(/transition\s*:\s*['"]?\s*all\b/i);
    expect(cardSrc).not.toMatch(/\bt\(\s*['"]/);

    const apiSrc = readFileSync(
      resolve(__dirname, '../api/compliancePosture.ts'),
      'utf-8',
    );
    // 遵循 check-web-type-drift：src/api/*.ts 不得顶格手写 interface / type 声明
    expect(apiSrc).not.toMatch(/^(?:export\s+)?interface\s+/m);
    expect(apiSrc).not.toMatch(/^(?:export\s+)?type\s+\w+\s*=/m);
    expect(apiSrc).toMatch(/export\s+type\s+\{/);
  });
});
