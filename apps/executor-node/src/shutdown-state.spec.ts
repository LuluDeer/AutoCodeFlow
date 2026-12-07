/**
 * R256 · shutdown-state 停机边沿通知的最小行为锁。
 *
 * `isExecutorShuttingDown()` 的布尔读已有大量间接覆盖，但本轮新增的
 * `onExecutorShutdown()` 是**边沿**语义，三个容易写错的点此前没有直接单测：
 *   ① 已处于停机态时注册必须**同步**回调（调用方依赖它消除「查完 false、
 *      注册前刚好置 true」的漏通知窗口）；
 *   ② 只在 false → true 触发一次（重复置 true / 重复信号不得重复通知）；
 *   ③ `resetShutdownStateForTest` 必须同时复位状态与监听器集合（否则测试间
 *      串扰：上一个用例挂上的监听器会被下一个用例的 setExecutorShuttingDown
 *      误触发）。
 */
import {
  isExecutorShuttingDown,
  onExecutorShutdown,
  setExecutorShuttingDown,
  resetShutdownStateForTest,
} from './shutdown-state';

describe('R256 shutdown-state 停机边沿通知', () => {
  afterEach(() => {
    resetShutdownStateForTest();
  });

  it('已停机时注册：立即同步回调一次，且取消函数可安全调用/不重复触发', () => {
    setExecutorShuttingDown(true);
    const listener = jest.fn();

    const unsubscribe = onExecutorShutdown(listener);

    expect(listener).toHaveBeenCalledTimes(1); // 注册即回调（同步，不是等下一个 tick）
    expect(() => unsubscribe()).not.toThrow();
    expect(listener).toHaveBeenCalledTimes(1);
    // 重复置 true 也不得因本次注册再触发一次。
    setExecutorShuttingDown(true);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(isExecutorShuttingDown()).toBe(true);
  });

  it('false→true 只通知一次：重复置 true 不重复触发，取消后也不再收到', () => {
    const first = jest.fn();
    const second = jest.fn();
    const offFirst = onExecutorShutdown(first);
    const offSecond = onExecutorShutdown(second);
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();

    setExecutorShuttingDown(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    // 重复置 true（重复信号/测试重复调用）不得再次通知。
    setExecutorShuttingDown(true);
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledTimes(1);

    // 取消函数对已触发的监听器是 no-op，不抛错。
    expect(() => offFirst()).not.toThrow();
    expect(() => offSecond()).not.toThrow();
  });

  it('reset 复位状态并清空监听器：复位前挂上的监听器不得被后续停机误触发', () => {
    const pending = jest.fn();
    onExecutorShutdown(pending); // 停机前注册、尚未触发
    expect(pending).not.toHaveBeenCalled();

    resetShutdownStateForTest();
    expect(isExecutorShuttingDown()).toBe(false);

    // reset 之后再次停机：旧监听器已被清空，新监听器正常收到一次。
    const fresh = jest.fn();
    onExecutorShutdown(fresh);
    setExecutorShuttingDown(true);
    expect(pending).not.toHaveBeenCalled();
    expect(fresh).toHaveBeenCalledTimes(1);
  });
});
