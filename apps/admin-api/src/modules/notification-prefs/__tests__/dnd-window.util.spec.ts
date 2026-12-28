import {
  evaluateDnd,
  isInDailyWindow,
  isPushAllowed,
  isValidHHmm,
  parseHHmm,
  type DndPrefsLike,
} from "../dnd-window.util";

/** 22:30 +08:00 = 14:30Z（上海时区本地 22:30）。 */
const CST_NIGHT = new Date(Date.UTC(2026, 0, 1, 14, 30));
/** 07:30 +08:00 = 23:30Z（前一日，上海本地 07:30）。 */
const CST_MORNING = new Date(Date.UTC(2026, 0, 1, 23, 30));
/** 12:00 +08:00 = 04:00Z（上海本地正午）。 */
const CST_NOON = new Date(Date.UTC(2026, 0, 1, 4, 0));

function prefs(overrides: Partial<DndPrefsLike> = {}): DndPrefsLike {
  return {
    dndEnabled: true,
    dndStart: "22:00",
    dndEnd: "08:00",
    timezone: "Asia/Shanghai",
    dndUntil: null,
    allowCritical: true,
    ...overrides,
  };
}

describe("DND 窗口纯函数（W3-6）", () => {
  describe("HH:MM 解析", () => {
    it("校验合法 / 非法形态", () => {
      expect(isValidHHmm("22:00")).toBe(true);
      expect(isValidHHmm("08:00")).toBe(true);
      expect(isValidHHmm("24:00")).toBe(false);
      expect(isValidHHmm("12:60")).toBe(false);
      expect(isValidHHmm("9:00")).toBe(false);
      expect(isValidHHmm(null)).toBe(false);
    });

    it("parseHHmm 返回分钟数，非法返回 null", () => {
      expect(parseHHmm("22:30")).toBe(22 * 60 + 30);
      expect(parseHHmm("08:00")).toBe(8 * 60);
      expect(parseHHmm("bad")).toBeNull();
      expect(parseHHmm(null)).toBeNull();
    });
  });

  describe("跨午夜窗口 22:00–08:00", () => {
    it("夜间命中、清晨命中、正午不命中", () => {
      expect(
        isInDailyWindow(CST_NIGHT, "22:00", "08:00", "Asia/Shanghai"),
      ).toBe(true);
      expect(
        isInDailyWindow(CST_MORNING, "22:00", "08:00", "Asia/Shanghai"),
      ).toBe(true);
      expect(isInDailyWindow(CST_NOON, "22:00", "08:00", "Asia/Shanghai")).toBe(
        false,
      );
    });

    it("半开区间：22:00 命中，07:59 命中，08:00 已关窗", () => {
      const start = new Date(Date.UTC(2026, 0, 1, 14, 0)); // 22:00 CST
      const beforeEnd = new Date(Date.UTC(2026, 0, 1, 23, 59)); // 07:59 CST
      const end = new Date(Date.UTC(2026, 0, 1, 0, 0)); // 08:00 CST
      expect(isInDailyWindow(start, "22:00", "08:00", "Asia/Shanghai")).toBe(
        true,
      );
      expect(
        isInDailyWindow(beforeEnd, "22:00", "08:00", "Asia/Shanghai"),
      ).toBe(true);
      expect(isInDailyWindow(end, "22:00", "08:00", "Asia/Shanghai")).toBe(
        false,
      );
    });
  });

  describe("同日窗口 09:00–17:00", () => {
    it("工作时段命中，夜间不命中", () => {
      const work = new Date(Date.UTC(2026, 0, 1, 2, 0)); // 10:00 CST
      expect(isInDailyWindow(work, "09:00", "17:00", "Asia/Shanghai")).toBe(
        true,
      );
      expect(isInDailyWindow(CST_NOON, "09:00", "17:00", "Asia/Shanghai")).toBe(
        true,
      );
      expect(
        isInDailyWindow(CST_NIGHT, "09:00", "17:00", "Asia/Shanghai"),
      ).toBe(false);
    });
  });

  it("非法时间配置保守回落不命中（fail-open）", () => {
    expect(isInDailyWindow(CST_NOON, "bad", "08:00", "Asia/Shanghai")).toBe(
      false,
    );
    expect(isInDailyWindow(CST_NOON, null, null, "Asia/Shanghai")).toBe(false);
  });

  describe("evaluateDnd", () => {
    it("窗口命中 → active；窗口关闭 → 不 active", () => {
      expect(evaluateDnd(prefs(), CST_NIGHT).active).toBe(true);
      expect(evaluateDnd(prefs(), CST_NOON).active).toBe(false);
    });

    it("手动免打扰未到期优先生效，过期自动失效", () => {
      const until = new Date(Date.UTC(2026, 0, 2, 0, 0));
      const manual = prefs({ dndEnabled: false, dndUntil: until });
      expect(evaluateDnd(manual, CST_NOON).manualActive).toBe(true);
      expect(evaluateDnd(manual, CST_NOON).active).toBe(true);
      const after = new Date(Date.UTC(2026, 0, 3, 0, 0));
      expect(evaluateDnd(manual, after).manualActive).toBe(false);
      expect(evaluateDnd(manual, after).active).toBe(false);
    });
  });

  describe("isPushAllowed", () => {
    it("无偏好记录恒放行（HEAD 行为不变）", () => {
      expect(isPushAllowed(null, "critical", CST_NIGHT)).toBe(true);
      expect(isPushAllowed(undefined, "info", CST_NIGHT)).toBe(true);
    });

    it("DND 期：info/warning 拦下，critical 按 allowCritical 放行", () => {
      const dnd = prefs();
      expect(isPushAllowed(dnd, "info", CST_NIGHT)).toBe(false);
      expect(isPushAllowed(dnd, "warning", CST_NIGHT)).toBe(false);
      expect(isPushAllowed(dnd, "critical", CST_NIGHT)).toBe(true);
    });

    it("allowCritical=false 时 critical 在 DND 期也被拦下", () => {
      const dnd = prefs({ allowCritical: false });
      expect(isPushAllowed(dnd, "critical", CST_NIGHT)).toBe(false);
    });

    it("非 DND 时段一切级别放行", () => {
      const dnd = prefs();
      expect(isPushAllowed(dnd, "info", CST_NOON)).toBe(true);
      expect(isPushAllowed(dnd, "critical", CST_NOON)).toBe(true);
    });
  });
});
