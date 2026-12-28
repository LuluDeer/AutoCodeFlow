import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../../i18n';
import { client } from '../../../api/client';
import {
  archiveStaleMemories,
  getMemoryDecayRadar,
  previewSopFromMemories,
} from '../../../api/memoryCrystallizer';
import { copyText } from '../../../utils/clipboard';
import { message } from '../../../utils/toast';
import MemoryCrystallizerPanel, {
  MemoryCrystallizerPanel as NamedMemoryCrystallizerPanel,
} from './MemoryCrystallizerPanel';
import {
  buildSopDraftJson,
  buildSopDraftMarkdown,
  clampApiHalfLifeDays,
  clampSliderHalfLifeDays,
  clampStaleThreshold,
  clampUnitPct,
  formatIdleDays,
  formatScorePct,
  shortSha256,
  splitHighlightSegments,
  type ArchiveStaleMemoriesResultDto,
  type CrystallizedSopDraftDto,
  type MemoryDecayRadarResponseDto,
} from './memoryCrystallizerTypes';

vi.mock('../../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    open: vi.fn(),
    destroy: vi.fn(),
  },
}));

vi.mock('../../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

vi.mock('../../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

// jsdom lacks ResizeObserver & matchMedia needed by AntD Table/Tabs/Modal/Drawer/Slider.
const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}
if (!window.matchMedia) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })) as unknown as typeof window.matchMedia;
}
if (!window.getComputedStyle) {
  window.getComputedStyle = (() => ({
    getPropertyValue: () => '',
  })) as unknown as typeof window.getComputedStyle;
}

const mockGet = client.get as unknown as ReturnType<typeof vi.fn>;
const mockPost = client.post as unknown as ReturnType<typeof vi.fn>;
const mockCopyText = copyText as unknown as ReturnType<typeof vi.fn>;
const mockMsgSuccess = message.success as unknown as ReturnType<typeof vi.fn>;
const mockMsgError = message.error as unknown as ReturnType<typeof vi.fn>;

const EMP_1 = '11111111-1111-4111-8111-111111111111';
const EMP_2 = '22222222-2222-4222-8222-222222222222';
const MEM_STALE_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const MEM_STALE_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const MEM_FRESH_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const MEM_CONF_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const MEM_CONF_B = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';
const MEM_CONF_C = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc3';
const MEM_CONF_D = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc4';
const CLUSTER_1 = 'deadbeef00112233';

