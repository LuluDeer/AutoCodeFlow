// @vitest-environment jsdom
import { act, cleanup, render } from '@testing-library/react';
import { notification } from 'antd';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLanguage } from '../../../i18n';
import ConnectionIndicator from '../ConnectionIndicator';
import {
  OFFLINE_GRACE_MS,
  createOfflineAlertsState,
  nextOfflineCheckIn,
  stepOfflineAlerts,
} from '../offline-alerts';

const T0 = Date.parse('2026-12-30T00:00:00.000Z');
const ALERT_KEY = 'acf-connection-offline-alert';

beforeEach(async () => {
  await setLanguage('zh');
  vi.useFakeTimers();
  vi.setSystemTime(new Date(T0));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('offline alerts pure model', () => {
  it('does not show before 90s grace, shows once at/after grace', () => {
    let state = createOfflineAlertsState();
    let step = stepOfflineAlerts(state, { type: 'disconnected', at: T0 }, T0);
    state = step.state;
    expect(step.commands).toEqual([]);
    expect(nextOfflineCheckIn(state, T0 + 89_999)).toBe(1);
    expect(stepOfflineAlerts(state, { type: 'check', at: T0 + 89_999 }, T0 + 89_999).commands).toEqual([]);

    step = stepOfflineAlerts(state, { type: 'check', at: T0 + OFFLINE_GRACE_MS }, T0 + OFFLINE_GRACE_MS);
    expect(step.commands).toEqual([{ type: 'show', kind: 'offline', token: 1, replacesToken: null }]);
    expect(step.state.postingToken).toBe(1);
    expect(nextOfflineCheckIn(step.state, T0 + OFFLINE_GRACE_MS)).toBeNull();

    state = stepOfflineAlerts(step.state, { type: 'showSettled', token: 1, shown: true }, T0 + OFFLINE_GRACE_MS).state;
    expect(state.offlineToken).toBe(1);
    expect(state.postingToken).toBeNull();
  });

  it('repeated disconnected does not stack offline notices', () => {
    let state = createOfflineAlertsState();
    for (let i = 0; i < 4; i += 1) {
      state = stepOfflineAlerts(state, { type: 'disconnected', at: T0 + i * 1000 }, T0 + i * 1000).state;
    }
    const once = stepOfflineAlerts(state, { type: 'check', at: T0 + OFFLINE_GRACE_MS }, T0 + OFFLINE_GRACE_MS);
    expect(once.commands).toHaveLength(1);
    const again = stepOfflineAlerts(once.state, { type: 'disconnected', at: T0 + OFFLINE_GRACE_MS + 1000 }, T0 + OFFLINE_GRACE_MS + 1000);
    expect(again.commands).toEqual([]);
    expect(again.state).toBe(once.state);
  });

  it('recovery cancels offline notice then shows recovery notice as a pair', () => {
    let state = createOfflineAlertsState();
    state = stepOfflineAlerts(state, { type: 'disconnected', at: T0 }, T0).state;
    state = stepOfflineAlerts(state, { type: 'check', at: T0 + OFFLINE_GRACE_MS }, T0 + OFFLINE_GRACE_MS).state;
    state = stepOfflineAlerts(state, { type: 'showSettled', token: 1, shown: true }, T0 + OFFLINE_GRACE_MS).state;

    const recovered = stepOfflineAlerts(state, { type: 'connected', at: T0 + OFFLINE_GRACE_MS + 500 }, T0 + OFFLINE_GRACE_MS + 500);
    expect(recovered.commands).toEqual([
      { type: 'cancel', token: 1 },
      { type: 'show', kind: 'recovery', token: 2, replacesToken: 1 },
    ]);
    expect(recovered.state.outage).toBe(false);
    expect(recovered.state.offlineToken).toBeNull();
    expect(recovered.state.recoveryToken).toBe(2);
  });

  it('cancels stale token when an outdated show settles after recovery', () => {
    let state = createOfflineAlertsState();
    state = stepOfflineAlerts(state, { type: 'disconnected', at: T0 }, T0).state;
    // offline show token 1 is still in flight when connection returns
    state = stepOfflineAlerts(state, { type: 'check', at: T0 + OFFLINE_GRACE_MS }, T0 + OFFLINE_GRACE_MS).state;
    state = stepOfflineAlerts(state, { type: 'connected', at: T0 + OFFLINE_GRACE_MS + 10 }, T0 + OFFLINE_GRACE_MS + 10).state;

    const late = stepOfflineAlerts(state, { type: 'showSettled', token: 1, shown: true }, T0 + OFFLINE_GRACE_MS + 200);
    expect(late.commands).toEqual([{ type: 'cancel', token: 1 }]);
    expect(late.state.recoveryToken).toBe(2);
  });
});

describe('ConnectionIndicator offline alert wiring', () => {
  it('shows offline after grace and replaces it with a recovery notice on reconnect', async () => {
    const deferred: { resolve: (v: boolean) => void }[] = [];
    const open = vi.spyOn(notification, 'open').mockImplementation(
      () => new Promise<boolean>((resolve) => { deferred.push({ resolve }); }) as never,
    );
    const destroy = vi.spyOn(notification, 'destroy').mockImplementation(() => {});

    const view = render(<ConnectionIndicator state="offline" reason="stream_lost" />);
    expect(open).not.toHaveBeenCalled();

    await act(async () => { vi.advanceTimersByTime(OFFLINE_GRACE_MS); });
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0][0]).toMatchObject({ key: ALERT_KEY, type: 'warning' });

    await act(async () => { view.rerender(<ConnectionIndicator state="online" reason={null} />); });
    expect(destroy).toHaveBeenCalledWith(ALERT_KEY);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1][0]).toMatchObject({ key: ALERT_KEY, type: 'success' });

    // stale offline promise resolves late → cancel stale notice, no extra show
    await act(async () => { deferred[0]?.resolve(true); });
    expect(open).toHaveBeenCalledTimes(2);
    expect(destroy).toHaveBeenCalledWith(ALERT_KEY);
  });
});
