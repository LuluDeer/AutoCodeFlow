// @vitest-environment jsdom
import { ConfigProvider, theme as antdTheme } from 'antd';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import WebhookOutboxPanelDefault, { WebhookOutboxPanel } from './WebhookOutboxPanel';
import {
  deriveSloTone,
  formatSuccessRatePct,
  isDeliveryReplayable,
  parseJsonObjectInput,
  shortSha256,
  sloWindowToHours,
  type WebhookOutboxDeliveryListResponse,
  type WebhookOutboxDeliveryView,
  type WebhookOutboxSloResponse,
} from './webhookOutboxTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

vi.mock('../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedGet = vi.mocked(client.get);
const mockedPost = vi.mocked(client.post);
const mockedToastSuccess = vi.mocked(message.success);
const mockedToastWarning = vi.mocked(message.warning);

const DELIVERY_DLQ_ID = '11111111-1111-4111-8111-111111111111';
const DELIVERY_DELIVERED_ID = '22222222-2222-4222-8222-222222222222';
const DELIVERY_CIRCUIT_ID = '33333333-3333-4333-8333-333333333333';
const SAMPLE_SHA256 =
  '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08';

function stubBrowserApis() {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(() => false),
    })),
  });
  if (typeof window.ResizeObserver === 'undefined') {
    window.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
}

function renderWithTheme(ui: React.ReactElement, dark = false) {
  return render(
    <ConfigProvider
      theme={{
        algorithm: dark ? antdTheme.darkAlgorithm : antdTheme.defaultAlgorithm,
      }}
    >
      {ui}
    </ConfigProvider>,
  );
}

function makeSloResponse(
  overrides: Partial<WebhookOutboxSloResponse> = {},
): WebhookOutboxSloResponse {
  return {
    windowHours: 24,
    windowStart: '2026-12-26T04:00:00.000Z',
    windowEnd: '2026-12-27T04:00:00.000Z',
    slo: {
      windowHours: 24,
      total: 200,
      delivered: 194,
      failedOrDlq: 6,
      pending: 2,
      retrying: 1,
      circuitOpen: 2,
      successRatePct: 97.0,
      p50LatencyMs: 145,
      p95LatencyMs: 1850,
      dlqDepth: 3,
      sloTargetPct: 99.0,
      sloBreached: true,
    },
    openBreakersCount: 1,
    halfOpenBreakersCount: 1,
    circuits: [
      {
        endpointKey: 'team/billing:v1',
        targetUrl: 'https://hooks.example.com/billing',
        state: 'open',
        effectiveState: 'open',
        consecutiveFailures: 5,
        failureThreshold: 5,
        openedAt: '2026-12-27T03:50:00.000Z',
        cooldownUntil: '2026-12-27T04:05:00.000Z',
        cooldownRemainingMs: 185000,
        lastError: 'HTTP 503 Service Unavailable',
        hasSigningSecret: true,
        signingSecretPrefix: 'whsec_ab***',
        updatedAt: '2026-12-27T03:55:00.000Z',
      },
      {
        endpointKey: 'ops-alerts',
        targetUrl: 'https://hooks.example.com/ops',
        state: 'open',
        effectiveState: 'half_open',
        consecutiveFailures: 3,
        failureThreshold: 3,
        openedAt: '2026-12-27T03:30:00.000Z',
        cooldownUntil: '2026-12-27T03:45:00.000Z',
        cooldownRemainingMs: 0,
        lastError: 'ETIMEDOUT upstream connect',
        hasSigningSecret: false,
        signingSecretPrefix: null,
        updatedAt: '2026-12-27T03:46:00.000Z',
      },
      {
        endpointKey: 'audit-sink',
        targetUrl: 'https://hooks.example.com/audit',
        state: 'closed',
        effectiveState: 'closed',
        consecutiveFailures: 0,
        failureThreshold: 5,
        openedAt: null,
        cooldownUntil: null,
        cooldownRemainingMs: 0,
        lastError: null,
        hasSigningSecret: false,
        signingSecretPrefix: null,
        updatedAt: '2026-12-27T03:58:00.000Z',
      },
    ],
    ...overrides,
  };
}

