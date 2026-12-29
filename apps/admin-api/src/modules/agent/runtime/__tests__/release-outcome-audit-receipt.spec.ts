import type { ModuleRef } from "@nestjs/core";

import { AuditService } from "../../../audit/audit.service";
import { ReleaseApprovalService } from "../../../workbench/release-approval.service";
import {
  auditReleaseOutcome,
  SOP_RELEASE_AUDIT_ACTIONS,
} from "../release-outcome.audit";

function harness(options: {
  published?: boolean;
  reason?: string;
  auditError?: Error;
  auditAvailable?: boolean;
  releaseAvailable?: boolean;
}) {
  const audit = { log: jest.fn(async () => undefined) };
  if (options.auditError) audit.log.mockRejectedValueOnce(options.auditError);
  const release = {
    releaseByApprovalKey: jest.fn(async () => ({
      published: options.published ?? true,
      reason: options.reason,
    })),
  };
  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (token === ReleaseApprovalService) {
        return options.releaseAvailable === false ? undefined : release;
      }
      if (token === AuditService) {
        return options.auditAvailable === false ? undefined : audit;
      }
      return undefined;
    }),
  };
  const logger = { warn: jest.fn() };
  return { moduleRef, audit, release, logger };
}

function call(
  h: ReturnType<typeof harness>,
  decision: "granted" | "denied" = "granted",
  toolName = "sop_publish",
) {
  return auditReleaseOutcome(
    h.moduleRef as unknown as ModuleRef,
    h.logger,
    "s-1",
    "apr-1",
    decision,
    toolName,
    "alice",
  );
}

describe("auditReleaseOutcome 审计收据（R16 治理要点 3）", () => {
  it("非发布审批：返回 null，不解析依赖、不写审计", async () => {
    const h = harness({});
    const result = await call(h, "denied");
    expect(result).toBeNull();
    expect(h.moduleRef.get).not.toHaveBeenCalled();
    expect(h.audit.log).not.toHaveBeenCalled();
  });

  it("发布成功 + 审计成功 → recorded", async () => {
    const h = harness({ published: true });
    const result = await call(h);
    expect(result).toEqual({
      outcome: "recorded",
      phase: "post",
      action: SOP_RELEASE_AUDIT_ACTIONS.succeeded,
    });
    expect(h.audit.log).toHaveBeenCalledTimes(1);
  });

  it("发布成功但后置审计失败 → uncertain（warn 保留原前缀并标注 uncertain）", async () => {
    const h = harness({
      published: true,
      auditError: new Error("audit down"),
    });
    const result = await call(h);
    expect(result?.outcome).toBe("uncertain");
    expect(result?.action).toBe(SOP_RELEASE_AUDIT_ACTIONS.succeeded);
    expect(h.audit.log).toHaveBeenCalledTimes(1);
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("sop_publish audit append failed"),
    );
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("uncertain"),
    );
  });

  it("发布失败 + 后置审计失败 → uncertain 且 action 为 failed", async () => {
    const h = harness({
      published: false,
      reason: "publish_failed",
      auditError: new Error("audit down"),
    });
    const result = await call(h);
    expect(result?.outcome).toBe("uncertain");
    expect(result?.action).toBe(SOP_RELEASE_AUDIT_ACTIONS.failed);
  });

  it("审计服务缺席 → 显式 uncertain（不伪装成功）", async () => {
    const h = harness({ published: true, auditAvailable: false });
    const result = await call(h);
    expect(result?.outcome).toBe("uncertain");
    expect(h.logger.warn).toHaveBeenCalledWith(
      expect.stringContaining("sop_publish audit receipt uncertain"),
    );
  });
});
