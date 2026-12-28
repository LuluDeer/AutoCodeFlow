// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../i18n';
import * as ephemeralApi from '../../api/ephemeralAndPrefs';
import { message as toastMessage } from '../../utils/toast';
import type { CreateEphemeralSessionResponse } from '../../components/workbench/ephemeralAndPrefsTypes';
import type { WorkbenchSessionDetail } from './types-public';
import WorkbenchCenter from './WorkbenchCenter';

vi.mock('../../components/workbench/EphemeralSessionBanner', () => ({
  default: ({
    session,
    onStarted,
    onWiped,
  }: {
    session: { token: string; title?: string } | null;
    onStarted?: (created: CreateEphemeralSessionResponse) => void;
    onWiped?: () => void;
  }) => (
    <div data-testid="mock-ephemeral-banner" data-active-token={session?.token ?? ''}>
      <button
        type="button"
        data-testid="mock-ephemeral-start-1"
        onClick={() =>
          onStarted?.({
            token: 'tok-1',
            title: 'Private Scratchpad',
            expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
            ttlMinutes: 30,
            turnCount: 0,
            zeroPersistence: true,
            memoryExtractionDisabled: true,
          })
        }
      >
        Start 1
      </button>
      <button
        type="button"
        data-testid="mock-ephemeral-start-2"
        onClick={() =>
          onStarted?.({
            token: 'tok-2',
            title: 'Second Scratchpad',
            expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
            ttlMinutes: 30,
            turnCount: 0,
            zeroPersistence: true,
            memoryExtractionDisabled: true,
          })
        }
      >
        Start 2
      </button>
      <button
        type="button"
        data-testid="mock-ephemeral-wipe"
        onClick={() => onWiped?.()}
      >
        Wipe
      </button>
    </div>
  ),
}));

vi.mock('../../components/workbench/WorkbenchPersonaAndKnobsBar', () => ({
  default: () => <div data-testid="mock-persona-bar" />,
}));

vi.mock('../../components/workbench/WorkbenchStarterGallery', () => ({
  default: () => null,
}));

vi.mock('../../components/workbench/CompactionPreviewModal', () => ({
  default: ({
    open,
    sessionId,
    onClose,
  }: {
    open: boolean;
    sessionId: string;
    onClose: () => void;
  }) =>
    open ? (
      <div data-testid="mock-compaction-preview-modal" data-session-id={sessionId}>
        <button
          type="button"
          data-testid="mock-compaction-preview-close"
          onClick={onClose}
        >
          Close
        </button>
      </div>
    ) : null,
}));

function makeDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const PERSISTENT_DETAIL = {
  sessionId: 'sess-persist-123456',
  title: 'Persistent Ops Run',
  kind: 'chat',
  status: 'running',
  phase: 'executing',
  createdBy: 'user:alice',
  steps: [],
  toolCalls: [],
  approvalItems: [
    {
      approvalKey: 'apr-1',
      status: 'pending',
      toolName: 'kubectl_apply',
    },
  ],
  artifacts: [],
} as unknown as WorkbenchSessionDetail;

function baseProps() {
  return {
    detail: null as WorkbenchSessionDetail | null,
    sessionId: null as string | null,
    live: false,
    running: false,
    sending: false,
    actingKey: null,
    starterPrompt: '',
    starterCadence: 'once' as const,
    seedToken: 0,
    onSend: vi.fn().mockResolvedValue(true),
    onCancel: vi.fn(),
    onDecide: vi.fn(),
    onRetry: vi.fn(),
  };
}

