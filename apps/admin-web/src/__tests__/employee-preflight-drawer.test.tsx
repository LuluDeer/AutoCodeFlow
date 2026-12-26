// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ConfigProvider, theme as antdTheme } from 'antd';
import i18n from '../i18n';
import { client } from '../api/client';
import {
  employeePreflightApi,
  runEmployeePreflight,
  type EmployeePreflightResponse,
} from '../api/employeePreflight';
import { EmployeePreflightDrawer } from '../pages/employees/EmployeePreflightDrawer';
import * as clipboard from '../utils/clipboard';

vi.mock('../api/client', () => ({
  client: {
    post: vi.fn(),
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

const BLOCKED_REPORT: EmployeePreflightResponse = {
  readiness: 'blocked',
  score: 42,
  blockers: [
    {
      code: 'CRED_REVOKED',
      messageZh: '凭据 GITHUB_TOKEN 已被吊销，请更换后再发布',
      messageEn: 'Credential GITHUB_TOKEN has been revoked; replace before publishing',
    },
  ],
  warnings: [
    {
      code: 'TOOL_NEEDS_APPROVAL',
      messageZh: '存在需审批的高危工具，运行期可能等待人工确认',
      messageEn: 'High-risk tools require manual approval during execution',
    },
  ],
  toolMatrix: [
    {
      toolName: 'jira.read_issue',
      tier: 'L1',
      decision: 'allow',
      reason: 'Read-only capability within grant scope',
    },
    {
      toolName: 'deploy.trigger_release',
      tier: 'L3',
      decision: 'require_approval',
      reason: 'Production mutation requires approver sign-off',
    },
    {
      toolName: 'shell.exec_root',
      tier: 'L4',
      decision: 'deny',
      reason: 'Blocked by tenant tool permission baseline',
    },
  ],
  envChecks: [
    { key: 'ERP_BASE_URL', kind: 'plain_config', status: 'ok', detail: 'Plain config bound' },
    { key: 'SLACK_BOT_TOKEN', kind: 'credential_ref', status: 'expiring', detail: 'Expires in 3 days' },
    { key: 'CRM_API_KEY', kind: 'credential_ref', status: 'missing', detail: 'Referenced credential not found' },
    { key: 'GITHUB_TOKEN', kind: 'credential_ref', status: 'revoked', detail: 'Revoked by security admin' },
  ],
  inputValidation: {
    hasSchema: true,
    valid: false,
    errors: [
      { field: 'environment', message: 'must be one of staging, prod' },
      { field: 'ticketId', message: 'is required' },
    ],
  },
  sandboxPreview: {
    mode: 'strict',
    networkMode: 'allowlist',
    failClosedWhenUnavailable: true,
    matchedPolicyCount: 2,
  },
  renderedPromptPreview: 'System: You are ReleaseOps Assistant.\nUser: Check staging release health.',
};

const READY_REPORT: EmployeePreflightResponse = {
  readiness: 'ready',
  score: 96,
  blockers: [],
  warnings: [],
  toolMatrix: [
    {
      toolName: 'kb.search',
      tier: 'L1',
      decision: 'allow',
      reason: 'Approved read-only search',
    },
  ],
  envChecks: [{ key: 'REGION_CODE', kind: 'plain_config', status: 'ok', detail: 'Ready' }],
  inputValidation: {
    hasSchema: true,
    valid: true,
    errors: [],
  },
  sandboxPreview: null,
  renderedPromptPreview: 'System: Ready prompt preview.',
};

beforeEach(async () => {
  installMatchMedia();
  vi.mocked(client.post).mockReset();
  await i18n.changeLanguage('zh');
});

afterEach(() => {
  cleanup();
  window.matchMedia = originalMatchMedia;
  vi.restoreAllMocks();
});

describe('employeePreflight API client', () => {
  it('posts to /employees/:employeeId/preflight with skipGlobalToast and encoded id', async () => {
    vi.mocked(client.post).mockResolvedValueOnce(READY_REPORT);
    const controller = new AbortController();

    const res = await runEmployeePreflight(
      'emp/special id',
      { versionId: 'ver-3', projectId: 'proj-1', samplePrompt: 'hello' },
      controller.signal,
    );

    expect(res).toEqual(READY_REPORT);
    expect(client.post).toHaveBeenCalledWith(
      '/employees/emp%2Fspecial%20id/preflight',
      { versionId: 'ver-3', projectId: 'proj-1', samplePrompt: 'hello' },
      { signal: controller.signal, skipGlobalToast: true },
    );
    expect(employeePreflightApi.run).toBe(runEmployeePreflight);
  });
});

describe('EmployeePreflightDrawer', () => {
  it('auto-runs preflight on open and displays readiness ring, banner, blockers and warnings (ZH & EN)', async () => {
    vi.mocked(client.post).mockResolvedValue(BLOCKED_REPORT);
    const onProceedPublish = vi.fn();

    render(
      <EmployeePreflightDrawer
        open
        onClose={vi.fn()}
        employeeId="emp-1"
        employeeName="发布助手"
        versionId="ver-3"
        versionLabel="v3"
        projectId="proj-9"
        onProceedPublish={onProceedPublish}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('preflight-readiness-banner')).toBeTruthy();
    });

    expect(client.post).toHaveBeenCalledWith(
      '/employees/emp-1/preflight',
      { versionId: 'ver-3', projectId: 'proj-9' },
      expect.objectContaining({ skipGlobalToast: true }),
    );

    const banner = screen.getByTestId('preflight-readiness-banner');
    expect(banner.getAttribute('data-readiness')).toBe('blocked');
    expect(screen.getByTestId('preflight-score-ring').textContent).toContain('42');
    expect(banner.textContent).toContain('存在阻塞项，暂不建议发布');
    // Blocked 状态不应显示「继续发布」按钮
    expect(screen.queryByTestId('preflight-proceed-publish-btn')).toBeNull();

    // 中文模式下读取 messageZh
    expect(screen.getByTestId('preflight-blocker-CRED_REVOKED').textContent).toContain(
      '凭据 GITHUB_TOKEN 已被吊销',
    );
    expect(screen.getByTestId('preflight-warning-TOOL_NEEDS_APPROVAL').textContent).toContain(
      '存在需审批的高危工具',
    );

    // 切换英文后自适应英文文案与 messageEn
    await act(async () => {
      await i18n.changeLanguage('en');
    });
    await waitFor(() => {
      expect(screen.getByTestId('preflight-readiness-banner').textContent).toContain(
        'Blocked — resolve blockers before publishing',
      );
    });
    expect(screen.getByTestId('preflight-blocker-CRED_REVOKED').textContent).toContain(
      'Credential GITHUB_TOKEN has been revoked',
    );
  });

  it('filters tool permission matrix by allow / require_approval / deny and resets filter', async () => {
    vi.mocked(client.post).mockResolvedValue(BLOCKED_REPORT);

    render(<EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('preflight-tab-tools')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('preflight-tab-tools'));

    const table = await screen.findByTestId('preflight-tool-table');
    expect(table.textContent).toContain('jira.read_issue');
    expect(table.textContent).toContain('deploy.trigger_release');
    expect(table.textContent).toContain('shell.exec_root');

    // 过滤：仅看「允许」
    fireEvent.click(screen.getByTestId('preflight-tool-filter-allow'));
    expect(screen.getByTestId('preflight-tool-table').textContent).toContain('jira.read_issue');
    expect(screen.getByTestId('preflight-tool-table').textContent).not.toContain('shell.exec_root');

    // 过滤：仅看「需审批」
    fireEvent.click(screen.getByTestId('preflight-tool-filter-require_approval'));
    expect(screen.getByTestId('preflight-tool-table').textContent).toContain(
      'deploy.trigger_release',
    );
    expect(screen.getByTestId('preflight-tool-table').textContent).toContain(
      'Production mutation requires approver sign-off',
    );

    // 过滤：仅看「已拒绝」
    fireEvent.click(screen.getByTestId('preflight-tool-filter-deny'));
    expect(screen.getByTestId('preflight-tool-table').textContent).toContain('shell.exec_root');

    // 搜索无匹配 -> 显示重置筛选按钮并可恢复
    fireEvent.change(screen.getByTestId('preflight-tool-search'), {
      target: { value: 'non-existent-tool' },
    });
    const resetBtn = await screen.findByTestId('preflight-tool-reset-filter');
    fireEvent.click(resetBtn);
    expect(screen.getByTestId('preflight-tool-table').textContent).toContain('jira.read_issue');
  });

  it('renders env & credential health statuses and sandbox intersection posture card', async () => {
    vi.mocked(client.post).mockResolvedValue(BLOCKED_REPORT);

    render(<EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('preflight-tab-env-sandbox')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('preflight-tab-env-sandbox'));

    const sandboxCard = await screen.findByTestId('preflight-sandbox-card');
    expect(sandboxCard.textContent).toContain('strict');
    expect(sandboxCard.textContent).toContain('allowlist');
    expect(sandboxCard.textContent).toContain('开启（不可用时阻断）');
    expect(sandboxCard.textContent).toContain('2 条策略');

    const envTable = screen.getByTestId('preflight-env-table');
    expect(envTable.textContent).toContain('ERP_BASE_URL');
    expect(envTable.textContent).toContain('SLACK_BOT_TOKEN');
    expect(envTable.textContent).toContain('CRM_API_KEY');
    expect(envTable.textContent).toContain('GITHUB_TOKEN');
    expect(within(envTable).getByTestId('preflight-env-status-ok').textContent).toContain('就绪');
    expect(within(envTable).getByTestId('preflight-env-status-expiring').textContent).toContain(
      '临期',
    );
    expect(within(envTable).getByTestId('preflight-env-status-missing').textContent).toContain(
      '缺失',
    );
    expect(within(envTable).getByTestId('preflight-env-status-revoked').textContent).toContain(
      '已吊销',
    );
  });

  it('renders input schema validation errors, rendered prompt preview, and copies prompt', async () => {
    vi.mocked(client.post).mockResolvedValue(BLOCKED_REPORT);
    const copySpy = vi.spyOn(clipboard, 'copyText').mockResolvedValue(true);

    render(<EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('preflight-tab-prompt-inputs')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('preflight-tab-prompt-inputs'));

    expect(await screen.findByTestId('preflight-schema-invalid')).toBeTruthy();
    const errTable = screen.getByTestId('preflight-schema-errors-table');
    expect(errTable.textContent).toContain('environment');
    expect(errTable.textContent).toContain('must be one of staging, prod');
    expect(errTable.textContent).toContain('ticketId');

    const promptBox = screen.getByTestId('preflight-rendered-prompt');
    expect(promptBox.textContent).toContain('You are ReleaseOps Assistant.');

    fireEvent.click(screen.getByTestId('preflight-copy-prompt-btn'));
    await waitFor(() => {
      expect(copySpy).toHaveBeenCalledWith(BLOCKED_REPORT.renderedPromptPreview);
    });
  });

  it('validates sample JSON before re-running and sends sampleInputs + samplePrompt when valid', async () => {
    vi.mocked(client.post)
      .mockResolvedValueOnce(BLOCKED_REPORT)
      .mockResolvedValueOnce(READY_REPORT);
    const onProceedPublish = vi.fn();

    render(
      <EmployeePreflightDrawer
        open
        onClose={vi.fn()}
        employeeId="emp-1"
        versionId="ver-4"
        onProceedPublish={onProceedPublish}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('preflight-params-collapse')).toBeTruthy();
    });

    // 展开演练参数面板
    const collapseHeader = screen.getByText('演练参数与测试提示词（可选）');
    fireEvent.click(collapseHeader);

    const jsonInput = await screen.findByTestId('preflight-sample-inputs-textarea');
    const promptInput = screen.getByTestId('preflight-sample-prompt-textarea');

    // 先填非法 JSON，点击重新演练应拦在客户端不发请求
    fireEvent.change(jsonInput, { target: { value: '{broken json' } });
    fireEvent.click(screen.getByTestId('preflight-apply-params-btn'));
    expect(await screen.findByTestId('preflight-json-error')).toBeTruthy();
    expect(client.post).toHaveBeenCalledTimes(1);

    // 填 JSON 数组也应提示必须为对象
    fireEvent.change(jsonInput, { target: { value: '[1, 2, 3]' } });
    fireEvent.click(screen.getByTestId('preflight-apply-params-btn'));
    expect(screen.getByTestId('preflight-json-error').textContent).toContain('JSON 对象');
    expect(client.post).toHaveBeenCalledTimes(1);

    // 填合法 JSON 对象与测试提示词并重新演练
    fireEvent.change(jsonInput, { target: { value: '{"environment":"staging","ticketId":"INC-9"}' } });
    fireEvent.change(promptInput, { target: { value: 'Check release status' } });
    fireEvent.click(screen.getByTestId('preflight-apply-params-btn'));

    await waitFor(() => {
      expect(client.post).toHaveBeenCalledTimes(2);
    });
    expect(client.post).toHaveBeenLastCalledWith(
      '/employees/emp-1/preflight',
      {
        versionId: 'ver-4',
        sampleInputs: { environment: 'staging', ticketId: 'INC-9' },
        samplePrompt: 'Check release status',
      },
      expect.objectContaining({ skipGlobalToast: true }),
    );

    // 演练变为 ready 后：展示绿灯全通过态，允许点击继续发布，且 sandboxPreview: null 优雅降级
    await waitFor(() => {
      expect(screen.getByTestId('preflight-readiness-banner').getAttribute('data-readiness')).toBe(
        'ready',
      );
    });
    expect(screen.getByTestId('preflight-issues-all-clear')).toBeTruthy();

    fireEvent.click(screen.getByTestId('preflight-proceed-publish-btn'));
    expect(onProceedPublish).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId('preflight-tab-env-sandbox'));
    expect(await screen.findByTestId('preflight-sandbox-empty')).toBeTruthy();
  });

  it('handles API failure with StateError and recovers on retry', async () => {
    vi.mocked(client.post)
      .mockRejectedValueOnce(new Error('Preflight service timeout'))
      .mockResolvedValueOnce(READY_REPORT);

    render(<EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-1" />);

    await waitFor(() => {
      expect(screen.getByText('Preflight service timeout')).toBeTruthy();
    });

    const retryBtn = screen.getByRole('button', { name: /重试|Retry/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('preflight-readiness-banner').getAttribute('data-readiness')).toBe(
        'ready',
      );
    });
    expect(client.post).toHaveBeenCalledTimes(2);
  });

  it('supports dark theme, prefers-reduced-motion, and contains zero transition: all or antd deprecation warnings', async () => {
    installMatchMedia({ reducedMotion: true });
    vi.mocked(client.post).mockResolvedValue(READY_REPORT);
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    render(
      <ConfigProvider theme={{ algorithm: antdTheme.darkAlgorithm }}>
        <EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-1" />
      </ConfigProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('employee-preflight-drawer')).toBeTruthy();
    });

    expect(
      screen.getByTestId('employee-preflight-drawer').getAttribute('data-reduced-motion'),
    ).toBe('true');

    const drawerSource = readFileSync(
      resolve(__dirname, '../pages/employees/EmployeePreflightDrawer.tsx'),
      'utf-8',
    );
    expect(drawerSource).not.toMatch(/transition\s*:\s*['"`]?all\b/i);

    const deprecationLogs = consoleErrorSpy.mock.calls
      .map((args) => args.map(String).join(' '))
      .filter((msg) => /deprecated|Sum of column/i.test(msg));
    expect(deprecationLogs).toEqual([]);
  });

  it('normalizes live backend DTO fields (envKey/valueKind/expiring_soon/message/appliedPolicyCount/remediation)', async () => {
    vi.mocked(client.post).mockResolvedValue({
      employeeName: '巡检值守员',
      version: 5,
      readiness: 'warnings',
      score: 82,
      blockers: [],
      warnings: [
        {
          code: 'ENV_CREDENTIAL_EXPIRING_SOON',
          dimension: 'env_bindings',
          field: 'ERP_API_TOKEN',
          message: '凭据将于 2 天内到期',
          remediation: '请前往个人凭据库完成轮换',
        },
      ],
      toolMatrix: [
        { toolName: 'notify.send', tier: 'write', decision: 'require_approval', reason: '需人工审批' },
      ],
      envChecks: [
        {
          envKey: 'ERP_API_TOKEN',
          valueKind: 'credential_ref',
          status: 'expiring_soon',
          message: '2 天内到期',
        },
      ],
      inputValidation: { hasSchema: false, valid: true, errors: [] },
      sandboxPreview: {
        available: true,
        mode: 'container',
        networkMode: 'deny',
        failClosedWhenUnavailable: true,
        appliedPolicyCount: 3,
      },
      renderedPromptPreview: 'System: Patrol bot',
    });

    render(<EmployeePreflightDrawer open onClose={vi.fn()} employeeId="emp-2" />);

    await waitFor(() => {
      expect(screen.getByTestId('preflight-readiness-banner').getAttribute('data-readiness')).toBe(
        'warnings',
      );
    });
    expect(screen.getByTestId('preflight-drawer-title').textContent).toContain('巡检值守员');
    expect(screen.getByTestId('preflight-drawer-title').textContent).toContain('v5');
    expect(screen.getByTestId('preflight-warning-ENV_CREDENTIAL_EXPIRING_SOON').textContent).toContain(
      '请前往个人凭据库完成轮换',
    );

    fireEvent.click(screen.getByTestId('preflight-tab-env-sandbox'));
    const sandboxCard = await screen.findByTestId('preflight-sandbox-card');
    expect(sandboxCard.textContent).toContain('3 条策略');
    const envTable = screen.getByTestId('preflight-env-table');
    expect(envTable.textContent).toContain('ERP_API_TOKEN');
    expect(envTable.textContent).toContain('2 天内到期');
    expect(within(envTable).getByTestId('preflight-env-status-expiring_soon').textContent).toContain(
      '临期',
    );

    fireEvent.click(screen.getByTestId('preflight-tab-prompt-inputs'));
    expect(await screen.findByTestId('preflight-schema-none')).toBeTruthy();
  });
});
