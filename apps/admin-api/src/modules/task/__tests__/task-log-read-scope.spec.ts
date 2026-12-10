import { Logger } from "@nestjs/common";

import type { RequestUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  decideTaskLogReadScope,
  resolveTaskLogReadActor,
  resolveTaskLogReadMode,
  type TaskLogReadRoleState,
} from "../task-log-read-scope.util";
import { ExecutionLogRead } from "../execution-log-read.collaborator";
import { TaskLogReadScopeService } from "../task-log-read-scope.service";
import {
  getRuntimeCountersSnapshot,
  getRuntimeGaugesSnapshot,
  resetRuntimeGauges as resetRuntimeGaugesForTest,
  resetRuntimeMetrics as resetRuntimeCountersForTest,
} from "../../metrics/runtime-metrics-entry";

/**
 * E-02（D-33 / D-34）：执行日志读面开关 + 跨主体读取埋点 + SUNSET。
 *
 * 验证级别：**单测 / 内存替身**（纯决策矩阵 + 假仓储 + 假配置；真 PG/真 Nest
 * 的 HTTP 断言在 `apps/admin-api/test/task-log-read-scope.e2e-spec.ts`）。
 *
 * 这里钉死的是安全语义，而不是转发：
 * ① 纯决策矩阵逐格（compat 放行/计数、owner 放行/拒绝/503、无主行、API-Key）；
 * ② 协作器入口的副作用（计数器 + 结构化 warn + AppError 码/状态）；
 * ③ 启动 SUNSET 检查（过期 logger.error 只一次 + gauge=1，不阻断启动）。
 */

const COUNTER = "autoflow_task_log_cross_subject_read_total" as const;
const GAUGE = "autoflow_task_log_read_scope_sunset_expired" as const;

const counterValue = (outcome: "compat_allowed" | "owner_denied"): number =>
  getRuntimeCountersSnapshot().get(COUNTER)?.get(JSON.stringify({ outcome })) ??
  0;

const none: TaskLogReadRoleState = { status: "none" };
const viewer: TaskLogReadRoleState = { status: "role", role: "viewer" };
const editor: TaskLogReadRoleState = { status: "role", role: "editor" };
const projectAdmin: TaskLogReadRoleState = { status: "role", role: "admin" };
const unavailable: TaskLogReadRoleState = { status: "unavailable" };

