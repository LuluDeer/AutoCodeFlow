import { Logger } from "@nestjs/common";

import {
  assertPinnedNodeOwner,
  filterPersonalNodeExecutors,
  type PinnedTaskNodeCheck,
} from "../personal-node-dispatch";

const OWNER_A = 101;
const OWNER_B = 102;
const logger = new Logger("personal-node-dispatch.spec");

function task(
  overrides: Partial<PinnedTaskNodeCheck> = {},
): PinnedTaskNodeCheck {
  return {
    id: "task-1",
    ownerUserId: OWNER_B,
    executorId: "11111111-1111-4111-8111-111111111111",
    ...overrides,
  };
}

function nodeRow(overrides: Record<string, unknown> = {}) {
  return { id: "node-1", ownerUserId: OWNER_A, status: "online", ...overrides };
}

describe("C4-d personal node dispatch gate helpers", () => {
  it("owner 匹配且 online / offline → 放行（offline 不在这里拦）", async () => {
    for (const status of ["online", "offline"]) {
      const dataSource = {
        query: jest.fn().mockResolvedValue([nodeRow({ status })]),
      };
      const audit = { log: jest.fn() };
      await expect(
        assertPinnedNodeOwner(
          task({ ownerUserId: OWNER_A }),
          dataSource,
          audit as never,
          logger,
        ),
      ).resolves.toBeUndefined();
      expect(audit.log).not.toHaveBeenCalled();
    }
  });

  it("owner 不匹配 / task owner 为 NULL → 403 + NODE_OWNER_MISMATCH 审计", async () => {
    for (const taskOwner of [OWNER_B, null]) {
      const dataSource = {
        query: jest.fn().mockResolvedValue([nodeRow()]),
      };
      const audit = { log: jest.fn().mockResolvedValue(undefined) };
      await expect(
        assertPinnedNodeOwner(
          task({ ownerUserId: taskOwner }),
          dataSource,
          audit as never,
          logger,
        ),
      ).rejects.toMatchObject({ errorCode: "PERSONAL_NODE_TASK_FORBIDDEN" });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "node.dispatch.denied",
          resource: "node",
          resourceId: "node-1",
          detail: expect.objectContaining({
            taskOwnerUserId: taskOwner,
            nodeOwnerUserId: OWNER_A,
            nodeStatus: "online",
          }),
        }),
      );
    }
  });

  it("orphaned / revoked personal 节点即使 owner 匹配也 403", async () => {
    for (const status of ["orphaned", "revoked"]) {
      const dataSource = {
        query: jest.fn().mockResolvedValue([nodeRow({ status })]),
      };
      const audit = { log: jest.fn().mockResolvedValue(undefined) };
      await expect(
        assertPinnedNodeOwner(
          task({ ownerUserId: OWNER_A }),
          dataSource,
          audit as never,
          logger,
        ),
      ).rejects.toMatchObject({ errorCode: "PERSONAL_NODE_TASK_FORBIDDEN" });
      expect(audit.log).toHaveBeenCalledWith(
        expect.objectContaining({
          detail: expect.objectContaining({ nodeStatus: status }),
        }),
      );
    }
  });

  it("filterPersonalNodeExecutors：pinned 只留 owner 匹配；broadcast/fleet 全剔 personal；unbound 保留", async () => {
    const dataSource = {
      query: jest.fn().mockResolvedValue([
        {
          executorId: "exec-personal",
          ownerUserId: OWNER_A,
          status: "online",
        },
      ]),
    };
    const candidates = [{ id: "exec-personal" }, { id: "exec-shared" }];

    const pinnedMismatch = await filterPersonalNodeExecutors(
      candidates,
      dataSource,
      OWNER_B,
      "pinned",
    );
    expect(pinnedMismatch).toEqual([{ id: "exec-shared" }]);

    const pinnedMatch = await filterPersonalNodeExecutors(
      candidates,
      dataSource,
      OWNER_A,
      "pinned",
    );
    expect(pinnedMatch).toEqual(candidates);

    expect(
      await filterPersonalNodeExecutors(
        candidates,
        dataSource,
        OWNER_A,
        "broadcast",
      ),
    ).toEqual([{ id: "exec-shared" }]);
    expect(
      await filterPersonalNodeExecutors(
        candidates,
        dataSource,
        OWNER_A,
        "fleet",
      ),
    ).toEqual([{ id: "exec-shared" }]);

    dataSource.query.mockResolvedValue([]);
    expect(
      await filterPersonalNodeExecutors(
        candidates,
        dataSource,
        OWNER_B,
        "fleet",
      ),
    ).toEqual(candidates);
  });
});