function makeRadarResponse(
  overrides: Partial<MemoryDecayRadarResponseDto> = {},
): MemoryDecayRadarResponseDto {
  const stale1 = {
    memoryId: MEM_STALE_1,
    employeeId: EMP_1,
    employeeName: 'SRE Bot',
    scope: 'role' as const,
    kind: 'episode' as const,
    contentPreview: 'Legacy deploy note for deprecated staging node.',
    tags: ['deploy', 'legacy'],
    importance: 0.2,
    vitality: 0.15,
    accessCount: 0,
    lastActiveAt: '2026-07-01T08:00:00.000Z',
    idleDays: 179.5,
    retentionScore: 0.112,
    tier: 'stale_candidate' as const,
    decayReasons: ['long_idle', 'never_accessed'],
  };
  const stale2 = {
    memoryId: MEM_STALE_2,
    employeeId: EMP_1,
    employeeName: 'SRE Bot',
    scope: 'task' as const,
    kind: 'fact' as const,
    contentPreview: 'Old alert threshold for queue depth check.',
    tags: ['alerts'],
    importance: 0.28,
    vitality: 0.22,
    accessCount: 1,
    lastActiveAt: '2026-08-10T08:00:00.000Z',
    idleDays: 139,
    retentionScore: 0.194,
    tier: 'stale_candidate' as const,
    decayReasons: ['long_idle', 'low_vitality'],
  };
  const fresh1 = {
    memoryId: MEM_FRESH_1,
    employeeId: EMP_1,
    employeeName: 'SRE Bot',
    scope: 'team' as const,
    kind: 'experience' as const,
    contentPreview: 'Always verify sentinel quorum before promoting Redis replica.',
    tags: ['redis', 'failover'],
    importance: 0.92,
    vitality: 0.95,
    accessCount: 14,
    lastActiveAt: '2026-12-26T12:00:00.000Z',
    idleDays: 0.8,
    retentionScore: 0.935,
    tier: 'fresh' as const,
    decayReasons: [],
  };

  return {
    generatedAt: '2026-12-27T05:30:00.000Z',
    employeeId: EMP_1,
    scannedCount: 10,
    degraded: false,
    distribution: {
      total: 10,
      fresh: 5,
      aging: 3,
      staleCandidate: 2,
      freshPct: 50,
      agingPct: 30,
      staleCandidatePct: 20,
      avgRetentionScore: 0.625,
      halfLifeDays: 45,
      staleThreshold: 0.25,
      freshThreshold: 0.6,
    },
    scoredItems: [fresh1, stale1, stale2],
    staleCandidates: [stale1, stale2],
    contradictions: [
      {
        contradictionId: 'pair-polarity-01',
        employeeId: EMP_1,
        employeeName: 'SRE Bot',
        conflictType: 'polarity_conflict',
        severity: 'high',
        confidence: 0.88,
        subjectOverlap: 0.76,
        sharedTopics: ['redis', 'failover'],
        memoryA: {
          memoryId: MEM_CONF_A,
          employeeId: EMP_1,
          employeeName: 'SRE Bot',
          scope: 'team',
          kind: 'experience',
          contentPreview: 'Always enable automatic Redis failover during off-peak deploys.',
          importance: 0.85,
          updatedAt: '2026-12-20T10:00:00.000Z',
        },
        memoryB: {
          memoryId: MEM_CONF_B,
          employeeId: EMP_1,
          employeeName: 'SRE Bot',
          scope: 'role',
          kind: 'fact',
          contentPreview: 'Never enable automatic Redis failover during deploys.',
          importance: 0.8,
          updatedAt: '2026-12-22T10:00:00.000Z',
        },
        evidence: {
          detail: 'Opposing polarity directives on automatic Redis failover.',
          positiveCue: 'Always enable',
          negativeCue: 'Never enable',
        },
      },
      {
        contradictionId: 'pair-value-02',
        employeeId: EMP_1,
        employeeName: 'SRE Bot',
        conflictType: 'value_conflict',
        severity: 'medium',
        confidence: 0.79,
        subjectOverlap: 0.68,
        sharedTopics: ['gateway', 'port'],
        memoryA: {
          memoryId: MEM_CONF_C,
          employeeId: EMP_1,
          employeeName: 'SRE Bot',
          scope: 'role',
          kind: 'fact',
          contentPreview: 'Admin API gateway listens on port 8080 behind proxy.',
          importance: 0.7,
          updatedAt: '2026-12-18T10:00:00.000Z',
        },
        memoryB: {
          memoryId: MEM_CONF_D,
          employeeId: EMP_1,
          employeeName: 'SRE Bot',
          scope: 'team',
          kind: 'fact',
          contentPreview: 'Admin API gateway listens on port 9443 behind proxy.',
          importance: 0.72,
          updatedAt: '2026-12-24T10:00:00.000Z',
        },
        evidence: {
          detail: 'Conflicting port values detected across active gateway memories.',
          slot: 'port',
          valueA: '8080',
          valueB: '9443',
        },
      },
    ],
    episodicClusters: [
      {
        clusterId: CLUSTER_1,
        employeeId: EMP_1,
        employeeName: 'SRE Bot',
        topicLabel: 'redis-failover',
        sharedTopics: ['redis', 'quorum', 'failover'],
        memoryIds: [MEM_FRESH_1, MEM_STALE_1],
        memoryCount: 2,
        succeededCount: 2,
        failedCount: 0,
        avgImportance: 0.84,
        latestAt: '2026-12-26T12:00:00.000Z',
        suggestedTitle: 'Redis Sentinel Quorum Failover SOP',
        suggestedSlug: 'redis-sentinel-quorum-failover',
        readinessPct: 86,
        samplePreviews: [
          'Verify sentinel quorum before promoting Redis replica.',
          'Drain stale client connections after master switch.',
        ],
      },
    ],
    ...overrides,
  };
}

