/**
 * R12 · task-47 —— PG 会话时区对齐 util 的单测。
 *
 * ⚠️ **本文件证明的是判据，不是缺陷已被修好**。真实缺陷（naive `timestamp` 两种
 * 写入口径相差整时区偏移）的证据在真 PG e2e
 * `test/timestamp-caliber-real-pg.e2e-spec.ts`：那边建真 schema、走真 TypeORM、
 * 实测偏移量与 SQL 谓词命中行数。这里只钉「拼串逻辑」这一层。
 *
 * ⚠️ 为什么用 `composePgSessionTimezoneOption(existing, tz)` 而不是给
 * `buildPgSessionTimezoneOption` 设 `process.env.TZ`：**jest 进程里 `Intl` 的
 * 时区被缓存**，测试内改 `process.env.TZ` 后 `Intl.DateTimeFormat()
 * .resolvedOptions().timeZone` 仍返回旧值（本机实测）。硬改 TZ 只会得到
 * 「看起来在测时区、实际每次测同一个常量」的假绿。
 */
import {
  buildPgSessionTimezoneOption,
  composePgSessionTimezoneOption,
  resolveProcessTimeZone,
  PG_SESSION_TIMEZONE_OPTION_PREFIX,
} from "../pg-session-timezone.util";

describe("pg-session-timezone.util", () => {
  describe("resolveProcessTimeZone", () => {
    it("returns a non-empty IANA-shaped name for the current process", () => {
      const tz = resolveProcessTimeZone();
      expect(typeof tz).toBe("string");
      expect((tz as string).length).toBeGreaterThan(0);
      // IANA 形态：Area/Location 或 UTC；不接受裸数字偏移（PG 要规则名，
      // 否则夏令时切换前后会算错）。
      expect(tz as string).toMatch(/^[A-Za-z][A-Za-z0-9_+\-/]*$/);
    });
  });

  describe("composePgSessionTimezoneOption（纯判据）", () => {
    it("emits '-c TimeZone=<tz>' when no options were set", () => {
      expect(composePgSessionTimezoneOption(undefined, "Asia/Shanghai")).toBe(
        `${PG_SESSION_TIMEZONE_OPTION_PREFIX}Asia/Shanghai`,
      );
    });

    it("appends to existing options instead of dropping them（夹具靠 search_path）", () => {
      expect(
        composePgSessionTimezoneOption("-c search_path=r9dep_x,public", "UTC"),
      ).toBe("-c search_path=r9dep_x,public -c TimeZone=UTC");
    });

    it("does not double-pin when the caller already pinned TimeZone", () => {
      const already = "-c TimeZone=America/New_York";
      // 尊重调用方：叠加两条会让「哪个生效」变成靠顺序猜（PG 以后者为准）。
      expect(composePgSessionTimezoneOption(already, "Asia/Shanghai")).toBe(
        already,
      );
    });

    it("treats blank/whitespace options as absent", () => {
      expect(composePgSessionTimezoneOption("", "UTC")).toBe(
        `${PG_SESSION_TIMEZONE_OPTION_PREFIX}UTC`,
      );
      expect(composePgSessionTimezoneOption("   ", "UTC")).toBe(
        `${PG_SESSION_TIMEZONE_OPTION_PREFIX}UTC`,
      );
    });

    it("returns the existing options untouched when tz is unknown/illegal", () => {
      // 极简镜像解析不出时区 ⇒ 保持今天的行为，绝不阻断启动。
      expect(
        composePgSessionTimezoneOption("-c search_path=a,public", undefined),
      ).toBe("-c search_path=a,public");
      expect(
        composePgSessionTimezoneOption(undefined, undefined),
      ).toBeUndefined();
      // 裸偏移不是 IANA 规则名：拒绝注入（否则 PG 会按固定偏移解释，
      // 夏令时区在切换日会整体错一小时）。
      expect(composePgSessionTimezoneOption(undefined, "+08")).toBeUndefined();
      expect(composePgSessionTimezoneOption(undefined, "480")).toBeUndefined();
    });
  });

  describe("buildPgSessionTimezoneOption（生产入口 = 纯判据 + 进程时区）", () => {
    it("pins the live process timezone", () => {
      const tz = resolveProcessTimeZone();
      expect(buildPgSessionTimezoneOption()).toBe(
        `${PG_SESSION_TIMEZONE_OPTION_PREFIX}${tz}`,
      );
    });

    it("keeps a caller-supplied search_path（反证：覆盖式实现会丢它）", () => {
      const got = buildPgSessionTimezoneOption("-c search_path=abc,public");
      expect(got).toContain("search_path=abc,public");
      expect(got).toContain(`TimeZone=${resolveProcessTimeZone()}`);
    });

    it("never emits two TimeZone clauses（反证：叠加式实现会）", () => {
      const got = buildPgSessionTimezoneOption("-c TimeZone=Europe/Berlin");
      expect(got).toBe("-c TimeZone=Europe/Berlin");
      expect((got as string).match(/-c\s+TimeZone=/g) ?? []).toHaveLength(1);
    });
  });
});
