import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { I18nextProvider } from 'react-i18next';
import i18n from '../../i18n';
import { client } from '../../api/client';
import {
  getKbWatchRadar,
  requestKbDocReindex,
  upsertKbFreshnessPolicy,
  verifyKbDocFresh,
} from '../../api/kbFreshness';
import KbFreshnessRadarPanel, {
  KbFreshnessRadarPanel as NamedKbFreshnessRadarPanel,
} from './KbFreshnessRadarPanel';
import {
  computeAgeRatioPct,
  formatSimilarityPct,
  hasForbiddenUriScheme,
  isSafeExternalHttpUri,
  KB_FRESHNESS_REDACTED_PLACEHOLDER,
  resolveHealthBand,
  type KbWatchRadarResponse,
} from './kbFreshnessTypes';

vi.mock('../../utils/toast', () => ({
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

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));

// jsdom lacks ResizeObserver & matchMedia needed by AntD Table/Tabs/Modal/Segmented.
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
const mockPut = client.put as unknown as ReturnType<typeof vi.fn>;

const DOC_CRITICAL_ID = '11111111-1111-4111-8111-111111111111';
const DOC_CONFIDENTIAL_ID = '22222222-2222-4222-8222-222222222222';
const DOC_FRESH_ID = '33333333-3333-4333-8333-333333333333';

function makeRadarResponse(
  overrides: Partial<KbWatchRadarResponse> = {},
): KbWatchRadarResponse {
  return {
    generatedAt: '2026-12-27T03:55:00.000Z',
    healthScore: 74,
    totalDocs: 4,
    freshCount: 1,
    agingCount: 1,
    staleCount: 1,
    criticalStaleCount: 1,
    emptyDocCount: 1,
    duplicatePairCount: 2,
    scannedChunkCount: 48,
    duplicateThreshold: 0.82,
    canManage: true,
    degraded: false,
    docs: [
      {
        docId: DOC_CRITICAL_ID,
        title: 'Redis Failover Runbook',
        folder: 'sre/runbooks',
        visibility: 'authenticated',
        sensitivity: 'internal',
        confidential: false,
        preview:
          'Step 1: Verify sentinel quorum before promoting replica to primary.',
        previewMasked: false,
        status: 'critical_stale',
        ageDays: 145,
        daysUntilStale: -55,
        maxAgeDays: 90,
        chunkCount: 6,
        isEmpty: false,
        docOwnerUserId: 1,
        policyOwnerUserId: 1,
        sourceUri: 'https://wiki.internal/runbooks/redis-failover',
        contentSha256: null,
        docUpdatedAt: '2026-08-04T00:00:00.000Z',
        lastVerifiedAt: null,
        lastVerifiedBy: null,
        reindexRequestedAt: null,
        hasPolicy: true,
      },
      {
        docId: DOC_CONFIDENTIAL_ID,
        title: 'Production Vault Rotation Guide',
        folder: 'security',
        visibility: 'private',
        sensitivity: 'confidential',
        confidential: true,
        preview: KB_FRESHNESS_REDACTED_PLACEHOLDER,
        previewMasked: true,
        status: 'aging',
        ageDays: 72,
        daysUntilStale: 18,
        maxAgeDays: 90,
        chunkCount: 0,
        isEmpty: true,
        docOwnerUserId: 2,
        policyOwnerUserId: null,
        sourceUri: null,
        contentSha256: null,
        docUpdatedAt: '2026-10-16T00:00:00.000Z',
        lastVerifiedAt: '2026-10-16T00:00:00.000Z',
        lastVerifiedBy: 2,
        reindexRequestedAt: '2026-12-27T03:40:00.000Z',
        hasPolicy: false,
      },
      {
        docId: DOC_FRESH_ID,
        title: 'Onboarding Checklist',
        folder: 'ops',
        visibility: 'authenticated',
        sensitivity: 'public',
        confidential: false,
        preview: 'Provision SSO access, CLI token, and staging namespace.',
        previewMasked: false,
        status: 'fresh',
        ageDays: 12,
        daysUntilStale: 78,
        maxAgeDays: 90,
        chunkCount: 4,
        isEmpty: false,
        docOwnerUserId: 1,
        policyOwnerUserId: 1,
        sourceUri: null,
        contentSha256: null,
        docUpdatedAt: '2026-12-15T00:00:00.000Z',
        lastVerifiedAt: '2026-12-20T09:00:00.000Z',
        lastVerifiedBy: 1,
        reindexRequestedAt: null,
        hasPolicy: true,
      },
    ],
    duplicatePairs: [
      {
        chunkAId: 'chunk-a1',
        chunkBId: 'chunk-b1',
        docAId: DOC_CRITICAL_ID,
        docBId: DOC_FRESH_ID,
        docATitle: 'Redis Failover Runbook',
        docBTitle: 'Onboarding Checklist',
        chunkAOrdinal: 2,
        chunkBOrdinal: 0,
        similarity: 0.9143,
        preview:
          'Verify sentinel quorum and inspect replica replication offset before cutover.',
        previewMasked: false,
        confidential: false,
      },
      {
        chunkAId: 'chunk-a2',
        chunkBId: 'chunk-b2',
        docAId: DOC_CONFIDENTIAL_ID,
        docBId: DOC_CONFIDENTIAL_ID,
        docATitle: 'Production Vault Rotation Guide',
        docBTitle: 'Production Vault Rotation Guide',
        chunkAOrdinal: 0,
        chunkBOrdinal: 1,
        similarity: 0.842,
        preview: KB_FRESHNESS_REDACTED_PLACEHOLDER,
        previewMasked: true,
        confidential: true,
      },
    ],
    ...overrides,
  };
}

function renderPanel(props?: {
  canManage?: boolean;
  onOpenDoc?: (docId: string) => void;
}) {
  return render(
    <I18nextProvider i18n={i18n}>
      <KbFreshnessRadarPanel {...props} />
    </I18nextProvider>,
  );
}

describe('KbFreshnessRadarPanel & kbFreshness API', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    await i18n.changeLanguage('en');
  });

  afterEach(() => {
    cleanup();
  });

  it('exports both default and named KbFreshnessRadarPanel for React.lazy', () => {
    expect(KbFreshnessRadarPanel).toBe(NamedKbFreshnessRadarPanel);
  });

  it('renders KPI header, 0..100 health gauge, confidential masked badge, and age progress bars', async () => {
    mockGet.mockResolvedValue(makeRadarResponse());

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('kb-radar-health-score').textContent).toBe('74');
    });

    const gauge = screen.getByTestId('kb-radar-health-gauge');
    expect(gauge.getAttribute('role')).toBe('meter');
    expect(gauge.getAttribute('aria-valuenow')).toBe('74');
    expect(gauge.getAttribute('aria-valuemin')).toBe('0');
    expect(gauge.getAttribute('aria-valuemax')).toBe('100');

    expect(screen.getByTestId('kpi-fresh').textContent).toContain('1');
    expect(screen.getByTestId('kpi-aging').textContent).toContain('1');
    expect(screen.getByTestId('kpi-stale').textContent).toContain('2');
    expect(screen.getByTestId('kpi-stale').textContent).toContain(
      '1 critical stale',
    );
    expect(screen.getByTestId('kpi-empty').textContent).toContain('1');
    expect(screen.getByTestId('kpi-duplicates').textContent).toContain('2');

    // Confidential masked indicator & redacted preview
    expect(
      screen.getByTestId(`doc-masked-badge-${DOC_CONFIDENTIAL_ID}`).textContent,
    ).toContain('Confidential Masked');
    expect(
      screen.getByTestId(`doc-masked-preview-${DOC_CONFIDENTIAL_ID}`)
        .textContent,
    ).toContain(KB_FRESHNESS_REDACTED_PLACEHOLDER);

    // Visual age progress bar vs maxAgeDays
    const criticalBar = screen.getByTestId(`doc-age-bar-${DOC_CRITICAL_ID}`);
    expect(criticalBar.getAttribute('role')).toBe('progressbar');
    expect(criticalBar.getAttribute('aria-valuenow')).toBe('145');
    expect(criticalBar.getAttribute('aria-valuemax')).toBe('90');
    expect(screen.getByText('145 / 90 d')).toBeTruthy();
    expect(screen.getByText('Overdue by 55d')).toBeTruthy();
  });

  it('filters documents by freshness status, empty toggle, and search query', async () => {
    mockGet.mockResolvedValue(makeRadarResponse());

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(mockGet).toHaveBeenCalledWith(
        '/kb-watch/radar',
        expect.objectContaining({
          params: { duplicateThreshold: 0.82 },
          skipGlobalToast: true,
        }),
      );
    });

    // Click Critical Stale filter option
    fireEvent.click(screen.getByText('Critical Stale (1)'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/kb-watch/radar',
        expect.objectContaining({
          params: { status: 'critical_stale', duplicateThreshold: 0.82 },
        }),
      );
    });

    // Toggle Empty docs only switch
    fireEvent.click(screen.getByTestId('kb-radar-empty-switch'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/kb-watch/radar',
        expect.objectContaining({
          params: {
            status: 'critical_stale',
            onlyEmpty: true,
            duplicateThreshold: 0.82,
          },
        }),
      );
    });

    // Search query
    const searchInput = screen.getByPlaceholderText(
      'Search title, folder, or source URI',
    );
    fireEvent.change(searchInput, { target: { value: 'redis' } });
    fireEvent.keyDown(searchInput, { key: 'Enter', code: 'Enter' });
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/kb-watch/radar',
        expect.objectContaining({
          params: {
            status: 'critical_stale',
            search: 'redis',
            onlyEmpty: true,
            duplicateThreshold: 0.82,
          },
        }),
      );
    });
  });

  it('executes ADMIN actions: Mark Verified Fresh, Queue Re-Index, and Edit Policy modal', async () => {
    mockGet.mockResolvedValue(makeRadarResponse());
    mockPost.mockResolvedValue({
      id: 'policy-1',
      docId: DOC_CRITICAL_ID,
      maxAgeDays: 90,
      sourceUri: 'https://wiki.internal/runbooks/redis-failover',
      contentSha256: null,
      ownerUserId: 1,
      lastVerifiedAt: '2026-12-27T04:00:00.000Z',
      lastVerifiedBy: 1,
      reindexRequestedAt: '2026-12-27T04:01:00.000Z',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-27T04:01:00.000Z',
      queued: true,
      eventName: 'kb_watch.reindex_requested',
    });
    mockPut.mockResolvedValue({
      id: 'policy-1',
      docId: DOC_CRITICAL_ID,
      maxAgeDays: 120,
      sourceUri: 'https://wiki.internal/runbooks/redis-v2',
      contentSha256: null,
      ownerUserId: 1,
      lastVerifiedAt: null,
      lastVerifiedBy: null,
      reindexRequestedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-27T04:02:00.000Z',
    });

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(
        (
          screen.getByTestId(
            `action-verify-${DOC_CRITICAL_ID}`,
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    // 1. Mark Verified Fresh
    fireEvent.click(screen.getByTestId(`action-verify-${DOC_CRITICAL_ID}`));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        `/kb-watch/docs/${DOC_CRITICAL_ID}/verify-fresh`,
      );
      expect(
        (
          screen.getByTestId(
            `action-reindex-${DOC_CRITICAL_ID}`,
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    // 2. Queue Re-Index
    fireEvent.click(screen.getByTestId(`action-reindex-${DOC_CRITICAL_ID}`));
    await waitFor(() => {
      expect(mockPost).toHaveBeenCalledWith(
        `/kb-watch/docs/${DOC_CRITICAL_ID}/request-reindex`,
      );
      expect(
        (
          screen.getByTestId(
            `action-edit-policy-${DOC_CRITICAL_ID}`,
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(false);
    });

    // 3. Edit Policy Modal
    fireEvent.click(
      screen.getByTestId(`action-edit-policy-${DOC_CRITICAL_ID}`),
    );

    const dialog = await screen.findByRole('dialog');
    const maxAgeInput = within(dialog).getByTestId('policy-max-age-input');
    const sourceUriInput = within(dialog).getByTestId('policy-source-uri-input');

    // Rejects forbidden javascript: scheme client-side
    fireEvent.change(sourceUriInput, {
      target: { value: 'javascript:alert(1)' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Policy' }));

    await waitFor(() => {
      expect(
        within(dialog).getByText(
          /must not use javascript:, data:, or vbscript:/i,
        ),
      ).toBeTruthy();
    });
    expect(mockPut).not.toHaveBeenCalled();

    // Valid values submit PUT /kb-watch/policies/:docId
    fireEvent.change(maxAgeInput, { target: { value: '120' } });
    fireEvent.change(sourceUriInput, {
      target: { value: 'https://wiki.internal/runbooks/redis-v2' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Policy' }));

    await waitFor(() => {
      expect(mockPut).toHaveBeenCalledWith(
        `/kb-watch/policies/${DOC_CRITICAL_ID}`,
        {
          maxAgeDays: 120,
          sourceUri: 'https://wiki.internal/runbooks/redis-v2',
        },
      );
    });
  });

  it('strictly disables all write actions with read-only indicator when canManage=false', async () => {
    mockGet.mockResolvedValue(makeRadarResponse({ canManage: false }));

    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(screen.getByTestId('kb-radar-readonly-tag')).toBeTruthy();
    });
    expect(screen.getByTestId('kb-radar-readonly-banner')).toBeTruthy();

    const verifyBtn = screen.getByTestId(
      `action-verify-${DOC_CRITICAL_ID}`,
    ) as HTMLButtonElement;
    const reindexBtn = screen.getByTestId(
      `action-reindex-${DOC_CRITICAL_ID}`,
    ) as HTMLButtonElement;
    const editBtn = screen.getByTestId(
      `action-edit-policy-${DOC_CRITICAL_ID}`,
    ) as HTMLButtonElement;

    expect(verifyBtn.disabled).toBe(true);
    expect(reindexBtn.disabled).toBe(true);
    expect(editBtn.disabled).toBe(true);

    fireEvent.click(verifyBtn);
    fireEvent.click(reindexBtn);
    fireEvent.click(editBtn);

    expect(mockPost).not.toHaveBeenCalled();
    expect(mockPut).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('enforces fail-closed read-only mode when backend returns canManage=false even if prop is true', async () => {
    mockGet.mockResolvedValue(makeRadarResponse({ canManage: false }));

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(
        (
          screen.getByTestId(
            `action-verify-${DOC_CRITICAL_ID}`,
          ) as HTMLButtonElement
        ).disabled,
      ).toBe(true);
    });
    expect(
      (
        screen.getByTestId(
          `action-reindex-${DOC_CRITICAL_ID}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          `action-edit-policy-${DOC_CRITICAL_ID}`,
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it('inspects near-duplicate chunk pairs with similarity badge, Doc A vs Doc B, and masked preview', async () => {
    mockGet.mockResolvedValue(makeRadarResponse());
    const onOpenDoc = vi.fn();

    renderPanel({ canManage: true, onOpenDoc });

    await waitFor(() => {
      expect(screen.getByTestId('kpi-duplicates').textContent).toContain('2');
    });

    // Click Near-Duplicate Pairs KPI tile to switch to duplicates tab
    fireEvent.click(screen.getByTestId('kpi-duplicates'));

    const dupTab = await screen.findByTestId('kb-radar-duplicates-tab');
    expect(dupTab.textContent).toContain('91.4% Jaccard');
    expect(dupTab.textContent).toContain('84.2% Jaccard');
    expect(dupTab.textContent).toContain('Cross-doc');
    expect(dupTab.textContent).toContain('Same doc');

    const pair1 = screen.getByTestId('dup-pair-chunk-a1-chunk-b1');
    expect(pair1.textContent).toContain('Redis Failover Runbook');
    expect(pair1.textContent).toContain('Onboarding Checklist');
    expect(pair1.textContent).toContain('Chunk #2');
    expect(pair1.textContent).toContain('Chunk #0');
    expect(pair1.textContent).toContain(
      'Verify sentinel quorum and inspect replica replication offset before cutover.',
    );

    const pair2 = screen.getByTestId('dup-pair-chunk-a2-chunk-b2');
    expect(pair2.textContent).toContain('Confidential Masked');
    expect(pair2.textContent).toContain(KB_FRESHNESS_REDACTED_PLACEHOLDER);

    // Clicking Doc A title invokes onOpenDoc
    fireEvent.click(within(pair1).getByText('Redis Failover Runbook'));
    expect(onOpenDoc).toHaveBeenCalledWith(DOC_CRITICAL_ID);

    // Changing duplicate threshold queries backend with updated threshold
    fireEvent.click(within(dupTab).getByText('90%'));
    await waitFor(() => {
      expect(mockGet).toHaveBeenLastCalledWith(
        '/kb-watch/radar',
        expect.objectContaining({
          params: { duplicateThreshold: 0.9 },
        }),
      );
    });
  });

  it('renders degraded notice and recovers from initial load error via retry', async () => {
    mockGet
      .mockRejectedValueOnce(new Error('Database unavailable'))
      .mockResolvedValueOnce(makeRadarResponse({ degraded: true }));

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(
        screen.getByText('Failed to load KB freshness radar'),
      ).toBeTruthy();
    });

    fireEvent.click(screen.getByRole('button', { name: /retry/i }));

    await waitFor(() => {
      expect(screen.getByTestId('kb-radar-degraded-alert')).toBeTruthy();
    });
  });

  it('renders Chinese localization cleanly when language is zh', async () => {
    await i18n.changeLanguage('zh');
    mockGet.mockResolvedValue(makeRadarResponse());

    renderPanel({ canManage: false });

    await waitFor(() => {
      expect(screen.getByText('知识库新鲜度雷达')).toBeTruthy();
    });
    expect(screen.getByTestId('kb-radar-readonly-tag').textContent).toContain(
      '只读视图',
    );
    expect(screen.getByText('知识库健康分')).toBeTruthy();
  });

  it('sanitizes query params, URL-encodes docId, and validates pure helper edge cases', async () => {
    mockGet.mockResolvedValue(makeRadarResponse());
    mockPut.mockResolvedValue({});
    mockPost.mockResolvedValue({});

    await getKbWatchRadar({
      status: 'stale',
      search: '  runbook  ',
      onlyEmpty: false,
      duplicateThreshold: 1.5,
      duplicateLimit: 999,
    });

    expect(mockGet).toHaveBeenCalledWith('/kb-watch/radar', {
      params: {
        status: 'stale',
        search: 'runbook',
        duplicateThreshold: 0.99,
        duplicateLimit: 200,
      },
      signal: undefined,
      skipGlobalToast: true,
    });

    await upsertKbFreshnessPolicy('doc/with space', {
      maxAgeDays: 45.4,
      sourceUri: '   ',
    });
    expect(mockPut).toHaveBeenCalledWith(
      '/kb-watch/policies/doc%2Fwith%20space',
      { maxAgeDays: 45, sourceUri: null },
    );

    await verifyKbDocFresh('doc/1');
    expect(mockPost).toHaveBeenCalledWith('/kb-watch/docs/doc%2F1/verify-fresh');

    await requestKbDocReindex('doc/1');
    expect(mockPost).toHaveBeenCalledWith(
      '/kb-watch/docs/doc%2F1/request-reindex',
    );

    expect(resolveHealthBand(85)).toBe('healthy');
    expect(resolveHealthBand(65)).toBe('watch');
    expect(resolveHealthBand(40)).toBe('risk');
    expect(computeAgeRatioPct(135, 90)).toBe(150);
    expect(formatSimilarityPct(0.9143)).toBe('91.4%');
    expect(hasForbiddenUriScheme('javascript:alert(1)')).toBe(true);
    expect(hasForbiddenUriScheme('data:text/html,hi')).toBe(true);
    expect(hasForbiddenUriScheme('https://wiki.internal/doc')).toBe(false);
    expect(isSafeExternalHttpUri('https://wiki.internal/doc')).toBe(true);
    expect(isSafeExternalHttpUri('javascript:alert(1)')).toBe(false);
    expect(isSafeExternalHttpUri('s3://bucket/key')).toBe(false);
  });
});