describe("E-02 · 纯决策矩阵 decideTaskLogReadScope", () => {
  it("compat：恒放行；仅『非 ADMIN 且非属主且非 editor』记为跨主体", () => {
    const cases: Array<{
      name: string;
      isAdmin: boolean;
      isOwner: boolean;
      role: TaskLogReadRoleState;
      cross: boolean;
      grantedBy: string;
    }> = [
      {
        name: "ADMIN",
        isAdmin: true,
        isOwner: false,
        role: none,
        cross: false,
        grantedBy: "admin",
      },
      {
        name: "属主",
        isAdmin: false,
        isOwner: true,
        role: none,
        cross: false,
        grantedBy: "owner",
      },
      {
        name: "项目 editor",
        isAdmin: false,
        isOwner: false,
        role: editor,
        cross: false,
        grantedBy: "project_editor",
      },
      {
        name: "项目 admin",
        isAdmin: false,
        isOwner: false,
        role: projectAdmin,
        cross: false,
        grantedBy: "project_editor",
      },
      {
        name: "viewer",
        isAdmin: false,
        isOwner: false,
        role: viewer,
        cross: true,
        grantedBy: "compat",
      },
      {
        name: "非成员",
        isAdmin: false,
        isOwner: false,
        role: none,
        cross: true,
        grantedBy: "compat",
      },
      {
        name: "角色判定不可用（compat 不升 503）",
        isAdmin: false,
        isOwner: false,
        role: unavailable,
        cross: true,
        grantedBy: "compat",
      },
    ];
    for (const c of cases) {
      const d = decideTaskLogReadScope({
        mode: "compat",
        isAdmin: c.isAdmin,
        isOwner: c.isOwner,
        roleState: c.role,
      });
      expect({
        name: c.name,
        allowed: d.allowed,
        cross: d.crossSubject,
        unavailable: d.unavailable,
        grantedBy: d.grantedBy,
      }).toEqual({
        name: c.name,
        allowed: true,
        cross: c.cross,
        unavailable: false,
        grantedBy: c.grantedBy,
      });
    }
  });

  it("owner：ADMIN / 属主 / editor+ 放行，viewer / 非成员拒绝，unavailable 单独标记", () => {
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: true,
        isOwner: false,
        roleState: none,
      }),
    ).toMatchObject({
      allowed: true,
      crossSubject: false,
      unavailable: false,
      grantedBy: "admin",
    });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: true,
        roleState: none,
      }),
    ).toMatchObject({ allowed: true, grantedBy: "owner" });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: false,
        roleState: editor,
      }),
    ).toMatchObject({ allowed: true, grantedBy: "project_editor" });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: false,
        roleState: projectAdmin,
      }),
    ).toMatchObject({ allowed: true, grantedBy: "project_editor" });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: false,
        roleState: viewer,
      }),
    ).toMatchObject({ allowed: false, unavailable: false, grantedBy: "none" });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: false,
        roleState: none,
      }),
    ).toMatchObject({ allowed: false, unavailable: false });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: false,
        roleState: unavailable,
      }),
    ).toMatchObject({ allowed: false, unavailable: true, grantedBy: "none" });
  });

  it("owner：ADMIN / 属主的放行不依赖项目角色判定（unavailable 不得把合法主体打成 503）", () => {
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: true,
        isOwner: false,
        roleState: unavailable,
      }),
    ).toMatchObject({ allowed: true, grantedBy: "admin" });
    expect(
      decideTaskLogReadScope({
        mode: "owner",
        isAdmin: false,
        isOwner: true,
        roleState: unavailable,
      }),
    ).toMatchObject({ allowed: true, grantedBy: "owner" });
  });
});

describe("E-02 · 配置归一与主体归一", () => {
  it("resolveTaskLogReadMode：只认字面量 owner，其余回落 compat（默认档）", () => {
    expect(resolveTaskLogReadMode("owner")).toBe("owner");
    expect(resolveTaskLogReadMode("compat")).toBe("compat");
    for (const raw of [undefined, null, "", "OWNER", "any", 1, {}]) {
      expect(resolveTaskLogReadMode(raw)).toBe("compat");
    }
  });

  it("resolveTaskLogReadActor：JWT 用 id/role；API-Key 用 userId 且不享受 ADMIN 短路", () => {
    const jwt: RequestUser = {
      id: 7,
      username: "u7",
      email: "u7@x",
      role: UserRole.ADMIN,
      isActive: true,
    };
    expect(resolveTaskLogReadActor(jwt)).toEqual({
      id: 7,
      isAdmin: true,
      actorType: "jwt",
    });
    const plain: RequestUser = {
      id: 7,
      username: "u7",
      email: "u7@x",
      role: UserRole.USER,
      isActive: true,
    };
    expect(resolveTaskLogReadActor(plain)).toEqual({
      id: 7,
      isAdmin: false,
      actorType: "jwt",
    });

    // A-6：ApiKeyUser 只有 userId；即使把它伪造成 ADMIN role 也不得短路。
    const apiKey = {
      type: "apiKey",
      userId: 42,
      keyPrefix: "acf_abc",
      apiKeyId: 3,
      scope: "readonly",
      role: UserRole.ADMIN,
    } as unknown as RequestUser;
    expect(resolveTaskLogReadActor(apiKey)).toEqual({
      id: 42,
      isAdmin: false,
      actorType: "apiKey",
    });

    expect(resolveTaskLogReadActor(null)).toBeNull();
    expect(resolveTaskLogReadActor(undefined)).toBeNull();
    expect(
      resolveTaskLogReadActor({ type: "apiKey", userId: NaN } as never),
    ).toBeNull();
  });
});