function makeDelivery(
  overrides: Partial<WebhookOutboxDeliveryView> = {},
): WebhookOutboxDeliveryView {
  return {
    id: DELIVERY_DLQ_ID,
    endpointKey: 'team/billing:v1',
    targetUrl: 'https://hooks.example.com/billing',
    eventType: 'invoice.payment_failed',
    payloadPreview: {
      invoiceId: 'inv_9001',
      apiKey: '***',
      amountCents: 4900,
    },
    payloadSha256: SAMPLE_SHA256,
    status: 'dead_letter',
    attemptCount: 5,
    maxAttempts: 5,
    nextAttemptAt: null,
    lastHttpStatus: 503,
    lastLatencyMs: 2100,
    lastError: 'HTTP 503 upstream gateway timeout',
    hasSigningSecret: true,
    signingSecretPrefix: 'whsec_ab***',
    createdBy: 1,
    deliveredAt: null,
    createdAt: '2026-12-27T03:10:00.000Z',
    updatedAt: '2026-12-27T03:50:00.000Z',
    ...overrides,
  };
}

function makeDeliveryList(
  items: WebhookOutboxDeliveryView[],
): WebhookOutboxDeliveryListResponse {
  return {
    items,
    total: items.length,
    limit: 50,
  };
}

beforeAll(() => {
  stubBrowserApis();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await setLanguage('en');
});

afterEach(() => {
  cleanup();
});

describe('webhookOutboxTypes pure helpers', () => {
  it('maps SLO windows, replay eligibility, SHA truncation, and JSON parsing', () => {
    expect(sloWindowToHours('24h')).toBe(24);
    expect(sloWindowToHours('7d')).toBe(168);
    expect(isDeliveryReplayable('dead_letter')).toBe(true);
    expect(isDeliveryReplayable('circuit_open')).toBe(true);
    expect(isDeliveryReplayable('delivered')).toBe(false);
    expect(isDeliveryReplayable('pending')).toBe(false);
    expect(isDeliveryReplayable('retrying')).toBe(false);
    expect(formatSuccessRatePct(99.456)).toBe('99.46%');
    expect(formatSuccessRatePct(null)).toBe('—');
    expect(shortSha256(SAMPLE_SHA256)).toBe('9f86d081884c…f00a08');
    expect(parseJsonObjectInput('{"ok":true}')).toEqual({ ok: true, value: { ok: true } });
    expect(parseJsonObjectInput('[1,2]')).toEqual({ ok: false, error: 'not_object' });
    expect(parseJsonObjectInput('{bad')).toEqual({ ok: false, error: 'invalid_json' });
    expect(
      deriveSloTone(makeSloResponse().slo),
    ).toBe('danger');
  });

  it('exports both named and default component for React.lazy compatibility', () => {
    expect(WebhookOutboxPanelDefault).toBe(WebhookOutboxPanel);
  });
});

