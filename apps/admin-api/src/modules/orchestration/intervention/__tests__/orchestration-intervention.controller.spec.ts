import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";

describe("P4-B 人工干预 controller（单测）", () => {
  it("四个动作都从 JWT 取 actor，不信任 body", async () => {
    const svc = {
      pause: jest.fn(async () => ({})),
      pauseRun: jest.fn(async () => ({})),
      cancelRun: jest.fn(async () => ({})),
      resume: jest.fn(async () => ({})),
      resumeRun: jest.fn(async (_input: unknown) => ({})),
      retry: jest.fn(async () => ({})),
      reassign: jest.fn(async () => ({})),
      takeover: jest.fn(async () => ({})),
      cancel: jest.fn(async () => ({})),
    };
    const controller = new OrchestrationInterventionController(svc as any);
    const req = { user: { id: 42, role: "user", employeeId: "emp" } };
    const body = { reason: "r", idempotencyKey: "k" } as any;
    await controller.pauseNode(NODE, body, req);
    expect(svc.pause).toHaveBeenCalledWith(
      expect.objectContaining({
        nodeRunId: NODE,
        actor: {
          userId: 42,
          role: "user",
          employeeId: "emp",
          username: undefined,
        },
      }),
    );
    await controller.retry(NODE, body, req);
    expect(svc.retry).toHaveBeenCalledWith(
      expect.objectContaining({ nodeRunId: NODE }),
    );
    await controller.reassign(
      NODE,
      { ...body, toEmployeeId: "to" } as any,
      req,
    );
    expect(svc.reassign).toHaveBeenCalledWith(
      expect.objectContaining({ toEmployeeId: "to" }),
    );
    await controller.takeover(NODE, body, req);
    expect(svc.takeover).toHaveBeenCalledWith(
      expect.objectContaining({ nodeRunId: NODE }),
    );
  });

  it("run 级 resume 走批量方法，节点级 resume 仍走单节点 service.resume", async () => {
    const svc = {
      pause: jest.fn(async () => ({})),
      pauseRun: jest.fn(async () => ({})),
      cancelRun: jest.fn(async () => ({})),
      resume: jest.fn(async () => ({})),
      resumeRun: jest.fn(async (_input: unknown) => ({})),
      retry: jest.fn(async () => ({})),
      reassign: jest.fn(async () => ({})),
      takeover: jest.fn(async () => ({})),
      cancel: jest.fn(async () => ({})),
    };
    const controller = new OrchestrationInterventionController(svc as any);
    const req = { user: { id: 7, role: "user", employeeId: "emp-2" } };
    const body = {
      reason: "恢复派发",
      idempotencyKey: "k",
      expectedFencingToken: "3",
    } as any;

    await controller.resumeRun(RUN, body, req);
    expect(svc.resumeRun).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: RUN,
        expectedFencingToken: "3",
        actor: {
          userId: 7,
          role: "user",
          employeeId: "emp-2",
          username: undefined,
        },
      }),
    );
    expect(svc.resumeRun.mock.calls[0][0]).not.toHaveProperty("nodeRunId");
    expect(svc.resume).not.toHaveBeenCalled();

    await controller.resumeNode(NODE, { ...body, runId: RUN } as any, req);
    expect(svc.resume).toHaveBeenCalledWith(
      expect.objectContaining({ nodeRunId: NODE, runId: RUN }),
    );
    expect(svc.resumeRun).toHaveBeenCalledTimes(1);

    await controller.cancel(NODE, body, req);
    expect(svc.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ nodeRunId: NODE, expectedFencingToken: "3" }),
    );
  });

  it("run 级 pause/cancel 走 run 维度方法，且不带 nodeRunId", async () => {
    const svc = {
      pause: jest.fn(async () => ({})),
      pauseRun: jest.fn(async () => ({})),
      cancelRun: jest.fn(async () => ({})),
      resume: jest.fn(async () => ({})),
      resumeRun: jest.fn(async () => ({})),
      retry: jest.fn(async () => ({})),
      reassign: jest.fn(async () => ({})),
      takeover: jest.fn(async () => ({})),
      cancel: jest.fn(async () => ({})),
    };
    const controller = new OrchestrationInterventionController(svc as any);
    const req = { user: { id: 5, role: "admin", employeeId: null } };
    const body = { reason: "整 run", idempotencyKey: "run-k" } as any;

    await controller.pauseRun(RUN, body, req);
    expect(svc.pauseRun).toHaveBeenCalledWith({
      reason: "整 run",
      idempotencyKey: "run-k",
      runId: RUN,
      actor: {
        userId: 5,
        role: "admin",
        employeeId: null,
        username: undefined,
      },
    });
    expect(svc.pause).not.toHaveBeenCalled();

    await controller.cancelRun(RUN, body, req);
    expect(svc.cancelRun).toHaveBeenCalledWith(
      expect.objectContaining({ runId: RUN }),
    );
    expect(svc.cancel).not.toHaveBeenCalled();
  });

  it("类级角色门禁存在", () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, OrchestrationInterventionController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });
});
