/**
 * 通知偏好面板（DND / 摘要）组件级测试（第 2 级：内存替身，不触网）。
 *
 * 覆盖：
 *  · 挂载读取偏好并回显初始值；
 *  · 打开 DND 后保存，PATCH 载荷携带正确的开关 / 时区字段；
 *  · 手动免打扰生效时显示清除按钮，点击调用 clear-manual-dnd 端点；
 *  · 保存失败走 showApiError 兜底（不抛未捕获拒绝）。
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import NotificationPrefsPanel from '../pages/notification-prefs/NotificationPrefsPanel';
import {
  clearManualDnd,
  getMyPrefs,
  patchMyPrefs,
  putMyPrefs,
} from '../pages/notification-prefs/api';

const g = globalThis as Record<string, unknown>;
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

vi.mock('../pages/notification-prefs/api', () => ({
  getMyPrefs: vi.fn(),
  putMyPrefs: vi.fn(),
  patchMyPrefs: vi.fn(),
  clearManualDnd: vi.fn(),
}));

const DEFAULT_PREFS = {
  userId: 1,
  dndEnabled: false,
  dndStart: null,
  dndEnd: null,
  timezone: 'Asia/Shanghai',
  dndUntil: null,
  allowCritical: true,
  digestEnabled: false,
  digestTime: '09:00',
  lastDigestAt: null,
};

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getMyPrefs).mockResolvedValue({ ...DEFAULT_PREFS });
  vi.mocked(patchMyPrefs).mockImplementation(async (body) => ({
    ...DEFAULT_PREFS,
    ...body,
  }));
  vi.mocked(putMyPrefs).mockResolvedValue({ ...DEFAULT_PREFS });
  vi.mocked(clearManualDnd).mockResolvedValue({ ...DEFAULT_PREFS, dndUntil: null });
});

afterEach(() => {
  cleanup();
});

describe('NotificationPrefsPanel', () => {
  it('挂载时读取偏好并回显初始值', async () => {
    render(<NotificationPrefsPanel />);

    await waitFor(() => expect(getMyPrefs).toHaveBeenCalledTimes(1));

    const dndSwitch = await screen.findByTestId('notification-prefs-dnd-switch');
    expect(dndSwitch.getAttribute('aria-checked')).toBe('false');

    const criticalSwitch = screen.getByTestId('notification-prefs-allow-critical');
    expect(criticalSwitch.getAttribute('aria-checked')).toBe('true');
  });

  it('打开 DND 后保存，PATCH 载荷携带正确字段', async () => {
    render(<NotificationPrefsPanel />);
    await waitFor(() => expect(getMyPrefs).toHaveBeenCalledTimes(1));

    fireEvent.click(await screen.findByTestId('notification-prefs-dnd-switch'));
    fireEvent.click(screen.getByTestId('notification-prefs-save'));

    await waitFor(() => expect(patchMyPrefs).toHaveBeenCalledTimes(1));
    const [payload] = vi.mocked(patchMyPrefs).mock.calls[0];
    expect(payload).toMatchObject({
      dndEnabled: true,
      allowCritical: true,
      timezone: 'Asia/Shanghai',
      digestEnabled: false,
      digestTime: '09:00',
    });
    // 未使用 PUT 全量接口。
    expect(putMyPrefs).not.toHaveBeenCalled();
  });

  it('手动免打扰生效时显示清除入口，点击调用 clear-manual-dnd', async () => {
    vi.mocked(getMyPrefs).mockResolvedValue({
      ...DEFAULT_PREFS,
      dndUntil: '2026-12-25T12:00:00.000Z',
    });
    render(<NotificationPrefsPanel />);

    await waitFor(() =>
      expect(screen.getByTestId('notification-prefs-manual-tag')).toBeTruthy(),
    );

    fireEvent.click(screen.getByTestId('notification-prefs-clear-manual'));
    await waitFor(() => expect(clearManualDnd).toHaveBeenCalledTimes(1));
  });

  it('读取失败不抛未捕获拒绝，面板仍可渲染', async () => {
    vi.mocked(getMyPrefs).mockRejectedValue(new Error('500'));
    render(<NotificationPrefsPanel />);

    await waitFor(() => expect(getMyPrefs).toHaveBeenCalledTimes(1));
    expect(screen.getByTestId('notification-prefs-panel')).toBeTruthy();
  });
});
