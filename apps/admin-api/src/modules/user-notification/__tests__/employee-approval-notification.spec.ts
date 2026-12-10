import { EmployeeGrantRequestService } from "../../employee/employee-grant-request.service";
import {
  ADMIN,
  ALICE,
  FakeState,
  baseState,
  makeService,
} from "../../employee/__tests__/employee-grant-request-test.helpers";

/**
 * R359 切片 A：审批结果写通知的接入单测（假仓储 / 假通知服务）。
 *
 * 放在 user-notification 的测试目录，避免把已经接近 size-caps 上界的
 * `employee-grant-request.service.spec.ts` 再推过 900 行。
 * 覆盖：kind/payload 逐字、通知失败不回滚 approve/reject、@Optional 缺失降级。
 */
describe("审批结果通知 (R359 · best-effort)", () => {
  let state: FakeState;
  let service: EmployeeGrantRequestService;

  beforeEach(() => {
    state = baseState();
    service = makeService(state).service;
  });

  function pushPending(over: Record<string, unknown> = {}) {
    state.requests.push({
      id: "req-1",
      employeeId: "emp-1",
      userId: ALICE.id,
      status: "pending",
      reason: "想用",
      requestedAt: new Date("2026-12-02T00:00:00Z"),
      decidedAt: null,
      decidedBy: null,
      decisionNote: null,
      grantId: null,
      createdAt: new Date("2026-12-02T00:00:00Z"),
      ...over,
    });
  }

  function attachNotifications() {
    const sink = { create: jest.fn(async () => ({ id: "note-1" })) };
    // @Optional 构造器注入；假仓储 harness 以属性注入挂同一实例，供 spy 断言。
    (service as unknown as { notifications: unknown }).notifications = sink;
    return sink;
  }

  it("approve 成功后写 approved 通知：userId/kind/payload 逐字正确", async () => {
    pushPending();
    const sink = attachNotifications();
    const res = await service.approve("req-1", { note: "同意开通" }, ADMIN);
    expect(sink.create).toHaveBeenCalledTimes(1);
    expect(sink.create).toHaveBeenCalledWith({
      userId: ALICE.id,
      kind: "employee.grant.request.approved",
      payload: {
        requestId: "req-1",
        employeeId: "emp-1",
        grantId: res.grantId,
        note: "同意开通",
        decidedBy: "admin",
      },
    });
  });

  it("reject 成功后写 rejected 通知：不带 grantId/note（未提供时）", async () => {
    pushPending();
    const sink = attachNotifications();
    const res = await service.reject("req-1", {}, ADMIN);
    expect(res.status).toBe("rejected");
    expect(sink.create).toHaveBeenCalledTimes(1);
    expect(sink.create).toHaveBeenCalledWith({
      userId: ALICE.id,
      kind: "employee.grant.request.rejected",
      payload: {
        requestId: "req-1",
        employeeId: "emp-1",
        decidedBy: "admin",
      },
    });
  });

  it("通知服务抛错不回滚 approve：审批/grant/审计均保持成功", async () => {
    pushPending();
    const sink = attachNotifications();
    sink.create.mockRejectedValueOnce(new Error("notification down"));
    const harness = makeService(state);
    (harness.service as unknown as { notifications: unknown }).notifications =
      sink;
    const res = await harness.service.approve("req-1", {}, ADMIN);
    expect(res.status).toBe("approved");
    expect(state.requests[0]).toMatchObject({ status: "approved" });
    expect(harness.repos.grantRepo.insert).toHaveBeenCalledTimes(1);
    expect(harness.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "employee.grant.request.approve" }),
    );
  });

  it("通知服务抛错不回滚 reject：申请状态与审计不受影响", async () => {
    pushPending();
    const harness = makeService(state);
    const sink = {
      create: jest.fn(async () => {
        throw new Error("boom");
      }),
    };
    (harness.service as unknown as { notifications: unknown }).notifications =
      sink;
    const res = await harness.service.reject("req-1", {}, ADMIN);
    expect(res.status).toBe("rejected");
    expect(state.requests[0]).toMatchObject({ status: "rejected" });
    expect(harness.repos.grantRepo.insert).not.toHaveBeenCalled();
    expect(harness.audit.log).toHaveBeenCalledWith(
      expect.objectContaining({ action: "employee.grant.request.reject" }),
    );
  });

  it("未装配通知服务（@Optional 缺失）审批照常成功", async () => {
    pushPending();
    const res = await service.approve("req-1", {}, ADMIN);
    expect(res.status).toBe("approved");
  });
});
