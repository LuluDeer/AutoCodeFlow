/**
 * C-12-D4（`docs/archive/audits/2026-12-01-optimization/dead-code.md` D4）/
 * 发现 9（同目录 `executor-runtime.md`）：日键 `YYYY-MM-DD` 的**显式 UTC 存储口径**。
 *
 * 本文件只钉「日键口径契约」，不重复 `modules/task/__tests__/log-partition.util.spec.ts`
 * 里已有的分区名/边界形状覆盖（那份是 ARCH-22 的功能用例）。两处断言互不替代：
 * 功能用例保证「分区建/删算得对」，本文件保证「同一瞬间在哪个时区都得到同一个
 * 日键」，即跨零点与跨机型不变性。
 *
 * ## 为什么要单独一份
 * 缺陷形态本身不改变任何返回类型：`toISOString().slice(0,10)`（本文件，UTC）与
 * `getFullYear/getMonth/getDate`（执行器 `file-logger.ts`，本机时区）**类型全同**，
 * 文档注释也没写口径。东八区 00:30 的同一瞬间，执行器日志分片落 D+1、本文件的分区
 * 与保留清理落 D ⇒ 两侧保留边界差一天，而所有既有用例（都在 UTC CI 里跑）全绿。
 * 所以这里的断言必须显式包含「非 UTC 视角下的本地日」作为对照，否则东八区机器上
 * 才会出现的偏差在 CI 里永远看不见。
 *
 * ## 跨仓对账方式（诚实说明）
 * 执行器侧 `apps/executor-node/src/file-logger.ts::logDateKey` 是另一个进程、另一个
 * 包，本 spec 不做运行时 import 对账；而是与
 * `apps/executor-node/src/file-logger.spec.ts` 的「日键 UTC 口径」用例**共用同一张
 * 冻结表**（`CROSS_MIDNIGHT_TABLE` 的 instants 与期望值逐字节相同）。改口径必须
 * 同时改两张表，否则必有一侧变红。
 */
import {
  LOG_PARTITION_NAME_PREFIX,
  PARTITION_DAY_KEY_TIMEZONE,
  parseDayFromPartitionName,
  parsePartitionUpperBound,
  partitionDayLiteral,
  partitionNameFor,
  partitionRangeFor,
} from "../log-partition.util";

/** 跨仓共用冻结表：`[UTC 瞬间, 期望日键]`。
 *  执行器 `file-logger.spec.ts` 的同名表必须与之一致（见文件头「跨仓对账方式」）。 */
const CROSS_MIDNIGHT_TABLE: Array<[string, string]> = [
  // 跨零点两侧：UTC 23:59:59.999 与次日 00:00:00.001
  ["2026-09-08T23:59:59.999Z", "2026-09-08"],
  ["2026-09-09T00:00:00.001Z", "2026-09-09"],
  // 东八区「本地 00:30」= UTC 前一天 16:30 —— 两侧口径差一天的经典形态
  ["2026-09-08T16:30:00.000Z", "2026-09-08"],
  // 东八区「本地 08:00」= UTC 同日 00:00（此刻两口径恰好同日，用来证明差异不是恒定的）
  ["2026-09-09T00:00:00.000Z", "2026-09-09"],
  // 西半球：UTC 00:30 在 America/Los_Angeles 还是前一天
  ["2026-09-09T00:30:00.000Z", "2026-09-09"],
  // 闰日与年末
  ["2028-02-29T12:00:00.000Z", "2028-02-29"],
  ["2026-12-31T23:59:59.999Z", "2026-12-31"],
];

/** 用 Intl 取某瞬间在目标时区的**本地日历日**（与进程 TZ 无关，纯对照用）。 */
function localDayIn(timeZone: string, instant: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(instant);
}

