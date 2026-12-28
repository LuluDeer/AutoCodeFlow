import {
  computeOncallUserAt,
  nextRotationAt,
  findActiveOverride,
  matchAlertRule,
  computeFingerprint,
} from "../oncall.rotation";

const ANCHOR = new Date("2026-01-05T00:00:00.000Z");

const daily = { rotationPeriod: "daily" as const, anchorAt: ANCHOR };
const weekly = { rotationPeriod: "weekly" as const, anchorAt: ANCHOR };
const members = [
  { userId: 101, position: 0 },
  { userId: 102, position: 1 },
  { userId: 103, position: 2 },
];

describe("computeOncallUserAt 轮换槽位", () => {
  it("daily：锚点当天第 0 位，逐天轮换成环", () => {
    expect(computeOncallUserAt(daily, members, ANCHOR)).toBe(101);
    expect(
      computeOncallUserAt(
        daily,
        members,
        new Date(ANCHOR.getTime() + 86_400_000),
      ),
    ).toBe(102);
    expect(
      computeOncallUserAt(
        daily,
        members,
        new Date(ANCHOR.getTime() + 2 * 86_400_000),
      ),
    ).toBe(103);
    expect(
      computeOncallUserAt(
        daily,
        members,
        new Date(ANCHOR.getTime() + 3 * 86_400_000),
      ),
    ).toBe(101);
  });

  it("daily：周期边界秒不串位（边界前 1ms 仍上一槽，边界后进入下一槽）", () => {
    const before = new Date(ANCHOR.getTime() + 86_400_000 - 1);
    const after = new Date(ANCHOR.getTime() + 86_400_000);
    expect(computeOncallUserAt(daily, members, before)).toBe(101);
    expect(computeOncallUserAt(daily, members, after)).toBe(102);
  });

  it("weekly：按 7 天槽位轮换", () => {
    expect(computeOncallUserAt(weekly, members, ANCHOR)).toBe(101);
    expect(
      computeOncallUserAt(
        weekly,
        members,
        new Date(ANCHOR.getTime() + 7 * 86_400_000),
      ),
    ).toBe(102);
  });

  it("早于锚点：落在第 0 位（负时间不取模）", () => {
    expect(
      computeOncallUserAt(daily, members, new Date(ANCHOR.getTime() - 1_000)),
    ).toBe(101);
  });

  it("空成员表返回 null", () => {
    expect(computeOncallUserAt(daily, [], ANCHOR)).toBeNull();
  });

  it("nextRotationAt：返回下一整周期边界", () => {
    const next = nextRotationAt(daily, members, ANCHOR);
    expect(next).toEqual(new Date(ANCHOR.getTime() + 86_400_000));
    const nextWeek = nextRotationAt(weekly, members, ANCHOR);
    expect(nextWeek).toEqual(new Date(ANCHOR.getTime() + 7 * 86_400_000));
    expect(nextRotationAt(daily, [], ANCHOR)).toBeNull();
  });
});

describe("findActiveOverride 覆盖窗口", () => {
  const overrides = [
    {
      userId: 201,
      startsAt: "2026-01-05T01:00:00.000Z",
      endsAt: "2026-01-05T03:00:00.000Z",
    },
    {
      userId: 202,
      startsAt: "2026-01-05T03:00:00.000Z",
      endsAt: "2026-01-05T05:00:00.000Z",
    },
  ];

  it("半开区间 [startsAt, endsAt)：起点命中、终点不命中", () => {
    expect(
      findActiveOverride(overrides, new Date("2026-01-05T01:00:00.000Z"))
        ?.userId,
    ).toBe(201);
    expect(
      findActiveOverride(overrides, new Date("2026-01-05T03:00:00.000Z"))
        ?.userId,
    ).toBe(202);
    expect(
      findActiveOverride(overrides, new Date("2026-01-05T03:00:00.001Z"))
        ?.userId,
    ).toBe(202);
    expect(
      findActiveOverride(overrides, new Date("2026-01-05T05:00:00.000Z")),
    ).toBeNull();
  });

  it("窗口外返回 null", () => {
    expect(
      findActiveOverride(overrides, new Date("2026-01-05T06:00:00.000Z")),
    ).toBeNull();
  });
});

describe("matchAlertRule 规则匹配", () => {
  const rule = {
    minSeverity: "warning" as const,
    keywords: ["磁盘", "CPU"],
    sourcePrefixes: ["task-"],
  };

  it("级别达标 + 关键词命中 + 来源前缀命中 → 匹配", () => {
    expect(
      matchAlertRule(rule, {
        severity: "critical",
        source: "task-123",
        title: "磁盘已满",
      }),
    ).toBe(true);
  });

  it("级别不足 → 不匹配", () => {
    expect(
      matchAlertRule(rule, {
        severity: "info",
        source: "task-1",
        title: "磁盘已满",
      }),
    ).toBe(false);
  });

  it("关键词缺失 → 不匹配", () => {
    expect(
      matchAlertRule(rule, {
        severity: "warning",
        source: "task-1",
        title: "网络抖动",
      }),
    ).toBe(false);
  });

  it("来源前缀不匹配 → 不匹配", () => {
    expect(
      matchAlertRule(rule, {
        severity: "warning",
        source: "cron-9",
        title: "CPU 飙高",
      }),
    ).toBe(false);
  });

  it("空条件表不约束", () => {
    expect(matchAlertRule({}, { severity: "info", title: "任意标题" })).toBe(
      true,
    );
  });

  it("大小写不敏感", () => {
    expect(
      matchAlertRule(rule, {
        severity: "warning",
        source: "TASK-7",
        title: "CPU 飙高",
      }),
    ).toBe(true);
  });
});

describe("computeFingerprint 指纹归一化", () => {
  it("来源/标题大小写与空白归一化后同指纹", () => {
    const a = computeFingerprint({ source: "Task-1", title: "  Disk Full  " });
    const b = computeFingerprint({ source: "task-1", title: "disk full" });
    expect(a).toBe(b);
    expect(a).toMatch(/^[0-9a-f]{64}$/);
  });

  it("标题不同 → 指纹不同", () => {
    expect(computeFingerprint({ title: "A" })).not.toBe(
      computeFingerprint({ title: "B" }),
    );
  });
});
