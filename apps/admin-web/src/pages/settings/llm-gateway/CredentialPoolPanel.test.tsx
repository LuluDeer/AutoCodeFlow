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

import * as poolApi from '../../../api/credentialPool';
import { setLanguage } from '../../../i18n';
import { useAuthStore } from '../../../store/auth';
import { message } from '../../../utils/toast';
import CredentialPoolPanel from './CredentialPoolPanel';
import {
  clampMeterScaleX,
  formatCompactCount,
  formatMicroUsd,
  groupKeysByProvider,
  isValidBaseUrlOverride,
  looksLikeMaskedApiKey,
  microUsdToUsd,
  usdToMicroUsd,
  utilizationTone,
  validatePoolKeyDraft,
  type ListPoolKeysResponseDto,
  type LlmPoolKeyViewDto,
  type SimulatePoolRouteResponseDto,
} from './credentialPoolTypes';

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

vi.mock('../../../api/credentialPool', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../api/credentialPool')>();
  return {
    ...actual,
    listPoolKeys: vi.fn(),
    createPoolKey: vi.fn(),
    updatePoolKey: vi.fn(),
    deletePoolKey: vi.fn(),
    resetPoolKeyCircuit: vi.fn(),
    simulatePoolRoute: vi.fn(),
  };
});

vi.mock('../../../utils/toast', () => ({
  message: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
  },
}));

const mockedApi = vi.mocked(poolApi, true);
const mockedMessage = vi.mocked(message, true);

const KEY_OPENAI_PRIMARY: LlmPoolKeyViewDto = {
  id: '11111111-1111-4111-8111-111111111111',
  providerId: 'openai',
  label: 'OpenAI Enterprise Primary',
  accountTier: 'enterprise',
  keyMask: 'sk-***9a2f',
  keyFingerprint: 'a1b2c3d4e5f60708',
  keySha256Prefix: 'a1b2c3d4e5f60708',
  baseUrlOverride: null,
  weight: 200,
  priority: 1,
  rpmLimit: 100,
  tpmLimit: 200_000,
  dailyBudgetMicroUsd: 50_000_000,
  enabled: true,
  circuitState: 'closed',
  effectiveCircuitState: 'closed',
  inCooldown: false,
  cooldownUntil: null,
  consecutiveFailures: 0,
  lastErrorCode: null,
  lastUsedAt: '2026-12-27T05:50:00.000Z',
  rpmUsed: 75,
  tpmUsed: 120_000,
  rpmUtilizationPct: 75,
  tpmUtilizationPct: 60,
  dailySpentMicroUsd: 12_500_000,
  dailyBudgetUtilizationPct: 25,
  createdBy: 1,
  createdAt: '2026-12-20T00:00:00.000Z',
  updatedAt: '2026-12-27T05:50:00.000Z',
};

const KEY_OPENAI_TRIPPED: LlmPoolKeyViewDto = {
  id: '22222222-2222-4222-8222-222222222222',
  providerId: 'openai',
  label: 'OpenAI Pro Backup',
  accountTier: 'pro',
  keyMask: 'sk-***4c1e',
  keyFingerprint: '1122334455667788',
  keySha256Prefix: '1122334455667788',
  baseUrlOverride: 'https://proxy.example.com/v1',
  weight: 100,
  priority: 10,
  rpmLimit: 60,
  tpmLimit: 120_000,
  dailyBudgetMicroUsd: null,
  enabled: true,
  circuitState: 'open',
  effectiveCircuitState: 'open',
  inCooldown: true,
  cooldownUntil: '2026-12-27T06:15:00.000Z',
  consecutiveFailures: 4,
  lastErrorCode: 'HTTP_429',
  lastUsedAt: '2026-12-27T05:40:00.000Z',
  rpmUsed: 58,
  tpmUsed: 114_000,
  rpmUtilizationPct: 96.7,
  tpmUtilizationPct: 95,
  dailySpentMicroUsd: 3_000_000,
  dailyBudgetUtilizationPct: null,
  createdBy: 1,
  createdAt: '2026-12-21T00:00:00.000Z',
  updatedAt: '2026-12-27T05:40:00.000Z',
};

