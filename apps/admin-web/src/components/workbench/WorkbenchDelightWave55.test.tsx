// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  within,
} from '@testing-library/react';
import { ConfigProvider } from 'antd';
import { parse, type Declaration } from 'postcss';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { client } from '../../api/client';
import { setLanguage } from '../../i18n';
import { copyText } from '../../utils/clipboard';
import { formatDateTime, formatShortTime } from '../../utils/timeFormat';
import { useSubSessionPeek } from '../../pages/workbench/useWorkbenchPeekAndGoal';
import OneTimeSecretRevealModal, {
  type OneTimeSecretRevealModalProps,
} from '../security/OneTimeSecretRevealModal';
import CanvasVersionScrubber, {
  computeVersionLineDiff,
  type CanvasVersionSnapshot,
} from './CanvasVersionScrubber';
import SessionHoverPreviewCard, {
  SESSION_PREVIEW_DEFAULT_DELAY_MS,
  type SessionHoverPreviewData,
} from './SessionHoverPreviewCard';
import WorkbenchStarterGallery, {
  WORKBENCH_STARTER_DOMAINS,
} from './WorkbenchStarterGallery';

vi.mock('../../utils/clipboard', () => ({
  copyText: vi.fn(),
}));

const mockedCopyText = vi.mocked(copyText);

let reducedMotionMatches = false;

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    value: (query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? reducedMotionMatches : false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }),
  });
});

beforeEach(async () => {
  vi.clearAllMocks();
  reducedMotionMatches = false;
  mockedCopyText.mockResolvedValue(true);
  await setLanguage('en');
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.restoreAllMocks();
});

