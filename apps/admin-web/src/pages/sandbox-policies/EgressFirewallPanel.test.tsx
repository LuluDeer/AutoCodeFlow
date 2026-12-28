// @vitest-environment jsdom
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

import * as egressFirewallApi from '../../api/egressFirewall';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { copyText } from '../../utils/clipboard';
import { message } from '../../utils/toast';
import EgressFirewallPanel, {
  EgressFirewallPanel as NamedEgressFirewallPanel,
} from './EgressFirewallPanel';
import {
  clampRiskScore,
  formatByteSize,
  parseCandidateUrlsInput,
  parseDomainPatternsInput,
  parseHeadersInput,
  summarizeDlpCategories,
  type EgressFirewallPresetsResponse,
  type InspectEgressPayloadResponse,
  type TestEgressPolicyResponse,
} from './egressFirewallTypes';

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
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
});

vi.mock('../../api/egressFirewall', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/egressFirewall')>();
  return {
    ...actual,
    getEgressFirewallPresets: vi.fn(),
    inspectEgressPayload: vi.fn(),
    testEgressPolicy: vi.fn(),
  };
});

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn().mockResolvedValue(true),
}));

const mockedApi = vi.mocked(egressFirewallApi, true);
const mockedMessage = vi.mocked(message, true);
const mockedCopyText = vi.mocked(copyText);

const SAMPLE_PRESETS_RESPONSE: EgressFirewallPresetsResponse = {
  presets: [
    {
      id: 'strict_zero_egress',
      name: 'Strict Zero Egress',
      nameZh: '严格零出站隔离',
      description: 'Default-deny all outbound destinations with strict DLP blocking.',
      descriptionZh: '默认拒绝全部外网出站地址，并启用最高级别 DLP 拦截。',
      riskPosture: 'strict',
      allowPrivateNetwork: false,
      blockOnHighRisk: true,
      maxEmailCount: 1,
      allowDomains: [],
      denyDomains: ['pastebin.com', '*.ngrok.io'],
      dlpCategoriesEnabled: [
        'api_secret',
        'auth_credential',
        'private_key',
        'internal_topology',
        'bulk_pii',
        'encoded_exfiltration',
      ],
      recommendedFor: ['Regulated Workloads', 'Isolated Sandboxes'],
    },
    {
      id: 'enterprise_saas_allowlist',
      name: 'Enterprise SaaS Allowlist',
      nameZh: '企业 SaaS 白名单',
      description: 'Allow vetted SaaS APIs while blocking SSRF and secret leaks.',
      descriptionZh: '仅放行受控企业 SaaS 接口，拦截 SSRF 与敏感凭证外泄。',
      riskPosture: 'balanced',
      allowPrivateNetwork: false,
      blockOnHighRisk: true,
      maxEmailCount: 5,
      allowDomains: ['api.github.com', 'hooks.slack.com', '*.atlassian.net'],
      denyDomains: ['pastebin.com', 'transfer.sh'],
      dlpCategoriesEnabled: [
        'api_secret',
        'auth_credential',
        'private_key',
        'bulk_pii',
      ],
      recommendedFor: ['Production Agents', 'Ticket Triage'],
    },
    {
      id: 'dev_git_and_registry',
      name: 'Dev Git & Package Registry',
      nameZh: '研发仓库与包源白名单',
      description: 'Allow Git hosts and package registries with credential scrubbing.',
      descriptionZh: '放行常用代码托管与包源镜像，同步扫描外发密钥与私钥。',
      riskPosture: 'developer',
      allowPrivateNetwork: false,
      blockOnHighRisk: false,
      maxEmailCount: 10,
      allowDomains: [
        'api.github.com',
        'registry.npmjs.org',
        'pypi.org',
        'files.pythonhosted.org',
      ],
      denyDomains: ['pastebin.com'],
      dlpCategoriesEnabled: ['api_secret', 'auth_credential', 'private_key'],
      recommendedFor: ['Build Pipelines', 'Code Synthesis'],
    },
  ],
  rules: [
    {
      id: 'ssrf-cloud-metadata',
      category: 'ssrf_guard',
      severity: 'critical',
      title: 'Cloud Instance Metadata Guard',
      titleZh: '云实例元数据硬拦截',
      description: 'Unconditionally blocks 169.254.169.254 and metadata hostnames.',
      descriptionZh: '无条件拦截 169.254.169.254 与云厂商元数据服务域名。',
      defaultAction: 'block',
    },
    {
      id: 'dlp-api-secret',
      category: 'api_secret',
      severity: 'critical',
      title: 'API Key & Cloud Credential Leak',
      titleZh: 'API 密钥与云凭证泄漏检测',
      description: 'Detects provider API tokens and cloud access keys.',
      descriptionZh: '识别常见模型、代码托管及云访问密钥。',
      defaultAction: 'block',
    },
  ],
  limits: {
    maxInspectBytes: 262_144,
    maxBatchUrls: 25,
    maxDomainPatterns: 100,
    defaultMaxEmailCount: 5,
    csvRowBurstThreshold: 25,
    base64BlobMinBytes: 4096,
  },
};