const KEY_ANTHROPIC_DISABLED: LlmPoolKeyViewDto = {
  id: '33333333-3333-4333-8333-333333333333',
  providerId: 'anthropic',
  label: 'Anthropic Standby Key',
  accountTier: 'standard',
  keyMask: 'sk-***7b0d',
  keyFingerprint: '9988776655443322',
  keySha256Prefix: '9988776655443322',
  baseUrlOverride: null,
  weight: 80,
  priority: 20,
  rpmLimit: 50,
  tpmLimit: 100_000,
  dailyBudgetMicroUsd: 20_000_000,
  enabled: false,
  circuitState: 'half_open',
  effectiveCircuitState: 'half_open',
  inCooldown: false,
  cooldownUntil: null,
  consecutiveFailures: 1,
  lastErrorCode: 'UPSTREAM_TIMEOUT',
  lastUsedAt: null,
  rpmUsed: 0,
  tpmUsed: 0,
  rpmUtilizationPct: 0,
  tpmUtilizationPct: 0,
  dailySpentMicroUsd: 0,
  dailyBudgetUtilizationPct: 0,
  createdBy: 1,
  createdAt: '2026-12-22T00:00:00.000Z',
  updatedAt: '2026-12-27T01:00:00.000Z',
};

const SAMPLE_LIST_RESPONSE: ListPoolKeysResponseDto = {
  items: [KEY_OPENAI_PRIMARY, KEY_OPENAI_TRIPPED, KEY_ANTHROPIC_DISABLED],
  providers: [
    {
      providerId: 'openai',
      totalKeys: 2,
      enabledKeys: 2,
      healthyKeys: 1,
      openCircuitKeys: 1,
      halfOpenKeys: 0,
      disabledKeys: 0,
      totalRpmLimit: 160,
      totalRpmUsed: 133,
      totalTpmLimit: 320_000,
      totalTpmUsed: 234_000,
      rpmUtilizationPct: 83.1,
      tpmUtilizationPct: 73.1,
      totalDailyBudgetMicroUsd: 50_000_000,
      totalDailySpentMicroUsd: 15_500_000,
    },
    {
      providerId: 'anthropic',
      totalKeys: 1,
      enabledKeys: 0,
      healthyKeys: 0,
      openCircuitKeys: 0,
      halfOpenKeys: 0,
      disabledKeys: 1,
      totalRpmLimit: 50,
      totalRpmUsed: 0,
      totalTpmLimit: 100_000,
      totalTpmUsed: 0,
      rpmUtilizationPct: 0,
      tpmUtilizationPct: 0,
      totalDailyBudgetMicroUsd: 20_000_000,
      totalDailySpentMicroUsd: 0,
    },
  ],
  summary: {
    totalProviders: 2,
    totalKeys: 3,
    enabledKeys: 2,
    healthyKeys: 1,
    openCircuitKeys: 1,
    halfOpenKeys: 0,
    disabledKeys: 1,
    totalRpmUsed: 133,
    totalRpmLimit: 210,
    totalTpmUsed: 234_000,
    totalTpmLimit: 420_000,
  },
  generatedAt: '2026-12-27T05:55:00.000Z',
};

const SAMPLE_SIM_RESPONSE: SimulatePoolRouteResponseDto = {
  providerId: 'openai',
  strategy: 'sticky_cache_affinity',
  stickyKeyHash: 'd9f8c7b6a5e4d3c2b1a0',
  estimatedTokens: 4000,
  selectedKey: {
    id: KEY_OPENAI_PRIMARY.id,
    providerId: 'openai',
    label: KEY_OPENAI_PRIMARY.label,
    accountTier: 'enterprise',
    keyMask: KEY_OPENAI_PRIMARY.keyMask,
    keyFingerprint: KEY_OPENAI_PRIMARY.keyFingerprint,
    baseUrlOverride: null,
    weight: 200,
    priority: 1,
    effectiveCircuitState: 'closed',
    rpmUsed: 75,
    rpmLimit: 100,
    tpmUsed: 120_000,
    tpmLimit: 200_000,
    utilizationScore: 0.675,
    rank: 1,
    selectionReason: 'Sticky hash pinned to healthy primary credential',
  },
  cacheAffinityPreserved: true,
  affinityPreferredKeyId: KEY_OPENAI_PRIMARY.id,
  fallbackOrder: [
    {
      id: '44444444-4444-4444-8444-444444444444',
      providerId: 'openai',
      label: 'OpenAI Secondary Warm',
      accountTier: 'standard',
      keyMask: 'sk-***8d90',
      keyFingerprint: 'fedcba9876543210',
      baseUrlOverride: null,
      weight: 100,
      priority: 5,
      effectiveCircuitState: 'closed',
      rpmUsed: 10,
      rpmLimit: 60,
      tpmUsed: 15_000,
      tpmLimit: 120_000,
      utilizationScore: 0.145,
      rank: 2,
      selectionReason: 'Next healthy fallback candidate by priority',
    },
  ],
  skippedKeys: [
    {
      id: KEY_OPENAI_TRIPPED.id,
      label: KEY_OPENAI_TRIPPED.label,
      keyMask: KEY_OPENAI_TRIPPED.keyMask,
      keyFingerprint: KEY_OPENAI_TRIPPED.keyFingerprint,
      accountTier: 'pro',
      reasonCode: 'excluded_or_down',
      reasonDetail: 'Excluded by simulatedDownKeyIds outage toggle',
      cooldownUntil: KEY_OPENAI_TRIPPED.cooldownUntil,
    },
  ],
  exhausted: false,
  decisionSummary:
    'Selected OpenAI Enterprise Primary (sk-***9a2f) with prompt-cache affinity preserved.',
  evaluatedAt: '2026-12-27T05:56:00.000Z',
};