describe('WebhookOutboxPanel', () => {
  function setupDefaultMocks() {
    const slo24 = makeSloResponse();
    const slo7d = makeSloResponse({
      windowHours: 168,
      slo: {
        ...slo24.slo,
        windowHours: 168,
        total: 1400,
        delivered: 1396,
        failedOrDlq: 4,
        successRatePct: 99.71,
        sloBreached: false,
        dlqDepth: 1,
        p50LatencyMs: 110,
        p95LatencyMs: 620,
      },
      openBreakersCount: 0,
      halfOpenBreakersCount: 0,
    });
    const deliveries = makeDeliveryList([
      makeDelivery(),
      makeDelivery({
        id: DELIVERY_CIRCUIT_ID,
        endpointKey: 'team/billing:v1',
        eventType: 'invoice.retry_notice',
        status: 'circuit_open',
        attemptCount: 0,
        lastHttpStatus: null,
        lastLatencyMs: null,
      }),
      makeDelivery({
        id: DELIVERY_DELIVERED_ID,
        endpointKey: 'audit-sink',
        targetUrl: 'https://hooks.example.com/audit',
        eventType: 'audit.exported',
        status: 'delivered',
        attemptCount: 1,
        lastHttpStatus: 200,
        lastLatencyMs: 120,
        lastError: null,
        deliveredAt: '2026-12-27T03:55:00.000Z',
      }),
    ]);

    mockedGet.mockImplementation(async (url: string, config?: { params?: unknown }) => {
      const params = (config?.params ?? {}) as Record<string, unknown>;
      if (url === '/webhook-outbox/slo') {
        return params.windowHours === 168 ? slo7d : slo24;
      }
      if (url === '/webhook-outbox/deliveries') {
        const status = params.status;
        const endpointKey = params.endpointKey;
        const filtered = deliveries.items.filter((item) => {
          if (status && item.status !== status) return false;
          if (endpointKey && item.endpointKey !== endpointKey) return false;
          return true;
        });
        return makeDeliveryList(filtered);
      }
      throw new Error(`Unexpected GET ${url}`);
    });
  }

  it('renders 4 KPI cards with SLO breach badge, switches 24h -> 7d, and renders dark theme', async () => {
    setupDefaultMocks();
    renderWithTheme(<WebhookOutboxPanel canManage />, true);

    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-slo-breach-badge')).toBeTruthy();
    });

    expect(screen.getByTestId('webhook-outbox-kpi-success-rate').textContent).toContain('97.00%');
    expect(screen.getByTestId('webhook-outbox-kpi-latency').textContent).toContain('P50 145ms');
    expect(screen.getByTestId('webhook-outbox-kpi-dlq').textContent).toContain('3');
    expect(screen.getByTestId('webhook-outbox-kpi-breakers').textContent).toContain('1');
    expect(screen.getByTestId('webhook-outbox-kpi-breakers').textContent).toContain('1 Half-Open');

    // Switch window to 7d (windowHours=168)
    fireEvent.click(screen.getByText('7d'));

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        '/webhook-outbox/slo',
        expect.objectContaining({ params: { windowHours: 168 } }),
      );
      expect(screen.getByTestId('webhook-outbox-slo-healthy-badge')).toBeTruthy();
    });
    expect(screen.getByTestId('webhook-outbox-kpi-success-rate').textContent).toContain('99.71%');
  });

  it('displays per-endpoint circuits and resets breaker via Popconfirm with URL-encoded endpointKey', async () => {
    setupDefaultMocks();
    mockedPost.mockResolvedValueOnce({
      circuit: {
        ...makeSloResponse().circuits[0],
        state: 'closed',
        effectiveState: 'closed',
        consecutiveFailures: 0,
        cooldownRemainingMs: 0,
      },
      previousState: 'open',
    });

    renderWithTheme(<WebhookOutboxPanel canManage />);

    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-circuit-team/billing:v1')).toBeTruthy();
    });

    const openCard = screen.getByTestId('webhook-outbox-circuit-team/billing:v1');
    expect(openCard.textContent).toContain('5 / 5');
    expect(openCard.textContent).toContain('whsec_ab***');
    expect(openCard.textContent).toContain('HTTP 503 Service Unavailable');

    // Healthy closed breaker button should be disabled
    const closedResetBtn = screen.getByTestId(
      'webhook-outbox-reset-breaker-audit-sink',
    ) as HTMLButtonElement;
    expect(closedResetBtn.disabled).toBe(true);

    // Open breaker reset via Popconfirm
    fireEvent.click(screen.getByTestId('webhook-outbox-reset-breaker-team/billing:v1'));

    const confirmBtn = await screen.findByRole('button', { name: 'Reset Breaker' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        '/webhook-outbox/circuits/team%2Fbilling%3Av1/reset',
        {},
      );
      expect(mockedToastSuccess).toHaveBeenCalled();
    });
  });

  it('filters deliveries, opens SHA-256 + sanitized preview inspector, and runs single + bulk replay', async () => {
    setupDefaultMocks();
    mockedPost.mockImplementation(async (url: string) => {
      if (url === `/webhook-outbox/deliveries/${DELIVERY_DLQ_ID}/replay`) {
        return {
          delivery: makeDelivery({ status: 'pending', attemptCount: 0 }),
          previousStatus: 'dead_letter',
        };
      }
      if (url === '/webhook-outbox/deliveries/bulk-replay') {
        return {
          replayedCount: 3,
          replayedIds: [DELIVERY_DLQ_ID],
          maxBatchLimit: 50,
        };
      }
      throw new Error(`Unexpected POST ${url}`);
    });

    renderWithTheme(<WebhookOutboxPanel canManage />);

    await waitFor(() => {
      expect(screen.getByTestId(`webhook-outbox-inspect-${DELIVERY_DLQ_ID}`)).toBeTruthy();
    });

    // Delivered row cannot be replayed; DLQ and circuit_open rows can
    expect(
      (screen.getByTestId(`webhook-outbox-replay-${DELIVERY_DELIVERED_ID}`) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId(`webhook-outbox-replay-${DELIVERY_DLQ_ID}`) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
    expect(
      (screen.getByTestId(`webhook-outbox-replay-${DELIVERY_CIRCUIT_ID}`) as HTMLButtonElement)
        .disabled,
    ).toBe(false);

    // Inspect payload drawer
    fireEvent.click(screen.getByTestId(`webhook-outbox-inspect-${DELIVERY_DLQ_ID}`));
    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-inspector-sha256').textContent).toBe(
        SAMPLE_SHA256,
      );
    });
    expect(screen.getByTestId('webhook-outbox-inspector-payload').textContent).toContain(
      '"invoiceId": "inv_9001"',
    );
    expect(screen.getByTestId('webhook-outbox-inspector-payload').textContent).toContain(
      '"apiKey": "***"',
    );

    // Trigger single replay from row
    fireEvent.click(screen.getByTestId(`webhook-outbox-replay-${DELIVERY_DLQ_ID}`));
    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith(
        `/webhook-outbox/deliveries/${DELIVERY_DLQ_ID}/replay`,
        {},
      );
    });

    // Filter by dead_letter + endpointKey
    fireEvent.click(screen.getByTestId('webhook-outbox-status-dead_letter'));
    fireEvent.change(screen.getByTestId('webhook-outbox-endpoint-filter'), {
      target: { value: 'team/billing:v1' },
    });

    await waitFor(() => {
      expect(mockedGet).toHaveBeenCalledWith(
        '/webhook-outbox/deliveries',
        expect.objectContaining({
          params: expect.objectContaining({
            status: 'dead_letter',
            endpointKey: 'team/billing:v1',
          }),
        }),
      );
    });

    // Bulk replay DLQ via Popconfirm
    fireEvent.click(screen.getByTestId('webhook-outbox-bulk-replay-btn'));
    const confirmBulkBtn = await screen.findByRole('button', { name: 'Replay DLQ' });
    fireEvent.click(confirmBulkBtn);

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith('/webhook-outbox/deliveries/bulk-replay', {
        endpointKey: 'team/billing:v1',
        limit: 50,
      });
    });
  });

  it('validates and submits Enqueue Test Delivery modal (including circuit_open warning)', async () => {
    setupDefaultMocks();
    mockedPost.mockResolvedValueOnce({
      delivery: makeDelivery({ id: '44444444-4444-4444-8444-444444444444', status: 'circuit_open' }),
      circuitState: 'open',
      enqueuedAsCircuitOpen: true,
    });

    renderWithTheme(<WebhookOutboxPanel canManage />);

    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-enqueue-btn')).toBeTruthy();
    });

    fireEvent.click(screen.getByTestId('webhook-outbox-enqueue-btn'));
    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-enqueue-modal')).toBeTruthy();
    });

    // Invalid JSON shows inline error and does not call POST
    fireEvent.change(screen.getByTestId('webhook-outbox-enqueue-payload'), {
      target: { value: '{not-valid-json' },
    });
    fireEvent.click(screen.getByTestId('webhook-outbox-enqueue-submit-btn'));

    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-enqueue-error').textContent).toContain(
        'Payload is not valid JSON',
      );
    });
    expect(mockedPost).not.toHaveBeenCalled();

    // Valid inputs submit cleanly
    fireEvent.change(screen.getByTestId('webhook-outbox-enqueue-endpoint-key'), {
      target: { value: 'billing-test' },
    });
    fireEvent.change(screen.getByTestId('webhook-outbox-enqueue-target-url'), {
      target: { value: 'https://hooks.example.com/ping' },
    });
    fireEvent.change(screen.getByTestId('webhook-outbox-enqueue-event-type'), {
      target: { value: 'webhook.smoke' },
    });
    fireEvent.change(screen.getByTestId('webhook-outbox-enqueue-payload'), {
      target: { value: '{"ping":true,"seq":7}' },
    });

    fireEvent.click(screen.getByTestId('webhook-outbox-enqueue-submit-btn'));

    await waitFor(() => {
      expect(mockedPost).toHaveBeenCalledWith('/webhook-outbox/enqueue', {
        endpointKey: 'billing-test',
        targetUrl: 'https://hooks.example.com/ping',
        eventType: 'webhook.smoke',
        payload: { ping: true, seq: 7 },
        maxAttempts: 5,
        failureThreshold: 5,
      });
      expect(mockedToastWarning).toHaveBeenCalled();
    });
  });

  it('strictly disables all ADMIN mutations and skips /deliveries fetch when canManage is false', async () => {
    setupDefaultMocks();
    await setLanguage('zh');
    renderWithTheme(<WebhookOutboxPanel canManage={false} />);

    await waitFor(() => {
      expect(screen.getByTestId('webhook-outbox-slo-grid')).toBeTruthy();
      expect(screen.getByTestId('webhook-outbox-readonly-notice')).toBeTruthy();
    });

    // Must NOT call ADMIN-only GET /webhook-outbox/deliveries
    expect(mockedGet).toHaveBeenCalledWith(
      '/webhook-outbox/slo',
      expect.objectContaining({ params: { windowHours: 24 } }),
    );
    expect(mockedGet).not.toHaveBeenCalledWith(
      '/webhook-outbox/deliveries',
      expect.anything(),
    );

    // All ADMIN mutation buttons must be strictly disabled
    expect(
      (screen.getByTestId('webhook-outbox-enqueue-btn') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByTestId('webhook-outbox-bulk-replay-btn') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          'webhook-outbox-reset-breaker-team/billing:v1',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByTestId(
          'webhook-outbox-reset-breaker-ops-alerts',
        ) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});
