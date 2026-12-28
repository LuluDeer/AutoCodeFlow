import {
  assertDistinctApprover,
  guardDistinctApprover,
  resolveSodSelfApprovalPolicy,
} from "../sod.util";

const ENFORCE = {
  selfApproval: "enforce" as const,
  resource: "employee_grant_request",
};
const WARN = {
  selfApproval: "warn" as const,
  resource: "employee_grant_request",
};

describe("sod.util · W17-1 统一职责分离（SoD）与自批拦截", () => {
  it("他人放行；同人自批 403（ADMIN 无豁免）；requester 为空 fail-closed", () => {
    expect(
      assertDistinctApprover({
        actorUserId: 2,
        requesterUserId: "1",
        actorRole: "admin",
        policy: ENFORCE,
      }),
    ).toEqual({ ok: true });
    // 题面四字段（policy 为配置字面量）调用同样成立。
    expect(
      assertDistinctApprover({
        actorUserId: 2,
        requesterUserId: "1",
        actorRole: "user",
        policy: "enforce",
      }),
    ).toEqual({ ok: true });

    try {
      assertDistinctApprover({
        actorUserId: 1,
        requesterUserId: "1",
        actorRole: "admin",
        policy: ENFORCE,
      });
      throw new Error("expected SOD_SELF_APPROVAL_DENIED");
    } catch (err: any) {
      expect(err.errorCode).toBe("SOD_SELF_APPROVAL_DENIED");
      expect(err.getStatus()).toBe(403);
    }

    expect(() =>
      assertDistinctApprover({
        actorUserId: 1,
        requesterUserId: "",
        actorRole: "admin",
        policy: ENFORCE,
      }),
    ).toThrow();
  });

  it("warn 只写 sod.self_approval_warned 不阻断；enforce 写 denied 并抛", async () => {
    const warnedAudit = jest.fn(async () => undefined);
    await expect(
      guardDistinctApprover({
        actorUserId: 1,
        requesterUserId: 1,
        actorRole: "admin",
        policy: WARN,
        resourceId: "req-1",
        writeAudit: warnedAudit,
      }),
    ).resolves.toEqual({ ok: true, warned: true });
    expect(warnedAudit).toHaveBeenCalledWith("sod.self_approval_warned", {
      resource: "employee_grant_request",
      resourceId: "req-1",
      actorUserId: "1",
    });

    const deniedAudit = jest.fn(async () => undefined);
    await expect(
      guardDistinctApprover({
        actorUserId: 1,
        requesterUserId: 1,
        actorRole: "admin",
        policy: ENFORCE,
        resourceId: "req-1",
        writeAudit: deniedAudit,
      }),
    ).rejects.toMatchObject({ errorCode: "SOD_SELF_APPROVAL_DENIED" });
    expect(deniedAudit).toHaveBeenCalledWith("sod.self_approval_denied", {
      resource: "employee_grant_request",
      resourceId: "req-1",
      actorUserId: "1",
    });
  });

  it("配置缺省 enforce；非法值 fail-closed 抛 SOD_MISCONFIGURED(500)", () => {
    expect(resolveSodSelfApprovalPolicy(null, "x").selfApproval).toBe(
      "enforce",
    );
    expect(
      resolveSodSelfApprovalPolicy({ get: () => "warn" } as never, "x")
        .selfApproval,
    ).toBe("warn");
    try {
      resolveSodSelfApprovalPolicy({ get: () => "off" } as never, "x");
      throw new Error("expected SOD_MISCONFIGURED");
    } catch (err: any) {
      expect(err.errorCode).toBe("SOD_MISCONFIGURED");
      expect(err.getStatus()).toBe(500);
    }
  });
});