describe("log-partition.util 日键口径（C-12-D4：显式 UTC 存储）", () => {
  it("口径常量是 UTC，避免有人日后「顺手」改成 getFullYear", () => {
    expect(PARTITION_DAY_KEY_TIMEZONE).toBe("UTC");
  });

  describe("跨零点（UTC 23:59:59 / 00:00:01）", () => {
    it("同一秒的两侧各自取到相邻的两天", () => {
      const before = new Date("2026-09-08T23:59:59.000Z");
      const after = new Date("2026-09-09T00:00:01.000Z");
      expect(partitionDayLiteral(before)).toBe("2026-09-08");
      expect(partitionDayLiteral(after)).toBe("2026-09-09");
      expect(partitionNameFor(before)).toBe(
        `${LOG_PARTITION_NAME_PREFIX}20260908`,
      );
      expect(partitionNameFor(after)).toBe(
        `${LOG_PARTITION_NAME_PREFIX}20260909`,
      );
    });

    it("毫秒级跨界：.999 → 次日 .001 才换日（不存在「提前一天」）", () => {
      expect(partitionDayLiteral(new Date("2026-09-08T23:59:59.999Z"))).toBe(
        "2026-09-08",
      );
      expect(partitionDayLiteral(new Date("2026-09-09T00:00:00.000Z"))).toBe(
        "2026-09-09",
      );
      expect(partitionDayLiteral(new Date("2026-09-09T00:00:00.001Z"))).toBe(
        "2026-09-09",
      );
    });

    it("相邻两天的分区边界首尾相接，无缝无叠", () => {
      const day1 = partitionRangeFor(new Date("2026-09-08T23:59:59.999Z"));
      const day2 = partitionRangeFor(new Date("2026-09-09T00:00:00.001Z"));
      expect(day1).toEqual({ from: "2026-09-08", to: "2026-09-09" });
      expect(day2).toEqual({ from: "2026-09-09", to: "2026-09-10" });
      expect(day1.to).toBe(day2.from);
    });

    it("跨年跨月跨闰日：日键随 UTC 日历翻转", () => {
      expect(partitionDayLiteral(new Date("2026-12-31T23:59:59.999Z"))).toBe(
        "2026-12-31",
      );
      expect(partitionDayLiteral(new Date("2027-01-01T00:00:00.000Z"))).toBe(
        "2027-01-01",
      );
      expect(partitionDayLiteral(new Date("2028-02-29T23:59:59.999Z"))).toBe(
        "2028-02-29",
      );
      expect(partitionDayLiteral(new Date("2028-03-01T00:00:00.000Z"))).toBe(
        "2028-03-01",
      );
    });
  });

  describe("无时区参数时恒 UTC（暂存/展示分离）", () => {
    it("冻结表的每个瞬间都取 UTC 日历日", () => {
      for (const [iso, expected] of CROSS_MIDNIGHT_TABLE) {
        expect(partitionDayLiteral(new Date(iso))).toBe(expected);
      }
    });

    it("同一瞬间在 Asia/Shanghai 与 America/Los_Angeles 的本地日不同，但日键相同", () => {
      const instant = new Date("2026-09-08T16:30:00.000Z"); // 上海 09-09 00:30 / 洛杉矶 09-08 09:30
      expect(localDayIn("Asia/Shanghai", instant)).toBe("2026-09-09");
      expect(localDayIn("America/Los_Angeles", instant)).toBe("2026-09-08");
      // 关键：存储日键不跟着本地日走（旧执行的 file-logger 在这里会给出 09-09）
      expect(partitionDayLiteral(instant)).toBe("2026-09-08");
    });

    it("改进程 TZ 不改变日键（落盘口径与运行机器无关）", () => {
      const original = process.env.TZ;
      const instant = new Date("2026-09-08T16:30:00.000Z");
      try {
        for (const tz of [
          "UTC",
          "Asia/Shanghai",
          "America/Los_Angeles",
          "Pacific/Kiritimati",
        ]) {
          process.env.TZ = tz;
          expect(partitionDayLiteral(instant)).toBe("2026-09-08");
          expect(partitionNameFor(instant)).toBe(
            `${LOG_PARTITION_NAME_PREFIX}20260908`,
          );
        }
      } finally {
        if (original === undefined) delete process.env.TZ;
        else process.env.TZ = original;
      }
    });

    it("东八区 00:30 那一瞬：本地日 D+1 ≠ 存储日键 D（缺陷形态本身）", () => {
      const shanghaiMidnight30 = new Date("2026-09-08T16:30:00.000Z");
      const localDay = localDayIn("Asia/Shanghai", shanghaiMidnight30);
      const storedDay = partitionDayLiteral(shanghaiMidnight30);
      expect(localDay).toBe("2026-09-09");
      expect(storedDay).toBe("2026-09-08");
      // 展示层（UI 渲染）继续用 localDay；存储/分区/清理只用 storedDay。
      expect(localDay).not.toBe(storedDay);
    });
  });

  describe("非法输入", () => {
    it("非法 Date：三个生成函数都抛 RangeError（不产出 NaN-NaN-NaN）", () => {
      const bad = new Date(Number.NaN);
      expect(() => partitionDayLiteral(bad)).toThrow(RangeError);
      expect(() => partitionNameFor(bad)).toThrow(RangeError);
      expect(() => partitionRangeFor(bad)).toThrow(RangeError);
    });

    it("非 Date 入参（运行期脏数据）同样拒绝，而不是静默给出错值", () => {
      expect(() =>
        partitionDayLiteral("2026-09-08" as unknown as Date),
      ).toThrow(RangeError);
      expect(() => partitionDayLiteral(null as unknown as Date)).toThrow(
        RangeError,
      );
    });

    it("非规范分区名 / 非法日历日 → null（清理侧按「不可判定」跳过）", () => {
      expect(
        parseDayFromPartitionName("execution_log_lines_legacy"),
      ).toBeNull();
      expect(
        parseDayFromPartitionName("execution_log_lines_20269999"),
      ).toBeNull();
      expect(
        parseDayFromPartitionName("execution_log_lines_20260230"),
      ).toBeNull();
      expect(parseDayFromPartitionName("other_table_20260908")).toBeNull();
      expect(parseDayFromPartitionName("")).toBeNull();
      // 反证：规范名能解析（否则上面的 null 断言可能是"恒 null"的假绿）
      expect(
        parseDayFromPartitionName(`${LOG_PARTITION_NAME_PREFIX}20260908`),
      ).toEqual(new Date("2026-09-08T00:00:00.000Z"));
    });

    it("分区边界表达式无法解析 → null", () => {
      expect(parsePartitionUpperBound("")).toBeNull();
      expect(parsePartitionUpperBound("DEFAULT")).toBeNull();
      expect(
        parsePartitionUpperBound(
          "FOR VALUES FROM ('not-a-date') TO ('also-bad')",
        ),
      ).toBeNull();
    });
  });

  describe("历史分区名兼容（只读已有对象，口径只向前生效）", () => {
    it("解析出的上界按 UTC 解释（'YYYY-MM-DD HH:mm:ss' 视为 UTC 零点）", () => {
      expect(
        parsePartitionUpperBound(
          "FOR VALUES FROM ('2026-09-08 00:00:00') TO ('2026-09-09 00:00:00')",
        ),
      ).toEqual(new Date("2026-09-09T00:00:00.000Z"));
      expect(
        parsePartitionUpperBound(
          "FOR VALUES FROM ('2026-09-08') TO ('2026-09-09')",
        ),
      ).toEqual(new Date("2026-09-09T00:00:00.000Z"));
    });

    it("规范名 → UTC 零点；该值再生成名字幂等（改口径不会让已有分区名对不上）", () => {
      const names = [
        `${LOG_PARTITION_NAME_PREFIX}20260908`,
        `${LOG_PARTITION_NAME_PREFIX}20260228`,
        `${LOG_PARTITION_NAME_PREFIX}20280229`,
      ];
      for (const name of names) {
        const day = parseDayFromPartitionName(name);
        expect(day).not.toBeNull();
        expect(partitionNameFor(day as Date)).toBe(name);
      }
    });
  });
});
