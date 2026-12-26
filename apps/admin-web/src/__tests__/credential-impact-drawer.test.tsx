// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import { MemoryRouter, Route, Routes, useParams } from 'react-router-dom';
import i18n from '../i18n';
import { client } from '../api/client';
import {
  credentialImpactApi,
  getCredentialImpact,
  type CredentialImpactResponse,
} from '../api/credentialImpact';
import { CredentialImpactDrawer } from '../pages/my-credentials/CredentialImpactDrawer';

vi.mock('../api/client', () => ({
  client: {
    get: vi.fn(),
  },
}));

vi.mock('../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const originalMatchMedia = window.matchMedia;

function installMatchMedia(opts?: { mobile?: boolean; reducedMotion?: boolean }) {
  const mobile = opts?.mobile ?? false;
  const reducedMotion = opts?.reducedMotion ?? false;
  window.matchMedia = ((query: string) => ({
    matches:
      (mobile && query === '(max-width: 768px)') ||
      (reducedMotion && query.includes('prefers-reduced-motion')),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const HIGH_IMPACT_REPORT: CredentialImpactResponse = {
  credentialId: 'cred-gh-prod',
  credentialLabel: 'GitHub Prod Bot',
  providerKey: 'github',
  version: 4,
  riskLevel: 'high',
  totalReferences: 5,
  summary: {
    totalReferences: 5,
    envBindingCount: 2,
    activeGrantCount: 2,
    mcpServerCount: 1,
    affectedEmployeeCount: 2,
  },
  envBindings: [
    {
      id: 'bind-1',
      employeeId: 'emp-release-1',
      employeeName: '发布值守数字员工',
      envKey: 'GITHUB_TOKEN',
      enabled: true,
      description: 'Production release tagger',
      updatedAt: '2026-12-20T09:30:00.000Z',
    },
    {
      id: 'bind-2',
      employeeId: 'emp-triage-2',
      employeeName: 'Issue 分诊员',
      envKey: 'GH_ISSUE_PAT',
      enabled: false,
      description: 'Disabled staging binding',
      updatedAt: '2026-12-18T12:00:00.000Z',
    },
  ],
  activeGrants: [
    {
      id: 'grant-1',
      subjectKind: 'employee',
      subjectId: 'emp-release-1',
      subjectName: '发布值守数字员工',
      allow: ['api.github.com', 'uploads.github.com'],
      expiresAt: '2027-01-15T00:00:00.000Z',
      expired: false,
    },
    {
      id: 'grant-2',
      subjectKind: 'agent_session',
      subjectId: 'sess-9001',
      allow: ['api.github.com'],
      expiresAt: null,
      expired: false,
    },
  ],
  mcpServers: [
    {
      id: 'mcp-1',
      name: 'GitHub Enterprise MCP',
      url: 'https://mcp.internal.example/github',
      status: 'connected',
      enabled: true,
      toolCount: 14,
      lastError: null,
    },
  ],
  checkedAt: '2026-12-26T18:00:00.000Z',
};

const ZERO_IMPACT_REPORT: CredentialImpactResponse = {
  credentialId: 'cred-unused',
  credentialLabel: 'Legacy Staging Key',
  providerKey: 'jira',
  version: 1,
  riskLevel: 'none',
  totalReferences: 0,
  envBindings: [],
  activeGrants: [],
  mcpServers: [],
};

function EmployeeDetailProbe() {
  const { id } = useParams();
  return <div data-testid="employee-detail-route">{`Employee Route: ${id}`}</div>;
}

beforeEach(async () => {
  installMatchMedia();
  vi.mocked(client.get).mockReset();
  await i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('credentialImpact API client', () => {
  it('requests GET /user-credentials/:id/impact with skipGlobalToast and URL-encoded id', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(ZERO_IMPACT_REPORT);
    const controller = new AbortController();

    const result = await getCredentialImpact('cred/with space', controller.signal);

    expect(result).toEqual(ZERO_IMPACT_REPORT);
    expect(client.get).toHaveBeenCalledWith(
      '/user-credentials/cred%2Fwith%20space/impact',
      { signal: controller.signal, skipGlobalToast: true },
    );
    expect(credentialImpactApi.getImpact).toBe(getCredentialImpact);
  });
});

describe('CredentialImpactDrawer', () => {
  it('renders high-risk blast radius banner, all 3 resource tables, and switches cleanly between ZH and EN', async () => {
    vi.mocked(client.get).mockResolvedValue(HIGH_IMPACT_REPORT);

    render(
      <MemoryRouter initialEntries={['/me/credentials']}>
        <CredentialImpactDrawer
          open
          credentialId="cred-gh-prod"
          onClose={vi.fn()}
          onProceedRevoke={vi.fn()}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('credential-impact-risk-banner')).toBeTruthy();
    });

    expect(client.get).toHaveBeenCalledWith(
      '/user-credentials/cred-gh-prod/impact',
      expect.objectContaining({ skipGlobalToast: true }),
    );

    const banner = screen.getByTestId('credential-impact-risk-banner');
    expect(banner.getAttribute('data-risk-level')).toBe('high');
    expect(screen.getByTestId('credential-impact-total-refs').textContent).toContain('5');
    expect(screen.getByTestId('credential-impact-risk-tag').textContent).toContain('高风险');

    const title = screen.getByTestId('credential-impact-drawer-title');
    expect(title.textContent).toContain('GitHub Prod Bot');
    expect(title.textContent).toContain('github');
    expect(title.textContent).toContain('v4');

    // Table 1: affected employee env bindings
    const envTable = screen.getByTestId('credential-impact-env-table');
    expect(envTable.textContent).toContain('发布值守数字员工');
    expect(envTable.textContent).toContain('GITHUB_TOKEN');
    expect(envTable.textContent).toContain('GH_ISSUE_PAT');

    // Table 2: active grants
    const grantsTable = screen.getByTestId('credential-impact-grants-table');
    expect(grantsTable.textContent).toContain('api.github.com');
    expect(grantsTable.textContent).toContain('uploads.github.com');
    expect(grantsTable.textContent).toContain('sess-9001');

    // Table 3: linked MCP servers
    const mcpTable = screen.getByTestId('credential-impact-mcp-table');
    expect(mcpTable.textContent).toContain('GitHub Enterprise MCP');
    expect(mcpTable.textContent).toContain('https://mcp.internal.example/github');
    expect(mcpTable.textContent).toContain('14 个工具');

    // Switch to English dynamically
    await act(async () => {
      await i18n.changeLanguage('en');
    });

    expect(screen.getByTestId('credential-impact-risk-tag').textContent).toContain('High');
    expect(screen.getByTestId('credential-impact-total-refs').textContent).toContain(
      'Total References',
    );
    expect(screen.getByTestId('credential-impact-mcp-table').textContent).toContain('14 tool(s)');
  });

  it('navigates to /employees/:id when clicking an affected digital employee env binding row', async () => {
    vi.mocked(client.get).mockResolvedValue(HIGH_IMPACT_REPORT);
    const onClose = vi.fn();

    render(
      <MemoryRouter initialEntries={['/me/credentials']}>
        <Routes>
          <Route
            path="/me/credentials"
            element={
              <CredentialImpactDrawer
                open
                credentialId="cred-gh-prod"
                onClose={onClose}
              />
            }
          />
          <Route path="/employees/:id" element={<EmployeeDetailProbe />} />
        </Routes>
      </MemoryRouter>,
    );

    const empLink = await screen.findByTestId('impact-env-employee-link-emp-release-1');
    expect(empLink.getAttribute('href')).toBe('/employees/emp-release-1');

    fireEvent.click(empLink);

    expect(await screen.findByTestId('employee-detail-route')).toBeTruthy();
    expect(screen.getByTestId('employee-detail-route').textContent).toBe(
      'Employee Route: emp-release-1',
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('requires checking all playbook items before enabling proceed button and invoking onProceedRevoke', async () => {
    vi.mocked(client.get).mockResolvedValue(HIGH_IMPACT_REPORT);
    const onProceedRevoke = vi.fn();

    render(
      <CredentialImpactDrawer
        open
        credentialId="cred-gh-prod"
        onClose={vi.fn()}
        onProceedRevoke={onProceedRevoke}
      />,
    );

    const proceedBtn = (await screen.findByTestId(
      'credential-impact-proceed-btn',
    )) as HTMLButtonElement;
    expect(proceedBtn.disabled).toBe(true);

    const playbookCard = screen.getByTestId('credential-impact-playbook-card');
    const checkboxes = within(playbookCard).getAllByRole('checkbox');
    expect(checkboxes.length).toBe(4);

    // Check first 3 items: proceed button stays disabled
    for (let i = 0; i < 3; i += 1) {
      fireEvent.click(checkboxes[i]);
    }
    expect(screen.getByTestId('credential-impact-playbook-progress').textContent).toContain(
      '3 / 4',
    );
    expect(proceedBtn.disabled).toBe(true);

    // Reset button clears selections
    fireEvent.click(screen.getByTestId('credential-impact-playbook-reset-btn'));
    expect(screen.getByTestId('credential-impact-playbook-progress').textContent).toContain(
      '0 / 4',
    );
    expect(proceedBtn.disabled).toBe(true);

    // Check all 4 items: unlocks proceed action
    for (const cb of checkboxes) {
      fireEvent.click(cb);
    }
    expect(screen.getByTestId('credential-impact-playbook-progress').textContent).toContain(
      '4 / 4',
    );
    expect(proceedBtn.disabled).toBe(false);

    fireEvent.click(proceedBtn);
    expect(onProceedRevoke).toHaveBeenCalledTimes(1);
    expect(onProceedRevoke).toHaveBeenCalledWith('cred-gh-prod');
  });

  it('renders none / low / medium blast radius levels and empty states cleanly', async () => {
    vi.mocked(client.get).mockResolvedValueOnce(ZERO_IMPACT_REPORT);

    const { rerender } = render(
      <CredentialImpactDrawer open credentialId="cred-unused" onClose={vi.fn()} />,
    );

    await waitFor(() => {
      expect(
        screen.getByTestId('credential-impact-risk-banner').getAttribute('data-risk-level'),
      ).toBe('none');
    });
    expect(screen.getByTestId('credential-impact-risk-tag').textContent).toContain('无影响');
    expect(screen.getByTestId('credential-impact-env-bindings-section').textContent).toContain(
      '暂无数字员工环境变量引用此凭据',
    );
    expect(screen.getByTestId('credential-impact-grants-section').textContent).toContain(
      '暂无活跃的凭据授权记录',
    );
    expect(screen.getByTestId('credential-impact-mcp-section').textContent).toContain(
      '暂无关联的外部 MCP 服务使用此凭据',
    );

    vi.mocked(client.get).mockResolvedValueOnce({
      credentialId: 'cred-low',
      riskLevel: 'low',
      totalReferences: 1,
      envBindings: [{ employeeId: 'emp-1', envKey: 'API_KEY', enabled: true }],
      activeGrants: [],
      mcpServers: [],
    });

    rerender(<CredentialImpactDrawer open credentialId="cred-low" onClose={vi.fn()} />);

    await waitFor(() => {
      expect(
        screen.getByTestId('credential-impact-risk-banner').getAttribute('data-risk-level'),
      ).toBe('low');
    });
    expect(screen.getByTestId('credential-impact-risk-tag').textContent).toContain('低风险');

    vi.mocked(client.get).mockResolvedValueOnce({
      credentialId: 'cred-med',
      riskLevel: 'medium',
      totalReferences: 3,
      envBindings: [],
      activeGrants: [],
      mcpServers: [
        {
          id: 'mcp-2',
          name: 'Jira MCP',
          url: 'https://mcp.internal.example/jira',
          status: 'error',
          enabled: true,
          toolCount: 6,
          lastError: '401 Unauthorized',
        },
      ],
    });

    rerender(<CredentialImpactDrawer open credentialId="cred-med" onClose={vi.fn()} />);

    await waitFor(() => {
      expect(
        screen.getByTestId('credential-impact-risk-banner').getAttribute('data-risk-level'),
      ).toBe('medium');
    });
    expect(screen.getByTestId('credential-impact-risk-tag').textContent).toContain('中风险');
  });

  it('normalizes backend alias fields and supports custom playbook with optional items', async () => {
    vi.mocked(client.get).mockResolvedValue({
      credential: {
        id: 'cred-alias-1',
        label: 'Slack Webhook Key',
        providerKey: 'slack',
        version: 2,
      },
      blastRadius: 'medium',
      totalAffected: 3,
      employeeEnvBindings: [
        {
          bindingId: 'b-alias',
          employeeId: 'emp-ops',
          employeeName: '值班通知员',
          key: 'SLACK_TOKEN',
          enabled: true,
        },
      ],
      grants: [
        {
          grantId: 'g-alias',
          granteeType: 'user',
          granteeId: '42',
          granteeName: 'ops-lead',
          hostAllowlist: ['slack.com'],
        },
      ],
      linkedMcpServers: [
        {
          serverId: 's-alias',
          serverName: 'Slack MCP',
          endpoint: 'https://mcp.internal.example/slack',
          status: 'disconnected',
          enabled: false,
          toolCount: 4,
        },
      ],
      rotationChecklist: [
        {
          id: 'must-do',
          titleZh: '已完成 Slack 应用新令牌签发',
          titleEn: 'Issued new Slack app token',
          required: true,
        },
        {
          id: 'nice-to-have',
          titleZh: '可选：同步通知值班群',
          titleEn: 'Optional: notify on-call channel',
          required: false,
        },
      ],
    });
    const onProceedRevoke = vi.fn();

    render(
      <CredentialImpactDrawer
        open
        credentialId="cred-alias-1"
        mode="rotate"
        onClose={vi.fn()}
        onProceedRevoke={onProceedRevoke}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('credential-impact-env-table')).toBeTruthy();
    });

    expect(screen.getByTestId('credential-impact-env-table').textContent).toContain('SLACK_TOKEN');
    expect(screen.getByTestId('credential-impact-grants-table').textContent).toContain('slack.com');
    expect(screen.getByTestId('credential-impact-mcp-table').textContent).toContain('Slack MCP');

    const proceedBtn = screen.getByTestId('credential-impact-proceed-btn') as HTMLButtonElement;
    expect(proceedBtn.disabled).toBe(true);

    // Checking only the required step unlocks the button even when optional step is unchecked
    fireEvent.click(screen.getByTestId('credential-impact-checkbox-must-do'));
    expect(proceedBtn.disabled).toBe(false);
    fireEvent.click(proceedBtn);
    expect(onProceedRevoke).toHaveBeenCalledWith('cred-alias-1');
  });

  it('handles API failure with StateError and recovers cleanly on retry', async () => {
    vi.mocked(client.get)
      .mockRejectedValueOnce(new Error('Impact analyzer unavailable'))
      .mockResolvedValueOnce(ZERO_IMPACT_REPORT);

    render(<CredentialImpactDrawer open credentialId="cred-err" onClose={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Impact analyzer unavailable')).toBeTruthy();
    });

    const retryBtn = screen.getByRole('button', { name: /重试|Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(
        screen.getByTestId('credential-impact-risk-banner').getAttribute('data-risk-level'),
      ).toBe('none');
    });
    expect(client.get).toHaveBeenCalledTimes(2);
  });

  it('handles live backend CredentialImpactResponseDto (checklistZh/checklistEn/degradedSections/employeeEnvBindings)', async () => {
    vi.mocked(client.get).mockResolvedValue({
      credentialId: 'cred-live-1',
      name: 'jira/prod-bot',
      kind: 'api_key',
      status: 'active',
      expiresAt: '2027-02-01T00:00:00.000Z',
      riskLevel: 'high',
      totalReferences: 3,
      employeeEnvBindings: [
        {
          employeeId: 'emp-jira-1',
          employeeName: 'Jira 巡检员',
          envKey: 'JIRA_API_TOKEN',
          enabled: true,
        },
      ],
      activeGrants: [
        {
          grantId: 'grant-live-1',
          employeeId: 'emp-jira-1',
          employeeName: 'Jira 巡检员',
          expiresAt: '2027-01-31T00:00:00.000Z',
        },
        {
          grantId: 'grant-live-2',
          employeeId: '42',
          employeeName: 'user:42',
          expiresAt: null,
        },
      ],
      mcpServers: [
        {
          serverId: 'mcp-jira-1',
          name: 'Jira Cloud MCP',
          enabled: true,
        },
      ],
      checklistZh: [
        '已在 Jira 后台创建替代 API Token 并校验读写权限',
        '已确认 1 名数字员工和 1 个 MCP 服务将在窗口期内完成切换',
      ],
      checklistEn: [
        'Created replacement Jira API Token and verified scopes',
        'Confirmed cutover window for 1 digital employee and 1 MCP server',
      ],
      degradedSections: ['mcp_servers'],
    });
    const onProceedRevoke = vi.fn();

    render(
      <MemoryRouter initialEntries={['/me/credentials']}>
        <CredentialImpactDrawer
          open
          credentialId="cred-live-1"
          onClose={vi.fn()}
          onProceedRevoke={onProceedRevoke}
        />
      </MemoryRouter>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('credential-impact-degraded-alert')).toBeTruthy();
    });

    // Header parses `jira/prod-bot`, `api_key`, `active`
    const title = screen.getByTestId('credential-impact-drawer-title');
    expect(title.textContent).toContain('prod-bot');
    expect(title.textContent).toContain('jira');
    expect(title.textContent).toContain('API Key');
    expect(title.textContent).toContain('生效中');

    // Degraded section warning shows localized section name
    expect(screen.getByTestId('credential-impact-degraded-alert').textContent).toContain(
      '关联 MCP 服务',
    );

    // Grants table renders employee link + non-employee user badge
    const grantsTable = screen.getByTestId('credential-impact-grants-table');
    expect(within(grantsTable).getByTestId('impact-grant-employee-link-emp-jira-1')).toBeTruthy();
    expect(grantsTable.textContent).toContain('user:42');
    expect(grantsTable.textContent).toContain('grant-live-1');

    // Backend checklistZh renders as interactive checkboxes
    const playbookCard = screen.getByTestId('credential-impact-playbook-card');
    expect(playbookCard.textContent).toContain('已在 Jira 后台创建替代 API Token 并校验读写权限');

    // Switch to English: renders checklistEn and localized degraded alert
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    expect(playbookCard.textContent).toContain(
      'Created replacement Jira API Token and verified scopes',
    );
    expect(screen.getByTestId('credential-impact-degraded-alert').textContent).toContain(
      'Linked MCP Servers',
    );

    const checkboxes = within(playbookCard).getAllByRole('checkbox');
    expect(checkboxes.length).toBe(2);
    const proceedBtn = screen.getByTestId('credential-impact-proceed-btn') as HTMLButtonElement;
    expect(proceedBtn.disabled).toBe(true);

    fireEvent.click(checkboxes[0]);
    fireEvent.click(checkboxes[1]);
    expect(proceedBtn.disabled).toBe(false);
    fireEvent.click(proceedBtn);
    expect(onProceedRevoke).toHaveBeenCalledWith('cred-live-1');
  });

  it('supports dark theme, prefers-reduced-motion, and has zero transition: all or antd deprecation warnings', async () => {
    installMatchMedia({ reducedMotion: true });
    vi.mocked(client.get).mockResolvedValue(HIGH_IMPACT_REPORT);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <CredentialImpactDrawer
          open
          credentialId="cred-gh-prod"
          onClose={vi.fn()}
          onProceedRevoke={vi.fn()}
        />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('credential-impact-risk-banner')).toBeTruthy();
    });

    expect(
      screen.getByTestId('credential-impact-drawer').getAttribute('data-reduced-motion'),
    ).toBe('true');

    const drawerSource = readFileSync(
      resolve(__dirname, '../pages/my-credentials/CredentialImpactDrawer.tsx'),
      'utf-8',
    );
    expect(drawerSource).not.toMatch(/transition\s*:\s*['"`]?all\b/i);

    const deprecationLogs = consoleErrorSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((msg) => /deprecated|Sum of column/i.test(msg));
    expect(deprecationLogs).toEqual([]);
  });
});
