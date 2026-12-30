/**
 * R359 切片 B · NotificationBell 组件单测（第 2 级：内存替身）。
 *
 * 覆盖冻结契约 §2.2：未读计数、打开拉最近 10 条、单条/全部已读、错误重试、
 * 未登录不请求；「他人不可见」由后端 user_id 权限保证（非前端过滤），
 * 本文件只断言前端不缓存/不伪造跨用户数据。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

import NotificationBell from "../components/layout/NotificationBell";
import {
  getUnreadCount,
  listUserNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "../api/userNotifications";
import { useAuthStore } from "../store/auth";

// antd Dropdown 的 rc-resize-observer 在 jsdom 无 ResizeObserver；最小 polyfill。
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

function item(overrides: Record<string, unknown> = {}) {
  return {
    id: "n-1",
    kind: "employee.grant.request.approved",
    payload: { requestId: "r-1", employeeId: "emp-42", decidedBy: "admin" },
    readAt: null,
    createdAt: new Date(Date.now() - 3600_000).toISOString(),
    ...overrides,
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="location-probe">{loc.pathname}</div>;
}

function renderBell() {
  return render(
    <MemoryRouter initialEntries={["/dashboard"]}>
      <Routes>
        <Route
          path="/dashboard"
          element={
            <>
              <NotificationBell />
              <LocationProbe />
            </>
          }
        />
        <Route
          path="/inbox"
          element={<div data-testid="inbox-probe">inbox</div>}
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.mocked(getUnreadCount).mockResolvedValue({ count: 2 } as never);
  vi.mocked(listUserNotifications).mockResolvedValue({
    data: [item()],
    total: 1,
    page: 1,
    pageSize: 10,
  } as never);
  vi.mocked(markNotificationRead).mockResolvedValue(
    item({ readAt: new Date(Date.now() - 60_000).toISOString() }) as never,
  );
  vi.mocked(markAllNotificationsRead).mockResolvedValue({
    updated: 1,
  } as never);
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

describe("NotificationBell — 未读计数", () => {
  it("挂载拉未读数并渲染 Badge；0 时不渲染 Badge", async () => {
    renderBell();
    expect(await screen.findByTestId("notification-unread-badge")).toBeTruthy();
    expect(
      screen.getByTestId("notification-unread-badge").textContent,
    ).toContain("2");
    expect(vi.mocked(getUnreadCount).mock.calls.length).toBe(1);
    expect(vi.mocked(listUserNotifications).mock.calls.length).toBe(0);

    cleanup();
    vi.mocked(getUnreadCount).mockResolvedValue({ count: 0 } as never);
    renderBell();
    await waitFor(() =>
      expect(vi.mocked(getUnreadCount).mock.calls.length).toBe(2),
    );
    expect(screen.queryByTestId("notification-unread-badge")).toBeNull();
  });
});

describe("NotificationBell — 列表与本地化", () => {
  it("点铃打开 Dropdown 拉最近 10 条，按 kind 本地化标题并显示 employeeId", async () => {
    vi.mocked(listUserNotifications).mockResolvedValue({
      data: [
        item(),
        item({
          id: "n-2",
          kind: "employee.grant.request.rejected",
          payload: {
            requestId: "r-2",
            employeeId: "emp-99",
            decidedBy: "admin",
          },
        }),
        item({
          id: "n-3",
          kind: "employee.memory.promotion.approved",
          payload: {
            requestId: "r-3",
            employeeId: "emp-77",
            decidedBy: "admin",
          },
        }),
        item({
          id: "n-4",
          kind: "employee.memory.promotion.rejected",
          payload: {
            requestId: "r-4",
            employeeId: "emp-78",
            decidedBy: "admin",
          },
        }),
      ],
      total: 4,
      page: 1,
      pageSize: 10,
    } as never);
    renderBell();
    await screen.findByTestId("notification-unread-badge");

    fireEvent.click(screen.getByTestId("notify-bell"));
    expect(await screen.findByTestId("notification-dropdown")).toBeTruthy();
    await waitFor(() =>
      expect(screen.getAllByTestId("notification-item").length).toBe(4),
    );

    const call = vi.mocked(listUserNotifications).mock.calls[0]?.[0];
    expect(call?.page).toBe(1);
    expect(call?.pageSize).toBe(10);

    const titles = screen
      .getAllByTestId("notification-item-title")
      .map((n) => n.textContent);
    expect(titles).toContain("授权已批准");
    expect(titles).toContain("授权已拒绝");
    expect(titles).toContain("记忆升格已批准");
    expect(titles).toContain("记忆升格已拒绝");
    expect(
      screen
        .getAllByTestId("notification-item-subject")
        .map((n) => n.textContent),
    ).toEqual(["emp-42", "emp-99", "emp-77", "emp-78"]);
  });

  it("超 7 天的通知不渲染，7 天内的照常渲染（R91-E2 保留期接入）", async () => {
    const DAY = 24 * 60 * 60 * 1000;
    vi.mocked(listUserNotifications).mockResolvedValue({
      data: [
        item({ id: "n-fresh", createdAt: new Date(Date.now() - 3600_000).toISOString() }),
        item({ id: "n-stale", createdAt: new Date(Date.now() - 30 * DAY).toISOString() }),
      ],
      total: 2,
      page: 1,
      pageSize: 10,
    } as never);
    renderBell();
    await screen.findByTestId("notification-unread-badge");
    fireEvent.click(screen.getByTestId("notify-bell"));
    await waitFor(() =>
      expect(screen.getAllByTestId("notification-item").length).toBe(1),
    );
    expect(
      screen.getByTestId("notification-item").getAttribute("data-notification-id"),
    ).toBe("n-fresh");
  });

  it("空列表显示空态；loading 态可观测", async () => {
    let resolveList: (v: unknown) => void = () => undefined;
    vi.mocked(listUserNotifications).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveList = resolve;
        }) as never,
    );
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    expect(await screen.findByTestId("notification-loading")).toBeTruthy();
    resolveList({ data: [], total: 0, page: 1, pageSize: 10 });
    expect(await screen.findByTestId("notification-empty")).toBeTruthy();
  });
});

describe("NotificationBell — 已读动作", () => {
  it("单条已读：调 API、本地置已读、刷新计数", async () => {
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    const readButton = await screen.findByTestId("notification-mark-read");
    fireEvent.click(readButton);

    await waitFor(() =>
      expect(vi.mocked(markNotificationRead).mock.calls.length).toBe(1),
    );
    expect(vi.mocked(markNotificationRead).mock.calls[0]?.[0]).toBe("n-1");
    expect(await screen.findByTestId("notification-item-read")).toBeTruthy();
    await waitFor(() =>
      expect(
        vi.mocked(getUnreadCount).mock.calls.length,
      ).toBeGreaterThanOrEqual(2),
    );
  });

  it("全部已读：调 API 并把本地未读清零", async () => {
    // 服务端在 read-all 成功后 unread-count 应回 0（真实合同语义），替身同步该行为。
    vi.mocked(getUnreadCount).mockResolvedValue({ count: 0 } as never);
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    const allRead = await screen.findByTestId("notification-mark-all-read");
    fireEvent.click(allRead);

    await waitFor(() =>
      expect(vi.mocked(markAllNotificationsRead).mock.calls.length).toBe(1),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("notification-unread-badge")).toBeNull(),
    );
    expect(await screen.findByTestId("notification-item-read")).toBeTruthy();
  });

  it("点击铃/列表不触发布局导航", async () => {
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    const row = await screen.findByTestId("notification-item");
    fireEvent.click(row);
    await waitFor(() =>
      expect(vi.mocked(markNotificationRead).mock.calls.length).toBe(1),
    );
    expect(screen.getByTestId("location-probe").textContent).toBe("/dashboard");
  });

  it("ADMIN 可见「打开待办收件箱」并导航到 /inbox", async () => {
    useAuthStore.setState({
      token: "test-token",
      refreshToken: "test-refresh",
      user: { id: 2, username: "root", role: "admin" },
    });
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    const openInbox = await screen.findByTestId("notification-open-inbox");
    fireEvent.click(openInbox);
    expect(await screen.findByTestId("inbox-probe")).toBeTruthy();
  });
});

describe("NotificationBell — 错误与权限", () => {
  it("列表读取失败显示错误态，重试再次调用 API", async () => {
    vi.mocked(listUserNotifications)
      .mockRejectedValueOnce(new Error("502 Bad Gateway"))
      .mockResolvedValueOnce({
        data: [item({ id: "n-3", kind: "employee.grant.request.rejected" })],
        total: 1,
        page: 1,
        pageSize: 10,
      } as never);
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));

    expect(await screen.findByTestId("notification-error")).toBeTruthy();
    fireEvent.click(await screen.findByTestId("notification-retry"));
    await waitFor(() =>
      expect(vi.mocked(listUserNotifications).mock.calls.length).toBe(2),
    );
    await waitFor(() =>
      expect(screen.queryByTestId("notification-error")).toBeNull(),
    );
    expect(await screen.findByTestId("notification-item")).toBeTruthy();
  });

  it("未登录不发起任何请求", async () => {
    useAuthStore.setState({ token: null, refreshToken: null, user: null });
    renderBell();
    fireEvent.click(screen.getByTestId("notify-bell"));
    await screen.findByTestId("notification-dropdown");
    expect(vi.mocked(getUnreadCount).mock.calls.length).toBe(0);
    expect(vi.mocked(listUserNotifications).mock.calls.length).toBe(0);
    expect(await screen.findByTestId("notification-empty")).toBeTruthy();
  });
});
