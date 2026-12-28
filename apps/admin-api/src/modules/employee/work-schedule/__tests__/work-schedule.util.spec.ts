import {
  nextWindowStart,
  validateWorkSchedule,
  withinWorkWindow,
  WorkScheduleValidationError,
  type WorkScheduleWindow,
} from "../work-schedule.util";

const WEEKDAYS = [1, 2, 3, 4, 5];
const DAY_SHIFT: WorkScheduleWindow = {
  startHour: 9,
  endHour: 18,
  timezone: "UTC",
  workDays: WEEKDAYS,
};
const NIGHT_SHIFT: WorkScheduleWindow = {
  startHour: 22,
  endHour: 6,
  timezone: "UTC",
  workDays: [1],
};

describe("work-schedule.util · 普通窗口边界（start 含 / end 不含）", () => {
  it("09:00:00 整点包含；08:59:59 不含", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T09:00:00.000Z"), DAY_SHIFT),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-05T08:59:59.000Z"), DAY_SHIFT),
    ).toBe(false);
  });

  it("17:59:59 仍在窗内；18:00:00 整点不含", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T17:59:59.000Z"), DAY_SHIFT),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-05T18:00:00.000Z"), DAY_SHIFT),
    ).toBe(false);
  });

  it("endHour=24 表示 24:00：23:59:59 包含，次日 00:00 不含", () => {
    const allDay: WorkScheduleWindow = {
      startHour: 9,
      endHour: 24,
      timezone: "UTC",
      workDays: WEEKDAYS,
    };
    expect(withinWorkWindow(new Date("2026-01-05T23:59:59.000Z"), allDay)).toBe(
      true,
    );
    expect(withinWorkWindow(new Date("2026-01-06T00:00:00.000Z"), allDay)).toBe(
      false,
    );
  });
});

describe("work-schedule.util · 时区按 Intl 墙钟解释", () => {
  const SHANGHAI: WorkScheduleWindow = {
    startHour: 9,
    endHour: 18,
    timezone: "Asia/Shanghai",
    workDays: WEEKDAYS,
  };

  it("01:00Z = 上海 09:00（含）；00:59Z = 上海 08:59（不含）", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T01:00:00.000Z"), SHANGHAI),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-05T00:59:00.000Z"), SHANGHAI),
    ).toBe(false);
  });

  it("10:00Z = 上海 18:00（不含）；09:59Z = 17:59（含）", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T10:00:00.000Z"), SHANGHAI),
    ).toBe(false);
    expect(
      withinWorkWindow(new Date("2026-01-05T09:59:00.000Z"), SHANGHAI),
    ).toBe(true);
  });

  it("同一 Instant 在 UTC 与上海时区结果不同（不读宿主时区）", () => {
    const instant = new Date("2026-01-05T01:00:00.000Z");
    expect(withinWorkWindow(instant, DAY_SHIFT)).toBe(false);
    expect(withinWorkWindow(instant, SHANGHAI)).toBe(true);
  });
});

describe("work-schedule.util · 工作日 workDays", () => {
  it("周六 / 周日不在 Mon-Fri 工作日内", () => {
    expect(
      withinWorkWindow(new Date("2026-01-10T10:00:00.000Z"), DAY_SHIFT),
    ).toBe(false);
    expect(
      withinWorkWindow(new Date("2026-01-11T10:00:00.000Z"), DAY_SHIFT),
    ).toBe(false);
  });

  it("workDays=[0] 的周日窗口只在周日允许", () => {
    const sundayOnly: WorkScheduleWindow = {
      ...DAY_SHIFT,
      workDays: [0],
    };
    expect(
      withinWorkWindow(new Date("2026-01-11T10:00:00.000Z"), sundayOnly),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-10T10:00:00.000Z"), sundayOnly),
    ).toBe(false);
  });
});

describe("work-schedule.util · 跨零点夜班（22→6，周一班）", () => {
  it("周一 22:00 起含，周一 23:59 允许", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T22:00:00.000Z"), NIGHT_SHIFT),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-05T23:59:00.000Z"), NIGHT_SHIFT),
    ).toBe(true);
  });

  it("周二 00:00–05:59 的凌晨段归前一天（周一），仍允许", () => {
    expect(
      withinWorkWindow(new Date("2026-01-06T00:00:00.000Z"), NIGHT_SHIFT),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-06T05:59:00.000Z"), NIGHT_SHIFT),
    ).toBe(true);
  });

  it("周二 06:00 整点不含；周二 22:00 已不属于周一班（周二非工作日）", () => {
    expect(
      withinWorkWindow(new Date("2026-01-06T06:00:00.000Z"), NIGHT_SHIFT),
    ).toBe(false);
    expect(
      withinWorkWindow(new Date("2026-01-06T22:00:00.000Z"), NIGHT_SHIFT),
    ).toBe(false);
  });

  it("周一 05:00 的凌晨段归周日（非工作日）→ 不允许", () => {
    expect(
      withinWorkWindow(new Date("2026-01-05T05:00:00.000Z"), NIGHT_SHIFT),
    ).toBe(false);
  });

  it("workDays=[2]（周二班）：周二 01:00 属于周一凌晨→不允许，周二 22:00 允许", () => {
    const tuesdayNight: WorkScheduleWindow = {
      ...NIGHT_SHIFT,
      workDays: [2],
    };
    expect(
      withinWorkWindow(new Date("2026-01-06T01:00:00.000Z"), tuesdayNight),
    ).toBe(false);
    expect(
      withinWorkWindow(new Date("2026-01-06T22:00:00.000Z"), tuesdayNight),
    ).toBe(true);
  });
});

