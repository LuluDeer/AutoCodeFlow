import { BadRequestException } from "@nestjs/common";

import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { EmployeeDeskService } from "../employee-desk.service";
import { EmployeeThreadService } from "../employee-thread.service";
import { ERROR_CATALOG, ErrorCode } from "../../../common/errors/error-codes";
import {
  EmployeeCloneService,
  assertAutonomyNotLooser,
} from "../employee-clone.service";

/**
 * P1 S1 · 分身服务单测（假仓储）。
 *
 * 覆盖任务书 §4.4 单测要求：
 *  - `getOrCreate` 幂等（已存在回读 / 唯一键冲突回读，不抛 500）；
 *  - 暂停 / 回收分身 → 403 `EMPLOYEE_CLONE_INACTIVE`；
 *  - 自主权「只能更紧」：新增动作 / 放宽 tier 均 400
 *    `EMPLOYEE_CLONE_AUTONOMY_INVALID`，收紧或持平通过；
 *  - `employee-desk.startSession` 审计行带 `cloneId` 与 `humanOwner`，
 *    且线程写入 `cloneId`；
 *  - `createForSession` 校验 `agent_thread.user_id === owner_user_id`。
 */

const USER1: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};

function matchWhere(row: Record<string, any>, where: Record<string, any>) {
  for (const [key, expected] of Object.entries(where ?? {})) {
    if (row[key] !== expected) return false;
  }
  return true;
}

interface FakeCloneState {
  rows: any[];
  saves: number;
  saveError?: unknown;
}

function makeCloneRepo(initial: any[] = []): {
  repo: any;
  state: FakeCloneState;
} {
  const state: FakeCloneState = { rows: [...initial], saves: 0 };
  const repo: any = {
    create: (value: any) => value,
    save: jest.fn(async (value: any) => {
      state.saves += 1;
      if (state.saveError) throw state.saveError;
      if (!value.id) value.id = `clone-${state.saves}`;
      value.createdAt = value.createdAt ?? new Date("2026-01-01T00:00:00Z");
      state.rows.push(value);
      return value;
    }),
    findOne: jest.fn(async ({ where }: any) => {
      return state.rows.find((row) => matchWhere(row, where)) ?? null;
    }),
    find: jest.fn(async ({ where }: any) => {
      return state.rows.filter((row) => matchWhere(row, where));
    }),
    update: jest.fn(async (where: any, patch: any) => {
      let affected = 0;
      for (const row of state.rows) {
        if (matchWhere(row, where)) {
          Object.assign(row, patch);
          affected += 1;
        }
      }
      return { affected };
    }),
    manager: {
      query: jest.fn(async (sql: string, params: any[]) => {
        if (sql.includes('SELECT 1 AS "ok"')) return [{ ok: 1 }];
        if (sql.includes('SELECT "id", "username", "email"')) {
          const ids = (params[0] as number[]) ?? [];
          return ids.map((id) => ({
            id,
            username: `user-${id}`,
            email: `user-${id}@autoflow.local`,
          }));
        }
        return [];
      }),
    },
  };
  return { repo, state };
}

function makeService(options?: {
  cloneRows?: any[];
  employee?: any;
  version?: any;
  grant?: any;
}) {
  const { repo, state } = makeCloneRepo(options?.cloneRows ?? []);
  const employeeRepo: any = {
    findOne: jest.fn(async ({ where }: any) =>
      options?.employee && matchWhere(options.employee, where)
        ? options.employee
        : null,
    ),
  };
  const versionRepo: any = {
    findOne: jest.fn(async ({ where }: any) =>
      options?.version && matchWhere(options.version, where)
        ? options.version
        : null,
    ),
  };
  const grantRepo: any = {
    findOne: jest.fn(async () => options?.grant ?? null),
  };
  const service = new EmployeeCloneService(
    repo,
    employeeRepo,
    versionRepo,
    grantRepo,
  );
  return { service, repo, state, employeeRepo, versionRepo, grantRepo };
}

const EMPLOYEE = {
  id: "emp-1",
  status: "published",
  currentVersionId: "ver-1",
};

function versionWithTiers(tiers: Array<{ action: string; tier: string }>) {
  return {
    id: "ver-1",
    employeeId: "emp-1",
    status: "published",
    approvalPolicy: { tiers },
  };
}

