/**
 * A9（R37, P2）：rollbackToVersion 恢复 projectId 时的项目分配授权。
 *
 * 根因：`VERSION_ROLLBACK_COLUMNS` 含 `projectId`，回滚只过
 * `assertCanWriteProjectAware`（属主/项目 editor 写面），却不过 update 同档的
 * `assertCanAssignProject` ⇒ 已失项目权限的属主可借旧快照把任务挂回无权项目。
 *
 * 本档断言：projectId 变化时与 update 同档校验（存在性 + 三态项目角色 + fail-closed），
 * 无变化/清空归属保持既有语义，注入的 assertCanAssignProject 优先。
 */
import { Logger } from "@nestjs/common";
import type { EntityManager, Repository } from "typeorm";

import { TaskVersioning, TaskVersionDeps } from "../task-version.collaborator";
import { Task } from "../entities/task.entity";
import { TaskVersion } from "../entities/task-version.entity";
import { UserRole } from "../../users/entities/user.entity";
import { Project } from "../../project/project.entity";
import {
  ProjectMember,
  ProjectRole,
} from "../../project/entities/project-member.entity";

const makeTask = (o: Partial<Task> = {}): Task =>
  ({
    id: "t1",
    name: "n",
    ownerUserId: 7,
    projectId: "p1",
    status: "active",
    ...o,
  }) as unknown as Task;

interface Harness {
  svc: TaskVersioning;
  deps: TaskVersionDeps;
  patch: jest.Mock;
  projectRepo: { findOne: jest.Mock };
  memberRepo: { findOne: jest.Mock };
}

function makeHarness(
  options: {
    snapshotProjectId?: unknown;
    withManager?: boolean;
    projectExists?: boolean;
    memberRole?: ProjectRole | null;
    memberThrows?: boolean;
    injectedAssert?: jest.Mock;
  } = {},
): Harness {
  const store = makeTask({ projectId: "p1" });
  const patch = jest.fn(async (id: string, p: Record<string, unknown>) => {
    Object.assign(store, p);
    return true;
  });
  const versionRepo = {
    findOne: jest.fn(),
    create: jest.fn((d) => d),
    save: jest.fn(async (e) => e),
    createQueryBuilder: jest.fn(() => ({
      select: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      getRawOne: jest.fn().mockResolvedValue({ maxNum: 0 }),
    })),
  };
  const projectRepo = {
    findOne: jest.fn(async () =>
      options.projectExists === false ? null : { id: "p2" },
    ),
  };
  const memberRepo = {
    findOne: jest.fn(async () => {
      if (options.memberThrows) throw new Error("db down");
      return options.memberRole ? { role: options.memberRole } : null;
    }),
  };
  const manager = {
    getRepository: jest.fn((entity: unknown) => {
      if (entity === Project) return projectRepo;
      if (entity === ProjectMember) return memberRepo;
      throw new Error("unexpected repository");
    }),
  } as unknown as EntityManager;
  const taskRepo = {
    findOne: jest.fn(async () => ({ ...store })),
    ...(options.withManager === false ? {} : { manager }),
  };
  const deps: TaskVersionDeps = {
    taskRepo: taskRepo as unknown as Repository<Task>,
    versionRepo: versionRepo as unknown as Repository<TaskVersion>,
    logger: {
      warn: jest.fn(),
      log: jest.fn(),
      error: jest.fn(),
      debug: jest.fn(),
    } as unknown as Logger,
    patchTaskColumns: patch,
    getVersion: jest.fn(async () => ({
      id: "v1",
      taskId: "t1",
      version: "v1",
      snapshot: {
        name: "n",
        projectId:
          "snapshotProjectId" in options ? options.snapshotProjectId : "p2",
      },
      createdBy: "u",
      createdAt: new Date(),
    })) as never,
    assertCanWriteProjectAware: jest.fn(async () => undefined),
    schedulerService: {
      scheduleOne: jest.fn(async () => undefined),
      stop: jest.fn(),
    },
    maxDependencyDepth: 64,
    ...(options.injectedAssert
      ? { assertCanAssignProject: options.injectedAssert }
      : {}),
  };
  return {
    svc: new TaskVersioning(deps),
    deps,
    patch,
    projectRepo,
    memberRepo,
  };
}

