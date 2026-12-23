/**
 * 未读计数首次拉取失败的回归测试（第 2 级：内存替身）。
 *
 * 缺陷形态：冷启动 getUnreadCount() reject 时，初始值 0 被当成“已知为 0”，
 * 铃上不显示任何徽标，用户误以为没有未读。这里要求区分 unknown 与已知 0，
 * 且保留用户驱动重试（点开 Dropdown）后的真实计数。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import NotificationBell from "../components/layout/NotificationBell";
import {
  getUnreadCount,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../api/userNotifications";
import { useAuthStore } from "../store/auth";

// 与既有通知铃测试一致：antd Dropdown 的 rc-resize-observer 需要 jsdom polyfill。
const g = globalThis as typeof globalThis & { ResizeObserver?: unknown };
if (!g.ResizeObserver) {
  g.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

vi.mock("../api/userNotifications", () => ({
  getUnreadCount: vi.fn(),
  listUserNotifications: vi.fn(),
  markNotificationRead: vi.fn(),
  markAllNotificationsRead: vi.fn(),
}));

function renderBell() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <NotificationBell />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getUnreadCount).mockResolvedValue({ count: 2 } as never);
  vi.mocked(listUserNotifications).mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    pageSize: 10,
  } as never);
  vi.mocked(markNotificationRead).mockResolvedValue({} as never);
  vi.mocked(markAllNotificationsRead).mockResolvedValue({ updated: 0 } as never);
  useAuthStore.setState({
    token: "test-token",
    refreshToken: "test-refresh",
    user: { id: 1, username: "alice", role: "user" },
  });
});

afterEach(() => {
  cleanup();
  useAuthStore.setState({ token: null, refreshToken: null, user: null });
});

describe("NotificationBell — 未读计数读取失败", () => {
  it("冷启动拉取失败时显示 unknown 提示，不谎报 0", async () => {
    vi.mocked(getUnreadCount).mockRejectedValueOnce(new Error("500"));

    renderBell();

    const unknown = await screen.findByTestId("notification-unread-unknown");
    expect(unknown.textContent).toContain("?");
    expect(unknown.textContent).not.toContain("0");
    expect(unknown.getAttribute("title") ?? "").toContain("?");
    expect(unknown.getAttribute("aria-label") ?? "").toContain("?");
    expect(screen.queryByTestId("notification-unread-badge")).toBeNull();
    // 挂载只发一次请求；列表仍只在打开 Dropdown 时拉取。
    expect(vi.mocked(getUnreadCount).mock.calls.length).toBe(1);
    expect(vi.mocked(listUserNotifications).mock.calls.length).toBe(0);
  });

  it("后续成功重试后显示真实数字徽标，不再显示 unknown", async () => {
    vi.mocked(getUnreadCount)
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ count: 3 } as never);

    renderBell();
    expect(await screen.findByTestId("notification-unread-unknown")).toBeTruthy();

    fireEvent.click(screen.getByTestId("notify-bell"));

    const badge = await screen.findByTestId("notification-unread-badge");
    expect(badge.textContent).toContain("3");
    await waitFor(() =>
      expect(screen.queryByTestId("notification-unread-unknown")).toBeNull(),
    );
    expect(vi.mocked(getUnreadCount).mock.calls.length).toBe(2);
  });
});