async function expectHttpError(
  promise: Promise<unknown>,
  status: number,
  errorCode: string,
): Promise<void> {
  try {
    await promise;
    throw new Error("expected request to reject");
  } catch (err: unknown) {
    const e = err as { getStatus?: () => number; getResponse?: () => any };
    expect(typeof e.getStatus).toBe("function");
    expect(e.getStatus!()).toBe(status);
    expect(e.getResponse!()).toMatchObject({ errorCode });
  }
}

describe("EmployeeCloneService（假仓储）", () => {
  it("getOrCreate 首次创建：锁定当前 published 版本、状态 active、写 grant_id", async () => {
    const { service, repo } = makeService({
      employee: EMPLOYEE,
      version: versionWithTiers([{ action: "notify.send", tier: "yellow" }]),
      grant: { id: "grant-1", expiryAt: null },
    });

    const clone = await service.getOrCreate("emp-1", 7);

    expect(clone).toMatchObject({
      employeeId: "emp-1",
      employeeVersionId: "ver-1",
      ownerUserId: 7,
      grantId: "grant-1",
      status: "active",
    });
    expect(repo.save).toHaveBeenCalledTimes(1);
  });

  it("getOrCreate 幂等：已存在行直接回读（不重复插入），active 行刷新 lastActiveAt", async () => {
    const existing = {
      id: "clone-existing",
      employeeId: "emp-1",
      employeeVersionId: "ver-1",
      ownerUserId: 7,
      grantId: null,
      autonomyPolicy: {},
      status: "active",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      lastActiveAt: null,
    };
    const { service, repo } = makeService({ cloneRows: [existing] });

    const clone = await service.getOrCreate("emp-1", 7);

    expect(clone.id).toBe("clone-existing");
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.update).toHaveBeenCalledWith(
      { id: "clone-existing", status: "active" },
      { lastActiveAt: expect.any(Date) },
    );
  });

  it("getOrCreate 唯一键冲突：回读并发插入的已有行，不抛 500", async () => {
    const existing = {
      id: "clone-raced",
      employeeId: "emp-1",
      employeeVersionId: "ver-1",
      ownerUserId: 7,
      grantId: null,
      autonomyPolicy: {},
      status: "active",
      createdAt: new Date("2026-01-01T00:00:00Z"),
      lastActiveAt: null,
    };
    const { service, repo } = makeService({
      employee: EMPLOYEE,
      version: versionWithTiers([]),
    });
    // 第一次按唯一键查询为空；插入触发 23505；回读拿到并发行。
    repo.findOne.mockResolvedValueOnce(null).mockResolvedValueOnce(existing);
    repo.save.mockRejectedValueOnce({ driverError: { code: "23505" } });

    const clone = await service.getOrCreate("emp-1", 7);

    expect(clone.id).toBe("clone-raced");
  });

  it("暂停的分身开会话 → 403 EMPLOYEE_CLONE_INACTIVE", async () => {
    const { service } = makeService({
      cloneRows: [
        {
          id: "clone-paused",
          employeeId: "emp-1",
          ownerUserId: 7,
          status: "paused",
        },
      ],
    });

    await expectHttpError(
      service.getOrCreate("emp-1", 7),
      403,
      ErrorCode.EMPLOYEE_CLONE_INACTIVE,
    );
  });

  it("已回收（revoked）的分身同样 403 EMPLOYEE_CLONE_INACTIVE", async () => {
    const { service } = makeService({
      cloneRows: [
        {
          id: "clone-revoked",
          employeeId: "emp-1",
          ownerUserId: 7,
          status: "revoked",
        },
      ],
    });

    await expectHttpError(
      service.getOrCreate("emp-1", 7),
      403,
      ErrorCode.EMPLOYEE_CLONE_INACTIVE,
    );
  });

  it("自主权：员工默认 red 时 clone 取 green（放宽）→ 400", async () => {
    const { service } = makeService({
      cloneRows: [
        {
          id: "clone-1",
          employeeId: "emp-1",
          employeeVersionId: "ver-1",
          ownerUserId: 7,
          status: "active",
        },
      ],
      version: versionWithTiers([{ action: "notify.send", tier: "red" }]),
    });

    await expectHttpError(
      service.updateAutonomy("clone-1", [
        { action: "notify.send", tier: "green" },
      ]),
      400,
      ErrorCode.EMPLOYEE_CLONE_AUTONOMY_INVALID,
    );
  });

  it("自主权：出现员工 approval_policy 中不存在的 action → 400", async () => {
    const { service } = makeService({
      cloneRows: [
        {
          id: "clone-1",
          employeeId: "emp-1",
          employeeVersionId: "ver-1",
          ownerUserId: 7,
          status: "active",
        },
      ],
      version: versionWithTiers([{ action: "notify.send", tier: "green" }]),
    });

    await expectHttpError(
      service.updateAutonomy("clone-1", [
        { action: "refund.issue", tier: "red" },
      ]),
      400,
      ErrorCode.EMPLOYEE_CLONE_AUTONOMY_INVALID,
    );
  });

  it("自主权：与员工默认持平 / 更紧允许，并持久化 {version:1, rules}", async () => {
    const { service, state } = makeService({
      cloneRows: [
        {
          id: "clone-1",
          employeeId: "emp-1",
          employeeVersionId: "ver-1",
          ownerUserId: 7,
          status: "active",
        },
      ],
      version: versionWithTiers([
        { action: "notify.send", tier: "yellow" },
        { action: "report.read", tier: "green" },
      ]),
    });

    const dto = await service.updateAutonomy("clone-1", [
      { action: "notify.send", tier: "red" },
      { action: "report.read", tier: "green" },
    ]);

    expect(dto.autonomyPolicy).toEqual({
      version: 1,
      rules: [
        { action: "notify.send", tier: "red" },
        { action: "report.read", tier: "green" },
      ],
    });
    expect(state.rows[0].autonomyPolicy).toEqual({
      version: 1,
      rules: [
        { action: "notify.send", tier: "red" },
        { action: "report.read", tier: "green" },
      ],
    });
  });

  it("assertAutonomyNotLooser：重复 action / 非法 tier 一律拒绝", () => {
    expect(() =>
      assertAutonomyNotLooser(
        { tiers: [{ action: "notify.send", tier: "green" }] },
        [
          { action: "notify.send", tier: "green" },
          { action: "notify.send", tier: "red" },
        ],
      ),
    ).toThrow(BadRequestException);
    expect(() =>
      assertAutonomyNotLooser(
        { tiers: [{ action: "notify.send", tier: "green" }] },
        [{ action: "notify.send", tier: "purple" }],
      ),
    ).toThrow(BadRequestException);
  });

  it("pause / resume 状态机：paused → active；revoked 不可恢复", async () => {
    const paused = {
      id: "clone-1",
      employeeId: "emp-1",
      ownerUserId: 7,
      status: "paused",
      autonomyPolicy: {},
      createdAt: new Date(),
      lastActiveAt: null,
    };
    const { service } = makeService({ cloneRows: [paused] });

    const resumed = await service.resume("clone-1");
    expect(resumed.status).toBe("active");

    paused.status = "revoked";
    await expectHttpError(
      service.resume("clone-1"),
      403,
      ErrorCode.EMPLOYEE_CLONE_INACTIVE,
    );
    await expectHttpError(
      service.pause("clone-1"),
      403,
      ErrorCode.EMPLOYEE_CLONE_INACTIVE,
    );
  });
});

