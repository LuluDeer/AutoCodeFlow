import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import { UserRole } from "../../../users/entities/user.entity";
import { OrchestrationJoinController } from "../orchestration-join.controller";

const RUN = "11111111-1111-4111-8111-111111111111";
const NODE = "22222222-2222-4222-8222-222222222222";

describe("P4-B fork/join controller（单测）", () => {
  it("路由把 runId/nodeRunId/body 原样转给 service", async () => {
    const joins = {
      fork: jest.fn(async () => ({})),
      reportResult: jest.fn(async () => ({})),
    };
    const controller = new OrchestrationJoinController(joins as any);
    const children = [{ nodeId: "c" }] as any;
    await controller.fork(NODE, { runId: RUN, children } as any);
    expect(joins.fork).toHaveBeenCalledWith(RUN, NODE, children);
    await controller.reportResult(NODE, {
      result: { ok: 1 },
      idempotencyKey: "k",
    });
    expect(joins.reportResult).toHaveBeenCalledWith(NODE, { ok: 1 }, "k");
  });

  it("写面显式声明角色门禁（route-authz 第一道）", () => {
    expect(Reflect.getMetadata(ROLES_KEY, OrchestrationJoinController)).toEqual(
      [UserRole.ADMIN, UserRole.USER],
    );
  });
});