describe("E-02 · ExecutionLogRead.assertCanReadExecutionLogs（假仓储）", () => {
  type Opts = {
    mode?: "compat" | "owner";
    task?: {
      id: string;
      ownerUserId: number | null;
      projectId: string | null;
    } | null;
    exec?: { id: string; taskId: string | null } | null;
    roleState?: TaskLogReadRoleState;
    /** 任务行查询抛错（DB 抖动）——compat 不得因此改变既有放行行为。 */
    taskLookupThrows?: boolean;
  };

  const makeCollab = (opts: Opts = {}) => {
    const execRepo = {
      findOne: jest.fn(async () =>
        opts.exec === undefined
          ? { id: "exec-1", taskId: "task-1" }
          : opts.exec,
      ),
    };
    const taskRepo = {
      findOne: jest.fn(async () => {
        if (opts.taskLookupThrows) throw new Error("db down");
        return opts.task === undefined
          ? { id: "task-1", ownerUserId: 10, projectId: "proj-1" }
          : opts.task;
      }),
    };
    const logger = { warn: jest.fn(), debug: jest.fn(), log: jest.fn() };
    const resolveLogReadRoleState = jest.fn(async () => opts.roleState ?? none);
    const svc = new ExecutionLogRead({
      execRepo: execRepo as never,
      logLineRepo: {} as never,
      taskRepo: taskRepo as never,
      logger: logger as never,
      aiAnalysisService: {} as never,
      resolveS3Storage: () => null,
      acquireSseSlot: () => () => undefined,
      maybeNotifyTimeoutWarning: async () => undefined,
      assertCanWriteExecution: async () => undefined,
      configService: {
        get: <T>(key: string) =>
          (key === "taskScope.read" ? (opts.mode ?? "compat") : undefined) as T,
      },
      systemConfig: null,
      resolveLogReadRoleState,
    });
    return { svc, execRepo, taskRepo, logger, resolveLogReadRoleState };
  };

  beforeEach(() => {
    resetRuntimeCountersForTest();
  });

  const ownerUser: RequestUser = {
    id: 10,
    username: "owner",
    email: "owner@x",
    role: UserRole.USER,
    isActive: true,
  };
  const otherUser: RequestUser = {
    id: 11,
    username: "other",
    email: "other@x",
    role: UserRole.USER,
    isActive: true,
  };
  const adminUser: RequestUser = {
    id: 1,
    username: "admin",
    email: "admin@x",
    role: UserRole.ADMIN,
    isActive: true,
  };
  const apiKeyOwner = {
    type: "apiKey",
    userId: 10,
    keyPrefix: "acf_owner",
    apiKeyId: 1,
    scope: "readonly",
  } as unknown as RequestUser;
  const apiKeyOther = {
    type: "apiKey",
    userId: 11,
    keyPrefix: "acf_other",
    apiKeyId: 2,
    scope: "readonly",
  } as unknown as RequestUser;

  it("compat：非属主 viewer 放行 + compat_allowed 计数 + 结构化 warn（不含日志内容）", async () => {
    const { svc, logger, resolveLogReadRoleState } = makeCollab({
      mode: "compat",
      roleState: viewer,
    });
    await expect(
      svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).resolves.toBeUndefined();

    expect(resolveLogReadRoleState).toHaveBeenCalledWith(11, "proj-1");
    expect(counterValue("compat_allowed")).toBe(1);
    expect(counterValue("owner_denied")).toBe(0);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    const line = String(logger.warn.mock.calls[0][0]);
    expect(line).toContain("task_log_cross_subject_read");
    expect(line).toContain('"taskId":"task-1"');
    expect(line).toContain('"execId":"exec-1"');
    expect(line).toContain('"actorType":"jwt"');
    expect(line).toContain('"actorId":11');
    // 红线：warn 里不得出现日志内容字段（本入口根本拿不到内容）。
    expect(line).not.toContain("content");
  });

  it("compat：ADMIN / 属主 / 项目 editor 均放行且**不计数**（合法主体不是跨主体）", async () => {
    for (const [user, roleState] of [
      [adminUser, none],
      [ownerUser, none],
      [otherUser, editor],
    ] as const) {
      const { svc, logger } = makeCollab({ mode: "compat", roleState });
      await svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        user,
      );
      expect(logger.warn).not.toHaveBeenCalled();
    }
    expect(counterValue("compat_allowed")).toBe(0);
  });

  it("compat：无主体（内部调用）仍放行并计为跨主体（不静默漏报）", async () => {
    const { svc, logger } = makeCollab({ mode: "compat" });
    await svc.assertCanReadExecutionLogs(
      { id: "exec-1", taskId: "task-1" },
      null,
    );
    expect(counterValue("compat_allowed")).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  it("owner：ADMIN / 属主 / 项目 editor 放行，非属主 viewer 403 TASK_LOG_READ_FORBIDDEN + owner_denied", async () => {
    for (const [user, roleState] of [
      [adminUser, none],
      [ownerUser, none],
      [otherUser, editor],
    ] as const) {
      const { svc, logger } = makeCollab({ mode: "owner", roleState });
      await expect(
        svc.assertCanReadExecutionLogs(
          { id: "exec-1", taskId: "task-1" },
          user,
        ),
      ).resolves.toBeUndefined();
      expect(logger.warn).not.toHaveBeenCalled();
    }

    const { svc } = makeCollab({ mode: "owner", roleState: viewer });
    await expect(
      svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).rejects.toMatchObject({
      errorCode: "TASK_LOG_READ_FORBIDDEN",
      status: 403,
    });
    expect(counterValue("owner_denied")).toBe(1);
    expect(counterValue("compat_allowed")).toBe(0);
  });

  it("owner：项目角色判定 unavailable ⇒ 503 PROJECT_ROLE_UNAVAILABLE，且**不**计入 denied", async () => {
    const { svc } = makeCollab({ mode: "owner", roleState: unavailable });
    await expect(
      svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).rejects.toMatchObject({
      errorCode: "PROJECT_ROLE_UNAVAILABLE",
      status: 503,
    });
    expect(counterValue("owner_denied")).toBe(0);
  });

  it("owner：API-Key 按 key 属主 userId 判定（属主放行 / 非属主拒绝，不享受 ADMIN 短路）", async () => {
    const asOwner = makeCollab({ mode: "owner" });
    await expect(
      asOwner.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        apiKeyOwner,
      ),
    ).resolves.toBeUndefined();

    const asOther = makeCollab({ mode: "owner", roleState: none });
    await expect(
      asOther.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        apiKeyOther,
      ),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });
  });

  it("ownerUserId 为 NULL 的存量行：仅 ADMIN / 项目 editor+ 放行，普通用户 403", async () => {
    const legacyTask = { id: "task-1", ownerUserId: null, projectId: null };
    const plain = makeCollab({
      mode: "owner",
      task: legacyTask,
      roleState: none,
    });
    await expect(
      plain.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });

    const asAdmin = makeCollab({
      mode: "owner",
      task: legacyTask,
      roleState: none,
    });
    await expect(
      asAdmin.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        adminUser,
      ),
    ).resolves.toBeUndefined();

    const asEditor = makeCollab({
      mode: "owner",
      task: legacyTask,
      roleState: editor,
    });
    await expect(
      asEditor.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).resolves.toBeUndefined();
  });

  it("任务行查询抛错（DB 抖动）：compat 仍放行并计跨主体（不把读面变成 500）；owner 拒绝", async () => {
    const compat = makeCollab({ mode: "compat", taskLookupThrows: true });
    await expect(
      compat.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).resolves.toBeUndefined();
    expect(counterValue("compat_allowed")).toBe(1);

    const owner = makeCollab({ mode: "owner", taskLookupThrows: true });
    await expect(
      owner.svc.assertCanReadExecutionLogs(
        { id: "exec-1", taskId: "task-1" },
        otherUser,
      ),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });
  });

  it("执行行拿不到 taskId（悬垂行）：compat 放行并计跨主体；owner 非 ADMIN 拒绝", async () => {
    const dangling = { id: "exec-1", taskId: null };
    const compat = makeCollab({ mode: "compat", exec: dangling });
    await expect(
      compat.svc.assertCanReadExecutionLogs(dangling, otherUser),
    ).resolves.toBeUndefined();
    expect(counterValue("compat_allowed")).toBe(1);
    expect(compat.taskRepo.findOne).not.toHaveBeenCalled();

    const owner = makeCollab({ mode: "owner", exec: dangling });
    await expect(
      owner.svc.assertCanReadExecutionLogs(dangling, otherUser),
    ).rejects.toMatchObject({ errorCode: "TASK_LOG_READ_FORBIDDEN" });
  });

  it("assertCanReadExecutionLogsById：执行行不存在 ⇒ 404 TASK_EXECUTION_NOT_FOUND（404 语义不变）", async () => {
    const { svc } = makeCollab({ mode: "compat", exec: null });
    await expect(
      svc.assertCanReadExecutionLogsById("missing", otherUser),
    ).rejects.toMatchObject({
      errorCode: "TASK_EXECUTION_NOT_FOUND",
      status: 404,
    });
  });

  it("assertCanReadExecutionLogsById：alias 路径由 execId 反查 taskId 后走同一判定", async () => {
    const { svc, execRepo, taskRepo } = makeCollab({
      mode: "owner",
      exec: { id: "exec-1", taskId: "task-1" },
    });
    await expect(
      svc.assertCanReadExecutionLogsById("exec-1", ownerUser),
    ).resolves.toBeUndefined();
    expect(execRepo.findOne).toHaveBeenCalledWith({ where: { id: "exec-1" } });
    expect(taskRepo.findOne).toHaveBeenCalled();
  });
});