describe('WorkbenchStarterGallery', () => {
  it('renders 5 enterprise ops domains, filters cards on pill click, and passes prompt + metadata', () => {
    const onSelectStarter = vi.fn();
    render(
      <ConfigProvider>
        <WorkbenchStarterGallery onSelectStarter={onSelectStarter} />
      </ConfigProvider>,
    );

    const tablist = screen.getByRole('tablist');
    const tabs = within(tablist).getAllByRole('tab');
    expect(tabs).toHaveLength(5);
    expect(tabs.map((tab) => tab.textContent)).toEqual([
      expect.stringContaining('Incident Triage'),
      expect.stringContaining('SOP Authoring'),
      expect.stringContaining('Release & Rollout'),
      expect.stringContaining('Log & SQL Forensics'),
      expect.stringContaining('Governance Audit'),
    ]);

    // Default domain is Incident Triage
    const panel = screen.getByRole('tabpanel');
    expect(panel.getAttribute('data-domain')).toBe('incident_triage');
    expect(within(panel).getByText('P1 Latency Spike Root-Cause Triage')).toBeTruthy();

    // Switch to SOP Authoring
    fireEvent.click(screen.getByTestId('starter-domain-pill-sop_authoring'));
    const sopPanel = screen.getByRole('tabpanel');
    expect(sopPanel.getAttribute('data-domain')).toBe('sop_authoring');
    expect(within(sopPanel).getByText('Production Hotfix Runbook SOP')).toBeTruthy();
    expect(within(sopPanel).queryByText('P1 Latency Spike Root-Cause Triage')).toBeNull();

    // Select a starter card and assert callback payload
    const card = screen.getByTestId('starter-card-sop-prod-hotfix');
    expect(card.textContent).toContain('~90s');
    expect(card.textContent).toContain('SOP Builder');
    fireEvent.click(card);

    expect(onSelectStarter).toHaveBeenCalledTimes(1);
    const [promptText, metadata] = onSelectStarter.mock.calls[0];
    expect(promptText).toContain('production hotfix SOP');
    expect(metadata).toMatchObject({
      id: 'sop-prod-hotfix',
      domain: 'sop_authoring',
      estimatedRuntime: '~90s',
      capabilityBadge: 'SOP Builder',
      sessionKind: 'sop_authoring',
    });
  });

  it('supports keyboard arrow, Home, and End navigation across domain pills', () => {
    const onDomainChange = vi.fn();
    render(
      <ConfigProvider>
        <WorkbenchStarterGallery
          onSelectStarter={vi.fn()}
          onDomainChange={onDomainChange}
        />
      </ConfigProvider>,
    );

    const firstTab = screen.getByTestId('starter-domain-pill-incident_triage');
    firstTab.focus();
    expect(firstTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(firstTab, { key: 'ArrowRight' });
    const secondTab = screen.getByTestId('starter-domain-pill-sop_authoring');
    expect(secondTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(secondTab);

    fireEvent.keyDown(secondTab, { key: 'End' });
    const lastTab = screen.getByTestId('starter-domain-pill-governance_audit');
    expect(lastTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(lastTab);

    // Wrapping ArrowRight from last returns to first
    fireEvent.keyDown(lastTab, { key: 'ArrowRight' });
    expect(firstTab.getAttribute('aria-selected')).toBe('true');
    expect(document.activeElement).toBe(firstTab);

    // Wrapping ArrowLeft from first jumps to last
    fireEvent.keyDown(firstTab, { key: 'ArrowLeft' });
    expect(lastTab.getAttribute('aria-selected')).toBe('true');

    fireEvent.keyDown(lastTab, { key: 'Home' });
    expect(firstTab.getAttribute('aria-selected')).toBe('true');
    expect(onDomainChange).toHaveBeenCalledWith('sop_authoring');
    expect(onDomainChange).toHaveBeenCalledWith('governance_audit');
  });

  it('contains zero OA HR/leave/reimbursement copy and switches cleanly to zh locale', async () => {
    const forbiddenRe = /\b(reimbursement|leave request|vacation|payroll|hr approval)\b/i;
    const { rerender } = render(
      <ConfigProvider>
        <WorkbenchStarterGallery onSelectStarter={vi.fn()} />
      </ConfigProvider>,
    );

    for (const domain of WORKBENCH_STARTER_DOMAINS) {
      fireEvent.click(screen.getByTestId(`starter-domain-pill-${domain}`));
      const text = screen.getByTestId('workbench-starter-gallery').textContent ?? '';
      expect(text).not.toMatch(forbiddenRe);
      // No Chinese fullwidth punctuation in EN mode
      expect(text).not.toMatch(/[：（）【】，。、；！？]/);
    }

    await act(async () => {
      await setLanguage('zh');
    });
    rerender(
      <ConfigProvider>
        <WorkbenchStarterGallery onSelectStarter={vi.fn()} />
      </ConfigProvider>,
    );
    expect(screen.getByTestId('starter-domain-pill-incident_triage').textContent).toContain(
      '故障排查',
    );
  });
});

describe('SessionHoverPreviewCard', () => {
  const sampleSession: SessionHoverPreviewData = {
    sessionId: 'sess-ops-42',
    title: 'Canary 5xx Surge Triage — Payment Gateway',
    status: 'waiting_approval',
    statusLabel: 'Awaiting approval',
    employeeName: 'SRE Copilot',
    employeeRole: 'On-Call',
    unread: true,
    unreadCount: 3,
    stepCount: 14,
    updatedAt: '2026-12-27T02:40:00.000Z',
    exchange: {
      lastUserMessage: 'Compare canary error budget against baseline before rollback.',
      lastAssistantMessage:
        'Detected 4.8x 502 spike on eu-west-1 pod pool; prepared rollback plan pending approval.',
    },
  };

  it('honors 260ms hover intent delay and cancels cleanly on early mouseleave', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-27T02:50:00.000Z'));

    render(
      <ConfigProvider>
        <SessionHoverPreviewCard session={sampleSession}>
          <button type="button" data-testid="rail-row-btn">
            Session Row
          </button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );

    const anchor = screen.getByTestId('session-hover-anchor-sess-ops-42');

    // Quick sweep across row: hover then leave before 260ms
    fireEvent.mouseEnter(anchor);
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS - 1);
    });
    expect(screen.queryByTestId('session-hover-preview-sess-ops-42')).toBeNull();

    fireEvent.mouseLeave(anchor);
    act(() => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.queryByTestId('session-hover-preview-sess-ops-42')).toBeNull();

    // Sustained hover for 260ms reveals preview popover with rich metadata
    fireEvent.mouseEnter(anchor);
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS);
    });

    const popover = screen.getByTestId('session-hover-preview-sess-ops-42');
    expect(popover).toBeTruthy();
    expect(within(popover).getByTestId('session-hover-preview-title').textContent).toBe(
      sampleSession.title,
    );
    expect(within(popover).getByTestId('session-hover-preview-employee').textContent).toContain(
      'SRE Copilot',
    );
    expect(within(popover).getByTestId('session-hover-preview-unread').textContent).toContain(
      '3 unread',
    );
    expect(within(popover).getByTestId('session-hover-preview-status').textContent).toContain(
      'Awaiting approval',
    );
    expect(within(popover).getByTestId('session-hover-preview-user').textContent).toContain(
      'Compare canary error budget',
    );
    expect(within(popover).getByTestId('session-hover-preview-assistant').textContent).toContain(
      'Detected 4.8x 502 spike',
    );
    expect(within(popover).getByTestId('session-hover-preview-steps').textContent).toContain(
      '14 steps',
    );
    expect(within(popover).getByTestId('session-hover-preview-time').getAttribute('title')).toBe(
      formatDateTime(sampleSession.updatedAt),
    );
  });

  it('opens via keyboard focus and dismisses immediately on Escape or blur', () => {
    vi.useFakeTimers();

    render(
      <ConfigProvider>
        <SessionHoverPreviewCard session={sampleSession}>
          <button type="button" data-testid="rail-row-focus-btn">
            Session Row
          </button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );

    const rowBtn = screen.getByTestId('rail-row-focus-btn');
    // Pointer click should not spuriously trigger focus preview
    fireEvent.pointerDown(rowBtn);
    fireEvent.focus(rowBtn);
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS);
    });
    expect(screen.queryByTestId('session-hover-preview-sess-ops-42')).toBeNull();

    // Keyboard focus reveals preview after intent delay
    fireEvent.blur(rowBtn);
    fireEvent.focus(rowBtn);
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS);
    });
    expect(screen.getByTestId('session-hover-preview-sess-ops-42')).toBeTruthy();

    fireEvent.keyDown(rowBtn, { key: 'Escape' });
    expect(screen.queryByTestId('session-hover-preview-sess-ops-42')).toBeNull();
  });

  it('omits empty exchange block when snippets are omitted, and renders it when exchange is explicitly empty or stepCount is 0', () => {
    vi.useFakeTimers();

    const omittedSnippets: SessionHoverPreviewData = {
      sessionId: 'sess-no-snippets',
      title: 'Summary-Only Rail Session',
      status: 'running',
      stepCount: 8,
    };

    const { rerender } = render(
      <ConfigProvider>
        <SessionHoverPreviewCard session={omittedSnippets}>
          <button type="button">Row</button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );

    fireEvent.mouseEnter(screen.getByTestId('session-hover-anchor-sess-no-snippets'));
    act(() => {
      vi.advanceTimersByTime(SESSION_PREVIEW_DEFAULT_DELAY_MS);
    });
    const omittedPopover = screen.getByTestId('session-hover-preview-sess-no-snippets');
    expect(within(omittedPopover).queryByTestId('session-hover-preview-exchange')).toBeNull();
    expect(omittedPopover.textContent).not.toContain('No messages yet in this session.');

    // Explicitly empty exchange object -> shows empty exchange message
    rerender(
      <ConfigProvider>
        <SessionHoverPreviewCard
          session={{
            ...omittedSnippets,
            sessionId: 'sess-explicit-empty',
            exchange: {},
          }}
        >
          <button type="button">Row</button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );
    const explicitPopover = screen.getByTestId('session-hover-preview-sess-explicit-empty');
    expect(within(explicitPopover).getByTestId('session-hover-preview-exchange').textContent).toContain(
      'No messages yet in this session.',
    );

    // stepCount === 0 -> shows empty exchange message even without exchange object
    rerender(
      <ConfigProvider>
        <SessionHoverPreviewCard
          session={{
            sessionId: 'sess-zero-steps',
            title: 'Fresh Session',
            status: 'pending',
            stepCount: 0,
          }}
        >
          <button type="button">Row</button>
        </SessionHoverPreviewCard>
      </ConfigProvider>,
    );
    const zeroPopover = screen.getByTestId('session-hover-preview-sess-zero-steps');
    expect(within(zeroPopover).getByTestId('session-hover-preview-exchange').textContent).toContain(
      'No messages yet in this session.',
    );
  });
});