function makeArchiveResult(
  overrides: Partial<ArchiveStaleMemoriesResultDto> = {},
): ArchiveStaleMemoriesResultDto {
  return {
    dryRun: true,
    requestedCount: 2,
    eligibleCount: 2,
    archivedCount: 0,
    skippedCount: 0,
    maxBatchSize: 50,
    halfLifeDays: 45,
    staleThreshold: 0.25,
    items: [
      {
        memoryId: MEM_STALE_1,
        employeeId: EMP_1,
        scope: 'role',
        kind: 'episode',
        contentPreview: 'Legacy deploy note for deprecated staging node.',
        retentionScore: 0.112,
        idleDays: 179.5,
        status: 'would_archive',
      },
      {
        memoryId: MEM_STALE_2,
        employeeId: EMP_1,
        scope: 'task',
        kind: 'fact',
        contentPreview: 'Old alert threshold for queue depth check.',
        retentionScore: 0.194,
        idleDays: 139,
        status: 'would_archive',
      },
    ],
    skipped: [],
    audited: false,
    executedAt: '2026-12-27T05:35:00.000Z',
    ...overrides,
  };
}

function makeSopDraft(
  overrides: Partial<CrystallizedSopDraftDto> = {},
): CrystallizedSopDraftDto {
  return {
    suggestedSlug: 'redis-sentinel-quorum-failover',
    title: 'Redis Sentinel Quorum Failover SOP',
    triggerCondition: 'Triggered when Redis primary fails health check or sentinel quorum alert fires.',
    steps: [
      {
        order: 1,
        phase: 'diagnose',
        action: 'Check sentinel quorum and replica replication lag.',
        rationale: 'Prevents split-brain promotion during transient network blips.',
        sourceMemoryIds: [MEM_FRESH_1],
      },
      {
        order: 2,
        phase: 'mitigate',
        action: 'Promote healthiest replica and drain stale connections.',
        rationale: 'Restores write availability with minimal dropped requests.',
        sourceMemoryIds: [MEM_FRESH_1, MEM_STALE_1],
      },
      {
        order: 3,
        phase: 'verify',
        action: 'Validate client write probes and sentinel topology convergence.',
        rationale: 'Confirms recovery before closing the incident.',
        sourceMemoryIds: [MEM_FRESH_1],
      },
    ],
    sourceMemoryIds: [MEM_FRESH_1, MEM_STALE_1],
    sourceMemories: [
      {
        memoryId: MEM_FRESH_1,
        employeeId: EMP_1,
        kind: 'experience',
        outcome: 'succeeded',
        contentPreview: 'Always verify sentinel quorum before promoting Redis replica.',
        createdAt: '2026-12-26T12:00:00.000Z',
      },
    ],
    employeeId: EMP_1,
    employeeName: 'SRE Bot',
    confidencePct: 88,
    contentSha256: 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
    markdown: '# Redis Sentinel Quorum Failover SOP\n\n1. Check sentinel quorum.\n',
    dryRunOnly: true,
    generatedAt: '2026-12-27T05:40:00.000Z',
    ...overrides,
  };
}

function renderPanel(props: { employeeId?: string; canManage?: boolean } = {}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <MemoryCrystallizerPanel {...props} />
    </I18nextProvider>,
  );
}

