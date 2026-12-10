import {
  ADMIN,
  FakeState,
  baseState,
  makeService,
} from "./employee-grant-request-test.helpers";

/**
 * R350 切片 A：EmployeeGrantRequestService 批量审批单测（契约 §2.1 A-2）。
 *
 * 覆盖：
 *  - approveMany 成功 2 条：逐条建 grant、逐条写审计、响应保持 ids 顺序；
 *  - 部分成功：已处理项 failed=EMPLOYEE_GRANT_REQUEST_NOT_PENDING，不重复建
 *    grant/审计，原状态不变；
 *  - 失败码透传并继续后续；非 AppError 原样上抛；
 *  - rejectMany：不建 grant、逐条写审计、部分成功保留原状态。
 */

describe("EmployeeGrantRequestService batch decisions", () => {
  let state: FakeState;
  let harness: ReturnType<typeof makeService>;

  beforeEach(() => {
    state = baseState();
    harness = makeService(state);
  });

  function pushPending(
    id: string,
    employeeId: string,
    over: Record<string, unknown> = {},
  ) {
    state.requests.push({
      id,
      employeeId,
      userId: 2,
      status: "pending",
      reason: null,
      requestedAt: new Date("2026-12-02T00:00:00Z"),
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      grantId: null,
      createdAt: new Date("2026-12-02T00:00:00Z"),
      ...over,
    });
  }

  it("批量批准成功 2 条：各建 grant/写审计，响应保持 ids 顺序", async () => {
    pushPending("req-1", "emp-1");
    pushPending("req-2", "emp-2");
    const res = await harness.service.approveMany(
      ["req-2", "req-1"],
      { note: "统一开通" },
      ADMIN,
    );
    expect(res.requested).toBe(2);
    expect(res.failed).toEqual([]);
    expect(res.succeeded).toEqual([
      expect.objectContaining({
        id: "req-2",
        status: "approved",
        grantId: expect.any(String),
      }),
      expect.objectContaining({
        id: "req-1",
        status: "approved",
        grantId: expect.any(String),
      }),
    ]);
    expect(harness.repos.grantRepo.insert).toHaveBeenCalledTimes(2);
    expect(state.requests.map((r) => [r.id, r.status, r.decisionNote])).toEqual(
      [
        ["req-1", "approved", "统一开通"],
        ["req-2", "approved", "统一开通"],
      ],
    );
    expect(
      harness.audit.log.mock.calls.map((call: any[]) => call[0].resourceId),
    ).toEqual(["req-2", "req-1"]);
    expect(harness.audit.log).toHaveBeenCalledTimes(2);
  });

  it("部分成功：已处理项 failed 且不重复建 grant/审计", async () => {
    pushPending("req-1", "emp-1");
    pushPending("req-2", "emp-2", {
      status: "approved",
      grantId: "grant-existing",
      decidedBy: "admin",
      decidedAt: new Date("2026-12-03T00:00:00Z"),
    });
    const res = await harness.service.approveMany(
      ["req-1", "req-2"],
      {},
      ADMIN,
    );
    expect(res.succeeded).toEqual([
      expect.objectContaining({ id: "req-1", status: "approved" }),
    ]);
    expect(res.failed).toEqual([
      { id: "req-2", errorCode: "EMPLOYEE_GRANT_REQUEST_NOT_PENDING" },
    ]);
    expect(state.requests.find((r) => r.id === "req-2")).toMatchObject({
      status: "approved",
      grantId: "grant-existing",
    });
    expect(harness.repos.grantRepo.insert).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledTimes(1);
  });

  it("失败码透传且继续后续；非 AppError 上抛", async () => {
    pushPending("req-1", "emp-1");
    const res = await harness.service.approveMany(
      ["missing", "req-1"],
      {},
      ADMIN,
    );
    expect(res.succeeded.map((row) => row.id)).toEqual(["req-1"]);
    expect(res.failed).toEqual([
      { id: "missing", errorCode: "EMPLOYEE_GRANT_REQUEST_NOT_FOUND" },
    ]);

    pushPending("req-2", "emp-2");
    harness.repos.versionRepo.findOne.mockRejectedValueOnce(
      new Error("db down"),
    );
    await expect(
      harness.service.approveMany(["req-2"], {}, ADMIN),
    ).rejects.toThrow("db down");
  });

  it("批量拒绝：不建 grant、逐条写审计，部分成功保留原状态", async () => {
    pushPending("req-1", "emp-1");
    pushPending("req-2", "emp-2", { status: "rejected" });
    const res = await harness.service.rejectMany(
      ["req-1", "req-2"],
      { note: "暂不开放" },
      ADMIN,
    );
    expect(res.succeeded).toEqual([{ id: "req-1", status: "rejected" }]);
    expect(res.failed).toEqual([
      { id: "req-2", errorCode: "EMPLOYEE_GRANT_REQUEST_NOT_PENDING" },
    ]);
    expect(state.requests[0]).toMatchObject({
      status: "rejected",
      decisionNote: "暂不开放",
    });
    expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
    expect(harness.audit.log).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.grant.request.reject",
        resourceId: "req-1",
      }),
    );
  });
});