describe("EmployeeDeskService × EmployeeCloneService 接线（假仓储）", () => {
  function makeDeskService() {
    const employee = {
      id: "emp-1",
      projectId: null,
      name: "Alpha",
      status: "published",
      currentVersionId: "ver-1",
    };
    const version = {
      id: "ver-1",
      employeeId: "emp-1",
      version: 1,
      status: "published",
      capabilitySet: ["report.daily"],
      personaPrompt: "你是财务助手",
      approvalPolicy: {},
    };
    const employeeRepo: any = {
      findOne: jest.fn(async () => employee),
    };
    const versionRepo: any = {
      findOne: jest.fn(async () => version),
    };
    const grantRepo: any = {
      findOne: jest.fn(async () => ({
        id: "grant-1",
        expiryAt: null,
        quota: {},
        capabilitySubset: [],
      })),
    };
    const capabilityRepo: any = {
      find: jest.fn(async () => [{ key: "report.daily" }]),
    };
    const sessions: any = {
      create: jest.fn(async () => ({ id: "sess-1", status: "pending" })),
      finish: jest.fn(async () => undefined),
    };
    const threads: any = {
      createForSession: jest.fn(async () => ({ id: "thr-1" })),
    };
    const stream: any = {
      sendMessageAndResume: jest.fn(async () => undefined),
    };
    const audit: any = { log: jest.fn(async () => undefined) };
    const clones: any = {
      getOrCreate: jest.fn(async () => ({ id: "clone-1", status: "active" })),
    };
    const service = new EmployeeDeskService(
      employeeRepo,
      versionRepo,
      grantRepo,
      capabilityRepo,
      sessions,
      threads,
      stream,
      audit,
    );
    // 属性注入（构造器保持 8 个位置参数）；单测直接装配替身。
    (service as any).clones = clones;
    return { service, threads, audit, clones };
  }

  it("startSession 使用 getOrCreate 的 clone，线程写 cloneId，审计带 cloneId/humanOwner", async () => {
    const { service, threads, audit, clones } = makeDeskService();

    await service.startSession("emp-1", { prompt: "看一下日报" }, USER1);

    expect(clones.getOrCreate).toHaveBeenCalledWith("emp-1", USER1.id);
    expect(threads.createForSession).toHaveBeenCalledWith(
      expect.objectContaining({ cloneId: "clone-1", userId: USER1.id }),
    );
    expect(audit.log).toHaveBeenCalledWith(
      expect.objectContaining({
        action: "employee.session.start",
        detail: expect.objectContaining({
          cloneId: "clone-1",
          humanOwner: USER1.id,
          principal: `user:${USER1.id}`,
        }),
      }),
    );
  });
});

