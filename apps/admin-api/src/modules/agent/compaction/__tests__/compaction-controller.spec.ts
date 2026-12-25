import { PATH_METADATA } from "@nestjs/common/constants";

import { ROLES_KEY } from "../../../../common/decorators/roles.decorator";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import { AgentCompactionController } from "../agent-compaction.controller";

const SID = "11111111-1111-4111-8111-111111111111";

describe("AgentCompactionController", () => {
  it("路由前缀与角色元数据：agent/sessions/:id/compactions，ADMIN+USER", () => {
    expect(Reflect.getMetadata(PATH_METADATA, AgentCompactionController)).toBe(
      "agent/sessions/:id/compactions",
    );
    expect(Reflect.getMetadata(ROLES_KEY, AgentCompactionController)).toEqual([
      UserRole.ADMIN,
      UserRole.USER,
    ]);
  });

  it("非本人 USER 同形 404，不泄漏别的会话；本人可读", async () => {
    const compactions = {
      list: jest.fn(async () => []),
      runCompaction: jest.fn(),
    };
    const sessions = {
      requireById: jest.fn(async (id: string) => ({
        id,
        createdBy: "user:u1",
      })),
    };
    const controller = new AgentCompactionController(
      compactions as never,
      sessions as never,
    );
    const owner = {
      id: 11,
      username: "u1",
      email: "u1@example.test",
      role: UserRole.USER,
      isActive: true,
    } as AuthUser;
    const other = { ...owner, id: 22, username: "u2" } as AuthUser;

    await expect(controller.list(SID, owner)).resolves.toEqual({
      items: [],
      total: 0,
    });
    await expect(controller.list(SID, other)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(compactions.list).toHaveBeenCalledTimes(1);
  });
});