function setAuthRole(role: 'ADMIN' | 'USER' | null) {
  useAuthStore.setState({
    user: role
      ? ({
          id: 1,
          username: role === 'ADMIN' ? 'admin' : 'member',
          role,
        } as never)
      : null,
  });
}

function renderPanel(props?: { canManage?: boolean; compact?: boolean }) {
  return render(
    <ConfigProvider theme={{ hashed: false }}>
      <CredentialPoolPanel {...props} />
    </ConfigProvider>,
  );
}

describe('credentialPoolTypes pure helpers', () => {
  it('clamps GPU scaleX values and selects utilization severity tones', () => {
    expect(clampMeterScaleX(-5)).toBe(0);
    expect(clampMeterScaleX(0)).toBe(0);
    expect(clampMeterScaleX(41.7)).toBe(0.417);
    expect(clampMeterScaleX(150)).toBe(1);
    expect(clampMeterScaleX(Number.NaN)).toBe(0);

    expect(utilizationTone(25)).toBe('ok');
    expect(utilizationTone(70)).toBe('warn');
    expect(utilizationTone(92)).toBe('danger');
  });

  it('detects masked API key placeholders and validates baseUrlOverride', () => {
    expect(looksLikeMaskedApiKey('sk-***9a2f')).toBe(true);
    expect(looksLikeMaskedApiKey('******')).toBe(true);
    expect(looksLikeMaskedApiKey('sk-••••••••1234')).toBe(true);
    expect(looksLikeMaskedApiKey('sk-live-real-api-key-99887766')).toBe(false);

    expect(isValidBaseUrlOverride('')).toBe(true);
    expect(isValidBaseUrlOverride('https://api.openai.com/v1')).toBe(true);
    expect(isValidBaseUrlOverride('https://user:pass@api.openai.com/v1')).toBe(
      false,
    );
    expect(isValidBaseUrlOverride('ftp://api.openai.com')).toBe(false);
  });

  it('converts micro-USD, formats compact counts, and validates drafts', () => {
    expect(usdToMicroUsd(12.5)).toBe(12_500_000);
    expect(microUsdToUsd(12_500_000)).toBe(12.5);
    expect(formatMicroUsd(12_500_000)).toBe('$12.50');
    expect(formatMicroUsd(2500)).toBe('$0.0025');
    expect(formatCompactCount(120_000)).toBe('120K');
    expect(formatCompactCount(1_500_000)).toBe('1.5M');

    expect(
      validatePoolKeyDraft({
        mode: 'create',
        providerId: 'openai',
        label: 'Primary',
        apiKey: 'sk-***9a2f',
        accountTier: 'enterprise',
        baseUrlOverride: '',
        weight: 100,
        priority: 10,
        rpmLimit: 60,
        tpmLimit: 120_000,
        dailyBudgetUsd: 50,
        enabled: true,
      }),
    ).toBe('apikey_masked_literal');

    expect(
      validatePoolKeyDraft({
        mode: 'edit',
        providerId: 'openai',
        label: 'Primary',
        apiKey: '',
        accountTier: 'enterprise',
        baseUrlOverride: '',
        weight: 100,
        priority: 10,
        rpmLimit: 60,
        tpmLimit: 120_000,
        dailyBudgetUsd: null,
        enabled: true,
      }),
    ).toBeNull();
  });

  it('groups keys by providerId and orders enabled + priority deterministically', () => {
    const groups = groupKeysByProvider(
      [KEY_OPENAI_TRIPPED, KEY_ANTHROPIC_DISABLED, KEY_OPENAI_PRIMARY],
      SAMPLE_LIST_RESPONSE.providers,
    );
    expect(groups.map((g) => g.providerId)).toEqual(['anthropic', 'openai']);
    expect(groups[1].keys.map((k) => k.id)).toEqual([
      KEY_OPENAI_PRIMARY.id,
      KEY_OPENAI_TRIPPED.id,
    ]);
  });
});

