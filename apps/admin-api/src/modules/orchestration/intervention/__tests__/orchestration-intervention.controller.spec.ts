import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationInterventionController } from "../../orchestration-intervention.controller";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";

describe("P4-B 人工干预 controller（单测）", () => {
  it("四个动作都从 JWT 取 actor，不信任 body", async () => {
    const svc = {
      pause: jest.fn(async () => ({})),
      retry: jest.fn(async () => ({})),
      reassign: jest.fn(async () => ({})),
      takeover: jest.fn(async () => ({})),
    };
    const controller = new OrchestrationInterventionController(svc as any);
    const req = { user: { id: 42, role: "user", employeeId: "emp" } };
    const body = { reason: "r", idempotencyKey: "k" } as any;
    await controller.pause(RUN, body, req);
    expect(svc.pause).toHaveBeenCalledWith(
      expect.objectContaining({
        runId: RUN,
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

  it("类级角色门禁存在", () => {
    expect(
      Reflect.getMetadata(ROLES_KEY, OrchestrationInterventionController),
    ).toEqual([UserRole.ADMIN, UserRole.USER]);
  });
});