describe('useSubSessionPeek race & abort guards', () => {
  it('aborts in-flight peek detail on switch/close/unmount and drops stale responses', async () => {
    let resolveA!: (value: unknown) => void;
    let signalA: AbortSignal | undefined;
    let signalB: AbortSignal | undefined;

    const getSpy = vi.spyOn(client, 'get').mockImplementation((url, config) => {
      const sig = (config as { signal?: AbortSignal } | undefined)?.signal;
      if (url === '/workbench/sessions/sub-a') {
        signalA = sig;
        return new Promise((resolve) => {
          resolveA = resolve;
        }) as never;
      }
      if (url === '/workbench/sessions/sub-b') {
        signalB = sig;
        return Promise.resolve({
          status: 'succeeded',
          title: 'Sub B Loaded',
          steps: [{ seq: 1, role: 'assistant', content: 'Sub B output' }],
          toolCalls: [],
        }) as never;
      }
      return Promise.reject(new Error(`Unexpected GET ${url}`)) as never;
    });

    try {
      const { result, unmount } = renderHook(() => useSubSessionPeek());

      act(() => {
        result.current.openPeek({
          sessionId: 'sub-a',
          parentSessionId: 'parent-1',
          title: 'Sub A',
          status: 'running',
        } as never);
      });
      expect(signalA?.aborted).toBe(false);

      // Rapidly switch to Sub B before Sub A finishes -> aborts Sub A
      await act(async () => {
        result.current.openPeek({
          sessionId: 'sub-b',
          parentSessionId: 'parent-1',
          title: 'Sub B',
          status: 'running',
        } as never);
        await Promise.resolve();
      });

      expect(signalA?.aborted).toBe(true);
      expect(result.current.subSession?.subSessionId).toBe('sub-b');
      expect(result.current.subSession?.title).toBe('Sub B Loaded');

      // Stale Sub A response resolving late must NOT overwrite Sub B
      await act(async () => {
        resolveA({
          status: 'failed',
          title: 'Stale Sub A',
          steps: [{ seq: 1, role: 'assistant', content: 'Stale A' }],
          toolCalls: [],
        });
        await Promise.resolve();
      });
      expect(result.current.subSession?.subSessionId).toBe('sub-b');
      expect(result.current.subSession?.title).toBe('Sub B Loaded');

      // Re-open pending Sub A and closePeek -> aborts in-flight fetch
      act(() => {
        result.current.openPeek({
          sessionId: 'sub-a',
          parentSessionId: 'parent-1',
          title: 'Sub A Again',
          status: 'running',
        } as never);
      });
      expect(signalA?.aborted).toBe(false);
      act(() => {
        result.current.closePeek();
      });
      expect(signalA?.aborted).toBe(true);
      expect(result.current.open).toBe(false);

      // Open pending Sub A and unmount -> aborts cleanly
      act(() => {
        result.current.openPeek({
          sessionId: 'sub-a',
          parentSessionId: 'parent-1',
          title: 'Sub A Unmount',
          status: 'running',
        } as never);
      });
      expect(signalA?.aborted).toBe(false);
      unmount();
      expect(signalA?.aborted).toBe(true);
      expect(signalB).toBeDefined();
    } finally {
      getSpy.mockRestore();
    }
  });
});

