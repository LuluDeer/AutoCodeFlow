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
  it('R82-X4：live 且 lastSyncedAt 超过陈旧阈值 → 降级（stale）提示；新鲜时无提示', async () => {
    const now = Date.now();
    const stale = render(
      <WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={now - 130_000} />,
    );
    await act(async () => { vi.advanceTimersByTime(2100); });
    const indicator = screen.getByTestId('workbench-connection-status');
    expect(indicator.getAttribute('data-state')).toBe('degraded');
    expect(indicator.getAttribute('data-reason')).toBe('stale');
    stale.unmount();

    render(<WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={now} />);
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });

  it('R82-X5：心跳持续刷新 lastSyncedAt 时，空闲超过陈旧阈值也不进入降级', async () => {
    const view = render(
      <WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={Date.now()} />,
    );
    await act(async () => {});
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();

    // 模拟服务端每 15s 一次 heartbeat → onSynced(Date.now()) → 父层刷新 lastSyncedAt。
    for (let i = 1; i <= 9; i += 1) {
      await act(async () => { vi.advanceTimersByTime(15_000); });
      view.rerender(
        <WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={Date.now()} />,
      );
    }
    // 已过去 135s（> 120s 陈旧阈值），但心跳一直正常 ⇒ 不应降级。
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });

  it('R82-X5：无心跳超过陈旧阈值仍进入降级（保留误报防线）', async () => {
    const start = Date.now();
    const view = render(
      <WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={start} />,
    );
    await act(async () => {});
    await act(async () => { vi.advanceTimersByTime(130_000); });
    // 没有任何心跳刷新 → 下一次渲染时按陈旧判定。
    view.rerender(
      <WorkbenchCenter {...baseProps()} streamStatus="live" lastSyncedAt={start} />,
    );
    await act(async () => { vi.advanceTimersByTime(2100); });
    const indicator = screen.getByTestId('workbench-connection-status');
    expect(indicator.getAttribute('data-state')).toBe('degraded');
    expect(indicator.getAttribute('data-reason')).toBe('stale');
  });

  it('在线态有已重连原因时保留原提示且仅一条', async () => {
    render(<WorkbenchCenter {...baseProps()} streamStatus="live" reconnectReason="worker_exit" />);
    await act(async () => {});
    expect(screen.getAllByTestId('workbench-reconnect-reason')).toHaveLength(1);
    expect(screen.queryByTestId('workbench-connection-status')).toBeNull();
  });
});