// @vitest-environment jsdom
import { ConfigProvider, theme as antdTheme } from 'antd';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { message } from '../../utils/toast';
import { EphemeralSessionBanner } from './EphemeralSessionBanner';
import { WorkbenchPersonaAndKnobsBar } from './WorkbenchPersonaAndKnobsBar';
import {
  formatCountdownMmSs,
  inferSystemPromptMode,
  type ActiveEphemeralSessionState,
} from './ephemeralAndPrefsTypes';

vi.mock('../../api/client', () => ({
  client: {
    get: vi.fn(),
    post: vi.fn(),
    put: vi.fn(),
    patch: vi.fn(),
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
const mockedPut = vi.mocked(client.put);
const mockedDelete = vi.mocked(client.delete);

const PROJECT_ID = '00000000-0000-0000-0000-000000000001';
const PRESET_FAST_ID = '11111111-1111-4111-8111-111111111111';
const PRESET_DEEP_ID = '22222222-2222-4222-8222-222222222222';
const PRESET_AUDIT_ID = '33333333-3333-4333-8333-333333333333';
const EPHEMERAL_TOKEN = 'eph_0123456789abcdef0123456789abcdef';
const PROMOTED_SESSION_ID = '99999999-9999-4999-8999-999999999999';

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

function makeAvailablePresets() {
  return {
    items: [
      {
        id: PRESET_FAST_ID,
        slug: 'fast-triage',
        displayName: 'Fast Triage',
        description: 'Low-latency triage preset',
        baseModelRef: 'openai/gpt-4o-mini',
        params: { temperature: 0.2, maxTokens: 2048, reasoningEffort: 'low' },
        systemPromptPrefix: null,
        boundKbDocIds: [],
        guardrailProfileId: null,
        version: 2,
        accessReasonCode: 'allowed_by_public_to_org',
        accessMatchedRules: ['publicToOrg'],
        updatedAt: '2026-12-27T01:00:00.000Z',
      },
      {
        id: PRESET_DEEP_ID,
        slug: 'deep-architect',
        displayName: 'Deep Architect',
        description: 'High-reasoning architecture review preset',
        baseModelRef: 'anthropic/claude-3-7-sonnet',
        params: { temperature: 0.4, maxTokens: 8192, reasoningEffort: 'high' },
        systemPromptPrefix: 'Be thorough.',
        boundKbDocIds: [],
        guardrailProfileId: null,
        version: 4,
        accessReasonCode: 'allowed_by_role',
        accessMatchedRules: ['role:user'],
        updatedAt: '2026-12-27T01:05:00.000Z',
      },
      {
        id: PRESET_AUDIT_ID,
        slug: 'compliance-auditor',
        displayName: 'Compliance Auditor',
        description: 'Deterministic audit preset',
        baseModelRef: 'openai/gpt-4.1',
        params: { temperature: 0, maxTokens: 4096, reasoningEffort: 'medium' },
        systemPromptPrefix: null,
        boundKbDocIds: [],
        guardrailProfileId: null,
        version: 1,
        accessReasonCode: 'allowed_by_project',
        accessMatchedRules: [`project:${PROJECT_ID}`],
        updatedAt: '2026-12-27T01:10:00.000Z',
      },
    ],
    total: 3,
  };
}

function makeUserPrefs(overrides: Record<string, unknown> = {}) {
  return {
    userId: 42,
    pinnedPresetIds: [PRESET_FAST_ID, PRESET_DEEP_ID],
    ephemeralByDefault: false,
    defaultSamplingParams: { topP: 0.9 },
    updatedAt: '2026-12-27T01:30:00.000Z',
    ...overrides,
  };
}

function makeResolvedCascade(overrides: Record<string, unknown> = {}) {
  return {
    effective: {
      modelPresetId: PRESET_FAST_ID,
      modelRef: 'openai/gpt-4o-mini',
      temperature: 0.3,
      topP: 0.9,
      maxTokens: 4096,
      reasoningEffort: 'medium',
      systemPromptAddendum: null,
      ...((overrides.effective as Record<string, unknown>) ?? {}),
    },
    provenance: {
      modelPresetId: { source: 'project', locked: false },
      modelRef: { source: 'project', locked: false },
      temperature: { source: 'project_locked', locked: true },
      topP: { source: 'session', locked: false },
      maxTokens: { source: 'system', locked: false },
      reasoningEffort: { source: 'project', locked: false },
      systemPromptAddendum: { source: 'system', locked: false },
      ...((overrides.provenance as Record<string, unknown>) ?? {}),
    },
    rejectedOverrides:
      (overrides.rejectedOverrides as Array<Record<string, unknown>>) ?? [],
  };
}

describe('Wave 55 FE-6: WorkbenchPersonaAndKnobsBar & EphemeralSessionBanner', () => {
  beforeAll(() => {
    stubBrowserApis();
  });

  beforeEach(() => {
    vi.clearAllMocks();
    setLanguage('en');
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  describe('Pure helpers', () => {
    it('formats countdown milliseconds cleanly in MM:SS and HH:MM:SS', () => {
      expect(formatCountdownMmSs(0)).toBe('00:00');
      expect(formatCountdownMmSs(-5000)).toBe('00:00');
      expect(formatCountdownMmSs(59_000)).toBe('00:59');
      expect(formatCountdownMmSs(10 * 60 * 1000)).toBe('10:00');
      expect(formatCountdownMmSs(3_661_000)).toBe('01:01:01');
    });

    it('infers SystemPromptMode from addendum and provenance', () => {
      expect(inferSystemPromptMode(null, 'system')).toBe('inherit');
      expect(inferSystemPromptMode('Extra rule', 'session')).toBe('append');
      expect(inferSystemPromptMode('[CUSTOM] Strict JSON only', 'session')).toBe('custom');
      expect(inferSystemPromptMode('Project policy note', 'project')).toBe('inherit');
    });
  });

  describe('WorkbenchPersonaAndKnobsBar', () => {
    it('loads presets, user prefs, and cascade; supports 1-click preset switch and pin/unpin', async () => {
      const onEffectiveChange = vi.fn();

      mockedGet.mockImplementation((url) => {
        if (url === '/model-presets/available') {
          return Promise.resolve(makeAvailablePresets());
        }
        if (url === '/ai-defaults/me/workbench-prefs') {
          return Promise.resolve(makeUserPrefs());
        }
        return Promise.reject(new Error(`Unexpected GET ${url}`));
      });

      mockedPost.mockImplementation((url, body) => {
        if (url === '/ai-defaults/resolve') {
          const payload = (body ?? {}) as {
            sessionOverrides?: { modelPresetId?: string };
          };
          if (payload.sessionOverrides?.modelPresetId === PRESET_DEEP_ID) {
            return Promise.resolve(
              makeResolvedCascade({
                effective: {
                  modelPresetId: PRESET_DEEP_ID,
                  modelRef: 'anthropic/claude-3-7-sonnet',
                  maxTokens: 8192,
                  reasoningEffort: 'high',
                },
                provenance: {
                  modelPresetId: { source: 'session', locked: false },
                  reasoningEffort: { source: 'session', locked: false },
                },
              }),
            );
          }
          return Promise.resolve(makeResolvedCascade());
        }
        return Promise.reject(new Error(`Unexpected POST ${url}`));
      });

      mockedPut.mockImplementation((url, body) => {
        if (url === '/ai-defaults/me/workbench-prefs') {
          const patch = (body ?? {}) as { pinnedPresetIds?: string[] };
          return Promise.resolve(
            makeUserPrefs({ pinnedPresetIds: patch.pinnedPresetIds ?? [] }),
          );
        }
        return Promise.reject(new Error(`Unexpected PUT ${url}`));
      });

      renderWithTheme(
        <WorkbenchPersonaAndKnobsBar
          projectId={PROJECT_ID}
          onEffectiveChange={onEffectiveChange}
        />,
      );

      // Pinned chips appear with Fast Triage active
      await waitFor(() => {
        expect(screen.getByTestId(`preset-chip-${PRESET_FAST_ID}`)).toBeTruthy();
        expect(screen.getByTestId(`preset-chip-${PRESET_DEEP_ID}`)).toBeTruthy();
      });

      expect(
        screen.getByTestId(`preset-chip-${PRESET_FAST_ID}`).getAttribute('data-active'),
      ).toBe('true');
      expect(screen.getByTestId('knobs-locked-count-badge').textContent).toContain(
        '1 locked',
      );
      expect(onEffectiveChange).toHaveBeenCalledTimes(1);

      // 1-click switch to Deep Architect
      fireEvent.click(screen.getByTestId(`preset-chip-select-${PRESET_DEEP_ID}`));
      await waitFor(() => {
        expect(
          screen.getByTestId(`preset-chip-${PRESET_DEEP_ID}`).getAttribute('data-active'),
        ).toBe('true');
      });
      expect(mockedPost).toHaveBeenCalledWith(
        '/ai-defaults/resolve',
        expect.objectContaining({
          projectId: PROJECT_ID,
          sessionOverrides: expect.objectContaining({
            modelPresetId: PRESET_DEEP_ID,
            modelRef: 'anthropic/claude-3-7-sonnet',
          }),
        }),
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(message.success).toHaveBeenCalledWith('Switched to preset: Deep Architect');

      // Unpin Fast Triage -> persists via PUT /ai-defaults/me/workbench-prefs
      fireEvent.click(screen.getByTestId(`preset-pin-toggle-${PRESET_FAST_ID}`));
      await waitFor(() => {
        expect(mockedPut).toHaveBeenCalledWith(
          '/ai-defaults/me/workbench-prefs',
          { pinnedPresetIds: [PRESET_DEEP_ID] },
          expect.objectContaining({ skipGlobalToast: true }),
        );
      });
    });

    it('renders provenance badges, disables project-locked knobs, and applies/saves unlocked overrides', async () => {
      const onEffectiveChange = vi.fn();
      const onEphemeralByDefaultChange = vi.fn();

      mockedGet.mockImplementation((url) => {
        if (url === '/model-presets/available') {
          return Promise.resolve(makeAvailablePresets());
        }
        if (url === '/ai-defaults/me/workbench-prefs') {
          return Promise.resolve(makeUserPrefs());
        }
        return Promise.reject(new Error(`Unexpected GET ${url}`));
      });

      mockedPost.mockImplementation((url, body) => {
        if (url === '/ai-defaults/resolve') {
          const payload = (body ?? {}) as {
            sessionOverrides?: {
              topP?: number;
              reasoningEffort?: string;
              systemPromptAddendum?: string | null;
            };
          };
          return Promise.resolve(
            makeResolvedCascade({
              effective: {
                temperature: 0.3,
                topP: payload.sessionOverrides?.topP ?? 0.9,
                maxTokens: 4096,
                reasoningEffort: payload.sessionOverrides?.reasoningEffort ?? 'medium',
                systemPromptAddendum:
                  payload.sessionOverrides?.systemPromptAddendum ?? null,
              },
              provenance: {
                modelPresetId: { source: 'project_locked', locked: true },
                temperature: { source: 'project_locked', locked: true },
                topP: { source: 'session', locked: false },
                maxTokens: { source: 'system', locked: false },
                reasoningEffort: { source: 'project', locked: false },
                systemPromptAddendum: {
                  source: payload.sessionOverrides?.systemPromptAddendum
                    ? 'session'
                    : 'system',
                  locked: false,
                },
              },
              rejectedOverrides: [
                {
                  field: 'temperature',
                  attemptedSource: 'session',
                  reason:
                    "Field 'temperature' is locked by project policy; session override rejected.",
                },
              ],
            }),
          );
        }
        return Promise.reject(new Error(`Unexpected POST ${url}`));
      });

      mockedPut.mockImplementation((url, body) => {
        if (url === '/ai-defaults/me/workbench-prefs') {
          return Promise.resolve(makeUserPrefs(body as Record<string, unknown>));
        }
        return Promise.reject(new Error(`Unexpected PUT ${url}`));
      });

      renderWithTheme(
        <WorkbenchPersonaAndKnobsBar
          projectId={PROJECT_ID}
          onEffectiveChange={onEffectiveChange}
          onEphemeralByDefaultChange={onEphemeralByDefaultChange}
        />,
        true,
      );

      await waitFor(() => {
        expect(
          screen.getByTestId(`preset-chip-select-${PRESET_FAST_ID}`),
        ).toBeTruthy();
      });

      // Model preset select chip must be disabled when project-locked
      const lockedPresetBtn = screen.getByTestId(
        `preset-chip-select-${PRESET_FAST_ID}`,
      ) as HTMLButtonElement;
      expect(lockedPresetBtn.disabled).toBe(true);
      expect(screen.getByTestId('knobs-locked-count-badge').textContent).toContain(
        '2 locked',
      );

      // Open sampling knobs popover
      fireEvent.click(screen.getByTestId('knobs-popover-trigger'));
      await waitFor(() => {
        expect(screen.getByTestId('knobs-popover-panel')).toBeTruthy();
      });

      // Provenance badges reflect exact cascade sources
      expect(screen.getByTestId('provenance-badge-temperature').textContent).toContain(
        'Project Policy · Locked',
      );
      expect(screen.getByTestId('provenance-badge-topP').textContent).toContain(
        'User Override',
      );
      expect(screen.getByTestId('provenance-badge-maxTokens').textContent).toContain(
        'Org Default',
      );
      expect(
        screen.getByTestId('provenance-badge-reasoningEffort').textContent,
      ).toContain('Project Policy');

      // Rejected override alert renders
      expect(screen.getByTestId('knobs-rejected-alert')).toBeTruthy();

      // Locked Temperature input is disabled; unlocked Top-P input is enabled
      const tempInput = screen.getByTestId('knob-input-temperature') as HTMLInputElement;
      const topPInput = screen.getByTestId('knob-input-topP') as HTMLInputElement;
      expect(tempInput.disabled).toBe(true);
      expect(topPInput.disabled).toBe(false);

      // Switch System Prompt Mode to Append & enter instruction
      fireEvent.click(screen.getByText('Append'));
      const promptArea = await screen.findByTestId('knob-input-systemPromptText');
      fireEvent.change(promptArea, {
        target: { value: 'Cite exact file paths in every finding.' },
      });

      // Apply to session
      fireEvent.click(screen.getByTestId('knobs-apply-session-btn'));
      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledWith(
          '/ai-defaults/resolve',
          expect.objectContaining({
            projectId: PROJECT_ID,
            sessionOverrides: expect.objectContaining({
              topP: 0.9,
              systemPromptAddendum: 'Cite exact file paths in every finding.',
            }),
          }),
          expect.objectContaining({ skipGlobalToast: true }),
        );
      });

      // Save as my defaults omits locked temperature field
      fireEvent.click(screen.getByTestId('knobs-save-user-defaults-btn'));
      await waitFor(() => {
        expect(mockedPut).toHaveBeenCalledWith(
          '/ai-defaults/me/workbench-prefs',
          {
            defaultSamplingParams: expect.objectContaining({
              topP: 0.9,
              maxTokens: 4096,
              reasoningEffort: 'medium',
            }),
          },
          expect.objectContaining({ skipGlobalToast: true }),
        );
      });
      const lastDefaultsCall = mockedPut.mock.calls.find(
        (c) =>
          c[0] === '/ai-defaults/me/workbench-prefs' &&
          'defaultSamplingParams' in ((c[1] as Record<string, unknown>) ?? {}),
      );
      expect(
        (lastDefaultsCall?.[1] as { defaultSamplingParams: Record<string, unknown> })
          .defaultSamplingParams.temperature,
      ).toBeUndefined();

      // Toggle default incognito preference
      fireEvent.click(screen.getByTestId('pref-ephemeral-default-switch'));
      await waitFor(() => {
        expect(mockedPut).toHaveBeenCalledWith(
          '/ai-defaults/me/workbench-prefs',
          { ephemeralByDefault: true },
          expect.objectContaining({ skipGlobalToast: true }),
        );
      });
      expect(onEphemeralByDefaultChange).toHaveBeenCalledWith(true);
    });

    it('aborts in-flight interactive resolve when sessionId changes so Session A never overwrites Session B', async () => {
      let resolveStaleA!: (value: unknown) => void;
      let staleSignalA: AbortSignal | undefined;
      const onEffectiveChange = vi.fn();

      mockedGet.mockImplementation((url) => {
        if (url === '/model-presets/available') {
          return Promise.resolve(makeAvailablePresets());
        }
        if (url === '/ai-defaults/me/workbench-prefs') {
          return Promise.resolve(makeUserPrefs());
        }
        return Promise.reject(new Error(`Unexpected GET ${url}`));
      });

      mockedPost.mockImplementation((url, body, config) => {
        if (url === '/ai-defaults/resolve') {
          const payload = (body ?? {}) as {
            sessionOverrides?: { modelPresetId?: string };
          };
          if (payload.sessionOverrides?.modelPresetId === PRESET_DEEP_ID) {
            staleSignalA = (config as { signal?: AbortSignal } | undefined)?.signal;
            return new Promise((resolve) => {
              resolveStaleA = resolve;
            });
          }
          return Promise.resolve(makeResolvedCascade());
        }
        return Promise.reject(new Error(`Unexpected POST ${url}`));
      });

      const { rerender } = renderWithTheme(
        <WorkbenchPersonaAndKnobsBar
          projectId={PROJECT_ID}
          sessionId="session-a"
          onEffectiveChange={onEffectiveChange}
        />,
      );

      await waitFor(() => {
        expect(screen.getByTestId(`preset-chip-${PRESET_FAST_ID}`)).toBeTruthy();
      });

      // Trigger interactive resolve on Session A (stays pending)
      fireEvent.click(screen.getByTestId(`preset-chip-select-${PRESET_DEEP_ID}`));
      await waitFor(() => {
        expect(staleSignalA).toBeDefined();
      });
      expect(staleSignalA?.aborted).toBe(false);

      // Switch to Session B before Session A resolve finishes
      rerender(
        <ConfigProvider theme={{ algorithm: antdTheme.defaultAlgorithm }}>
          <WorkbenchPersonaAndKnobsBar
            projectId={PROJECT_ID}
            sessionId="session-b"
            onEffectiveChange={onEffectiveChange}
          />
        </ConfigProvider>,
      );

      expect(staleSignalA?.aborted).toBe(true);

      await waitFor(() => {
        expect(
          screen.getByTestId(`preset-chip-${PRESET_FAST_ID}`).getAttribute('data-active'),
        ).toBe('true');
      });

      // Resolve stale Session A promise late -> must NOT overwrite Session B or toast
      await act(async () => {
        resolveStaleA(
          makeResolvedCascade({
            effective: {
              modelPresetId: PRESET_DEEP_ID,
              modelRef: 'anthropic/claude-3-7-sonnet',
            },
          }),
        );
        await Promise.resolve();
      });

      expect(
        screen.getByTestId(`preset-chip-${PRESET_FAST_ID}`).getAttribute('data-active'),
      ).toBe('true');
      expect(
        screen.getByTestId(`preset-chip-${PRESET_DEEP_ID}`).getAttribute('data-active'),
      ).toBe('false');
      expect(message.success).not.toHaveBeenCalled();
    });
  });

  describe('EphemeralSessionBanner', () => {
    it('renders compact Start Incognito toggle when inactive and calls POST /agent/ephemeral/sessions', async () => {
      const onStarted = vi.fn();
      mockedPost.mockResolvedValueOnce({
        token: EPHEMERAL_TOKEN,
        title: '临时无痕会话',
        expiresAt: '2026-12-27T04:00:00.000Z',
        ttlMinutes: 30,
        turnCount: 0,
        zeroPersistence: true,
        memoryExtractionDisabled: true,
      });

      renderWithTheme(
        <EphemeralSessionBanner
          session={null}
          employeeId="emp_sec_ops"
          modelRef="openai/gpt-4o-mini"
          onStarted={onStarted}
        />,
      );

      expect(screen.getByTestId('ephemeral-inactive-bar')).toBeTruthy();
      fireEvent.click(screen.getByTestId('ephemeral-start-btn'));

      await waitFor(() => {
        expect(mockedPost).toHaveBeenCalledWith(
          '/agent/ephemeral/sessions',
          {
            ttlMinutes: 30,
            employeeId: 'emp_sec_ops',
            modelRef: 'openai/gpt-4o-mini',
          },
          expect.objectContaining({ skipGlobalToast: true }),
        );
      });
      expect(onStarted).toHaveBeenCalledWith(
        expect.objectContaining({
          token: EPHEMERAL_TOKEN,
          zeroPersistence: true,
          memoryExtractionDisabled: true,
        }),
      );
    });

    it('renders live countdown TTL badge, privacy indicator, Wipe Now confirmation, and Promote flow', async () => {
      vi.useFakeTimers();
      let currentNow = Date.parse('2026-12-27T03:00:00.000Z');
      const nowMs = () => currentNow;

      const activeSession: ActiveEphemeralSessionState = {
        token: EPHEMERAL_TOKEN,
        title: 'Incident Triage Draft',
        expiresAt: '2026-12-27T03:10:00.000Z',
        ttlMinutes: 30,
        turnCount: 4,
        zeroPersistence: true,
        memoryExtractionDisabled: true,
      };

      const onPromoted = vi.fn();
      const onWiped = vi.fn();

      mockedPost.mockResolvedValueOnce({
        sessionId: PROMOTED_SESSION_ID,
        promotedStepCount: 4,
      });
      mockedDelete.mockResolvedValueOnce({
        wiped: true,
        token: EPHEMERAL_TOKEN,
      });

      renderWithTheme(
        <EphemeralSessionBanner
          session={activeSession}
          nowMs={nowMs}
          onPromoted={onPromoted}
          onWiped={onWiped}
        />,
      );

      expect(screen.getByTestId('ephemeral-session-banner')).toBeTruthy();
      expect(screen.getByTestId('ephemeral-privacy-indicator').textContent).toContain(
        'Zero disk/KB persistence · Excluded from training & audit replay',
      );
      expect(screen.getByTestId('ephemeral-ttl-badge').textContent).toContain('TTL 10:00');
      expect(screen.getByTestId('ephemeral-turn-count').textContent).toContain('4 turns');

      // Advance 1 second -> countdown ticks live
      act(() => {
        currentNow += 1000;
        vi.advanceTimersByTime(1000);
      });
      expect(screen.getByTestId('ephemeral-ttl-badge').textContent).toContain('TTL 09:59');

      // Advance into expiring-soon threshold (<= 5 min remaining)
      act(() => {
        currentNow = Date.parse('2026-12-27T03:06:00.000Z');
        vi.advanceTimersByTime(1000);
      });
      expect(
        screen.getByTestId('ephemeral-session-banner').getAttribute('data-ephemeral-state'),
      ).toBe('expiring');
      expect(screen.getByTestId('ephemeral-ttl-badge').textContent).toContain('TTL 04:00');

      // Promote to saved session
      await act(async () => {
        fireEvent.click(screen.getByTestId('ephemeral-promote-btn'));
        await Promise.resolve();
      });
      expect(mockedPost).toHaveBeenCalledWith(
        `/agent/ephemeral/sessions/${encodeURIComponent(EPHEMERAL_TOKEN)}/promote`,
        undefined,
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(onPromoted).toHaveBeenCalledWith(PROMOTED_SESSION_ID, 4);

      // Wipe Now -> calls DELETE and immediately shows wiped feedback banner
      await act(async () => {
        fireEvent.click(screen.getByTestId('ephemeral-wipe-btn'));
        await Promise.resolve();
      });
      expect(mockedDelete).toHaveBeenCalledWith(
        `/agent/ephemeral/sessions/${encodeURIComponent(EPHEMERAL_TOKEN)}`,
        expect.objectContaining({ skipGlobalToast: true }),
      );
      expect(onWiped).toHaveBeenCalledWith({ wiped: true, token: EPHEMERAL_TOKEN });
      expect(screen.getByTestId('ephemeral-wiped-banner')).toBeTruthy();
    });

    it('notifies onExpired and disables Promote when countdown reaches 0, and supports ZH locale', () => {
      setLanguage('zh');
      const onExpired = vi.fn();
      const expiredSession: ActiveEphemeralSessionState = {
        token: EPHEMERAL_TOKEN,
        title: '机密排障草稿',
        expiresAt: '2026-12-27T03:00:00.000Z',
        zeroPersistence: true,
      };

      renderWithTheme(
        <EphemeralSessionBanner
          session={expiredSession}
          nowMs={() => Date.parse('2026-12-27T03:00:05.000Z')}
          onExpired={onExpired}
        />,
        true,
      );

      expect(
        screen.getByTestId('ephemeral-session-banner').getAttribute('data-ephemeral-state'),
      ).toBe('expired');
      expect(screen.getByTestId('ephemeral-privacy-indicator').textContent).toContain(
        '零落盘/知识库持久化',
      );
      expect(
        (screen.getByTestId('ephemeral-promote-btn') as HTMLButtonElement).disabled,
      ).toBe(true);
      expect(onExpired).toHaveBeenCalledWith(EPHEMERAL_TOKEN);
    });
  });
});