describe('memoryCrystallizerTypes helpers & API client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('exports both default and named MemoryCrystallizerPanel for React.lazy', () => {
    expect(MemoryCrystallizerPanel).toBe(NamedMemoryCrystallizerPanel);
  });

  it('clamps and formats retention, half-life, SHA-256, highlights, and SOP exports cleanly', () => {
    expect(clampUnitPct(0.756)).toBe(76);
    expect(clampUnitPct(88)).toBe(88);
    expect(clampUnitPct(Number.NaN)).toBe(0);
    expect(formatScorePct(0.254, 1)).toBe('25.4%');
    expect(formatIdleDays(0)).toBe('0');
    expect(formatIdleDays(3.25)).toBe('3.3');
    expect(formatIdleDays(42.6)).toBe('43');
    expect(clampSliderHalfLifeDays(2)).toBe(7);
    expect(clampSliderHalfLifeDays(300)).toBe(180);
    expect(clampApiHalfLifeDays(0)).toBe(1);
    expect(clampStaleThreshold(0.99)).toBe(0.9);
    expect(shortSha256('abcdef0123456789', 8)).toBe('abcdef01…');

    const segments = splitHighlightSegments('Always enable auto failover', [
      'Always enable',
    ]);
    expect(segments).toEqual([
      { text: 'Always enable', highlighted: true },
      { text: ' auto failover', highlighted: false },
    ]);

    const draft = makeSopDraft({ markdown: '' });
    expect(buildSopDraftMarkdown(draft)).toContain('# Redis Sentinel Quorum Failover SOP');
    expect(JSON.parse(buildSopDraftJson(draft)).suggestedSlug).toBe(
      'redis-sentinel-quorum-failover',
    );
  });

  it('sanitizes query/body params and defaults archiveStaleMemories to dryRun=true', async () => {
    const controller = new AbortController();
    mockGet.mockResolvedValueOnce(makeRadarResponse());
    await getMemoryDecayRadar(
      { employeeId: ` ${EMP_1} `, halfLifeDays: 90.4, staleThreshold: 0.3, limit: 200 },
      controller.signal,
    );
    expect(mockGet).toHaveBeenCalledWith('/memory-governance/crystallizer/radar', {
      params: {
        employeeId: EMP_1,
        halfLifeDays: 90,
        staleThreshold: 0.3,
        limit: 150,
      },
      signal: controller.signal,
      skipGlobalToast: true,
    });

    mockPost.mockResolvedValueOnce(makeArchiveResult());
    await archiveStaleMemories({
      employeeId: EMP_1,
      memoryIds: [MEM_STALE_1, MEM_STALE_1, '  '],
      reason: '  quarterly sweep  ',
    });
    expect(mockPost).toHaveBeenCalledWith(
      '/memory-governance/crystallizer/archive-stale',
      {
        dryRun: true,
        employeeId: EMP_1,
        memoryIds: [MEM_STALE_1],
        reason: 'quarterly sweep',
      },
      { skipGlobalToast: true },
    );

    mockPost.mockResolvedValueOnce(makeSopDraft());
    await previewSopFromMemories(
      {
        employeeId: EMP_1,
        clusterId: CLUSTER_1,
        memoryIds: [MEM_FRESH_1, MEM_FRESH_1],
        titleHint: ' Custom Title ',
      },
      controller.signal,
    );
    expect(mockPost).toHaveBeenCalledWith(
      '/memory-governance/crystallizer/preview-sop',
      {
        employeeId: EMP_1,
        clusterId: CLUSTER_1,
        memoryIds: [MEM_FRESH_1],
        titleHint: 'Custom Title',
      },
      { signal: controller.signal, skipGlobalToast: true },
    );
  });
});

