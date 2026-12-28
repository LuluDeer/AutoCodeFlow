import {
  PROACTIVE_SIGNALS,
  PROACTIVE_DEFAULT_LIMITS,
  buildReportBody,
  buildReportTitle,
  classifySignal,
  decideDispatch,
  isProactiveSignal,
  isSuppressed,
  isUrgentSignal,
  windowStart,
} from "../proactive-signal";
import { truncateSummary } from "../employee-proactive-report.service";

/**
 * 主动汇报的纯判据单测：信号白名单 / 类别 / 频率判定 / 窗口 / 文案拼装。
 *
 * 这些断言不碰 DB，所以「上限改了行为跟着变」「未登记事件不触发」两条反证
 * 可以逐值钉死，不受装配影响。
 */
describe("proactive-signal (纯判据)", () => {
  describe("白名单", () => {
    it("四个登记信号都认得，未登记的一律不认（不兜底放行）", () => {
      expect(isProactiveSignal(PROACTIVE_SIGNALS.WORK_ITEM_FAILED)).toBe(true);
      expect(isProactiveSignal(PROACTIVE_SIGNALS.BUDGET_EXCEEDED)).toBe(true);
      expect(isProactiveSignal(PROACTIVE_SIGNALS.SLA_TIMEOUT)).toBe(true);
      expect(isProactiveSignal(PROACTIVE_SIGNALS.APPROVAL_OVERDUE)).toBe(true);
      expect(isProactiveSignal("execution.failed")).toBe(false);
      expect(isProactiveSignal("")).toBe(false);
      expect(isProactiveSignal(null)).toBe(false);
      expect(isProactiveSignal(42)).toBe(false);
    });

    it("四个信号都归为异常即时类", () => {
      for (const signal of Object.values(PROACTIVE_SIGNALS)) {
        expect(isUrgentSignal(signal)).toBe(true);
        expect(classifySignal(signal)).toBe("urgent");
      }
    });
  });

  describe("decideDispatch（频率判定）", () => {
    it("窗口内 0 条 ⇒ 放行", () => {
      expect(
        decideDispatch({
          sentInWindow: 0,
          maxPerWindow: 1,
          urgent: true,
          urgentBypass: false,
        }),
      ).toEqual({ allowed: true });
    });

    it("反证：窗口内已满 ⇒ 抑制，且原因带上限与已发条数", () => {
      const verdict = decideDispatch({
        sentInWindow: 1,
        maxPerWindow: 1,
        urgent: true,
        urgentBypass: false,
      });
      expect(verdict.allowed).toBe(false);
      if (!isSuppressed(verdict)) throw new Error("unreachable");
      expect(verdict.code).toBe("rate_limited");
      expect(verdict.reason).toContain("1 条上限");
      expect(verdict.reason).toContain("已汇报 1 条");
    });

    it("上限改成 2 时，第 2 条放行（配置改了行为跟着变）", () => {
      expect(
        decideDispatch({
          sentInWindow: 1,
          maxPerWindow: 2,
          urgent: true,
          urgentBypass: false,
        }),
      ).toEqual({ allowed: true });
      expect(
        decideDispatch({
          sentInWindow: 2,
          maxPerWindow: 2,
          urgent: true,
          urgentBypass: false,
        }).allowed,
      ).toBe(false);
    });

    it("urgentBypass=true 时异常即时类绕过上限", () => {
      expect(
        decideDispatch({
          sentInWindow: 99,
          maxPerWindow: 1,
          urgent: true,
          urgentBypass: true,
        }),
      ).toEqual({ allowed: true });
    });

    it("非法上限（0 / NaN）按 1 处理，不变成无限发", () => {
      for (const bad of [0, -3, Number.NaN]) {
        expect(
          decideDispatch({
            sentInWindow: 1,
            maxPerWindow: bad,
            urgent: true,
            urgentBypass: false,
          }).allowed,
        ).toBe(false);
      }
    });
  });

  describe("窗口与文案", () => {
    it("默认 24 小时窗口；非法窗口回落 24 小时", () => {
      const now = new Date("2026-12-23T12:00:00.000Z");
      expect(windowStart(now, 24).toISOString()).toBe(
        "2026-12-22T12:00:00.000Z",
      );
      expect(
        windowStart(now, PROACTIVE_DEFAULT_LIMITS.windowHours).getTime(),
      ).toBe(now.getTime() - 24 * 3600 * 1000);
      expect(windowStart(now, 0).getTime()).toBe(
        now.getTime() - 24 * 3600 * 1000,
      );
      expect(windowStart(now, Number.NaN).getTime()).toBe(
        now.getTime() - 24 * 3600 * 1000,
      );
    });

    it("标题带员工名与信号中文名；员工名缺失时回落通用称呼", () => {
      expect(
        buildReportTitle(PROACTIVE_SIGNALS.WORK_ITEM_FAILED, "财务小美"),
      ).toBe("财务小美 · 工作项失败");
      expect(buildReportTitle(PROACTIVE_SIGNALS.SLA_TIMEOUT, "  ")).toBe(
        "数字员工 · 服务时限超时",
      );
    });

    it("正文带主体标识；摘要为空时给出明确说明", () => {
      expect(
        buildReportBody({
          signal: PROACTIVE_SIGNALS.APPROVAL_OVERDUE,
          subjectId: "dec-1",
          summary: "超时未处理",
        }),
      ).toContain("（对象 dec-1）");
      expect(
        buildReportBody({
          signal: PROACTIVE_SIGNALS.BUDGET_EXCEEDED,
          subjectId: null,
          summary: "   ",
        }),
      ).toContain("无更多细节");
    });

    it("摘要超长时显式截断并留标记（不静默丢）", () => {
      const long = "字".repeat(600);
      const out = truncateSummary(long);
      expect(out.length).toBe(500 + "…（已截断）".length);
      expect(out.endsWith("…（已截断）")).toBe(true);
      expect(truncateSummary("短摘要")).toBe("短摘要");
    });
  });
});
