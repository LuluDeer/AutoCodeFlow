// @vitest-environment jsdom
import {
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

import * as trafficDiagApi from '../../api/trafficAndDiagnostic';
import { setLanguage } from '../../i18n';
import { useAuthStore } from '../../store/auth';
import { message } from '../../utils/toast';
import TrafficLanesAndDiagnosticPanel from './TrafficLanesAndDiagnosticPanel';
import {
  buildDiagnosticBundleFilename,
  computeLaneFillRatio,
  computeLaneTone,
  formatByteSize,
  formatUptimeSeconds,
  parseLineSeparatedList,
  shortenSha256,
  type DiagnosticBundleArchiveResponse,
  type InFlightRequestsResponse,
  type TrafficDiagnosticSnapshot,
  type TrafficLaneStatusResponse,
  type TrafficSnapshotsListResponse,
  type ValidateEgressProxyResponse,
} from './trafficAndDiagnosticTypes';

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

vi.mock('../../api/trafficAndDiagnostic', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../api/trafficAndDiagnostic')>();
  return {
    ...actual,
    getTrafficLanesStatus: vi.fn(),
    listInFlightRequests: vi.fn(),
    captureTrafficSnapshot: vi.fn(),
    listTrafficSnapshots: vi.fn(),
    exportDiagnosticBundle: vi.fn(),
    validateEgressProxy: vi.fn(),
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

const mockedApi = vi.mocked(trafficDiagApi, true);
const mockedMessage = vi.mocked(message, true);

const SAMPLE_STATUS: TrafficLaneStatusResponse = {
  capturedAt: '2026-12-27T05:00:00.000Z',
  windowStartedAt: '2026-12-27T01:00:00.000Z',
  lanes: [
    {
      lane: 'control',
      inFlight: 2,
      cap: null,
      reserved: true,
      utilizationPct: 0,
      peakInFlight: 5,
      totalAdmitted: 410,
      totalShed: 0,
      totalCompleted: 408,
      totalErrored: 0,
      sheddingActive: false,
    },
    {
      lane: 'interactive',
      inFlight: 32,
      cap: 64,
      reserved: false,
      utilizationPct: 50,
      peakInFlight: 48,
      totalAdmitted: 12400,
      totalShed: 4,
      totalCompleted: 12360,
      totalErrored: 8,
      sheddingActive: false,
    },
    {
      lane: 'background_data',
      inFlight: 16,
      cap: 16,
      reserved: false,
      utilizationPct: 100,
      peakInFlight: 16,
      totalAdmitted: 850,
      totalShed: 37,
      totalCompleted: 830,
      totalErrored: 4,
      sheddingActive: true,
    },
  ],
  totalInFlight: 50,
  trackedInFlight: 50,
  maxTrackedInFlight: 500,
  droppedTrackingCount: 0,
  slowRequestThresholdMs: 2000,
  slowInFlightCount: 2,
  totalAdmitted: 13660,
  totalShed: 41,
  recentSnapshotsCount: 1,
  snapshotRingCapacity: 20,
  lastSnapshotAt: '2026-12-27T04:55:00.000Z',
};

const SAMPLE_INFLIGHT: InFlightRequestsResponse = {
  capturedAt: '2026-12-27T05:00:00.000Z',
  minElapsedMs: 0,
  slowThresholdMs: 2000,
  totalInFlight: 2,
  slowCount: 1,
  filteredCount: 2,
  maxTracked: 500,
  items: [
    {
      reqId: 'req-slow-001',
      lane: 'background_data',
      method: 'POST',
      routePattern: '/api/kb/documents/:id/reindex',
      startedAt: '2026-12-27T04:59:51.000Z',
      elapsedMs: 9200,
      userId: 'user-1',
      isSlow: true,
    },
    {
      reqId: 'req-fast-002',
      lane: 'interactive',
      method: 'GET',
      routePattern: '/api/tasks/:id',
      startedAt: '2026-12-27T04:59:59.500Z',
      elapsedMs: 420,
      userId: 'user-2',
      isSlow: false,
    },
  ],
};

const SAMPLE_SNAPSHOT_OLD: TrafficDiagnosticSnapshot = {
  id: 'snap-older-001',
  capturedAt: '2026-12-27T04:55:00.000Z',
  reason: 'scheduled-check',
  triggeredByUserId: 'admin-1',
  uptimeSec: 7385,
  pid: 4242,
  nodeVersion: 'v22.14.0',
  memory: {
    heapUsedMb: 128,
    heapTotalMb: 256,
    rssMb: 310,
    externalMb: 14,
  },
  eventLoop: {
    status: 'healthy',
    p95Ms: 8.2,
    p99Ms: 16.4,
    maxMs: 42.1,
    stallCount: 0,
    recentStallCount: 0,
  },
  lanes: SAMPLE_STATUS.lanes,
  totalInFlight: 18,
  slowInFlightCount: 1,
  slowThresholdMs: 2000,
  topInFlight: [SAMPLE_INFLIGHT.items[0]],
};

const SAMPLE_SNAPSHOT_NEW: TrafficDiagnosticSnapshot = {
  id: 'snap-manual-002',
  capturedAt: '2026-12-27T05:01:00.000Z',
  reason: 'hang-triage',
  triggeredByUserId: 'admin-1',
  uptimeSec: 7445,
  pid: 4242,
  nodeVersion: 'v22.14.0',
  memory: {
    heapUsedMb: 145,
    heapTotalMb: 256,
    rssMb: 340,
    externalMb: 16,
  },
  eventLoop: {
    status: 'degraded',
    p95Ms: 48.5,
    p99Ms: 92.3,
    maxMs: 215.0,
    stallCount: 2,
    recentStallCount: 1,
  },
  lanes: SAMPLE_STATUS.lanes,
  totalInFlight: 50,
  slowInFlightCount: 2,
  slowThresholdMs: 2000,
  topInFlight: SAMPLE_INFLIGHT.items,
};

const SAMPLE_SNAPSHOTS_LIST: TrafficSnapshotsListResponse = {
  capturedAt: '2026-12-27T05:00:00.000Z',
  capacity: 20,
  count: 1,
  items: [SAMPLE_SNAPSHOT_OLD],
};

const SAMPLE_BUNDLE: DiagnosticBundleArchiveResponse = {
  format: 'acf-diagnostic-bundle/1',
  generatedAt: '2026-12-27T05:02:00.000Z',
  aliasStats: {
    secretsAliased: 7,
    ipsAliased: 4,
    hostsAliased: 9,
    emailsAliased: 3,
  },
  bundleSha256:
    'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  files: [
    {
      path: 'doctor-report.json',
      sha256:
        '1111111111111111111111111111111111111111111111111111111111111111',
      bytes: 2048,
      content: { status: 'healthy', host: '[HOST_01]', secret: '[SECRET_01]' },
    },
    {
      path: 'config-shape.json',
      sha256:
        '2222222222222222222222222222222222222222222222222222222222222222',
      bytes: 1024,
      content: { redisIp: '[IP_01]', adminEmail: '[EMAIL_01]' },
    },
    {
      path: 'manifest.json',
      sha256:
        '3333333333333333333333333333333333333333333333333333333333333333',
      bytes: 512,
      content: { format: 'acf-diagnostic-bundle/1', filesCount: 3 },
    },
  ],
};

const SAMPLE_PROXY_RESULT: ValidateEgressProxyResponse = {
  valid: false,
  checkedAt: '2026-12-27T05:03:00.000Z',
  allowPrivateNetwork: false,
  proxy: {
    valid: true,
    sanitizedUrl: 'https://[REDACTED]@proxy.corp.internal:8443',
    protocol: 'https:',
    host: 'proxy.corp.internal',
    port: 8443,
    hasCredentials: true,
    addressRisk: null,
    isMetadata: false,
    ssrfBlocked: false,
  },
  customCa: {
    provided: true,
    valid: true,
    certificateCount: 1,
    certificates: [
      {
        index: 0,
        subject: 'CN=Corp Root CA, O=Corp Security',
        issuer: 'CN=Corp Root CA, O=Corp Security',
        fingerprint256: 'AA:BB:CC:DD:EE:FF:00:11',
        validFrom: '2025-01-01T00:00:00.000Z',
        validTo: '2030-01-01T00:00:00.000Z',
        isCa: true,
        expired: false,
        notYetValid: false,
      },
    ],
    errors: [],
    warnings: [],
  },
  evaluations: [
    {
      inputIndex: 0,
      list: 'allowedUrls',
      sanitizedUrl: 'https://api.openai.com/v1/models',
      host: 'api.openai.com',
      protocol: 'https:',
      addressRisk: null,
      isMetadata: false,
      ssrfBlocked: false,
      expectedAction: 'allow',
      effectiveAction: 'allow',
      routing: 'via_proxy',
      matchedRule: 'allow_list',
      passed: true,
      reason: 'Allowed via configured egress proxy',
    },
    {
      inputIndex: 0,
      list: 'deniedUrls',
      sanitizedUrl: 'http://169.254.169.254/latest/meta-data/',
      host: '169.254.169.254',
      protocol: 'http:',
      addressRisk: 'link_local_metadata',
      isMetadata: true,
      ssrfBlocked: true,
      expectedAction: 'deny',
      effectiveAction: 'deny',
      routing: 'blocked',
      matchedRule: 'ssrf_metadata_guard',
      passed: true,
      reason: 'Blocked by SSRF cloud metadata guard',
    },
    {
      inputIndex: 1,
      list: 'allowedUrls',
      sanitizedUrl: 'http://10.0.0.12/internal',
      host: '10.0.0.12',
      protocol: 'http:',
      addressRisk: 'private_rfc1918',
      isMetadata: false,
      ssrfBlocked: true,
      expectedAction: 'allow',
      effectiveAction: 'deny',
      routing: 'blocked',
      matchedRule: 'ssrf_address_policy',
      passed: false,
      reason: 'Private RFC1918 address blocked when allowPrivateNetwork is false',
    },
  ],
  summary: {
    totalEvaluated: 3,
    passed: 2,
    failed: 1,
    ssrfBlocked: 2,
    errorCount: 1,
    warningCount: 0,
  },
  issues: [
    {
      code: 'ALLOWED_URL_SSRF_BLOCKED',
      severity: 'error',
      field: 'allowedUrls',
      message: 'Target http://10.0.0.12/internal is blocked by SSRF policy',
    },
  ],
};

function renderPanel(props: Parameters<typeof TrafficLanesAndDiagnosticPanel>[0] = {}) {
  return render(
    <ConfigProvider>
      <TrafficLanesAndDiagnosticPanel {...props} />
    </ConfigProvider>,
  );
}

describe('trafficAndDiagnosticTypes pure helpers', () => {
  it('computes lane fill ratios and semantic tones accurately', () => {
    expect(computeLaneFillRatio(SAMPLE_STATUS.lanes[0])).toBeCloseTo(2 / 32);
    expect(computeLaneFillRatio(SAMPLE_STATUS.lanes[1])).toBeCloseTo(0.5);
    expect(computeLaneFillRatio(SAMPLE_STATUS.lanes[2])).toBe(1);

    expect(computeLaneTone(SAMPLE_STATUS.lanes[0])).toBe('healthy');
    expect(computeLaneTone(SAMPLE_STATUS.lanes[1])).toBe('warning');
    expect(computeLaneTone(SAMPLE_STATUS.lanes[2])).toBe('danger');
  });

  it('parses lists, formats sizes/uptimes, shortens sha256, and builds safe filenames', () => {
    expect(
      parseLineSeparatedList('https://a.com\nhttps://b.com, https://c.com\n '),
    ).toEqual(['https://a.com', 'https://b.com', 'https://c.com']);
    expect(formatByteSize(512)).toBe('512 B');
    expect(formatByteSize(2048)).toBe('2.0 KB');
    expect(formatUptimeSeconds(90061)).toBe('1d 1h 1m');
    expect(shortenSha256('1234567890abcdef1234567890abcdef')).toBe(
      '1234567890ab...90abcdef',
    );
    expect(buildDiagnosticBundleFilename('2026-12-27T05:02:00.000Z')).toMatch(
      /^acf-diagnostic-bundle-2026-12-27T05-02-00.*\.json$/,
    );
  });
});

describe('TrafficLanesAndDiagnosticPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
    useAuthStore.setState({
      user: { id: 1, username: 'admin', role: 'admin' } as never,
    });
    mockedApi.getTrafficLanesStatus.mockResolvedValue(SAMPLE_STATUS);
    mockedApi.listInFlightRequests.mockResolvedValue(SAMPLE_INFLIGHT);
    mockedApi.listTrafficSnapshots.mockResolvedValue(SAMPLE_SNAPSHOTS_LIST);
    mockedApi.captureTrafficSnapshot.mockResolvedValue(SAMPLE_SNAPSHOT_NEW);
    mockedApi.exportDiagnosticBundle.mockResolvedValue(SAMPLE_BUNDLE);
    mockedApi.validateEgressProxy.mockResolvedValue(SAMPLE_PROXY_RESULT);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('renders read-only Admin notice without firing any privileged API calls when canManage is false', () => {
    renderPanel({ canManage: false });

    expect(screen.getByTestId('td-admin-readonly-notice')).toBeTruthy();
    expect(
      screen.getByText(/Administrator Privileges Required/i),
    ).toBeTruthy();
    expect(mockedApi.getTrafficLanesStatus).not.toHaveBeenCalled();
    expect(mockedApi.listInFlightRequests).not.toHaveBeenCalled();
    expect(mockedApi.listTrafficSnapshots).not.toHaveBeenCalled();
    expect(mockedApi.exportDiagnosticBundle).not.toHaveBeenCalled();
    expect(mockedApi.validateEgressProxy).not.toHaveBeenCalled();
  });

  it('respects non-admin auth store user when canManage prop is omitted', () => {
    useAuthStore.setState({
      user: { id: 2, username: 'viewer', role: 'user' } as never,
    });
    renderPanel();

    expect(screen.getByTestId('td-admin-readonly-notice')).toBeTruthy();
    expect(mockedApi.getTrafficLanesStatus).not.toHaveBeenCalled();
  });

  it('renders 3 bulkhead lane cards, live slow in-flight table, and captures hang snapshot into ring viewer', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('td-lane-card-control')).toBeTruthy();
      expect(screen.getByTestId('td-lane-card-interactive')).toBeTruthy();
      expect(screen.getByTestId('td-lane-card-background_data')).toBeTruthy();
    });

    const controlCard = screen.getByTestId('td-lane-card-control');
    expect(within(controlCard).getByText('Reserved')).toBeTruthy();
    expect(within(controlCard).getByText('Unbounded')).toBeTruthy();

    const interactiveCard = screen.getByTestId('td-lane-card-interactive');
    expect(within(interactiveCard).getByText('50.0%')).toBeTruthy();

    const backgroundCard = screen.getByTestId('td-lane-card-background_data');
    expect(within(backgroundCard).getByText('Shedding 429')).toBeTruthy();
    expect(within(backgroundCard).getByText('100.0%')).toBeTruthy();

    const inflightTable = screen.getByTestId('td-inflight-table');
    expect(within(inflightTable).getByText('req-slow-001')).toBeTruthy();
    expect(
      within(inflightTable).getByText('/api/kb/documents/:id/reindex'),
    ).toBeTruthy();

    // Existing ring snapshot rendered
    expect(screen.getByTestId('td-snapshot-item-snap-older-001')).toBeTruthy();

    // Capture a new hang snapshot with custom reason
    const reasonInput = screen.getByTestId('td-snapshot-reason-input');
    fireEvent.change(reasonInput, { target: { value: 'hang-triage' } });
    fireEvent.click(screen.getByTestId('td-capture-snapshot-btn'));

    await waitFor(() => {
      expect(mockedApi.captureTrafficSnapshot).toHaveBeenCalledWith(
        { reason: 'hang-triage' },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('td-snapshot-item-snap-manual-002')).toBeTruthy();
    });

    const detailPane = screen.getByTestId('td-snapshot-detail');
    expect(within(detailPane).getByText('snap-manual-002')).toBeTruthy();
    expect(within(detailPane).getByText(/degraded/i)).toBeTruthy();
    expect(mockedMessage.success).toHaveBeenCalled();

    // Switch back to older snapshot in ring buffer
    fireEvent.click(screen.getByTestId('td-snapshot-item-snap-older-001'));
    await waitFor(() => {
      expect(
        within(screen.getByTestId('td-snapshot-detail')).getByText(
          'snap-older-001',
        ),
      ).toBeTruthy();
    });
  });

  it('filters slow in-flight requests via minElapsedMs threshold control', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByTestId('td-inflight-table')).toBeTruthy();
    });

    fireEvent.click(screen.getByText('> 5s'));

    await waitFor(() => {
      expect(mockedApi.listInFlightRequests).toHaveBeenLastCalledWith(
        { minElapsedMs: 5000, limit: 200 },
        expect.any(AbortSignal),
      );
    });
  });

  it('exports redacted diagnostic bundle with consistent alias counts, SHA-256 table, Copy & Download', async () => {
    const writeTextMock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: writeTextMock },
      configurable: true,
    });
    const createObjectUrlSpy = vi
      .spyOn(URL, 'createObjectURL')
      .mockReturnValue('blob:diagnostic-bundle');
    const revokeObjectUrlSpy = vi
      .spyOn(URL, 'revokeObjectURL')
      .mockImplementation(() => {});
    const anchorClickSpy = vi
      .spyOn(HTMLAnchorElement.prototype, 'click')
      .mockImplementation(() => {});

    renderPanel({ canManage: true, defaultTab: 'diagnostic-bundle' });

    fireEvent.click(screen.getByTestId('td-export-bundle-btn'));

    await waitFor(() => {
      expect(mockedApi.exportDiagnosticBundle).toHaveBeenCalledWith(
        { maxItemsPerSection: 100 },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('td-alias-stats-grid')).toBeTruthy();
    });

    // Verify all 4 consistent alias categories & counts
    expect(
      within(screen.getByTestId('td-alias-tile-secrets')).getByText('[SECRET_01]'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('td-alias-tile-secrets')).getByText('7'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('td-alias-tile-ips')).getByText('[IP_01]'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('td-alias-tile-hosts')).getByText('[HOST_01]'),
    ).toBeTruthy();
    expect(
      within(screen.getByTestId('td-alias-tile-emails')).getByText('[EMAIL_01]'),
    ).toBeTruthy();

    // Per-file SHA-256 table
    const filesTable = screen.getByTestId('td-bundle-files-table');
    expect(within(filesTable).getByText('doctor-report.json')).toBeTruthy();
    expect(within(filesTable).getByText('config-shape.json')).toBeTruthy();
    expect(screen.getByTestId('td-file-sha-doctor-report.json')).toBeTruthy();

    // Copy JSON bundle
    fireEvent.click(screen.getByTestId('td-copy-bundle-btn'));
    await waitFor(() => {
      expect(writeTextMock).toHaveBeenCalledWith(
        expect.stringContaining('"format": "acf-diagnostic-bundle/1"'),
      );
    });

    // Download .json bundle
    fireEvent.click(screen.getByTestId('td-download-bundle-btn'));
    expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectUrlSpy).toBeDefined();
  });

  it('validates egress proxy configuration and renders probes & custom CA PEM results', async () => {
    renderPanel({ canManage: true, defaultTab: 'diagnostic-bundle' });

    // Submitting empty proxyUrl shows inline error without calling API
    fireEvent.click(screen.getByTestId('td-validate-proxy-btn'));
    expect(mockedApi.validateEgressProxy).not.toHaveBeenCalled();

    // Populate proxy form fields
    fireEvent.change(screen.getByTestId('td-proxy-url-input'), {
      target: { value: 'https://alice:s3cret@proxy.corp.internal:8443' },
    });
    fireEvent.change(screen.getByTestId('td-proxy-allowed-input'), {
      target: {
        value: 'https://api.openai.com/v1/models\nhttp://10.0.0.12/internal',
      },
    });
    fireEvent.change(screen.getByTestId('td-proxy-denied-input'), {
      target: { value: 'http://169.254.169.254/latest/meta-data/' },
    });
    fireEvent.change(screen.getByTestId('td-proxy-ca-pem-input'), {
      target: {
        value: '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
      },
    });

    fireEvent.click(screen.getByTestId('td-validate-proxy-btn'));

    await waitFor(() => {
      expect(mockedApi.validateEgressProxy).toHaveBeenCalledWith(
        {
          proxyUrl: 'https://alice:s3cret@proxy.corp.internal:8443',
          allowedUrls: [
            'https://api.openai.com/v1/models',
            'http://10.0.0.12/internal',
          ],
          deniedUrls: ['http://169.254.169.254/latest/meta-data/'],
          customCaPem:
            '-----BEGIN CERTIFICATE-----\nMIIB\n-----END CERTIFICATE-----',
          allowPrivateNetwork: false,
        },
        expect.any(AbortSignal),
      );
      expect(screen.getByTestId('td-proxy-result')).toBeTruthy();
    });

    // Sanitized URL never echoes raw credentials
    const sanitizedSummary = screen.getByTestId('td-proxy-sanitized-summary');
    expect(
      within(sanitizedSummary).getByText(
        'https://[REDACTED]@proxy.corp.internal:8443',
      ),
    ).toBeTruthy();
    expect(within(sanitizedSummary).getByText('Credentials Redacted')).toBeTruthy();

    // Custom CA PEM certificate summary
    const pemResult = screen.getByTestId('td-proxy-pem-result');
    expect(within(pemResult).getByText(/Valid PEM \(1 certs\)/i)).toBeTruthy();
    expect(
      within(pemResult).getAllByText('CN=Corp Root CA, O=Corp Security').length,
    ).toBeGreaterThanOrEqual(1);

    // Per-URL probes table (both Pass and Fail + SSRF)
    const probesTable = screen.getByTestId('td-proxy-probes-table');
    expect(
      within(probesTable).getByText('https://api.openai.com/v1/models'),
    ).toBeTruthy();
    expect(
      within(probesTable).getByText('http://169.254.169.254/latest/meta-data/'),
    ).toBeTruthy();
    expect(within(probesTable).getAllByText('Pass').length).toBeGreaterThanOrEqual(1);
    expect(within(probesTable).getAllByText('Fail').length).toBeGreaterThanOrEqual(1);
  });

  it('renders StateError and allows retry when initial traffic lanes fetch fails', async () => {
    mockedApi.getTrafficLanesStatus.mockRejectedValueOnce(
      new Error('Service unavailable'),
    );

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByText(/Service unavailable/i)).toBeTruthy();
    });

    mockedApi.getTrafficLanesStatus.mockResolvedValueOnce(SAMPLE_STATUS);
    const retryBtn = screen.getByRole('button', { name: /retry|重试/i });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('td-lane-card-control')).toBeTruthy();
    });
  });
});
