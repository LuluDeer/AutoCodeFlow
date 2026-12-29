/**
 * R80-U2 · 三态判定 / 去抖 / 自动恢复封顶的纯函数用例。
 */
import { describe, expect, it } from 'vitest';
import {
  CONNECTION_AUTO_RETRY_DELAYS_MS,
  CONNECTION_AUTO_RETRY_LIMIT,
  CONNECTION_DEBOUNCE_MS,
  advanceConnectionRuntime,
  connectionCountdownSeconds,
  createConnectionDebounce,
  INITIAL_CONNECTION_RUNTIME,
  planConnectionRetry,
  resolveConnectionState,
  retryCountdownSeconds,
  stepConnectionDebounce,
} from '../connection-status';

describe('resolveConnectionState 三态判定', () => {
  it('online：浏览器在线且流 live / 无会话', () => {
    expect(resolveConnectionState({ browserOnline: true, streamStatus: 'live', now: 1000 })).toEqual({ state: 'online', reason: null });
    expect(resolveConnectionState({ browserOnline: true, streamStatus: null, now: 1000 })).toEqual({ state: 'online', reason: null });
  });
  it('degraded：polling / reconnecting / connecting', () => {
    expect(resolveConnectionState({ browserOnline: true, streamStatus: 'polling', now: 1000 })).toEqual({ state: 'degraded', reason: 'stream_polling' });
    expect(resolveConnectionState({ browserOnline: true, streamStatus: 'reconnecting', now: 1000 })).toEqual({ state: 'degraded', reason: 'stream_reconnecting' });
    expect(resolveConnectionState({ browserOnline: true, streamStatus: 'connecting', now: 1000 })).toEqual({ state: 'degraded', reason: 'stream_connecting' });
  });
  it('offline：浏览器离线或流 lost', () => {
    expect(resolveConnectionState({ browserOnline: false, streamStatus: 'live', now: 1000 })).toEqual({ state: 'offline', reason: 'browser_offline' });
    expect(resolveConnectionState({ browserOnline: true, streamStatus: 'lost', now: 1000 })).toEqual({ state: 'offline', reason: 'stream_lost' });
  });
});

describe('去抖：短于 ~2s 的抖动不闪提示', () => {
  it('1.5s 抖动不对外展示，满 2s 才切换，恢复 online 立即生效', () => {
    let deb = createConnectionDebounce(0);
    deb = stepConnectionDebounce(deb, 'degraded', 1000);
    expect(deb.shown).toBe('online');
    expect(deb.candidate).toBe('degraded');
    deb = stepConnectionDebounce(deb, 'online', 1500);
    expect(deb.shown).toBe('online');
    expect(deb.candidate).toBe('online');
    deb = stepConnectionDebounce(deb, 'degraded', 2000);
    deb = stepConnectionDebounce(deb, 'degraded', 2000 + CONNECTION_DEBOUNCE_MS - 1);
    expect(deb.shown).toBe('online');
    deb = stepConnectionDebounce(deb, 'degraded', 2000 + CONNECTION_DEBOUNCE_MS);
    expect(deb.shown).toBe('degraded');
    deb = stepConnectionDebounce(deb, 'online', 2000 + CONNECTION_DEBOUNCE_MS + 1);
    expect(deb.shown).toBe('online');
  });
});

describe('自动恢复封顶后转人工', () => {
  it('倒计时到 0 触发重试；预算用尽后 manualOnly、不再自动排程', () => {
    let rt = INITIAL_CONNECTION_RUNTIME;
    const verdict = { state: 'degraded' as const, reason: 'stream_polling' as const };
    // 去抖通过后进入 degraded，排第一次自动重试
    rt = advanceConnectionRuntime(rt, verdict, 0).runtime;
    rt = advanceConnectionRuntime(rt, verdict, CONNECTION_DEBOUNCE_MS).runtime;
    expect(rt.shown).toBe('degraded');
    expect(rt.manualOnly).toBe(false);
    expect(rt.deadlineAt).toBe(CONNECTION_DEBOUNCE_MS + CONNECTION_AUTO_RETRY_DELAYS_MS[0]);

    let fires = 0;
    let t = rt.deadlineAt as number;
    for (let i = 0; i < CONNECTION_AUTO_RETRY_LIMIT; i += 1) {
      const step = advanceConnectionRuntime(rt, verdict, t);
      if (step.fireRetry) fires += 1;
      rt = step.runtime;
      if (rt.deadlineAt !== null) t = rt.deadlineAt;
    }
    expect(fires).toBe(CONNECTION_AUTO_RETRY_LIMIT);
    expect(rt.manualOnly).toBe(true);
    expect(rt.deadlineAt).toBeNull();
    // 继续推进时间也不自增倒计时 / 不再次触发
    const after = advanceConnectionRuntime(rt, verdict, t + 600_000);
    expect(after.fireRetry).toBe(false);
    expect(connectionCountdownSeconds(after.runtime.deadlineAt, t + 600_000)).toBeNull();
  });
  it('planConnectionRetry / retryCountdownSeconds 边界', () => {
    expect(planConnectionRetry(0).manualOnly).toBe(false);
    expect(planConnectionRetry(CONNECTION_AUTO_RETRY_LIMIT).manualOnly).toBe(true);
    expect(retryCountdownSeconds(5000, 0)).toBe(5);
    expect(retryCountdownSeconds(5000, 4999)).toBe(1);
    expect(retryCountdownSeconds(5000, 6000)).toBe(0);
    expect(retryCountdownSeconds(null, 0)).toBeNull();
  });
});
