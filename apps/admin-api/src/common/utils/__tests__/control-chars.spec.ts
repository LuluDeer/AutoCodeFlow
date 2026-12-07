import { CONTROL_CHARS_GLOBAL_RE, CONTROL_CHARS_RE } from "../control-chars";

/**
 * 三处同判据正则收敛到单一事实源后的反证：
 * - 写面（Task.name / @IsControlCharFree）用不带 g 的 `.test()`；
 * - 输出侧（sanitizeLogText）用同源派生的带 g 版本做全局替换。
 *
 * 这里只钉判据本身；三处消费者的行为仍由各自的 spec 覆盖，避免把消费者
 * 的行为断言重复搬到这里造成第二份事实源。
 */
describe("control-chars — 控制字符判据单一事实源", () => {
  it("全局判据由写面判据派生：字符类逐字同源，仅标志不同", () => {
    expect(CONTROL_CHARS_GLOBAL_RE.source).toBe(CONTROL_CHARS_RE.source);
    expect(CONTROL_CHARS_RE.flags).not.toContain("g");
    expect(CONTROL_CHARS_GLOBAL_RE.flags).toContain("g");
  });

  it("写面判据不带 g：同一实例连续 .test() 不受 lastIndex 影响", () => {
    const evil = "备份\u202e";
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
    expect(CONTROL_CHARS_RE.test(evil)).toBe(true);
  });

  it("C0/Cf 全数命中：\x00 / ESC / DEL / 换行制表 / 双向格式符 / 零宽字符", () => {
    for (const ch of [
      "\x00",
      "\x1b",
      "\x0b",
      "\x0c",
      "\x7f",
      "\n",
      "\r",
      "\t",
      "\u202e",
      "\u200b",
    ]) {
      expect(CONTROL_CHARS_RE.test(ch)).toBe(true);
    }
  });

  it("合法值全部通过：中文 / 日文 / emoji / 空格 / ASCII 标识符", () => {
    for (const value of [
      "每日备份",
      "日次バックアップ",
      "备份 🚀",
      "daily report",
      "job_2026_01",
    ]) {
      expect(CONTROL_CHARS_RE.test(value)).toBe(false);
    }
  });

  it("全局版一次替换全部控制字符（sanitizeLogText 的 replace 语义不变）", () => {
    expect("a\u0000b\u202ec".replace(CONTROL_CHARS_GLOBAL_RE, "X")).toBe(
      "aXbXc",
    );
    // 连续两次 replace 不受 lastIndex 残留影响
    expect("\x1b\x1b".replace(CONTROL_CHARS_GLOBAL_RE, "X")).toBe("XX");
  });
});