describe("E-02 · TaskLogReadScopeService 启动 SUNSET 检查", () => {
  const makeService = (values: Record<string, unknown>) =>
    new TaskLogReadScopeService({
      get: <T>(key: string) => values[key] as T,
    } as never);

  let errorSpy: jest.SpyInstance;
  let logSpy: jest.SpyInstance;

  beforeEach(() => {
    resetRuntimeGaugesForTest();
    errorSpy = jest
      .spyOn(Logger.prototype, "error")
      .mockImplementation(() => undefined);
    logSpy = jest
      .spyOn(Logger.prototype, "log")
      .mockImplementation(() => undefined);
  });

  afterEach(() => {
    errorSpy.mockRestore();
    logSpy.mockRestore();
  });

  it("compat + SUNSET 已过：logger.error 明确要求切 owner（只一次）+ gauge=1", () => {
    const svc = makeService({
      "taskScope.read": "compat",
      "taskScope.readSunset": new Date(Date.now() - 86_400_000).toISOString(),
    });
    svc.onModuleInit();
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(String(errorSpy.mock.calls[0][0])).toContain(
      "TASK_LOG_READ_SCOPE=compat 已过期",
    );
    expect(String(errorSpy.mock.calls[0][0])).toContain(
      "TASK_LOG_READ_SCOPE=owner",
    );
    expect(getRuntimeGaugesSnapshot().get(GAUGE)).toBe(1);
  });

  it("compat + SUNSET 未到期：gauge=0，无 error（不制造假告警）", () => {
    const svc = makeService({
      "taskScope.read": "compat",
      "taskScope.readSunset": new Date(Date.now() + 86_400_000).toISOString(),
    });
    svc.onModuleInit();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(getRuntimeGaugesSnapshot().get(GAUGE)).toBe(0);
  });

  it("已切 owner：即使 SUNSET 已过也 gauge=0、无 error（已经迁移，不是异常）", () => {
    const svc = makeService({
      "taskScope.read": "owner",
      "taskScope.readSunset": new Date(Date.now() - 86_400_000).toISOString(),
    });
    svc.onModuleInit();
    expect(errorSpy).not.toHaveBeenCalled();
    expect(getRuntimeGaugesSnapshot().get(GAUGE)).toBe(0);
  });

  it("未配置 / 非法 SUNSET：gauge=0、无 error（按未配置处理，不阻断启动）", () => {
    for (const readSunset of [undefined, "", "not-a-date"]) {
      resetRuntimeGaugesForTest();
      errorSpy.mockClear();
      const svc = makeService({
        "taskScope.read": "compat",
        "taskScope.readSunset": readSunset,
      });
      expect(() => svc.onModuleInit()).not.toThrow();
      expect(errorSpy).not.toHaveBeenCalled();
      expect(getRuntimeGaugesSnapshot().get(GAUGE)).toBe(0);
    }
  });
});