const SAMPLE_SSRF_INSPECT_RESPONSE: InspectEgressPayloadResponse = {
  verdict: 'block',
  riskScore: 100,
  destinationDecision: {
    allowed: false,
    action: 'block',
    reasonCode: 'ssrf_cloud_metadata',
    reason: 'Cloud metadata IP 169.254.169.254 is unconditionally blocked.',
    sanitizedUrl: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    scheme: 'http',
    host: '169.254.169.254',
    port: 80,
    addressCategory: 'cloud_metadata',
    isCloudMetadata: true,
    ssrfBlocked: true,
    matchedDenyPattern: null,
    matchedAllowPattern: null,
    denyOverridesAllow: false,
  },
  dlpFindings: [],
  redactedPreview: '',
  inspectedBytes: 0,
  truncated: false,
  effectivePolicy: {
    policyPreset: 'enterprise_saas_allowlist',
    allowDomains: ['api.github.com', 'hooks.slack.com'],
    denyDomains: ['pastebin.com'],
    allowPrivateNetwork: false,
    maxEmailCount: 5,
    blockOnHighRisk: true,
  },
  evaluatedAt: '2026-12-27T06:00:00.000Z',
};

const SAMPLE_SECRET_REDACT_RESPONSE: InspectEgressPayloadResponse = {
  verdict: 'redact_and_allow',
  riskScore: 68,
  destinationDecision: {
    allowed: true,
    action: 'allow',
    reasonCode: 'allowed_by_allowlist',
    reason: 'Matched allowlist pattern api.github.com.',
    sanitizedUrl: 'https://api.github.com/repos/acme-corp/platform/issues',
    scheme: 'https',
    host: 'api.github.com',
    port: 443,
    addressCategory: 'public',
    isCloudMetadata: false,
    ssrfBlocked: false,
    matchedDenyPattern: null,
    matchedAllowPattern: 'api.github.com',
    denyOverridesAllow: false,
  },
  dlpFindings: [
    {
      ruleId: 'dlp-api-secret',
      category: 'api_secret',
      severity: 'critical',
      location: 'body',
      fieldName: 'apiKey',
      count: 1,
      maskedSnippet: 'sk-p***3456',
      weight: 45,
      reason: 'Detected API secret token in request body.',
    },
    {
      ruleId: 'dlp-bearer-token',
      category: 'auth_credential',
      severity: 'high',
      location: 'header',
      fieldName: 'Authorization',
      count: 1,
      maskedSnippet: 'Bearer ghp_***abcd',
      weight: 23,
      reason: 'Detected Bearer credential in Authorization header.',
    },
  ],
  redactedPreview: '{"title":"Debug credential dump","apiKey":"[REDACTED:api_secret]"}',
  inspectedBytes: 184,
  truncated: false,
  effectivePolicy: {
    policyPreset: 'dev_git_and_registry',
    allowDomains: ['api.github.com'],
    denyDomains: ['pastebin.com'],
    allowPrivateNetwork: false,
    maxEmailCount: 10,
    blockOnHighRisk: false,
  },
  evaluatedAt: '2026-12-27T06:05:00.000Z',
};