describe('MemoryCrystallizerPanel integration behavior', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('zh');
  });

  afterEach(() => {
    cleanup();
  });

  it('renders KPI strip, stale table, degraded banner, and refetches on halfLifeDays change with race guard', async () => {
    let resolveSlowFirst: ((value: MemoryDecayRadarResponseDto) => void) | null = null;
    const firstPromise = new Promise<MemoryDecayRadarResponseDto>((resolve) => {
      resolveSlowFirst = resolve;
    });
    const fastSecondResponse = makeRadarResponse({
      degraded: true,
      distribution: {
        total: 10,
        fresh: 7,
        aging: 2,
        staleCandidate: 1,
        freshPct: 70,
        agingPct: 20,
        staleCandidatePct: 10,
        avgRetentionScore: 0.78,
        halfLifeDays: 90,
        staleThreshold: 0.25,
        freshThreshold: 0.6,
      },
    });

    mockGet
      .mockImplementationOnce(() => firstPromise)
      .mockResolvedValueOnce(fastSecondResponse);

    renderPanel({ employeeId: EMP_1, canManage: true });

    // Trigger 90d preset while initial 45d request is still in-flight
    fireEvent.click(screen.getByTestId('crystallizer-halflife-preset-90'));

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-kpi-avg').textContent).toContain('78.0%');
    });
    expect(screen.getByTestId('crystallizer-degraded-alert')).toBeTruthy();

    // Now resolve the older 45d response — race guard MUST ignore it
    await act(async () => {
      resolveSlowFirst?.(makeRadarResponse());
      await new Promise((r) => setTimeout(r, 20));
    });
    expect(screen.getByTestId('crystallizer-kpi-avg').textContent).toContain('78.0%');
    expect(mockGet).toHaveBeenLastCalledWith(
      '/memory-governance/crystallizer/radar',
      expect.objectContaining({
        params: expect.objectContaining({ employeeId: EMP_1, halfLifeDays: 90 }),
      }),
    );
  });

  it('enforces ADMIN gate on archive-stale when canManage=false', async () => {
    mockGet.mockResolvedValueOnce(makeRadarResponse());
    renderPanel({ employeeId: EMP_1, canManage: false });

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-kpi-stale').textContent).toContain('2');
    });

    expect(screen.getByTestId('crystallizer-readonly-tag')).toBeTruthy();
    expect(screen.getByTestId('crystallizer-readonly-banner')).toBeTruthy();
    const previewBtn = screen.getByTestId(
      'crystallizer-preview-archive-btn',
    ) as HTMLButtonElement;
    expect(previewBtn.disabled).toBe(true);
    fireEvent.click(previewBtn);
    expect(mockPost).not.toHaveBeenCalled();
  });

  it('requires dryRun=true preview before Confirm Archive (dryRun=false) for ADMIN', async () => {
    mockGet
      .mockResolvedValueOnce(makeRadarResponse())
      .mockResolvedValueOnce(makeRadarResponse({ staleCandidates: [] }));
    mockPost
      .mockResolvedValueOnce(makeArchiveResult({ dryRun: true, eligibleCount: 2 }))
      .mockResolvedValueOnce(
        makeArchiveResult({
          dryRun: false,
          eligibleCount: 2,
          archivedCount: 2,
          audited: true,
        }),
      );

    renderPanel({ employeeId: EMP_1, canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-select-all-stale-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('crystallizer-select-all-stale-btn'));
    fireEvent.click(screen.getByTestId('crystallizer-preview-archive-btn'));

    // First call MUST be dryRun: true
    await waitFor(() => {
      expect(
        screen.getByTestId('crystallizer-dryrun-eligible-count').textContent,
      ).toBe('2');
    });
    expect(mockPost).toHaveBeenNthCalledWith(
      1,
      '/memory-governance/crystallizer/archive-stale',
      expect.objectContaining({
        dryRun: true,
        employeeId: EMP_1,
        memoryIds: [MEM_STALE_1, MEM_STALE_2],
      }),
      expect.any(Object),
    );

    // Fill optional audit reason and confirm
    fireEvent.change(screen.getByTestId('crystallizer-archive-reason-input'), {
      target: { value: 'Q4 decay cleanup' },
    });
    fireEvent.click(screen.getByTestId('crystallizer-confirm-archive-btn'));

    await waitFor(() => {
      expect(mockPost).toHaveBeenNthCalledWith(
        2,
        '/memory-governance/crystallizer/archive-stale',
        expect.objectContaining({
          dryRun: false,
          employeeId: EMP_1,
          memoryIds: [MEM_STALE_1, MEM_STALE_2],
          reason: 'Q4 decay cleanup',
        }),
        expect.any(Object),
      );
    });
    expect(mockMsgSuccess).toHaveBeenCalled();
    // Triggers radar refresh after apply
    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledTimes(2);
    });
  });

  it('disables Confirm Archive when dry-run returns zero eligible items', async () => {
    mockGet.mockResolvedValueOnce(makeRadarResponse());
    mockPost.mockResolvedValueOnce(
      makeArchiveResult({
        dryRun: true,
        eligibleCount: 0,
        skippedCount: 2,
        items: [],
        skipped: [{ memoryId: MEM_STALE_1, reason: 'not_stale', retentionScore: 0.4 }],
      }),
    );

    renderPanel({ employeeId: EMP_1, canManage: true });
    await waitFor(() => {
      expect(
        (
          screen.getByTestId(
            'crystallizer-preview-archive-btn',
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    fireEvent.click(screen.getByTestId('crystallizer-preview-archive-btn'));

    await waitFor(() => {
      expect(
        screen.getByTestId('crystallizer-dryrun-eligible-count').textContent,
      ).toBe('0');
    });
    expect(
      (
        screen.getByTestId(
          'crystallizer-confirm-archive-btn',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('renders contradiction auto-triage pairs highlighting opposing directives and value conflicts', async () => {
    mockGet.mockResolvedValueOnce(makeRadarResponse());
    renderPanel({ employeeId: EMP_1, canManage: true });

    await waitFor(() => {
      expect(screen.getByText('矛盾自动分诊')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('矛盾自动分诊'));

    const polarityCard = await screen.findByTestId(
      'crystallizer-contradiction-pair-polarity-01',
    );
    expect(within(polarityCard).getByText('+ Always enable')).toBeTruthy();
    expect(within(polarityCard).getByText('- Never enable')).toBeTruthy();
    expect(
      polarityCard.querySelectorAll('mark.mc-radar__highlight-mark').length,
    ).toBeGreaterThanOrEqual(2);

    const valueCard = screen.getByTestId(
      'crystallizer-contradiction-pair-value-02',
    );
    expect(within(valueCard).getAllByText('8080').length).toBeGreaterThanOrEqual(2);
    expect(within(valueCard).getAllByText('9443').length).toBeGreaterThanOrEqual(2);
    expect(
      valueCard.querySelectorAll('mark.mc-radar__highlight-mark').length,
    ).toBeGreaterThanOrEqual(2);
    expect(within(valueCard).getByText(/68%/)).toBeTruthy();
  });

  it('opens SOP Crystallizer Drawer from episodic cluster, supports regeneration, and handles honest clipboard copies', async () => {
    mockGet.mockResolvedValueOnce(makeRadarResponse());
    mockPost
      .mockResolvedValueOnce(makeSopDraft())
      .mockResolvedValueOnce(
        makeSopDraft({
          title: 'Custom Redis Failover Runbook',
          suggestedSlug: 'custom-redis-failover-runbook',
        }),
      );
    mockCopyText.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    renderPanel({ employeeId: EMP_1, canManage: false });

    await waitFor(() => {
      expect(screen.getByText('情景聚簇与 SOP 结晶')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('情景聚簇与 SOP 结晶'));
    fireEvent.click(
      await screen.findByTestId(`crystallizer-cluster-preview-${CLUSTER_1}`),
    );

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-sop-slug').textContent).toBe(
        'redis-sentinel-quorum-failover',
      );
    });
    expect(screen.getByTestId('crystallizer-sop-title').textContent).toBe(
      'Redis Sentinel Quorum Failover SOP',
    );
    expect(screen.getByTestId('crystallizer-sop-trigger').textContent).toContain(
      'Redis primary fails health check',
    );
    expect(screen.getByTestId('crystallizer-sop-confidence').textContent).toBe(
      '88%',
    );
    expect(screen.getByTestId('crystallizer-sop-sha256').textContent).toBe(
      'a1b2c3d4e5f6…',
    );
    expect(
      screen.getByTestId('crystallizer-sop-steps').querySelectorAll('li'),
    ).toHaveLength(3);

    // Copy Markdown succeeds -> toast success
    fireEvent.click(screen.getByTestId('crystallizer-copy-markdown-btn'));
    await waitFor(() => {
      expect(mockCopyText).toHaveBeenCalledWith(
        expect.stringContaining('# Redis Sentinel Quorum Failover SOP'),
      );
      expect(mockMsgSuccess).toHaveBeenCalled();
    });

    // Copy JSON fails -> toast error (clipboard honesty)
    fireEvent.click(screen.getByTestId('crystallizer-copy-json-btn'));
    await waitFor(() => {
      expect(mockMsgError).toHaveBeenCalled();
    });

    // Regenerate with custom titleHint
    fireEvent.change(screen.getByTestId('crystallizer-sop-title-hint-input'), {
      target: { value: 'Custom Redis Failover Runbook' },
    });
    fireEvent.click(screen.getByTestId('crystallizer-sop-regenerate-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-sop-slug').textContent).toBe(
        'custom-redis-failover-runbook',
      );
    });
    expect(mockPost).toHaveBeenLastCalledWith(
      '/memory-governance/crystallizer/preview-sop',
      expect.objectContaining({
        clusterId: CLUSTER_1,
        titleHint: 'Custom Redis Failover Runbook',
      }),
      expect.any(Object),
    );
  });

  it('resets selection, closes SOP drawer, and refetches cleanly when employeeId prop changes', async () => {
    mockGet
      .mockResolvedValueOnce(makeRadarResponse({ employeeId: EMP_1 }))
      .mockResolvedValueOnce(
        makeRadarResponse({
          employeeId: EMP_2,
          distribution: {
            total: 4,
            fresh: 4,
            aging: 0,
            staleCandidate: 0,
            freshPct: 100,
            agingPct: 0,
            staleCandidatePct: 0,
            avgRetentionScore: 0.94,
            halfLifeDays: 45,
            staleThreshold: 0.25,
            freshThreshold: 0.6,
          },
          staleCandidates: [],
          contradictions: [],
          episodicClusters: [],
        }),
      );
    mockPost.mockResolvedValueOnce(makeSopDraft());

    const { rerender } = renderPanel({ employeeId: EMP_1, canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-select-all-stale-btn')).toBeTruthy();
    });

    // Select stale memories and open custom SOP drawer
    fireEvent.click(screen.getByTestId('crystallizer-select-all-stale-btn'));
    fireEvent.click(screen.getByTestId('crystallizer-custom-sop-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-sop-slug')).toBeTruthy();
    });

    // Switch employeeId -> must close drawer, reset selection, and fetch EMP_2
    rerender(
      <I18nextProvider i18n={i18n}>
        <MemoryCrystallizerPanel employeeId={EMP_2} canManage />
      </I18nextProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('crystallizer-kpi-avg').textContent).toContain(
        '94.0%',
      );
    });
    expect(screen.queryByTestId('crystallizer-sop-slug')).toBeNull();
    expect(
      (screen.getByTestId('crystallizer-custom-sop-btn') as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(mockGet).toHaveBeenLastCalledWith(
      '/memory-governance/crystallizer/radar',
      expect.objectContaining({
        params: expect.objectContaining({ employeeId: EMP_2 }),
      }),
    );
  });

  it('renders clean English copy when i18n language switches to en', async () => {
    await i18n.changeLanguage('en');
    mockGet.mockResolvedValueOnce(makeRadarResponse());

    renderPanel({ employeeId: EMP_1, canManage: true });

    await waitFor(() => {
      expect(
        screen.getByText(
          'Memory Decay Radar, Contradiction Triage & SOP Crystallizer',
        ),
      ).toBeTruthy();
    });
    expect(screen.getByText('Decay Half-Life')).toBeTruthy();
    expect(
      (await screen.findByTestId('crystallizer-preview-archive-btn')).textContent,
    ).toContain('Preview Stale Archive (Dry-Run)');
  });
});
