import {
  isBlockedAuditReceipt,
  isUncertainAuditReceipt,
  recordPostAuditReceipt,
  recordPreAuditReceipt,
} from "../audit-receipt";

function makeLogger() {
  return { warn: jest.fn() };
}

describe("audit-receipt (R16 审计收据语义)", () => {
  it("前置收据成功 → recorded，写入原 payload", async () => {
    const logger = makeLogger();
    const write = jest.fn().mockResolvedValue(undefined);
    const payload = { action: "demo.pre", resourceId: "r-1" };
    const result = await recordPreAuditReceipt(write, logger, payload);
    expect(write).toHaveBeenCalledWith(payload);
    expect(result).toEqual({
      outcome: "recorded",
      phase: "pre",
      action: "demo.pre",
    });
    expect(logger.warn).not.toHaveBeenCalled();
    expect(isBlockedAuditReceipt(result)).toBe(false);
    expect(isUncertainAuditReceipt(result)).toBe(false);
  });

  it("前置收据异步失败 → failed_pre，warn 点名 action 与收据态", async () => {
    const logger = makeLogger();
    const write = jest.fn().mockRejectedValue(new TypeError("sink down"));
    const result = await recordPreAuditReceipt(write, logger, {
      action: "demo.pre",
    });
    expect(result.outcome).toBe("failed_pre");
    expect(result.phase).toBe("pre");
    expect(result.errorName).toBe("TypeError");
    expect(isBlockedAuditReceipt(result)).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("audit pre-receipt failed: demo.pre"),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("failed_pre"),
    );
  });

  it("前置收据同步抛错也收敛为 failed_pre（不冒泡）", async () => {
    const logger = makeLogger();
    const write = jest.fn(() => {
      throw new RangeError("sync boom");
    });
    const result = await recordPreAuditReceipt(write, logger, {
      action: "demo.pre",
    });
    expect(result.outcome).toBe("failed_pre");
    expect(result.errorName).toBe("RangeError");
  });

  it("后置收据失败 → uncertain，不伪装成功、不自动重试（只写一次）", async () => {
    const logger = makeLogger();
    const write = jest.fn().mockRejectedValue(new Error("audit down"));
    const result = await recordPostAuditReceipt(write, logger, {
      action: "demo.post",
    });
    expect(write).toHaveBeenCalledTimes(1);
    expect(result.outcome).toBe("uncertain");
    expect(result.phase).toBe("post");
    expect(isUncertainAuditReceipt(result)).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("audit post-receipt failed: demo.post"),
    );
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("uncertain"),
    );
  });

  it("后置收据成功 → recorded；自定义 warnPrefix 被保留", async () => {
    const logger = makeLogger();
    const write = jest.fn().mockRejectedValue(new Error("x"));
    const failed = await recordPostAuditReceipt(
      write,
      logger,
      { action: "demo.post" },
      "sop_publish audit append failed",
    );
    expect(failed.outcome).toBe("uncertain");
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("sop_publish audit append failed: demo.post"),
    );
    const okWrite = jest.fn().mockResolvedValue(undefined);
    const ok = await recordPostAuditReceipt(okWrite, makeLogger(), {
      action: "demo.post",
    });
    expect(ok.outcome).toBe("recorded");
  });
});