const owner = { id: 7, role: UserRole.USER };
const admin = { id: 1, role: UserRole.ADMIN };

describe("A9 · rollbackToVersion 改变 projectId 必须过 assertCanAssignProject", () => {
  it("属主在目标项目无 editor/admin 角色 → 403，零写入、零快照", async () => {
    const h = makeHarness({ memberRole: "viewer" });
    await expect(
      h.svc.rollbackToVersion("t1", "v1", owner),
    ).rejects.toMatchObject({
      errorCode: "TASK_PROJECT_ASSIGN_FORBIDDEN",
    });
    expect(h.patch).not.toHaveBeenCalled();
    expect(h.deps.versionRepo.save as jest.Mock).not.toHaveBeenCalled();
  });

  it("属主在目标项目有 editor 角色 → 放行，快照 projectId 生效", async () => {
    const h = makeHarness({ memberRole: "editor" });
    await h.svc.rollbackToVersion("t1", "v1", owner);
    expect(h.patch).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ projectId: "p2", currentVersion: "v1" }),
    );
  });

  it("ADMIN 无条件放行（与 update 同档）", async () => {
    const h = makeHarness();
    await h.svc.rollbackToVersion("t1", "v1", admin);
    expect(h.patch).toHaveBeenCalledTimes(1);
    expect(h.memberRepo.findOne).not.toHaveBeenCalled();
  });

  it("目标项目不存在 → 400 TASK_PROJECT_NOT_FOUND（非 FK 500）", async () => {
    const h = makeHarness({ projectExists: false });
    await expect(
      h.svc.rollbackToVersion("t1", "v1", owner),
    ).rejects.toMatchObject({
      errorCode: "TASK_PROJECT_NOT_FOUND",
    });
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("项目角色判定不可用 → 503 PROJECT_ROLE_UNAVAILABLE（不误判为非成员）", async () => {
    const h = makeHarness({ memberThrows: true });
    await expect(
      h.svc.rollbackToVersion("t1", "v1", owner),
    ).rejects.toMatchObject({
      errorCode: "PROJECT_ROLE_UNAVAILABLE",
    });
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("无 EntityManager 的内存替身对非 ADMIN 改归属 fail-closed", async () => {
    const h = makeHarness({ withManager: false });
    await expect(
      h.svc.rollbackToVersion("t1", "v1", owner),
    ).rejects.toMatchObject({
      errorCode: "TASK_PROJECT_ASSIGN_ADMIN_ONLY",
    });
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("注入 assertCanAssignProject 时优先走 Facade 同档入口", async () => {
    const injected = jest.fn().mockRejectedValue(
      Object.assign(new Error("forbidden"), {
        errorCode: "TASK_PROJECT_ASSIGN_FORBIDDEN",
      }),
    );
    const h = makeHarness({ injectedAssert: injected });
    await expect(
      h.svc.rollbackToVersion("t1", "v1", owner),
    ).rejects.toMatchObject({
      errorCode: "TASK_PROJECT_ASSIGN_FORBIDDEN",
    });
    expect(injected).toHaveBeenCalledWith("p2", owner);
    expect(h.memberRepo.findOne).not.toHaveBeenCalled();
    expect(h.patch).not.toHaveBeenCalled();
  });

  it("projectId 未变化 / 清空归属 → 不触发归属授权（保留既有回滚语义）", async () => {
    const same = makeHarness({ snapshotProjectId: "p1" });
    await same.svc.rollbackToVersion("t1", "v1", owner);
    expect(same.patch).toHaveBeenCalledTimes(1);
    expect(same.projectRepo.findOne).not.toHaveBeenCalled();

    const cleared = makeHarness({ snapshotProjectId: null });
    await cleared.svc.rollbackToVersion("t1", "v1", owner);
    expect(cleared.patch).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ projectId: null }),
    );
    expect(cleared.projectRepo.findOne).not.toHaveBeenCalled();
  });
});