describe('CredentialPoolPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('zh');
    setAuthRole('ADMIN');
    mockedApi.listPoolKeys.mockResolvedValue(SAMPLE_LIST_RESPONSE);
    mockedApi.simulatePoolRoute.mockResolvedValue(SAMPLE_SIM_RESPONSE);
  });

  afterEach(() => {
    cleanup();
  });

  it('enforces strict !canManage ADMIN guard and issues ZERO API calls for non-ADMIN', async () => {
    setAuthRole('ADMIN');
    const { unmount } = renderPanel({ canManage: false });

    expect(screen.getByTestId('credential-pool-admin-guard')).toBeTruthy();
    expect(mockedApi.listPoolKeys).not.toHaveBeenCalled();
    expect(mockedApi.simulatePoolRoute).not.toHaveBeenCalled();
    expect(mockedApi.createPoolKey).not.toHaveBeenCalled();
    expect(mockedApi.updatePoolKey).not.toHaveBeenCalled();
    expect(mockedApi.deletePoolKey).not.toHaveBeenCalled();
    expect(mockedApi.resetPoolKeyCircuit).not.toHaveBeenCalled();
    unmount();

    // Also verify omitting canManage when store user is non-ADMIN issues zero API calls
    setAuthRole('USER');
    renderPanel();
    expect(screen.getByTestId('credential-pool-admin-guard')).toBeTruthy();
    expect(mockedApi.listPoolKeys).not.toHaveBeenCalled();
  });

  it('renders grouped provider pool cards, masked fingerprints, GPU scaleX meters, and circuit badges', async () => {
    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(mockedApi.listPoolKeys).toHaveBeenCalledTimes(1);
    });

    const openaiCard = await screen.findByTestId('provider-pool-card-openai');
    const anthropicCard = screen.getByTestId('provider-pool-card-anthropic');

    expect(within(openaiCard).getByText('OpenAI Enterprise Primary')).toBeTruthy();
    expect(within(openaiCard).getByTestId(`pool-key-mask-${KEY_OPENAI_PRIMARY.id}`).textContent).toContain(
      'sk-***9a2f',
    );
    expect(within(openaiCard).getByTestId(`pool-key-sha-${KEY_OPENAI_PRIMARY.id}`).textContent).toContain(
      'sha256:a1b2c3d4e5f60708',
    );
    expect(
      within(openaiCard).getByTestId(`pool-key-circuit-${KEY_OPENAI_TRIPPED.id}`).textContent,
    ).toContain('Open');

    // Verify GPU-composited scaleX transform on utilization meters
    const rpmFill = within(openaiCard).getByTestId(
      `pool-key-rpm-fill-${KEY_OPENAI_PRIMARY.id}`,
    );
    expect(rpmFill.style.transform).toBe('scaleX(0.75)');

    expect(within(anthropicCard).getByText('Anthropic Standby Key')).toBeTruthy();
    expect(
      within(anthropicCard).getByTestId(`pool-key-circuit-${KEY_ANTHROPIC_DISABLED.id}`).textContent,
    ).toContain('Half-Open');
  });

  it('supports 1-click Reset Circuit on an open circuit key', async () => {
    const recoveredKey: LlmPoolKeyViewDto = {
      ...KEY_OPENAI_TRIPPED,
      circuitState: 'closed',
      effectiveCircuitState: 'closed',
      inCooldown: false,
      cooldownUntil: null,
      consecutiveFailures: 0,
    };
    mockedApi.resetPoolKeyCircuit.mockResolvedValue({
      reset: true,
      previousCircuitState: 'open',
      previousConsecutiveFailures: 4,
      key: recoveredKey,
    });

    renderPanel({ canManage: true });

    const resetBtn = await screen.findByTestId(
      `pool-reset-circuit-${KEY_OPENAI_TRIPPED.id}`,
    );
    fireEvent.click(resetBtn);

    await waitFor(() => {
      expect(mockedApi.resetPoolKeyCircuit).toHaveBeenCalledWith(
        KEY_OPENAI_TRIPPED.id,
      );
    });
    expect(mockedMessage.success).toHaveBeenCalled();
  });

  it('creates a pooled key, immediately clears raw API key, and NEVER displays raw plaintext in DOM', async () => {
    const RAW_SECRET = 'sk-live-top-secret-plaintext-99887766';
    const createdKey: LlmPoolKeyViewDto = {
      ...KEY_OPENAI_PRIMARY,
      id: '55555555-5555-4555-8555-555555555555',
      label: 'OpenAI Fresh Key',
      keyMask: 'sk-***7766',
      keyFingerprint: '0011223344556677',
      keySha256Prefix: '0011223344556677',
    };
    mockedApi.createPoolKey.mockResolvedValue(createdKey);
    mockedApi.listPoolKeys
      .mockResolvedValueOnce(SAMPLE_LIST_RESPONSE)
      .mockResolvedValueOnce({
        ...SAMPLE_LIST_RESPONSE,
        items: [...SAMPLE_LIST_RESPONSE.items, createdKey],
      });

    renderPanel({ canManage: true });
    await screen.findByTestId('provider-pool-card-openai');

    fireEvent.click(screen.getByTestId('pool-add-key-btn'));

    const labelInput = await screen.findByTestId('pool-modal-label-input');
    const apiKeyInput = screen.getByTestId('pool-modal-apikey-input');

    fireEvent.change(labelInput, { target: { value: 'OpenAI Fresh Key' } });
    fireEvent.change(apiKeyInput, { target: { value: RAW_SECRET } });

    fireEvent.click(screen.getByTestId('pool-modal-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.createPoolKey).toHaveBeenCalledWith(
        expect.objectContaining({
          providerId: 'openai',
          label: 'OpenAI Fresh Key',
          apiKey: RAW_SECRET,
        }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId(`pool-key-mask-${createdKey.id}`)).toBeTruthy();
    });

    // Strict secret hygiene check: raw key must NEVER appear anywhere in DOM
    expect(document.body.textContent ?? '').not.toContain(RAW_SECRET);
    expect(
      screen.getByTestId(`pool-key-mask-${createdKey.id}`).textContent,
    ).toContain('sk-***7766');
    expect(
      screen.getByTestId(`pool-key-sha-${createdKey.id}`).textContent,
    ).toContain('0011223344556677');
  });

  it('blocks masked literal on rotate and rotates cleanly with a new raw key via PATCH', async () => {
    const NEW_RAW_KEY = 'sk-live-rotated-fresh-secret-87654321';
    mockedApi.updatePoolKey.mockResolvedValue({
      ...KEY_OPENAI_PRIMARY,
      keyMask: 'sk-***4321',
      keySha256Prefix: 'abcdef0123456789',
      keyFingerprint: 'abcdef0123456789',
    });

    renderPanel({ canManage: true });
    const rotateBtn = await screen.findByTestId(
      `pool-rotate-key-${KEY_OPENAI_PRIMARY.id}`,
    );
    fireEvent.click(rotateBtn);

    const apiKeyInput = await screen.findByTestId('pool-modal-apikey-input');
    // Masked literal must be rejected client-side
    fireEvent.change(apiKeyInput, { target: { value: 'sk-***9a2f' } });
    fireEvent.click(screen.getByTestId('pool-modal-submit-btn'));

    expect(mockedApi.updatePoolKey).not.toHaveBeenCalled();

    // Real raw key rotates cleanly via PATCH /keys/:id
    fireEvent.change(apiKeyInput, { target: { value: NEW_RAW_KEY } });
    fireEvent.click(screen.getByTestId('pool-modal-submit-btn'));

    await waitFor(() => {
      expect(mockedApi.updatePoolKey).toHaveBeenCalledWith(
        KEY_OPENAI_PRIMARY.id,
        { apiKey: NEW_RAW_KEY },
      );
    });
    expect(document.body.textContent ?? '').not.toContain(NEW_RAW_KEY);
  });

  it('toggles key enabled state and deletes key after Popconfirm confirmation', async () => {
    mockedApi.updatePoolKey.mockResolvedValue({
      ...KEY_OPENAI_PRIMARY,
      enabled: false,
    });
    mockedApi.deletePoolKey.mockResolvedValue({
      deleted: true,
      id: KEY_OPENAI_TRIPPED.id,
      providerId: 'openai',
      keyMask: KEY_OPENAI_TRIPPED.keyMask,
      keyFingerprint: KEY_OPENAI_TRIPPED.keyFingerprint,
    });

    renderPanel({ canManage: true });
    const toggleSwitch = await screen.findByTestId(
      `pool-toggle-enabled-${KEY_OPENAI_PRIMARY.id}`,
    );
    fireEvent.click(toggleSwitch);

    await waitFor(() => {
      expect(mockedApi.updatePoolKey).toHaveBeenCalledWith(
        KEY_OPENAI_PRIMARY.id,
        { enabled: false },
      );
    });

    const deleteBtn = screen.getByTestId(
      `pool-delete-key-${KEY_OPENAI_TRIPPED.id}`,
    );
    fireEvent.click(deleteBtn);

    const confirmBtn = await screen.findByRole('button', { name: '确认删除' });
    fireEvent.click(confirmBtn);

    await waitFor(() => {
      expect(mockedApi.deletePoolKey).toHaveBeenCalledWith(
        KEY_OPENAI_TRIPPED.id,
      );
    });
  });

  it('runs Dry-Run Route & Cache-Affinity simulation and visualizes chosen key, affinity pill, fallback chain, and skipped reasons', async () => {
    setLanguage('en');
    renderPanel({ canManage: true });

    const simShortcutBtn = await screen.findByTestId(
      'provider-simulate-btn-openai',
    );
    fireEvent.click(simShortcutBtn);

    const stickyInput = await screen.findByTestId('pool-sim-sticky-input');
    fireEvent.change(stickyInput, { target: { value: 'sess-alpha-42' } });

    const downCheckbox = screen.getByTestId(
      `pool-sim-down-checkbox-${KEY_OPENAI_TRIPPED.id}`,
    );
    fireEvent.click(downCheckbox);

    fireEvent.click(screen.getByTestId('pool-simulate-run-btn'));

    await waitFor(() => {
      expect(mockedApi.simulatePoolRoute).toHaveBeenCalledWith(
        {
          providerId: 'openai',
          strategy: 'sticky_cache_affinity',
          stickyKey: 'sess-alpha-42',
          estimatedTokens: 4000,
          simulatedDownKeyIds: [KEY_OPENAI_TRIPPED.id],
        },
        expect.any(AbortSignal),
      );
    });

    const resultPanel = screen.getByTestId('pool-simulate-result');
    expect(
      within(resultPanel).getByTestId('pool-sim-chosen-key').textContent,
    ).toContain('OpenAI Enterprise Primary');
    expect(
      within(resultPanel).getByTestId('pool-sim-affinity-pill').textContent,
    ).toContain('Cache Affinity Preserved');

    const chain = within(resultPanel).getByTestId('pool-sim-fallback-chain');
    expect(within(chain).getByText('OpenAI Secondary Warm')).toBeTruthy();

    const skippedList = within(resultPanel).getByTestId('pool-sim-skipped-list');
    expect(within(skippedList).getByText('OpenAI Pro Backup')).toBeTruthy();
    expect(
      within(skippedList).getByText('Simulated Down / Excluded'),
    ).toBeTruthy();
    expect(
      within(skippedList).getByText(/Excluded by simulatedDownKeyIds/i),
    ).toBeTruthy();
  });

  it('renders StateError on load failure and recovers on retry', async () => {
    mockedApi.listPoolKeys
      .mockRejectedValueOnce(new Error('Pool backend temporarily unavailable'))
      .mockResolvedValueOnce(SAMPLE_LIST_RESPONSE);

    renderPanel({ canManage: true });

    await waitFor(() => {
      expect(screen.getByText(/凭据池加载失败/)).toBeTruthy();
    });

    const retryBtn = screen.getByRole('button', { name: /重试|Retry/ });
    fireEvent.click(retryBtn);

    await waitFor(() => {
      expect(screen.getByTestId('provider-pool-card-openai')).toBeTruthy();
    });
  });
});
