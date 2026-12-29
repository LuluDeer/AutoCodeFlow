// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WorkbenchCenter from './WorkbenchCenter';
import type { WorkbenchSessionDetail } from './types-public';
import * as ephemeralApi from '../../api/ephemeralAndPrefs';
import i18n from '../../i18n';

vi.mock('../../components/workbench/WorkbenchStarterGallery', () => ({
  default: () => null,
}));

vi.mock('../../components/workbench/EphemeralSessionBanner', () => ({
  default: () => null,
}));

const DETAIL = {
  sessionId: 'sess-back-latest-1',
  title: 'Top anchor session',
  kind: 'chat',
  status: 'done',
  createdBy: 'user:alice',
  steps: [
    { seq: 1, role: 'user', content: 'Read the history', createdAt: '2026-12-29T00:00:00.000Z' },
    { seq: 2, role: 'assistant', content: 'History body', createdAt: '2026-12-29T00:00:01.000Z' },
  ],
  toolCalls: [],
  approvalItems: [],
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

function setScrollMetrics(
  el: HTMLElement,
  metrics: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, 'scrollHeight', { value: metrics.scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: metrics.clientHeight, configurable: true });
  el.scrollTop = metrics.scrollTop;
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

beforeEach(() => {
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
});

describe('WorkbenchCenter — status-bar back-to-latest entry while reading history', () => {
  it('shows a status-bar back-to-latest chip only after the timeline leaves the bottom', async () => {
    render(<WorkbenchCenter {...baseProps()} detail={DETAIL} sessionId={DETAIL.sessionId} />);
    const scroller = document.querySelector('.cxwb-timeline-scroll') as HTMLDivElement;
    expect(scroller).toBeTruthy();
    expect(screen.queryByTestId('workbench-center-back-latest')).toBeNull();

    setScrollMetrics(scroller, { scrollHeight: 1400, clientHeight: 400, scrollTop: 120 });
    fireEvent.scroll(scroller);

    await waitFor(() => {
      expect(screen.getByTestId('workbench-center-back-latest')).toBeTruthy();
    });
    expect(screen.getByTestId('workbench-center-back-latest').textContent).toContain(
      i18n.t('workbench.timeline.backToLatest'),
    );

    // Return to the bottom -> chip disappears.
    setScrollMetrics(scroller, { scrollHeight: 1400, clientHeight: 400, scrollTop: 1000 });
    fireEvent.scroll(scroller);
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-center-back-latest')).toBeNull();
    });
  });

  it('clicking the chip scrolls the real timeline scroller to the bottom and hides itself', async () => {
    render(<WorkbenchCenter {...baseProps()} detail={DETAIL} sessionId={DETAIL.sessionId} />);
    const scroller = document.querySelector('.cxwb-timeline-scroll') as HTMLDivElement;
    setScrollMetrics(scroller, { scrollHeight: 1800, clientHeight: 400, scrollTop: 200 });
    fireEvent.scroll(scroller);
    const chip = await screen.findByTestId('workbench-center-back-latest');

    const scrollTo = vi.fn((options: ScrollToOptions) => {
      scroller.scrollTop = options.top ?? 0;
    });
    Object.defineProperty(scroller, 'scrollTo', { value: scrollTo, configurable: true });

    fireEvent.click(chip);
    expect(scrollTo).toHaveBeenCalledWith({ top: 1800, behavior: 'smooth' });
    await waitFor(() => {
      expect(screen.queryByTestId('workbench-center-back-latest')).toBeNull();
    });
  });

  it('does not leak the chip into a newly switched session', async () => {
    const { rerender } = render(
      <WorkbenchCenter {...baseProps()} detail={DETAIL} sessionId={DETAIL.sessionId} />,
    );
    const scroller = document.querySelector('.cxwb-timeline-scroll') as HTMLDivElement;
    setScrollMetrics(scroller, { scrollHeight: 1400, clientHeight: 400, scrollTop: 100 });
    fireEvent.scroll(scroller);
    await screen.findByTestId('workbench-center-back-latest');

    const nextDetail = { ...DETAIL, sessionId: 'sess-back-latest-2' } as unknown as WorkbenchSessionDetail;
    rerender(<WorkbenchCenter {...baseProps()} detail={nextDetail} sessionId={nextDetail.sessionId} />);

    await waitFor(() => {
      expect(screen.queryByTestId('workbench-center-back-latest')).toBeNull();
    });
  });
});
