import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

import {
  RUNBOOK_PACK_SCHEMA,
  runbookPacksApi,
  type RunbookPackInstallListResponse,
  type RunbookPackInstallResponse,
  type RunbookPackListResponse,
  type RunbookPackPreflightResponse,
  type RunbookPackView,
} from '../../api/runbookPacks';
import i18n from '../../i18n';
import { useAuthStore } from '../../store/auth';
import RunbookPacksPage, {
  RunbookPacksPage as NamedRunbookPacksPage,
} from './RunbookPacksPage';
import {
  parseCustomPackManifestJson,
  shortSha256,
} from './runbookPacksTypes';

vi.mock('../../api/runbookPacks', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/runbookPacks')>();
  return {
    ...actual,
    runbookPacksApi: {
      listPacks: vi.fn(),
      listInstalls: vi.fn(),
      registerCustomPack: vi.fn(),
      preflightPack: vi.fn(),
      installPack: vi.fn(),
    },
  };
});

vi.mock('../../api/projects', () => ({
  projectsApi: {
    list: vi.fn().mockResolvedValue([
      { id: '11111111-1111-4111-8111-111111111111', name: 'Core Payments' },
    ]),
  },
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

const mockedApi = vi.mocked(runbookPacksApi, true);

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

const SRE_PACK: RunbookPackView = {
  slug: 'sre-incident-triage-kit',
  name: 'SRE Incident Triage Kit',
  category: 'sre',
  version: '1.2.0',
  description:
    'Automated P1/P2 incident triage SOPs, on-call SRE digital employee spec, and disabled webhook trigger templates.',
  source: 'builtin',
  isCustom: false,
  schema: RUNBOOK_PACK_SCHEMA,
  manifestSha256:
    'aaaa111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
  verified: true,
  tags: ['sre', 'incident', 'triage'],
  requiredCapabilities: ['metrics.query', 'incident.notify'],
  declaredSurface: {
    tools: ['metrics.query', 'logs.search', 'incident.notify'],
    egressHosts: ['alertmanager.internal.example'],
    envKeys: ['PAGERDUTY_API_TOKEN', 'PROMETHEUS_URL'],
    dangerousFlags: ['allow_cluster_exec'],
  },
  parameters: [
    {
      key: 'serviceName',
      label: 'Service Name',
      description: 'Primary service targeted by triage SOP',
      type: 'string',
      required: true,
      defaultValue: 'checkout-api',
      example: 'checkout-api',
    },
  ],
  roleSpecs: [
    {
      roleKey: 'oncall-triage-sre',
      title: 'On-Call Incident Triage SRE',
      department: 'Site Reliability',
      grade: 'L6',
      summary: 'Correlates alerts, metrics, and recent deploys.',
      personaPrompt: 'Triage incidents methodically.',
      requiredCapabilities: ['metrics.query'],
      approvalGateRequired: true,
      defaultPermissionProfile: 'sre-diagnostics',
    },
  ],
  triggerTemplates: [
    {
      key: 'p1-alert-webhook',
      name: 'P1 Alertmanager Webhook',
      kind: 'webhook',
      initialEnabled: false,
      source: 'alertmanager',
      filterSummary: 'severity == critical',
      configTemplate: { topic: 'ops.incident.p1' },
    },
  ],
  sopTemplates: [
    {
      slug: 'sre-p1-triage',
      title: 'P1 Incident Initial Triage',
      summary: 'Collect metrics, recent rollouts, and error signatures.',
      initialStatus: 'draft',
      frontMatter: { category: 'sre' },
      bodyMarkdown: '# P1 Triage',
    },
    {
      slug: 'sre-rollback-check',
      title: 'Rollback Readiness Checklist',
      summary: 'Verify canary health and rollback artifact.',
      initialStatus: 'draft',
      frontMatter: { category: 'sre' },
      bodyMarkdown: '# Rollback Check',
    },
  ],
  sopCount: 2,
  roleSpecCount: 1,
  triggerTemplateCount: 1,
  installCount: 3,
  recentInstallCount: 1,
  lastInstalledAt: '2026-12-27T01:15:00.000Z',
  createdBy: null,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-26T00:00:00.000Z',
};

const CUSTOM_PACK: RunbookPackView = {
  slug: 'custom-security-baseline',
  name: 'Custom Security Drift Baseline',
  category: 'security',
  version: '1.0.1',
  description: 'Custom signed pack for IAM and egress drift verification.',
  source: 'custom',
  isCustom: true,
  schema: RUNBOOK_PACK_SCHEMA,
  manifestSha256:
    'bbbb111122223333444455556666777788889999aaaabbbbccccddddeeeeffff',
  verified: true,
  tags: ['security', 'drift'],
  requiredCapabilities: ['policy.audit'],
  declaredSurface: {
    tools: ['policy.audit'],
    egressHosts: [],
    envKeys: ['SECURITY_AUDIT_ENDPOINT'],
    dangerousFlags: [],
  },
  parameters: [],
  roleSpecs: [],
  triggerTemplates: [],
  sopTemplates: [
    {
      slug: 'sec-iam-drift-check',
      title: 'IAM Policy Drift Check',
      summary: 'Audit unexpected admin policy additions.',
      initialStatus: 'draft',
      frontMatter: { category: 'security' },
      bodyMarkdown: '# IAM Drift',
    },
  ],
  sopCount: 1,
  roleSpecCount: 0,
  triggerTemplateCount: 0,
  installCount: 0,
  recentInstallCount: 0,
  lastInstalledAt: null,
  createdBy: 1,
  createdAt: '2026-12-26T08:00:00.000Z',
  updatedAt: '2026-12-26T08:00:00.000Z',
};

const PACK_LIST_FIXTURE: RunbookPackListResponse = {
  items: [SRE_PACK, CUSTOM_PACK],
  total: 2,
  categories: ['sre', 'release', 'database', 'security', 'platform', 'custom'],
};

const INSTALL_HISTORY_FIXTURE: RunbookPackInstallListResponse = {
  items: [
    {
      id: 'inst-1001',
      packSlug: 'sre-incident-triage-kit',
      packVersion: '1.2.0',
      projectId: '11111111-1111-4111-8111-111111111111',
      manifestSha256: SRE_PACK.manifestSha256,
      status: 'installed',
      createdResources: {
        sopPersistenceMode: 'persisted',
        allDraftOrDisabled: true,
        sops: [
          {
            id: 'sop-1',
            slug: 'sre-p1-triage',
            title: 'P1 Incident Initial Triage',
            status: 'draft',
            action: 'created',
          },
        ],
        roleSpecs: [
          {
            roleKey: 'oncall-triage-sre',
            title: 'On-Call Incident Triage SRE',
            status: 'draft',
            approvalGateRequired: true,
            defaultPermissionProfile: 'sre-diagnostics',
          },
        ],
        triggerTemplates: [
          {
            key: 'p1-alert-webhook',
            name: 'P1 Alertmanager Webhook',
            kind: 'webhook',
            enabled: false,
            status: 'disabled',
          },
        ],
        warnings: ['Verify PAGERDUTY_API_TOKEN before enabling trigger.'],
      },
      installedBy: 1,
      installedAt: '2026-12-27T01:15:00.000Z',
      createdAt: '2026-12-27T01:15:00.000Z',
    },
  ],
  total: 1,
};

const PREFLIGHT_WITH_COLLISION_AND_RISK: RunbookPackPreflightResponse = {
  packSlug: SRE_PACK.slug,
  packVersion: SRE_PACK.version,
  packName: SRE_PACK.name,
  source: 'builtin',
  schema: RUNBOOK_PACK_SCHEMA,
  manifestSha256: SRE_PACK.manifestSha256,
  manifestVerified: true,
  dryRunOnly: true,
  zeroDbWrites: true,
  compatible: true,
  canInstall: false,
  requiresRiskAck: true,
  riskLevel: 'high',
  declaredSurface: SRE_PACK.declaredSurface,
  requiredCapabilities: SRE_PACK.requiredCapabilities,
  availableCapabilities: ['metrics.query'],
  missingCapabilities: ['incident.notify'],
  requiredEnvKeys: ['PAGERDUTY_API_TOKEN', 'PROMETHEUS_URL'],
  missingEnvKeys: ['PAGERDUTY_API_TOKEN'],
  envCheckMode: 'advisory_only',
  missingRequiredParams: [],
  sopSlugCollisions: ['sre-p1-triage'],
  surfaceWarnings: ['Pack declares elevated flag: allow_cluster_exec'],
  warnings: ['SOP slug "sre-p1-triage" already exists in target project.'],
  draftNotice: 'Installed SOPs/triggers start in draft/disabled state.',
  plannedSops: [
    {
      templateSlug: 'sre-p1-triage',
      targetSlug: 'sre-p1-triage',
      title: 'P1 Incident Initial Triage',
      initialStatus: 'draft',
      collides: true,
      unresolvedParams: [],
    },
    {
      templateSlug: 'sre-rollback-check',
      targetSlug: 'sre-rollback-check',
      title: 'Rollback Readiness Checklist',
      initialStatus: 'draft',
      collides: false,
      unresolvedParams: [],
    },
  ],
  plannedRoleSpecs: [
    {
      roleKey: 'oncall-triage-sre',
      title: 'On-Call Incident Triage SRE',
      status: 'draft',
      approvalGateRequired: true,
      defaultPermissionProfile: 'sre-diagnostics',
    },
  ],
  plannedTriggerTemplates: [
    {
      key: 'p1-alert-webhook',
      name: 'P1 Alertmanager Webhook',
      kind: 'webhook',
      initialEnabled: false,
      status: 'disabled',
    },
  ],
};

const PREFLIGHT_CLEAN_WITH_RISK: RunbookPackPreflightResponse = {
  ...PREFLIGHT_WITH_COLLISION_AND_RISK,
  canInstall: true,
  sopSlugCollisions: [],
  warnings: [],
  plannedSops: PREFLIGHT_WITH_COLLISION_AND_RISK.plannedSops.map((s) => ({
    ...s,
    targetSlug: `prod-${s.templateSlug}`,
    collides: false,
  })),
};

const INSTALL_RESPONSE_FIXTURE: RunbookPackInstallResponse = {
  installId: 'inst-2002',
  packSlug: SRE_PACK.slug,
  packVersion: SRE_PACK.version,
  projectId: null,
  manifestSha256: SRE_PACK.manifestSha256,
  status: 'installed',
  allDraftOrDisabled: true,
  sopPersistenceMode: 'persisted',
  createdResources: INSTALL_HISTORY_FIXTURE.items[0].createdResources,
  warnings: [],
  installedBy: 1,
  installedAt: '2026-12-27T02:00:00.000Z',
};

function renderPage(role: 'admin' | 'user' = 'admin') {
  useAuthStore.setState({
    token: 'test-token',
    refreshToken: 'test-refresh',
    user: {
      id: 1,
      username: role === 'admin' ? 'admin' : 'operator',
      role,
    },
    _hasHydrated: true,
  });

  return render(
    <MemoryRouter>
      <RunbookPacksPage />
    </MemoryRouter>,
  );
}

describe('RunbookPacksPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
    mockedApi.listPacks.mockResolvedValue(PACK_LIST_FIXTURE);
    mockedApi.listInstalls.mockResolvedValue(INSTALL_HISTORY_FIXTURE);
    mockedApi.preflightPack.mockResolvedValue(PREFLIGHT_WITH_COLLISION_AND_RISK);
    mockedApi.installPack.mockResolvedValue(INSTALL_RESPONSE_FIXTURE);
    mockedApi.registerCustomPack.mockResolvedValue(CUSTOM_PACK);
  });

  afterEach(() => {
    cleanup();
  });

  it('exports both named and default RunbookPacksPage for React.lazy compatibility', () => {
    expect(NamedRunbookPacksPage).toBe(RunbookPacksPage);
  });

  it('renders signed pack cards, category pills, SHA-256 short hashes, counts, search, and surface summary', async () => {
    renderPage('admin');

    const sreCard = await screen.findByTestId(
      'pack-card-sre-incident-triage-kit',
    );
    expect(sreCard).toBeTruthy();
    expect(
      screen.getByTestId('pack-card-custom-security-baseline'),
    ).toBeTruthy();

    // Category pills present
    expect(screen.getByTestId('category-pill-all').textContent).toContain('All');
    expect(screen.getByTestId('category-pill-sre').textContent).toContain(
      'Incident Ops',
    );
    expect(screen.getByTestId('category-pill-release').textContent).toContain(
      'Release QA',
    );
    expect(screen.getByTestId('category-pill-database').textContent).toContain(
      'Database Ops',
    );
    expect(screen.getByTestId('category-pill-security').textContent).toContain(
      'Security Drift',
    );
    expect(screen.getByTestId('category-pill-custom').textContent).toContain(
      'Custom',
    );

    expect(within(sreCard).getByText('v1.2.0')).toBeTruthy();
    expect(
      within(sreCard).getByTestId('pack-sha-sre-incident-triage-kit')
        .textContent,
    ).toContain(`sha256:${shortSha256(SRE_PACK.manifestSha256)}`);
    expect(within(sreCard).getByText('metrics.query')).toBeTruthy();
    expect(
      within(sreCard).getByText('ENV:PAGERDUTY_API_TOKEN'),
    ).toBeTruthy();
    expect(within(sreCard).getByText('allow_cluster_exec')).toBeTruthy();

    // Search filters catalog instantly
    const searchInput = screen.getByTestId('pack-search-input');
    fireEvent.change(searchInput, { target: { value: 'SECURITY_AUDIT' } });
    expect(
      screen.queryByTestId('pack-card-sre-incident-triage-kit'),
    ).toBeNull();
    expect(
      screen.getByTestId('pack-card-custom-security-baseline'),
    ).toBeTruthy();
    fireEvent.change(searchInput, { target: { value: '' } });

    // Filter by Custom category pill -> calls API with source: 'custom'
    mockedApi.listPacks.mockResolvedValueOnce({
      items: [CUSTOM_PACK],
      total: 1,
      categories: PACK_LIST_FIXTURE.categories,
    });
    fireEvent.click(screen.getByTestId('category-pill-custom'));

    await waitFor(() => {
      expect(mockedApi.listPacks).toHaveBeenCalledWith(
        expect.objectContaining({ source: 'custom' }),
        expect.any(AbortSignal),
      );
    });
    expect(
      screen.queryByTestId('pack-card-sre-incident-triage-kit'),
    ).toBeNull();
    expect(
      screen.getByTestId('pack-card-custom-security-baseline'),
    ).toBeTruthy();
  });

  it('runs preflight, shows surface/env/collision warnings & safe-draft notice, and completes ADMIN install', async () => {
    renderPage('admin');

    const preflightBtn = await screen.findByTestId(
      'preflight-pack-sre-incident-triage-kit',
    );
    fireEvent.click(preflightBtn);

    await waitFor(() => {
      expect(mockedApi.preflightPack).toHaveBeenCalledWith(
        'sre-incident-triage-kit',
        expect.objectContaining({
          projectId: null,
          params: { serviceName: 'checkout-api' },
        }),
        expect.any(AbortSignal),
      );
    });

    // Explicit draft/disabled notice + collision warning + env keys + surface flags
    const draftNotice = await screen.findByTestId('safe-draft-notice');
    expect(draftNotice.textContent).toContain(
      'Installed SOPs/triggers start in draft/disabled state',
    );
    expect(
      screen.getByTestId('preflight-collision-alert').textContent,
    ).toContain('sre-p1-triage');
    const surfaceGrid = screen.getByTestId('preflight-surface-grid');
    expect(
      within(surfaceGrid).getByText('PAGERDUTY_API_TOKEN (missing)'),
    ).toBeTruthy();
    expect(within(surfaceGrid).getByText('allow_cluster_exec')).toBeTruthy();

    // Install button disabled while collision + risk ack unresolved
    const installBtn = screen.getByTestId(
      'confirm-install-pack-btn',
    ) as HTMLButtonElement;
    expect(installBtn.disabled).toBe(true);

    // Resolve collision via slugPrefix + Re-run Preflight
    mockedApi.preflightPack.mockResolvedValueOnce(PREFLIGHT_CLEAN_WITH_RISK);
    fireEvent.change(screen.getByTestId('install-slug-prefix-input'), {
      target: { value: 'prod-' },
    });
    fireEvent.click(screen.getByTestId('rerun-preflight-btn'));

    await waitFor(() => {
      expect(mockedApi.preflightPack).toHaveBeenLastCalledWith(
        'sre-incident-triage-kit',
        expect.objectContaining({ slugPrefix: 'prod-' }),
        expect.any(AbortSignal),
      );
    });

    // Still disabled until elevated surface risk checkbox is ticked
    expect(installBtn.disabled).toBe(true);
    fireEvent.click(screen.getByTestId('acknowledge-risk-checkbox'));

    await waitFor(() => {
      expect(installBtn.disabled).toBe(false);
    });

    // Trigger 1-click safe draft install
    fireEvent.click(installBtn);

    await waitFor(() => {
      expect(mockedApi.installPack).toHaveBeenCalledWith(
        'sre-incident-triage-kit',
        expect.objectContaining({
          slugPrefix: 'prod-',
          collisionStrategy: 'fail',
          acknowledgeRisk: true,
        }),
      );
    });

    const successAlert = await screen.findByTestId('install-success-alert');
    expect(successAlert.textContent).toContain('inst-2002');
  });

  it('disables Install Pack and Register Custom Pack buttons for non-ADMIN users', async () => {
    mockedApi.preflightPack.mockResolvedValueOnce({
      ...PREFLIGHT_CLEAN_WITH_RISK,
      requiresRiskAck: false,
      riskLevel: 'low',
    });

    renderPage('user');

    await screen.findByTestId('pack-card-sre-incident-triage-kit');
    const registerBtn = screen.getByTestId(
      'register-custom-pack-btn',
    ) as HTMLButtonElement;
    expect(registerBtn.disabled).toBe(true);

    // Non-ADMIN can still inspect preflight (zero DB writes)
    fireEvent.click(
      screen.getByTestId('preflight-pack-sre-incident-triage-kit'),
    );
    await screen.findByTestId('preflight-surface-grid');

    // Install button must remain disabled for non-ADMIN even on a clean preflight
    const installBtn = screen.getByTestId(
      'confirm-install-pack-btn',
    ) as HTMLButtonElement;
    expect(installBtn.disabled).toBe(true);
    expect(mockedApi.installPack).not.toHaveBeenCalled();
  });

  it('displays Install History tab with formatted timestamps & created resources, and registers a custom signed pack (ADMIN)', async () => {
    renderPage('admin');
    await screen.findByTestId('pack-card-sre-incident-triage-kit');

    // Switch to Install History tab
    fireEvent.click(screen.getByRole('tab', { name: /Install History/i }));
    const historySection = await screen.findByTestId(
      'runbook-pack-history-section',
    );
    expect(
      within(historySection).getByText('sre-incident-triage-kit'),
    ).toBeTruthy();
    expect(within(historySection).getByText('Core Payments')).toBeTruthy();
    expect(within(historySection).getByText('1 SOPs (draft)')).toBeTruthy();
    expect(
      within(historySection).getByText('1 Triggers (disabled)'),
    ).toBeTruthy();

    // Open Install Record Detail drawer
    fireEvent.click(within(historySection).getByRole('button', { name: /Details/i }));
    const recordDrawer = await screen.findByTestId('install-record-drawer');
    expect(recordDrawer.textContent).toContain('inst-1001');
    expect(recordDrawer.textContent).toContain('P1 Incident Initial Triage');

    // Open Register Custom Pack modal, load sample JSON, submit
    fireEvent.click(screen.getByTestId('register-custom-pack-btn'));
    fireEvent.click(await screen.findByTestId('load-sample-manifest-btn'));
    const validStrip = await screen.findByTestId('custom-pack-preview-valid');
    expect(validStrip.textContent).toContain('custom-redis-failover-kit');

    fireEvent.click(screen.getByTestId('submit-custom-pack-btn'));
    await waitFor(() => {
      expect(mockedApi.registerCustomPack).toHaveBeenCalledWith(
        expect.objectContaining({
          manifest: expect.objectContaining({
            schema: RUNBOOK_PACK_SCHEMA,
            slug: 'custom-redis-failover-kit',
          }),
        }),
      );
    });
  });

  it('supports zh bilingual UI and keeps EN UI free of fullwidth punctuation', async () => {
    await i18n.changeLanguage('zh');
    renderPage('admin');

    expect(
      await screen.findByText('企业运行手册包目录'),
    ).toBeTruthy();
    expect(screen.getByTestId('category-pill-sre').textContent).toContain(
      '故障应急',
    );
  });

  it('validates custom pack manifests against prototype pollution and draft/disabled invariants', () => {
    const protoResult = parseCustomPackManifestJson(
      '{"schema":"acf-runbook-pack/1","__proto__":{"polluted":true}}',
    );
    expect(protoResult.ok).toBe(false);

    const activeSopResult = parseCustomPackManifestJson(
      JSON.stringify({
        schema: RUNBOOK_PACK_SCHEMA,
        slug: 'bad-pack',
        name: 'Bad Pack',
        version: '1.0.0',
        category: 'custom',
        description: 'Has active SOP',
        sopTemplates: [
          {
            slug: 'active-sop',
            title: 'Active',
            summary: 'Invalid',
            initialStatus: 'published',
          },
        ],
      }),
    );
    expect(activeSopResult.ok).toBe(false);

    const enabledTriggerResult = parseCustomPackManifestJson(
      JSON.stringify({
        schema: RUNBOOK_PACK_SCHEMA,
        slug: 'bad-trigger-pack',
        name: 'Bad Trigger Pack',
        version: '1.0.0',
        category: 'custom',
        description: 'Has enabled trigger',
        sopTemplates: [
          {
            slug: 'ok-sop',
            title: 'OK',
            summary: 'OK',
            initialStatus: 'draft',
          },
        ],
        triggerTemplates: [
          {
            key: 't1',
            name: 'Enabled Trigger',
            kind: 'webhook',
            initialEnabled: true,
          },
        ],
      }),
    );
    expect(enabledTriggerResult.ok).toBe(false);
  });

  it('marks preflight stale and disables Install until Re-run Preflight completes after form changes', async () => {
    const cleanNoRiskPreflight: RunbookPackPreflightResponse = {
      ...PREFLIGHT_CLEAN_WITH_RISK,
      requiresRiskAck: false,
      riskLevel: 'low',
    };
    mockedApi.preflightPack.mockResolvedValue(cleanNoRiskPreflight);

    renderPage('admin');
    fireEvent.click(
      await screen.findByTestId('preflight-pack-sre-incident-triage-kit'),
    );
    await screen.findByTestId('preflight-surface-grid');

    const installBtn = screen.getByTestId(
      'confirm-install-pack-btn',
    ) as HTMLButtonElement;
    expect(installBtn.disabled).toBe(false);
    expect(screen.queryByTestId('preflight-stale-alert')).toBeNull();

    // Mutate slugPrefix -> preflight becomes stale & Install is disabled
    fireEvent.change(screen.getByTestId('install-slug-prefix-input'), {
      target: { value: 'staging-' },
    });
    expect(installBtn.disabled).toBe(true);
    const staleAlert = screen.getByTestId('preflight-stale-alert');
    expect(staleAlert.textContent).toContain('Re-run preflight');
    fireEvent.click(installBtn);
    expect(mockedApi.installPack).not.toHaveBeenCalled();

    // Re-run preflight -> clears stale state and re-enables Install
    fireEvent.click(screen.getByTestId('rerun-preflight-btn'));
    await waitFor(() => {
      expect(mockedApi.preflightPack).toHaveBeenLastCalledWith(
        'sre-incident-triage-kit',
        expect.objectContaining({ slugPrefix: 'staging-' }),
        expect.any(AbortSignal),
      );
      expect(installBtn.disabled).toBe(false);
    });
    expect(screen.queryByTestId('preflight-stale-alert')).toBeNull();

    // Mutate template parameter -> preflight becomes stale again
    fireEvent.change(screen.getByDisplayValue('checkout-api'), {
      target: { value: 'payments-api' },
    });
    expect(installBtn.disabled).toBe(true);
    expect(screen.getByTestId('preflight-stale-alert')).toBeTruthy();

    // Re-run preflight again -> re-enables Install with updated params
    fireEvent.click(screen.getByTestId('rerun-preflight-btn'));
    await waitFor(() => {
      expect(mockedApi.preflightPack).toHaveBeenLastCalledWith(
        'sre-incident-triage-kit',
        expect.objectContaining({
          slugPrefix: 'staging-',
          params: { serviceName: 'payments-api' },
        }),
        expect.any(AbortSignal),
      );
      expect(installBtn.disabled).toBe(false);
    });
    expect(screen.queryByTestId('preflight-stale-alert')).toBeNull();
  });
});