describe("work-schedule.util · 无效值校验", () => {
  it("合法配置 validateWorkSchedule 返回空数组", () => {
    expect(validateWorkSchedule(DAY_SHIFT)).toEqual([]);
  });

  it("小时越界 / 非整数 / 时区非法 / workDays 非法 均报告", () => {
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, startHour: 24 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, startHour: -1 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, startHour: 1.5 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, endHour: 0 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, endHour: 25 }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, timezone: "Not/AZone" }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, workDays: [7] }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, workDays: [1, 1] }).length,
    ).toBeGreaterThan(0);
    expect(
      validateWorkSchedule({ ...DAY_SHIFT, workDays: "1,2" }).length,
    ).toBeGreaterThan(0);
    expect(validateWorkSchedule(null).length).toBeGreaterThan(0);
  });

  it("startHour === endHour 按跨零点 24 小时整圈：周一 09:00 至周二 08:59", () => {
    const fullCircle: WorkScheduleWindow = {
      ...DAY_SHIFT,
      startHour: 9,
      endHour: 9,
      workDays: [1],
    };
    expect(
      withinWorkWindow(new Date("2026-01-05T09:00:00.000Z"), fullCircle),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-06T08:59:00.000Z"), fullCircle),
    ).toBe(true);
    expect(
      withinWorkWindow(new Date("2026-01-06T09:00:00.000Z"), fullCircle),
    ).toBe(false);
    expect(
      withinWorkWindow(new Date("2026-01-05T08:59:00.000Z"), fullCircle),
    ).toBe(false);
  });

  it("withinWorkWindow 对非法配置 / 非法 Date 抛 WorkScheduleValidationError", () => {
    expect(() =>
      withinWorkWindow(new Date(), { ...DAY_SHIFT, startHour: 99 }),
    ).toThrow(WorkScheduleValidationError);
    expect(() => withinWorkWindow(new Date("not-a-date"), DAY_SHIFT)).toThrow(
      WorkScheduleValidationError,
    );
  });
});

describe("work-schedule.util · nextWindowStart", () => {
  it("窗外（周一 08:15:30）→ 当日 09:00:00", () => {
    expect(
      nextWindowStart(new Date("2026-01-05T08:15:30.000Z"), DAY_SHIFT),
    ).toEqual(new Date("2026-01-05T09:00:00.000Z"));
  });

  it("已在意内 → 原样返回 now", () => {
    const now = new Date("2026-01-05T12:34:56.789Z");
    expect(nextWindowStart(now, DAY_SHIFT)?.getTime()).toBe(now.getTime());
  });

  it("周一 18:00 后 → 周二 09:00", () => {
    expect(
      nextWindowStart(new Date("2026-01-05T18:00:00.000Z"), DAY_SHIFT),
    ).toEqual(new Date("2026-01-06T09:00:00.000Z"));
  });

  it("周五 18:00 后跳过周末 → 周一 09:00", () => {
    expect(
      nextWindowStart(new Date("2026-01-09T18:00:00.000Z"), DAY_SHIFT),
    ).toEqual(new Date("2026-01-12T09:00:00.000Z"));
  });

  it("上海时区：00:30Z（08:30 上海）→ 01:00Z（09:00 上海）", () => {
    const shanghai: WorkScheduleWindow = {
      startHour: 9,
      endHour: 18,
      timezone: "Asia/Shanghai",
      workDays: WEEKDAYS,
    };
    expect(
      nextWindowStart(new Date("2026-01-05T00:30:00.000Z"), shanghai),
    ).toEqual(new Date("2026-01-05T01:00:00.000Z"));
  });

  it("跨零点：周一 21:00 → 周一 22:00；周二 06:30（窗外）→ 下周一 22:00", () => {
    expect(
      nextWindowStart(new Date("2026-01-05T21:00:00.000Z"), NIGHT_SHIFT),
    ).toEqual(new Date("2026-01-05T22:00:00.000Z"));
    expect(
      nextWindowStart(new Date("2026-01-06T06:30:00.000Z"), NIGHT_SHIFT),
    ).toEqual(new Date("2026-01-12T22:00:00.000Z"));
  });

  it("workDays 为空 → null；非法配置抛 WorkScheduleValidationError", () => {
    expect(
      nextWindowStart(new Date("2026-01-05T08:00:00.000Z"), {
        ...DAY_SHIFT,
        workDays: [],
      }),
    ).toBeNull();
    expect(() =>
      nextWindowStart(new Date("2026-01-05T08:00:00.000Z"), {
        ...DAY_SHIFT,
        endHour: 0,
      }),
    ).toThrow(WorkScheduleValidationError);
  });
});