describe('CanvasVersionScrubber', () => {
  const versions: CanvasVersionSnapshot[] = [
    {
      id: 'ver-1',
      version: 1,
      content: 'service: billing-api\nreplicas: 2\ncanary: false',
      createdAt: '2026-12-27T01:00:00.000Z',
      author: 'Release Planner',
      stepLabel: 2,
    },
    {
      id: 'ver-2',
      version: 2,
      content: 'service: billing-api\nreplicas: 4\ncanary: true',
      createdAt: '2026-12-27T01:30:00.000Z',
      author: 'SRE Copilot',
      stepLabel: 5,
    },
    {
      id: 'ver-3',
      version: 3,
      content: 'service: billing-api\nreplicas: 4\ncanary: true\nrollbackOn5xxPct: 1.5',
      createdAt: '2026-12-27T02:15:00.000Z',
      author: 'SRE Copilot',
      stepLabel: 8,
    },
  ];

  it('navigates v1..vN with arrows/pills, shows compact line diff, and restores historical versions', () => {
    const onSelectVersion = vi.fn();
    const onRestore = vi.fn();

    render(
      <ConfigProvider>
        <CanvasVersionScrubber
          versions={versions}
          onSelectVersion={onSelectVersion}
          onRestore={onRestore}
        />
      </ConfigProvider>,
    );

    // Defaults to v3 (Latest)
    expect(screen.getByTestId('canvas-version-status-badge').textContent).toContain('Latest');
    expect(screen.getByTestId('canvas-version-author').textContent).toContain(
      'SRE Copilot · Step #8',
    );
    expect(screen.getByTestId('canvas-version-timestamp').textContent).toContain(
      formatShortTime(versions[2].createdAt),
    );
    expect((screen.getByTestId('canvas-version-next-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('canvas-version-restore-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );

    // Toggle Diff vs Previous on v3
    fireEvent.click(screen.getByTestId('canvas-version-diff-toggle'));
    const diffPanel = screen.getByTestId('canvas-version-diff-panel');
    expect(diffPanel.textContent).toContain('rollbackOn5xxPct: 1.5');
    expect(diffPanel.textContent).toContain('+1');

    // Scrub back to v2 via Prev arrow
    fireEvent.click(screen.getByTestId('canvas-version-prev-btn'));
    expect(onSelectVersion).toHaveBeenCalledWith(versions[1]);
    expect(screen.getByTestId('canvas-version-status-badge').textContent).toContain('Historical');
    expect((screen.getByTestId('canvas-version-restore-btn') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // Click Restore This Version on v2
    fireEvent.click(screen.getByTestId('canvas-version-restore-btn'));
    expect(onRestore).toHaveBeenCalledWith('ver-2', versions[1]);

    // Jump to v1 via version pill: Prev and Diff toggle become disabled
    fireEvent.click(screen.getByTestId('canvas-version-pill-v1'));
    expect((screen.getByTestId('canvas-version-prev-btn') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect((screen.getByTestId('canvas-version-diff-toggle') as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(screen.queryByTestId('canvas-version-diff-panel')).toBeNull();
  });

  it('computes accurate line diffs for modified and identical snapshots', () => {
    const changed = computeVersionLineDiff('a\nb\nc', 'a\nb2\nc\nd');
    expect(changed.identical).toBe(false);
    expect(changed.added).toBe(2);
    expect(changed.removed).toBe(1);

    const same = computeVersionLineDiff('line1\nline2', 'line1\nline2');
    expect(same.identical).toBe(true);
    expect(same.added).toBe(0);
    expect(same.removed).toBe(0);
  });
});

describe('OneTimeSecretRevealModal', () => {
  const SECRET_VALUE = 'acf_live_9f83b21c4a7d6e50123456789abcdef0';

  function renderSecretModal(props: Partial<OneTimeSecretRevealModalProps> = {}) {
    const defaultProps: OneTimeSecretRevealModalProps = {
      open: true,
      secretValue: SECRET_VALUE,
      secretName: 'prod-ci-executor-token',
      secretType: 'Executor Token',
      keyPrefix: 'acf_live_',
      createdAt: '2026-12-27T02:00:00.000Z',
      onClose: vi.fn(),
      onCopy: vi.fn(),
      onDismissBlocked: vi.fn(),
      ...props,
    };
    const result = render(
      <ConfigProvider>
        <OneTimeSecretRevealModal {...defaultProps} />
      </ConfigProvider>,
    );
    return { ...result, props: defaultProps };
  }

  it('masks secret by default and toggles raw visibility via Reveal/Hide button', () => {
    renderSecretModal();

    const valueEl = screen.getByTestId('secret-reveal-value');
    expect(valueEl.getAttribute('data-revealed')).toBe('false');
    expect(valueEl.textContent).not.toContain(SECRET_VALUE);
    expect(valueEl.textContent).toContain('acf_live_');

    const toggleBtn = screen.getByTestId('secret-reveal-toggle-btn');
    fireEvent.click(toggleBtn);
    expect(valueEl.getAttribute('data-revealed')).toBe('true');
    expect(valueEl.textContent).toBe(SECRET_VALUE);

    fireEvent.click(toggleBtn);
    expect(valueEl.getAttribute('data-revealed')).toBe('false');
    expect(valueEl.textContent).not.toContain(SECRET_VALUE);
  });

  it('blocks Escape and backdrop dismissal until copied or confirmed, shaking and raising role="alert"', () => {
    const { props } = renderSecretModal();

    const doneBtn = screen.getByTestId('secret-reveal-done-btn') as HTMLButtonElement;
    expect(doneBtn.disabled).toBe(true);
    expect(screen.queryByRole('alert')).toBeNull();

    // Attempt Escape dismissal -> blocked + GPU micro-shake + role="alert"
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onDismissBlocked).toHaveBeenCalledWith('escape');
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('secret-reveal-modal-body').getAttribute('data-shaking')).toBe(
      'true',
    );
    expect(document.querySelector('.acf-w55-secret-modal--shaking')).toBeTruthy();

    // Attempt backdrop click dismissal -> also blocked
    const modalWrap = document.querySelector('.ant-modal-wrap') as HTMLElement | null;
    expect(modalWrap).toBeTruthy();
    if (modalWrap) {
      fireEvent.mouseDown(modalWrap);
      fireEvent.click(modalWrap);
    }
    expect(props.onClose).not.toHaveBeenCalled();
    expect(props.onDismissBlocked).toHaveBeenCalledWith('backdrop');

    // Check confirmation checkbox -> unlocks Done & Close and clears alert
    const checkbox = screen.getByTestId('secret-reveal-confirm-checkbox');
    fireEvent.click(checkbox);
    expect(doneBtn.disabled).toBe(false);
    expect(screen.queryByRole('alert')).toBeNull();

    fireEvent.click(doneBtn);
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('unlocks dismissal after Copy Secret succeeds and auto-clears copied button state', async () => {
    vi.useFakeTimers();
    const { props } = renderSecretModal({ copyFeedbackMs: 1500 });

    const copyBtn = screen.getByTestId('secret-reveal-copy-btn');
    await act(async () => {
      fireEvent.click(copyBtn);
      await Promise.resolve();
    });

    expect(mockedCopyText).toHaveBeenCalledWith(SECRET_VALUE);
    expect(props.onCopy).toHaveBeenCalledWith(SECRET_VALUE);
    expect(copyBtn.textContent).toContain('Copied');
    expect((screen.getByTestId('secret-reveal-done-btn') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // Auto-clear button label after copyFeedbackMs while keeping modal unlock intact
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    expect(copyBtn.textContent).toContain('Copy Secret');
    expect((screen.getByTestId('secret-reveal-done-btn') as HTMLButtonElement).disabled).toBe(
      false,
    );

    // Escape is now permitted after copying
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it('suppresses shake animation under prefers-reduced-motion while still blocking dismissal', () => {
    reducedMotionMatches = true;
    const { props } = renderSecretModal();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toBeTruthy();
    expect(screen.getByTestId('secret-reveal-modal-body').getAttribute('data-shaking')).toBe(
      'false',
    );
    expect(document.querySelector('.acf-w55-secret-modal--shaking')).toBeNull();
  });
});

describe('Wave 55 CSS Design System & Motion Guardrails', () => {
  const cssPath = resolve(__dirname, 'workbench-delight-wave55.css');
  const css = readFileSync(cssPath, 'utf-8');

  it('declares zero transition: all and zero layout transition properties', () => {
    expect(css).not.toMatch(/transition\s*:\s*all\b/i);
    expect(css).not.toMatch(/transition-property\s*:[^;]*\ball\b/i);

    const root = parse(css, { from: 'workbench-delight-wave55.css' });
    const TIMING = new Set(['transition-duration', 'transition-timing-function', 'transition-delay']);
    const LAYOUT_RE =
      /^(all|left|right|top|bottom|inset|width|height|inline-size|block-size|min-|max-|margin|padding|flex|grid)$/i;

    root.walkRules((rule) => {
      const decls = rule.nodes.filter((n): n is Declaration => n.type === 'decl');
      const hasTiming = decls.some(
        (d) => TIMING.has(d.prop.toLowerCase()) && !d.value.includes('0.01ms'),
      );
      const propDecl = decls.find((d) => d.prop.toLowerCase() === 'transition-property');
      if (hasTiming) {
        expect(propDecl, `Rule "${rule.selector}" missing transition-property`).toBeTruthy();
      }
      if (propDecl && propDecl.value.trim().toLowerCase() !== 'none') {
        for (const token of propDecl.value.split(',').map((s) => s.trim())) {
          expect(
            LAYOUT_RE.test(token),
            `Disallowed layout transition property "${token}" in "${rule.selector}"`,
          ).toBe(false);
        }
      }
    });
  });

  it('includes dark theme token overrides and prefers-reduced-motion downgrade', () => {
    expect(css).toContain("html[data-theme='dark']");
    expect(css).toContain('--acf-color-');
    expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
    expect(css).toContain('.acf-w55-secret-modal--shaking');
  });
});