describe('WorkbenchCenter — Wave 57 FIX-WEB-2 regressions', () => {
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

  beforeEach(async () => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    await setLanguage('en');
    vi.spyOn(toastMessage, 'error').mockImplementation(() => (() => {}) as never);
    vi.spyOn(toastMessage, 'success').mockImplementation(() => (() => {}) as never);
    vi.spyOn(ephemeralApi, 'fetchUserWorkbenchPrefs').mockResolvedValue({
      userId: 1,
      pinnedPresetIds: [],
      ephemeralByDefault: false,
      defaultSamplingParams: {},
      updatedAt: null,
    });
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('auto-creates an ephemeral session on first blank-workbench send when ephemeralByDefault is enabled', async () => {
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const nowIso = new Date().toISOString();

    vi.spyOn(ephemeralApi, 'fetchUserWorkbenchPrefs').mockResolvedValue({
      userId: 1,
      pinnedPresetIds: [],
      ephemeralByDefault: true,
      defaultSamplingParams: {},
      updatedAt: nowIso,
    });
    const createSpy = vi
      .spyOn(ephemeralApi, 'createEphemeralSession')
      .mockResolvedValue({
        token: 'eph-auto-1',
        title: 'Secret compliance audit',
        expiresAt,
        ttlMinutes: 30,
        turnCount: 0,
        zeroPersistence: true,
        memoryExtractionDisabled: true,
      });
    const sendSpy = vi
      .spyOn(ephemeralApi, 'sendEphemeralMessage')
      .mockResolvedValue({
        token: 'eph-auto-1',
        userTurn: {
          seq: 1,
          role: 'user',
          content: 'Secret compliance audit',
          createdAt: nowIso,
        },
        assistantTurn: {
          seq: 2,
          role: 'assistant',
          content: 'Handled strictly in ephemeral memory.',
          createdAt: nowIso,
        },
        expiresAt,
      });

    const props = baseProps();
    render(<WorkbenchCenter {...props} />);

    await waitFor(() => {
      expect(
        screen
          .getByTestId('workbench-empty-ephemeral-strip')
          .getAttribute('data-ephemeral-default'),
      ).toBe('true');
    });

    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: 'Secret compliance audit' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(sendSpy).toHaveBeenCalledWith('eph-auto-1', {
        content: 'Secret compliance audit',
      });
    });

    expect(props.onSend).not.toHaveBeenCalled();
    await waitFor(() => {
      const turns = screen.getAllByTestId('workbench-ephemeral-turn');
      expect(turns).toHaveLength(2);
      expect(turns[0].textContent).toContain('Secret compliance audit');
      expect(turns[1].textContent).toContain('Handled strictly in ephemeral memory.');
    });
  });

  it('ignores stale wipe-during-send rejection without toasting or clearing a newer send busy state', async () => {
    const deferred1 = makeDeferred<ephemeralApi.SendEphemeralMessageResponse>();
    const deferred2 = makeDeferred<ephemeralApi.SendEphemeralMessageResponse>();
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const nowIso = new Date().toISOString();

    const sendSpy = vi
      .spyOn(ephemeralApi, 'sendEphemeralMessage')
      .mockImplementationOnce(() => deferred1.promise)
      .mockImplementationOnce(() => deferred2.promise);

    render(<WorkbenchCenter {...baseProps()} />);

    await waitFor(() => {
      expect(screen.getByTestId('mock-ephemeral-start-1')).toBeTruthy();
    });

    // Start ephemeral session #1 and submit a prompt that stays in flight
    fireEvent.click(screen.getByTestId('mock-ephemeral-start-1'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-ephemeral-timeline')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: 'First incognito prompt' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('workbench-ephemeral-empty')).toBeTruthy();
    });

    // Wipe session #1 while request #1 is still pending
    fireEvent.click(screen.getByTestId('mock-ephemeral-wipe'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-empty-composer')).toBeTruthy();
    });

    // Start ephemeral session #2 and submit a second in-flight prompt
    fireEvent.click(screen.getByTestId('mock-ephemeral-start-2'));
    await waitFor(() => {
      expect(screen.getByTestId('workbench-ephemeral-timeline')).toBeTruthy();
    });

    fireEvent.change(screen.getByTestId('workbench-composer-input'), {
      target: { value: 'Second incognito prompt' },
    });
    fireEvent.click(screen.getByTestId('workbench-send'));

    await waitFor(() => {
      expect(sendSpy).toHaveBeenCalledTimes(2);
      expect(screen.getByTestId('workbench-send').getAttribute('disabled')).not.toBeNull();
    });

    // Stale request #1 fails AFTER wipe + new session #2 send started
    await act(async () => {
      deferred1.reject(new Error('404 ephemeral session wiped'));
      await Promise.resolve();
    });

    // Must NOT toast stale error AND must NOT clear session #2 busy state
    expect(toastMessage.error).not.toHaveBeenCalled();
    expect(screen.getByTestId('workbench-send').getAttribute('disabled')).not.toBeNull();

    // Resolving session #2 succeeds and populates turns cleanly
    await act(async () => {
      deferred2.resolve({
        token: 'tok-2',
        userTurn: {
          seq: 1,
          role: 'user',
          content: 'Second incognito prompt',
          createdAt: nowIso,
        },
        assistantTurn: {
          seq: 2,
          role: 'assistant',
          content: 'Second reply ok',
          createdAt: nowIso,
        },
        expiresAt,
      });
      await Promise.resolve();
    });

    await waitFor(() => {
      const turns = screen.getAllByTestId('workbench-ephemeral-turn');
      expect(turns).toHaveLength(2);
      expect(turns[1].textContent).toContain('Second reply ok');
    });
    expect(toastMessage.error).not.toHaveBeenCalled();
  });

  it('takes the pending count to its collapsed approval without granting the request', () => {
    const props = baseProps();
    render(<WorkbenchCenter {...props} sessionId={PERSISTENT_DETAIL.sessionId} detail={PERSISTENT_DETAIL} running />);
    const card = screen.getByTestId('workbench-approval-card');
    card.scrollIntoView = vi.fn();
    const group = card.closest('details')!;
    group.open = false;
    fireEvent.click(screen.getByTestId('workbench-pending-jump'));
    expect(group.open).toBe(true);
    expect(document.activeElement).toBe(card);
    expect(props.onDecide).not.toHaveBeenCalled();
  });

  it('omits persistent detail header chips, running badge, and shimmer when ephemeral session is active, and uses valid --acf-color-text token', async () => {
    const { container } = render(
      <WorkbenchCenter
        {...baseProps()}
        detail={PERSISTENT_DETAIL}
        sessionId={PERSISTENT_DETAIL.sessionId}
        running={true}
        live={true}
      />,
    );

    // V2 Zen 48px session bar shows ONLY working indicator, live shimmer, and pending count
    // (raw session ID, phase, and initiator live cleanly inside Session Config Popover).
    expect(screen.getByTestId('workbench-working-indicator')).toBeTruthy();
    expect(screen.getByTestId('workbench-live-shimmer')).toBeTruthy();
    expect(container.querySelector('.cxwb-meta-chip--id')).toBeNull();
    expect(container.querySelector('.cxwb-meta-chip--phase')).toBeNull();
    expect(container.querySelector('.cxwb-meta-chip--warn')).toBeTruthy();

    // Open Session Config Popover to access initiator & incognito trigger
    fireEvent.click(screen.getByTestId('workbench-config-popover-btn'));
    expect(await screen.findByTestId('workbench-center-initiator')).toBeTruthy();

    await waitFor(() => {
      expect(screen.getByTestId('mock-ephemeral-start-1')).toBeTruthy();
    });

    // Activate ephemeral mode on top of existing persistent detail
    fireEvent.click(screen.getByTestId('mock-ephemeral-start-1'));

    await waitFor(() => {
      expect(screen.getByTestId('workbench-center-ephemeral-chip')).toBeTruthy();
    });

    expect(screen.getByTestId('workbench-center-ephemeral-chip').textContent).toContain(
      'Incognito',
    );
    expect(screen.queryByTestId('workbench-working-indicator')).toBeNull();
    expect(screen.queryByTestId('workbench-live-shimmer')).toBeNull();
    expect(container.querySelector('.cxwb-meta-chip--warn')).toBeNull();

    // Verify valid CSS token (--acf-color-text, never invalid --acf-color-text-primary)
    const emptyState = screen.getByTestId('workbench-ephemeral-empty');
    expect(emptyState.innerHTML).toContain('var(--acf-color-text)');
    expect(emptyState.innerHTML).not.toContain('var(--acf-color-text-primary)');
  });

  it('Wave 58 P1-1: preview_compaction follow-up chip directly opens CompactionPreviewModal via lifted state and resets on session switch', async () => {
    const highUsageDetail = {
      sessionId: 'sess-compact-001',
      title: 'Long Context Run',
      kind: 'chat',
      status: 'completed',
      steps: [
        { seq: 1, role: 'user', content: 'Analyze the full repository' },
        { seq: 2, role: 'assistant', content: 'Analysis complete with findings.' },
      ],
      toolCalls: [],
      approvalItems: [],
      artifacts: [],
      usage: { total: 108_000, window: 128_000 },
    } as unknown as WorkbenchSessionDetail;

    const { rerender } = render(
      <WorkbenchCenter
        {...baseProps()}
        detail={highUsageDetail}
        sessionId={highUsageDetail.sessionId}
        running={false}
        live={false}
      />,
    );

    const chip = await screen.findByTestId('turn-followup-chip-preview_compaction');
    expect(screen.queryByTestId('mock-compaction-preview-modal')).toBeNull();

    fireEvent.click(chip);

    const modal = await screen.findByTestId('mock-compaction-preview-modal');
    expect(modal.getAttribute('data-session-id')).toBe('sess-compact-001');

    fireEvent.click(screen.getByTestId('mock-compaction-preview-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('mock-compaction-preview-modal')).toBeNull();
    });

    // Re-open, then switch sessionId -> modal state must reset cleanly
    fireEvent.click(chip);
    await screen.findByTestId('mock-compaction-preview-modal');

    const otherDetail = {
      ...highUsageDetail,
      sessionId: 'sess-compact-002',
    } as unknown as WorkbenchSessionDetail;
    rerender(
      <WorkbenchCenter
        {...baseProps()}
        detail={otherDetail}
        sessionId={otherDetail.sessionId}
        running={false}
        live={false}
      />,
    );

    await waitFor(() => {
      expect(screen.queryByTestId('mock-compaction-preview-modal')).toBeNull();
    });
  });
});