const SAMPLE_BATCH_RESPONSE: TestEgressPolicyResponse = {
  effectiveAllowDomains: ['api.github.com', 'hooks.slack.com', 'pastebin.com'],
  effectiveDenyDomains: ['pastebin.com', '*.ngrok.io'],
  allowPrivateNetwork: false,
  policyPreset: null,
  results: [
    {
      index: 0,
      inputUrl: 'https://api.github.com/repos/acme/app',
      decision: {
        allowed: true,
        action: 'allow',
        reasonCode: 'allowed_by_allowlist',
        reason: 'Host api.github.com matched allowlist.',
        sanitizedUrl: 'https://api.github.com/repos/acme/app',
        scheme: 'https',
        host: 'api.github.com',
        port: 443,
        addressCategory: 'public',
        isCloudMetadata: false,
        ssrfBlocked: false,
        matchedDenyPattern: null,
        matchedAllowPattern: 'api.github.com',
        denyOverridesAllow: false,
      },
    },
    {
      index: 1,
      inputUrl: 'http://169.254.169.254/latest/meta-data/',
      decision: {
        allowed: false,
        action: 'block',
        reasonCode: 'ssrf_cloud_metadata',
        reason: 'Blocked cloud metadata endpoint.',
        sanitizedUrl: 'http://169.254.169.254/latest/meta-data/',
        scheme: 'http',
        host: '169.254.169.254',
        port: 80,
        addressCategory: 'cloud_metadata',
        isCloudMetadata: true,
        ssrfBlocked: true,
        matchedDenyPattern: null,
        matchedAllowPattern: null,
        denyOverridesAllow: false,
      },
    },
    {
      index: 2,
      inputUrl: 'https://pastebin.com/api/api_post.php',
      decision: {
        allowed: false,
        action: 'block',
        reasonCode: 'denied_override_allow',
        reason: 'Matched both allowlist and denylist; deny rule takes precedence.',
        sanitizedUrl: 'https://pastebin.com/api/api_post.php',
        scheme: 'https',
        host: 'pastebin.com',
        port: 443,
        addressCategory: 'public',
        isCloudMetadata: false,
        ssrfBlocked: false,
        matchedDenyPattern: 'pastebin.com',
        matchedAllowPattern: 'pastebin.com',
        denyOverridesAllow: true,
      },
    },
  ],
  summary: {
    total: 3,
    allowed: 1,
    blocked: 2,
    ssrfBlocked: 1,
    metadataBlocked: 1,
    denyOverridesAllowCount: 1,
    invalidUrlCount: 0,
  },
  evaluatedAt: '2026-12-27T06:10:00.000Z',
};

function renderPanel(props: { canManage?: boolean } = {}) {
  return render(
    <ConfigProvider>
      <EgressFirewallPanel {...props} />
    </ConfigProvider>,
  );
}

describe('EgressFirewallPanel helpers & exports', () => {
  it('provides both named and default exports for React.lazy compatibility', () => {
    expect(EgressFirewallPanel).toBe(NamedEgressFirewallPanel);
  });

  it('parses domain patterns, candidate URLs, headers, and summarizes DLP findings', () => {
    expect(
      parseDomainPatternsInput('API.GitHub.com, *.slack.com\napi.github.com; pastebin.com'),
    ).toEqual(['api.github.com', '*.slack.com', 'pastebin.com']);
    expect(parseCandidateUrlsInput('https://a.example\n\n  https://b.example  ')).toEqual([
      'https://a.example',
      'https://b.example',
    ]);
    expect(
      parseHeadersInput('Authorization: Bearer demo\nContent-Type: application/json\nInvalidLine'),
    ).toEqual({
      Authorization: 'Bearer demo',
      'Content-Type': 'application/json',
    });
    expect(clampRiskScore(130)).toBe(100);
    expect(clampRiskScore(-5)).toBe(0);
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KiB');
    expect(summarizeDlpCategories(SAMPLE_SECRET_REDACT_RESPONSE.dlpFindings)).toEqual([
      { category: 'api_secret', count: 1, maxSeverity: 'critical' },
      { category: 'auth_credential', count: 1, maxSeverity: 'high' },
    ]);
  });
});

