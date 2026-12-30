/**
 * R89-C4 · 通知中心单一事实源（纯函数）单测。
 * 覆盖：不可变副本 / 已读单向（含拒绝回退）/ 保留期（7 天 + 已读 100）/ 源不可读不画。
 */
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_RETENTION,
  NOTIFICATION_SOURCE_USER,
  canRenderEntry,
  markItemRead,
  markRead,
  mergeReadState,
  normalizeNotification,
  pruneNotifications,
  selectRenderableItems,
} from "../components/layout/notification-center";
import type { UserNotificationItemDto } from "../api/userNotifications";

const NOW = Date.parse("2026-12-30T00:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function dto(overrides: Partial<UserNotificationItemDto> = {}): UserNotificationItemDto {
  return {
    id: "n-1",
    kind: "employee.grant.request.approved",
    payload: { employeeId: "emp-1" },
    readAt: null,
    createdAt: new Date(NOW - DAY).toISOString(),
    ...overrides,
  } as UserNotificationItemDto;
}

describe("normalizeNotification — 不可变副本", () => {
  it("产出新对象与新 item 副本，不改入参", () => {
    const src = dto();
    const snapshot = JSON.stringify(src);
    const entry = normalizeNotification(src);
    expect(entry.key).toBe("n-1");
    expect(entry.source).toBe(NOTIFICATION_SOURCE_USER);
    expect(entry.read).toBe(false);
    expect(entry.at).toBe(NOW - DAY);
    expect(entry.item).not.toBe(src);
    expect(JSON.stringify(src)).toBe(snapshot);
  });

  it("createdAt 非法 → at=0（不抛错，按最旧处理）", () => {
    const entry = normalizeNotification(dto({ createdAt: "not-a-date" }));
    expect(entry.at).toBe(0);
  });
});

describe("markRead — 已读单向", () => {
  it("false→true：原条目不变，新条目 read=true 且 readAt 落值", () => {
    const entry = normalizeNotification(dto());
    const marked = markRead(entry, "2026-12-30T01:00:00.000Z");
    expect(entry.read).toBe(false);
    expect(entry.item.readAt).toBeNull();
    expect(marked.read).toBe(true);
    expect(marked.item.readAt).toBe("2026-12-30T01:00:00.000Z");
    expect(marked).not.toBe(entry);
  });

  it("已读条目再 markRead 原样返回（同一引用，幂等）", () => {
    const read = normalizeNotification(dto({ readAt: "2026-12-29T00:00:00.000Z" }));
    expect(markRead(read, "2026-12-30T01:00:00.000Z")).toBe(read);
  });

  it("拒绝反向：已读 + 未读旧快照 → 仍为已读（readAt 保留）", () => {
    const prev = markRead(normalizeNotification(dto()), "2026-12-29T00:00:00.000Z");
    const stale = normalizeNotification(dto({ readAt: null }));
    const merged = mergeReadState(prev, stale);
    expect(merged.read).toBe(true);
    expect(merged.item.readAt).toBe("2026-12-29T00:00:00.000Z");
  });

  it("markItemRead：updated 缺席 → 本地乐观已读；updated 为未读快照 → 不回退", () => {
    const a = markItemRead(dto(), null, "2026-12-30T02:00:00.000Z");
    expect(a.readAt).toBe("2026-12-30T02:00:00.000Z");
    const b = markItemRead(dto(), dto({ readAt: null }), "2026-12-30T02:00:00.000Z");
    expect(b.readAt).toBe("2026-12-30T02:00:00.000Z");
  });
});

describe("pruneNotifications — 7 天窗口 + 已读 100", () => {
  it("7 天内（含已读/未读）一律保留；更早的未读被裁掉", () => {
    const fresh = normalizeNotification(dto({ id: "fresh", createdAt: new Date(NOW - 2 * DAY).toISOString() }));
    const oldRead = normalizeNotification(
      dto({ id: "old-read", readAt: new Date(NOW - 10 * DAY).toISOString(), createdAt: new Date(NOW - 10 * DAY).toISOString() }),
    );
    const oldUnread = normalizeNotification(dto({ id: "old-unread", createdAt: new Date(NOW - 10 * DAY).toISOString() }));
    const kept = pruneNotifications([fresh, oldRead, oldUnread], NOW);
    expect(kept.map((e) => e.key)).toEqual(["fresh", "old-read"]);
  });

  it("超过 7 天的已读只保留最新 100 条（按 at 降序）", () => {
    const entries = Array.from({ length: 130 }, (_, i) =>
      normalizeNotification(
        dto({
          id: `r-${i}`,
          readAt: new Date(NOW - (10 + i) * DAY).toISOString(),
          createdAt: new Date(NOW - (10 + i) * DAY).toISOString(),
        }),
      ),
    );
    const kept = pruneNotifications(entries, NOW);
    expect(kept.length).toBe(NOTIFICATION_RETENTION.readKeep);
    expect(kept[0].key).toBe("r-0");
    expect(kept[kept.length - 1].key).toBe("r-99");
  });
});

describe("canRenderEntry / selectRenderableItems — 源不可读不画", () => {
  it("来源不在 readableSources 中 → 不渲染；在 → 渲染", () => {
    const entry = normalizeNotification(dto());
    expect(canRenderEntry(entry, new Set())).toBe(false);
    expect(canRenderEntry(entry, new Set([NOTIFICATION_SOURCE_USER]))).toBe(true);
  });

  it("来源读取失败（空集合）→ 一条也不画；不补空、不猜测", () => {
    const items = [dto({ id: "a" }), dto({ id: "b" })];
    expect(selectRenderableItems(items, new Set())).toEqual([]);
    const readable = selectRenderableItems(items, new Set([NOTIFICATION_SOURCE_USER]));
    expect(readable.map((i) => i.id)).toEqual(["a", "b"]);
  });
});

describe("selectRenderableItems — 保留期接入运行路径（R91-E2）", () => {
  it("超 7 天的条目被裁掉（now 可注入）", () => {
    const fresh = dto({ id: "fresh", createdAt: new Date(NOW - 2 * DAY).toISOString() });
    const stale = dto({ id: "stale", createdAt: new Date(NOW - 30 * DAY).toISOString() });
    const out = selectRenderableItems(
      [fresh, stale],
      new Set([NOTIFICATION_SOURCE_USER]),
      NOTIFICATION_SOURCE_USER,
      NOW,
    );
    expect(out.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("不传 now 时按当前时间裁剪：30 天前的不渲染，1 小时前的渲染", () => {
    const fresh = dto({ id: "fresh", createdAt: new Date(Date.now() - 3600_000).toISOString() });
    const stale = dto({ id: "stale", createdAt: new Date(Date.now() - 30 * DAY).toISOString() });
    const out = selectRenderableItems([fresh, stale], new Set([NOTIFICATION_SOURCE_USER]));
    expect(out.map((i) => i.id)).toEqual(["fresh"]);
  });

  it("超窗已读只保留最新 100 条（经 selectRenderableItems 运行路径）", () => {
    const staleRead = Array.from({ length: 130 }, (_, i) =>
      dto({
        id: `r-${i}`,
        readAt: new Date(NOW - (10 + i) * DAY).toISOString(),
        createdAt: new Date(NOW - (10 + i) * DAY).toISOString(),
      }),
    );
    const out = selectRenderableItems(
      staleRead,
      new Set([NOTIFICATION_SOURCE_USER]),
      NOTIFICATION_SOURCE_USER,
      NOW,
    );
    expect(out.length).toBe(NOTIFICATION_RETENTION.readKeep);
    expect(out[0]?.id).toBe("r-0");
  });
});
