import {
  buildMissedDedupeKey,
  computeMissedDutySlots,
  recordMissedDutyRuns,
} from "../employee-duty-missed.util";
import { DUTY_MISSED_NOTIFICATION_KIND } from "../employee-duty.constants";

describe("employee-duty-missed.util (C-1)", () => {
  const charterId = "charter-uuid-1";

  it("lastRunAt 为空或 elapsed/interval < 2 时返回 0 个漏跑槽位", () => {
    const now = new Date("2026-06-01T01:15:00.000Z");
    expect(computeMissedDutySlots(charterId, null, 10, now).slots).toHaveLength(
      0,
    );
    expect(
      computeMissedDutySlots(
        charterId,
        new Date("2026-06-01T01:00:00.000Z"),
        10,
        now,
      ),
    ).toEqual({ totalMissed: 0, slots: [], truncated: false });
  });

  it("elapsed/interval >= 2 时计算精确漏跑槽位与确定性 dedupeKey", () => {
    const lastRunAt = new Date("2026-06-01T00:00:00.000Z");
    const now = new Date("2026-06-01T00:45:00.000Z"); // 4.5 个 10 分钟周期 → 3 个漏跑槽位
    const res = computeMissedDutySlots(charterId, lastRunAt, 10, now);

    expect(res.totalMissed).toBe(3);
    expect(res.truncated).toBe(false);
    expect(res.slots).toHaveLength(3);
    expect(res.slots.map((s) => s.scheduledAt.toISOString())).toEqual([
      "2026-06-01T00:10:00.000Z",
      "2026-06-01T00:20:00.000Z",
      "2026-06-01T00:30:00.000Z",
    ]);
    for (const slot of res.slots) {
      expect(slot.dedupeKey).toBe(
        buildMissedDedupeKey(charterId, slot.slotBucket),
      );
      expect(slot.dedupeKey.startsWith(`missed:${charterId}:`)).toBe(true);
    }
  });

  it("超长停机按 maxSlots=24 截断，保留最近 24 个槽位并记录真实 totalMissed", () => {
    const lastRunAt = new Date("2026-05-01T00:00:00.000Z");
    const now = new Date("2026-06-01T00:00:00.000Z"); // 31 天，每 60 分钟一次 → 743 漏跑
    const res = computeMissedDutySlots(charterId, lastRunAt, 60, now);

    expect(res.totalMissed).toBe(743);
    expect(res.truncated).toBe(true);
    expect(res.slots).toHaveLength(24);
    expect(res.slots[res.slots.length - 1].scheduledAt.toISOString()).toBe(
      "2026-05-31T23:00:00.000Z",
    );
  });

  it("单次恢复新落库 >= 3 条漏跑行时发送 critical 站内通知；重复竞争撞键不重复发通知", async () => {
    const insertedKeys = new Set<string>();
    const dataSource = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        if (sql.includes('INSERT INTO "employee_duty_runs"')) {
          const dedupeKey = String(params?.[1] ?? "");
          if (insertedKeys.has(dedupeKey)) return [];
          insertedKeys.add(dedupeKey);
          return [{ id: `run-${insertedKeys.size}` }];
        }
        if (sql.includes('FROM "users"')) {
          return [{ id: 1 }, { id: 9 }];
        }
        return [];
      }),
    };
    const notifications = {
      create: jest.fn(async () => ({})),
    };
    const charter = {
      id: charterId,
      name: "订单巡检",
      employeeId: "emp-1",
      intervalMinutes: 10,
      lastRunAt: new Date("2026-06-01T00:00:00.000Z"),
      createdBy: 9,
    };
    const now = new Date("2026-06-01T00:45:00.000Z");

    const first = await recordMissedDutyRuns({
      charter,
      now,
      dataSource: dataSource as never,
      notifications: notifications as never,
    });
    expect(first.recordedCount).toBe(3);
    expect(first.notifiedUserIds).toEqual([9, 1]);
    expect(notifications.create).toHaveBeenCalledTimes(2);
    expect(notifications.create).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 9,
        kind: DUTY_MISSED_NOTIFICATION_KIND,
        severity: "critical",
      }),
    );

    // 另一副本同刻重跑：全部撞 dedupeKey → recordedCount=0，不发重复通知
    const second = await recordMissedDutyRuns({
      charter,
      now,
      dataSource: dataSource as never,
      notifications: notifications as never,
    });
    expect(second.recordedCount).toBe(0);
    expect(second.notifiedUserIds).toEqual([]);
    expect(notifications.create).toHaveBeenCalledTimes(2);
  });

  it("通知投递失败 fail-open 且 < 3 条漏跑不触发告警", async () => {
    const dataSource = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('INSERT INTO "employee_duty_runs"')) {
          return [{ id: "run-1" }];
        }
        return [{ id: 1 }];
      }),
    };
    const notifications = {
      create: jest.fn(async () => {
        throw new Error("inbox down");
      }),
    };
    const charter = {
      id: charterId,
      name: "轻巡检",
      employeeId: "emp-1",
      intervalMinutes: 10,
      lastRunAt: new Date("2026-06-01T00:00:00.000Z"),
      createdBy: null,
    };

    // 仅漏跑 2 个周期（00:35 → periodsElapsed=3 → totalMissed=2 < 3）
    const belowThreshold = await recordMissedDutyRuns({
      charter,
      now: new Date("2026-06-01T00:35:00.000Z"),
      dataSource: dataSource as never,
      notifications: notifications as never,
    });
    expect(belowThreshold.recordedCount).toBe(2);
    expect(notifications.create).not.toHaveBeenCalled();

    // 达阈值但通知服务抛错 → fail-open 不外抛
    const failedNotify = await recordMissedDutyRuns({
      charter,
      now: new Date("2026-06-01T00:50:00.000Z"),
      dataSource: dataSource as never,
      notifications: notifications as never,
    });
    expect(failedNotify.recordedCount).toBe(4);
    expect(failedNotify.notifiedUserIds).toEqual([]);
  });
});