describe('EgressFirewallPanel integration behavior', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await setLanguage('en');
    useAuthStore.setState({
      user: {
        id: 1,
        username: 'admin',
        email: 'admin@example.com',
        role: 'admin',
      } as never,
    });
    mockedApi.getEgressFirewallPresets.mockResolvedValue(SAMPLE_PRESETS_RESPONSE);
    mockedApi.inspectEgressPayload.mockResolvedValue(SAMPLE_SSRF_INSPECT_RESPONSE);
    mockedApi.testEgressPolicy.mockResolvedValue(SAMPLE_BATCH_RESPONSE);
    mockedCopyText.mockResolvedValue(true);
  });

  afterEach(() => {
    cleanup();
  });

  it('loads built-in presets and supports 1-click Load into Inspector & Load into Tester', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('egress-preset-card-strict_zero_egress')).toBeTruthy();
    });
    expect(screen.getByTestId('egress-preset-card-enterprise_saas_allowlist')).toBeTruthy();
    expect(screen.getByTestId('egress-preset-card-dev_git_and_registry')).toBeTruthy();

    fireEvent.click(screen.getByTestId('egress-preset-load-strict_zero_egress'));
    expect(mockedMessage.success).toHaveBeenCalledWith(
      expect.stringContaining('Strict Zero Egress'),
    );
    expect(
      screen
        .getByTestId('egress-preset-card-strict_zero_egress')
        .className.includes('acf-ef-preset-card--active'),
    ).toBe(true);

    fireEvent.click(screen.getByTestId('egress-preset-batch-dev_git_and_registry'));
    expect(
      (screen.getByTestId('egress-batch-allow-domains') as HTMLTextAreaElement).value,
    ).toContain('registry.npmjs.org');
  });

  it('fills Cloud Metadata SSRF sample, inspects it, and displays block verdict, gauge, and SSRF flags', async () => {
    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(screen.getByTestId('egress-presets-grid')).toBeTruthy();
    });
    expect(screen.getByTestId('egress-posture-badge').textContent).toContain('Dry-Run');

    fireEvent.click(screen.getByTestId('egress-sample-cloud_metadata_ssrf'));
    expect((screen.getByTestId('egress-inspect-url') as HTMLInputElement).value).toBe(
      'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
    );

    fireEvent.click(screen.getByTestId('egress-inspect-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('egress-inspect-result')).toBeTruthy();
    });

    expect(mockedApi.inspectEgressPayload).toHaveBeenCalledWith(
      expect.objectContaining({
        targetUrl: 'http://169.254.169.254/latest/meta-data/iam/security-credentials/',
        method: 'GET',
        policyPreset: 'enterprise_saas_allowlist',
      }),
      expect.any(AbortSignal),
    );
    expect(
      screen.getByTestId('egress-inspect-verdict-banner').getAttribute('data-verdict'),
    ).toBe('block');
    expect(screen.getByTestId('egress-risk-gauge').getAttribute('aria-valuenow')).toBe('100');
    expect(screen.getByTestId('egress-metadata-flag')).toBeTruthy();
    expect(screen.getByTestId('egress-ssrf-flag')).toBeTruthy();
  });

  it('displays masked DLP snippets only and copies redactedPreview via utils/clipboard', async () => {
    mockedApi.inspectEgressPayload.mockResolvedValue(SAMPLE_SECRET_REDACT_RESPONSE);
    renderPanel();

    await waitFor(() => {
      expect(screen.getByTestId('egress-presets-grid')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('egress-sample-secret_key_leak'));
    fireEvent.click(screen.getByTestId('egress-inspect-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('egress-dlp-findings-table')).toBeTruthy();
    });

    const findingsTable = screen.getByTestId('egress-dlp-findings-table');
    expect(within(findingsTable).getByText('sk-p***3456')).toBeTruthy();
    expect(within(findingsTable).getByText('Bearer ghp_***abcd')).toBeTruthy();
    // Raw synthetic secret must never appear inside the findings table.
    expect(findingsTable.textContent).not.toContain(
      'sk-proj-syntheticExampleKey1234567890abcdef123456',
    );

    expect(
      screen.getByTestId('egress-inspect-verdict-banner').getAttribute('data-verdict'),
    ).toBe('redact_and_allow');
    expect(screen.getByTestId('egress-risk-gauge').getAttribute('aria-valuenow')).toBe('68');

    fireEvent.click(screen.getByTestId('egress-copy-redacted-btn'));
    await waitFor(() => {
      expect(mockedCopyText).toHaveBeenCalledWith(SAMPLE_SECRET_REDACT_RESPONSE.redactedPreview);
    });
    expect(mockedMessage.success).toHaveBeenCalled();

    // Clipboard rejection/false feedback branch
    mockedCopyText.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByTestId('egress-copy-redacted-btn'));
    await waitFor(() => {
      expect(mockedMessage.error).toHaveBeenCalled();
    });
  });

  it('guards against out-of-order inspect responses via useRaceGuard', async () => {
    let resolveFirst!: (v: InspectEgressPayloadResponse) => void;
    let resolveSecond!: (v: InspectEgressPayloadResponse) => void;

    const signals: AbortSignal[] = [];
    mockedApi.inspectEgressPayload
      .mockImplementationOnce(
        (_payload, signal) =>
          new Promise<InspectEgressPayloadResponse>((res) => {
            if (signal) signals.push(signal);
            resolveFirst = res;
          }),
      )
      .mockImplementationOnce(
        (_payload, signal) =>
          new Promise<InspectEgressPayloadResponse>((res) => {
            if (signal) signals.push(signal);
            resolveSecond = res;
          }),
      );

    renderPanel();
    await waitFor(() => {
      expect(screen.getByTestId('egress-presets-grid')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('egress-inspect-submit-btn'));
    fireEvent.click(screen.getByTestId('egress-sample-safe_public_api'));
    // Trigger second concurrent inspect via Enter key on URL input while first is still in flight.
    fireEvent.keyDown(screen.getByTestId('egress-inspect-url'), {
      key: 'Enter',
      code: 'Enter',
      keyCode: 13,
    });

    await waitFor(() => {
      expect(mockedApi.inspectEgressPayload).toHaveBeenCalledTimes(2);
    });
    expect(signals[0]?.aborted).toBe(true);
    expect(signals[1]?.aborted).toBe(false);

    // Second (latest) resolves first with redact_and_allow
    await act(async () => {
      resolveSecond(SAMPLE_SECRET_REDACT_RESPONSE);
    });
    await waitFor(() => {
      expect(
        screen.getByTestId('egress-inspect-verdict-banner').getAttribute('data-verdict'),
      ).toBe('redact_and_allow');
    });

    // Stale first resolves later with block — must be discarded
    await act(async () => {
      resolveFirst(SAMPLE_SSRF_INSPECT_RESPONSE);
    });
    expect(
      screen.getByTestId('egress-inspect-verdict-banner').getAttribute('data-verdict'),
    ).toBe('redact_and_allow');
  });

  it('runs batch policy tester, highlights SSRF blocks and deny-overrides-allow conflicts, and enforces 25 URL cap', async () => {
    renderPanel();
    await waitFor(() => {
      expect(screen.getByTestId('egress-presets-grid')).toBeTruthy();
    });

    // Overflow > 25 URLs disables submit
    const overLimitUrls = Array.from(
      { length: 26 },
      (_, idx) => `https://host-${idx}.example/path`,
    ).join('\n');
    fireEvent.change(screen.getByTestId('egress-batch-urls'), {
      target: { value: overLimitUrls },
    });
    expect(screen.getByTestId('egress-batch-url-count').textContent).toBe('26 / 25');
    expect(
      (screen.getByTestId('egress-batch-test-btn') as HTMLButtonElement).disabled,
    ).toBe(true);

    // Load mixed conflict matrix & submit
    fireEvent.click(screen.getByTestId('egress-batch-load-sample-btn'));
    fireEvent.click(screen.getByTestId('egress-batch-test-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('egress-batch-result')).toBeTruthy();
    });

    expect(mockedApi.testEgressPolicy).toHaveBeenCalledWith(
      expect.objectContaining({
        allowDomains: ['api.github.com', 'hooks.slack.com', 'pastebin.com'],
        denyDomains: ['pastebin.com', '*.ngrok.io'],
      }),
      expect.any(AbortSignal),
    );
    // Custom mode omits policyPreset
    const sentPayload = mockedApi.testEgressPolicy.mock.calls[0]?.[0];
    expect(sentPayload?.policyPreset).toBeUndefined();

    const matrix = screen.getByTestId('egress-batch-matrix-table');
    expect(matrix.querySelectorAll('.acf-ef-row-ssrf').length).toBe(1);
    expect(matrix.querySelectorAll('.acf-ef-row-conflict').length).toBe(1);
    expect(within(matrix).getByText('CLOUD METADATA')).toBeTruthy();
    expect(within(matrix).getByText('DENY OVERRIDES ALLOW')).toBeTruthy();

    // Filter down to Conflicts only
    fireEvent.click(screen.getByText('Conflicts (1)'));
    await waitFor(() => {
      expect(within(matrix).queryByText('https://api.github.com/repos/acme/app')).toBeNull();
      expect(within(matrix).getByText('https://pastebin.com/api/api_post.php')).toBeTruthy();
    });
  });

  it('shows StateError on preset load failure and supports zh locale rendering', async () => {
    await setLanguage('zh');
    mockedApi.getEgressFirewallPresets.mockRejectedValueOnce(new Error('network down'));
    renderPanel();

    await waitFor(() => {
      expect(screen.getByText('预设目录加载失败')).toBeTruthy();
    });
    expect(screen.getByText('出站域名白名单与 DLP 防外泄防火墙')).toBeTruthy();
  });
});
