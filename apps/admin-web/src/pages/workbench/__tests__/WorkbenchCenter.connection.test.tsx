// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkbenchSessionDetail } from '../types-public';
import WorkbenchCenter from '../WorkbenchCenter';
import * as ephemeralApi from '../../../api/ephemeralAndPrefs';
import { setLanguage } from '../../../i18n';

vi.mock('../../components/workbench/WorkbenchStarterGallery', () => ({ default: () => null }));
vi.mock('../../components/workbench/WorkbenchPersonaAndKnobsBar', () => ({ default: () => null }));
vi.mock('../../components/workbench/WorkbenchQuickMetricsStrip', () => ({ default: () => null }));
vi.mock('../../components/workbench/SelectionQuotePopover', () => ({ default: () => null }));
vi.mock('../../components/workbench/WorkbenchConnectionBanner', () => ({
  default: ({ state }: { state: string }) =>
    state === 'live' ? null : <div data-testid="workbench-connection-banner" data-state={state} />
}));
vi.mock('../../components/workbench/EphemeralSessionBanner', () => ({ default: () => null }));

const DETAIL = {
  sessionId: 'sess-conn-1',
  title: 'Connection session',
  kind: 'chat',
  status: 'running',
  steps: [],
  toolCalls: [],
  approvalItems: [],
  artifacts: [],
} as unknown as WorkbenchSessionDetail;

function baseProps() {
  return {
    detail: DETAIL,
    sessionId: DETAIL.sessionId,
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

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});
beforeEach(async () => {
  await setLanguage('zh');
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-30T00:00:00.000Z'));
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
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('WorkbenchCenter 统一连接提示', () => {
  it('接入后仅出现一条连接提示，不与旧 reconnect-reason chip 重复', async () => {
    render(<WorkbenchCenter {...baseProps()} streamStatus="lost" reconnectReason="worker_exit" onReconnectStream={vi.fn()} />);
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.getAllByTestId('workbench-connection-status')).toHaveLength(1);
    expect(screen.queryByTestId('workbench-reconnect-reason')).toBeNull();
    const retry = screen.getByTestId('workbench-connection-status-retry');
    expect(retry.getAttribute('aria-label')).toBeTruthy();
  });
  it('运行中 polling：时间线横幅与会话头不重复，仅出现一条连接提示', async () => {
    render(<WorkbenchCenter {...baseProps()} running streamStatus="polling" />);
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.getAllByTestId('workbench-connection-banner')).toHaveLength(1);
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });
  it('在线态有已重连原因时保留原提示且仅一条', async () => {
    render(<WorkbenchCenter {...baseProps()} streamStatus="live" reconnectReason="worker_exit" />);
    await act(async () => {});
    expect(screen.getAllByTestId('workbench-reconnect-reason')).toHaveLength(1);
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });
});