describe("EmployeeThreadService.createForSession 分身归属校验", () => {
  function makeThreadService(cloneRow: any) {
    const employee = {
      id: "emp-1",
      status: "published",
      currentVersionId: "ver-1",
    };
    const version = {
      id: "ver-1",
      employeeId: "emp-1",
      status: "published",
      capabilitySet: ["report.daily"],
    };
    const employeeRepo: any = {
      findOne: jest.fn(async () => employee),
    };
    const versionRepo: any = {
      findOne: jest.fn(async () => version),
    };
    const threadRepo: any = {
      create: jest.fn((value: any) => value),
      save: jest.fn(async (value: any) => ({ ...value, id: "thr-1" })),
    };
    const dataSource: any = {
      query: jest.fn(async (sql: string) => {
        if (sql.includes('SELECT 1 AS "ok"')) return [{ ok: 1 }];
        if (sql.includes('"employee_clone"')) return cloneRow ? [cloneRow] : [];
        return [];
      }),
    };
    const service = new EmployeeThreadService(
      threadRepo,
      employeeRepo,
      versionRepo,
      dataSource,
    );
    return { service, threadRepo };
  }

  it("clone.owner_user_id ≠ thread.user_id → 400（服务层双重校验）", async () => {
    const { service } = makeThreadService({
      employeeId: "emp-1",
      ownerUserId: 999,
      status: "active",
    });

    await expect(
      service.createForSession({
        employeeId: "emp-1",
        userId: 1,
        employeeVersionId: "ver-1",
        cloneId: "clone-1",
        principalKind: "user",
        sessionCapabilities: ["report.daily"],
      }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it("一致时新线程写入 clone_id", async () => {
    const { service, threadRepo } = makeThreadService({
      employeeId: "emp-1",
      ownerUserId: 1,
      status: "active",
    });

    await service.createForSession({
      employeeId: "emp-1",
      userId: 1,
      employeeVersionId: "ver-1",
      cloneId: "clone-1",
      principalKind: "user",
      sessionCapabilities: ["report.daily"],
    });

    expect(threadRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({ cloneId: "clone-1", userId: 1 }),
    );
  });
});

describe("employee clone 错误码目录", () => {
  it("三个 P1 S1 错误码已注册、状态正确且中英文占位符齐备", () => {
    const cases = [
      {
        code: ErrorCode.EMPLOYEE_CLONE_INACTIVE,
        status: 403,
        placeholder: "{{status}}",
      },
      {
        code: ErrorCode.EMPLOYEE_CLONE_AUTONOMY_INVALID,
        status: 400,
        placeholder: "{{detail}}",
      },
      {
        code: ErrorCode.EMPLOYEE_CLONE_NOT_FOUND,
        status: 404,
        placeholder: "{{cloneId}}",
      },
    ] as const;

    for (const item of cases) {
      expect(ErrorCode[item.code]).toBe(item.code);
      const definition = ERROR_CATALOG[item.code];
      expect(definition.status).toBe(item.status);
      expect(definition.zh).toContain(item.placeholder);
      expect(definition.en).toContain(item.placeholder);
    }
  });
});
