/**
 * R37 C3：capability-activation 写面归属与配额防伪（单测 / 内存替身级）。
 *
 * 直接构造 controller + 真 service.record + 假 repo / 假归属端口 / 假配额闸，
 * 证明 HTTP actor 绑定在落库与配额评估之前生效：非 ADMIN 无法冒名、写他人
 * projectId 或挂他人 sessionId，客户端无法自报 result/业务归因字段；
 * 越权行不进入 stats ⇒ 不推高配额 usage。
 *
 * 验收级别：单测 / 内存替身（不证明 Nest guard 栈与真 PG 持久化）。
 * 控制器 @HttpCode(201) 未改，故「成功落一行」即 HTTP 201 语义。
 */
jest.mock("@nestjs/common", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    Controller: deco,
    Get: deco,
    Post: deco,
    Put: deco,
    Body: deco,
    Query: deco,
    Req: deco,
    HttpCode: deco,
    SetMetadata: () => () => undefined,
    Injectable: deco,
    Inject: deco,
    Optional: deco,
    Logger: class {
      warn(): void {}
      log(): void {}
    },
  };
});
jest.mock("@nestjs/typeorm", () => ({
  InjectRepository: () => () => undefined,
}));
jest.mock("@nestjs/swagger", () => {
  const deco =
    () =>
    (..._args: unknown[]): void =>
      undefined;
  return {
    ApiProperty: deco,
    ApiPropertyOptional: deco,
    ApiBearerAuth: deco,
    ApiOkResponse: deco,
    ApiOperation: deco,
    ApiTags: deco,
    ApiQuery: deco,
  };
});
jest.mock("../../../common/decorators/roles.decorator", () => ({
  Roles: () => () => undefined,
}));
jest.mock("../../../common/decorators/write-guard.decorator", () => ({
  WriteGuard: () => () => undefined,
}));
jest.mock("../../../common/interfaces/auth-user.interface", () => ({
  // 真 type guard 逻辑（与 auth-user.interface.ts:42 同型）
  isApiKeyUser: (user: unknown): boolean =>
    !!user &&
    typeof user === "object" &&
    (user as { type?: unknown }).type === "apiKey",
}));
jest.mock("../../../common/errors/app-error", () => ({
  AppError: class extends Error {
    readonly errorCode: string;
    readonly params: Record<string, unknown> | null;
    constructor(code: string, params?: Record<string, unknown> | null) {
      super(`${code}: ${params?.detail ?? params?.reason ?? ""}`);
      this.errorCode = code;
      this.params = params ?? null;
    }
  },
}));
jest.mock("../../../common/errors/error-codes", () => ({
  ErrorCode: {
    RATE_LIMITED: "RATE_LIMITED",
    VALIDATION_FAILED: "VALIDATION_FAILED",
    PROJECT_ACCESS_DENIED: "PROJECT_ACCESS_DENIED",
    USER_UPDATE_SELF_ONLY: "USER_UPDATE_SELF_ONLY",
    WORKBENCH_RUN_DRAFT_FORBIDDEN: "WORKBENCH_RUN_DRAFT_FORBIDDEN",
    INVALID_CREDENTIALS: "INVALID_CREDENTIALS",
  },
}));
jest.mock("../quota.service", () => ({ QuotaService: class {} }));
jest.mock("../../users/entities/user.entity", () => ({
  UserRole: { ADMIN: "admin", USER: "user" },
}));
jest.mock("../entities/activation-log.entity", () => ({
  ACTIVATION_RESULTS: ["success", "failure", "blocked"],
  ACTIVATION_OUTCOMES: ["confirmed", "unconfirmed"],
  CapabilityActivationLog: class {},
}));
jest.mock("../../notification/notification.service", () => ({
  AlertChannel: { WEBHOOK: "webhook" },
  NotificationService: class {},
}));
jest.mock("class-transformer", () => ({ Type: () => () => undefined }));

import { CapabilityActivationController } from "../capability-activation.controller";
import { CapabilityActivationService } from "../capability-activation.service";
import { capabilityScopeGate } from "../capability-scope.gate";
import type { CapabilityScopeGate } from "../capability-scope.gate";
import type { CreateActivationDto } from "../dto/create-activation.dto";
import type { ActivationOwnershipPort } from "../activation-ownership.port";
import type { QuotaHardLimitGate } from "../quota-limit.gate";
import type { HardLimitTarget } from "../quota-limit";

type Row = Record<string, unknown>;

function makeRepo() {
  const rows: Row[] = [];
  return {
    rows,
    create: jest.fn((dto: Record<string, unknown>): Row => ({ ...dto })),
    save: jest.fn(async (row: Row): Promise<Row> => {
      rows.push(row);
      return row;
    }),
    findAndCount: jest.fn(async (): Promise<[Row[], number]> => [[], 0]),
    createQueryBuilder: jest.fn(() => {
      const selected: string[] = [];
      let groupField = "";
      const qb: Record<string, unknown> = {
        select: (field: string) => {
          selected.push(field);
          return qb;
        },
        addSelect: (field: string) => {
          selected.push(field);
          return qb;
        },
        groupBy: (field: string) => {
          groupField = field;
          return qb;
        },
        addGroupBy: () => qb,
        orderBy: () => qb,
        where: () => qb,
        andWhere: () => qb,
        setParameters: () => qb,
        async getRawMany() {
          if (!groupField && selected.includes("log.result")) {
            return rows.map((r) => ({
              capabilityKey: r.capabilityKey,
              projectId: r.projectId ?? null,
              result: r.result,
            }));
          }
          if (groupField.includes("capabilityKey")) {
            const map = new Map<string, { count: number }>();
            for (const r of rows) {
              const k = String(r.capabilityKey);
              map.set(k, { count: (map.get(k)?.count ?? 0) + 1 });
            }
            return [...map].map(([capabilityKey, e]) => ({
              capabilityKey,
              count: String(e.count),
              success: "0",
              failure: "0",
              blocked: "0",
            }));
          }
          const map = new Map<string, number>();
          for (const r of rows) {
            const k = r.projectId == null ? "__NULL__" : String(r.projectId);
            map.set(k, (map.get(k) ?? 0) + 1);
          }
          return [...map].map(([projectId, count]) => ({
            projectId: projectId === "__NULL__" ? null : projectId,
            count: String(count),
          }));
        },
      };
      return qb;
    }),
  };
}

function makeOwnership(
  over: Partial<ActivationOwnershipPort> = {},
): ActivationOwnershipPort & {
  canWriteProject: jest.Mock;
  ownsSession: jest.Mock;
} {
  return {
    canWriteProject: jest.fn(async () => false),
    ownsSession: jest.fn(async () => false),
    ...over,
  } as ActivationOwnershipPort & {
    canWriteProject: jest.Mock;
    ownsSession: jest.Mock;
  };
}

function makeHarness(
  ownership?: ActivationOwnershipPort | null,
  gate?: QuotaHardLimitGate,
  scopeGate?: CapabilityScopeGate,
) {
  const repo = makeRepo();
  const svc = new CapabilityActivationService(
    repo as never,
    gate as never,
    scopeGate as never,
    undefined as never,
    undefined as never,
    ownership as never,
  );
  const controller = new CapabilityActivationController(svc, {} as never);
  return { controller, repo, svc };
}

const JWT7 = {
  id: 7,
  username: "alice",
  email: "alice@example.test",
  role: "user",
  isActive: true,
};
const ADMIN1 = {
  id: 1,
  username: "root",
  email: "root@example.test",
  role: "admin",
  isActive: true,
};
const KEY7 = {
  type: "apiKey" as const,
  userId: 7,
  keyPrefix: "acf_test",
  apiKeyId: 3,
  scope: "manage" as const,
};
const reqOf = (user: unknown) => ({ user }) as never;
const base = {
  capabilityKey: "finance-export",
  parameters: { a: 1 },
} as unknown as CreateActivationDto;
const dto = (over: Partial<CreateActivationDto> = {}): CreateActivationDto => ({
  ...base,
  ...over,
});

describe("R37 C3 · HTTP 写面主体绑定与归属校验", () => {
  it("非 ADMIN 写他人 projectId → 403 PROJECT_ACCESS_DENIED，不落行、不进配额闸", async () => {
    const ownership = makeOwnership();
    const gate = {
      evaluateHardLimit: jest.fn(async () => ({ blocked: false })),
    };
    const { controller, repo, svc } = makeHarness(ownership, gate);
    await expect(
      controller.record(dto({ projectId: "proj-other" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "PROJECT_ACCESS_DENIED" });
    expect(ownership.canWriteProject).toHaveBeenCalledWith(7, "proj-other");
    expect(repo.save).not.toHaveBeenCalled();
    expect(repo.rows).toHaveLength(0);
    expect(gate.evaluateHardLimit).not.toHaveBeenCalled();
    expect((await svc.stats()).byProject).toEqual([]);
  });

  it("非 ADMIN 自报 userId / username 为他人 → 403 USER_UPDATE_SELF_ONLY，零落行", async () => {
    for (const bad of [{ userId: 8 }, { username: "bob" }]) {
      const { controller, repo } = makeHarness(makeOwnership());
      await expect(
        controller.record(dto(bad), reqOf(JWT7)),
      ).rejects.toMatchObject({ errorCode: "USER_UPDATE_SELF_ONLY" });
      expect(repo.save).not.toHaveBeenCalled();
      expect(repo.rows).toHaveLength(0);
    }
  });

  it("非 ADMIN 本人正常记录仍成功落一行（201 语义），主体由 req.user 补齐", async () => {
    const { controller, repo } = makeHarness(makeOwnership());
    const saved = await controller.record(base, reqOf(JWT7));
    expect(saved.capabilityKey).toBe("finance-export");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      userId: 7,
      username: "alice",
      projectId: null,
      result: "success",
    });
  });

  it("非 ADMIN 具 editor+ 项目可写；仅 viewer / 非成员的项目拒绝", async () => {
    const ownership = makeOwnership({
      canWriteProject: jest.fn(
        async (_u: number, pid: string) => pid === "proj-editor",
      ),
    });
    const { controller, repo } = makeHarness(ownership);
    await controller.record(dto({ projectId: "proj-editor" }), reqOf(JWT7));
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].projectId).toBe("proj-editor");
    await expect(
      controller.record(dto({ projectId: "proj-viewer" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "PROJECT_ACCESS_DENIED" });
    expect(repo.rows).toHaveLength(1);
  });

  it("非 ADMIN sessionId 须属本人：不属本人 → 403，属本人 → 落库", async () => {
    const ownership = makeOwnership({
      ownsSession: jest.fn(
        async (_u, _name, sid: string) => sid === "own-sess",
      ),
    });
    const { controller, repo } = makeHarness(ownership);
    await expect(
      controller.record(dto({ sessionId: "other-sess" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_RUN_DRAFT_FORBIDDEN" });
    expect(repo.rows).toHaveLength(0);
    await controller.record(dto({ sessionId: "own-sess" }), reqOf(JWT7));
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].sessionId).toBe("own-sess");
  });

  it("客户端自报 result / baselineMetric / improvement / confirmed → 400；blocked 只能由 gate 写", async () => {
    for (const bad of [
      { result: "blocked" as const },
      { result: "failure" as const },
      { baselineMetric: "revenue" },
      { improvement: 12.34 },
      { confirmed: true },
    ]) {
      const { controller, repo } = makeHarness(makeOwnership());
      await expect(
        controller.record(dto(bad), reqOf(JWT7)),
      ).rejects.toMatchObject({ errorCode: "VALIDATION_FAILED" });
      expect(repo.rows).toHaveLength(0);
    }
    const gate = {
      evaluateHardLimit: jest.fn(async () => ({ blocked: true })),
    };
    const { controller, repo } = makeHarness(makeOwnership(), gate);
    await expect(controller.record(base, reqOf(JWT7))).rejects.toMatchObject({
      errorCode: "RATE_LIMITED",
    });
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      result: "blocked",
      userId: 7,
      username: "alice",
    });
  });

  it("ADMIN 代写语义保留：可指定他人 userId/username 与任意 projectId/sessionId", async () => {
    const ownership = makeOwnership();
    const { controller, repo } = makeHarness(ownership);
    await controller.record(
      dto({
        userId: 8,
        username: "bob",
        projectId: "proj-other",
        sessionId: "marker",
      }),
      reqOf(ADMIN1),
    );
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0]).toMatchObject({
      userId: 8,
      username: "bob",
      projectId: "proj-other",
      sessionId: "marker",
      result: "success",
    });
    expect(ownership.canWriteProject).not.toHaveBeenCalled();
    expect(ownership.ownsSession).not.toHaveBeenCalled();
    await controller.record(base, reqOf(ADMIN1));
    expect(repo.rows[1]).toMatchObject({ userId: 1, username: "root" });
  });

  it("API Key 主体只认 userId（无 role/username），禁冒名、禁无归属项目", async () => {
    const ownership = makeOwnership({
      canWriteProject: jest.fn(
        async (_u: number, pid: string) => pid === "proj-editor",
      ),
    });
    const { controller, repo } = makeHarness(ownership);
    await controller.record(base, reqOf(KEY7));
    expect(repo.rows[0]).toMatchObject({
      userId: 7,
      username: null,
      result: "success",
    });
    await expect(
      controller.record(dto({ userId: 8 }), reqOf(KEY7)),
    ).rejects.toMatchObject({ errorCode: "USER_UPDATE_SELF_ONLY" });
    await expect(
      controller.record(dto({ username: "alice" }), reqOf(KEY7)),
    ).rejects.toMatchObject({ errorCode: "USER_UPDATE_SELF_ONLY" });
    await expect(
      controller.record(dto({ projectId: "proj-other" }), reqOf(KEY7)),
    ).rejects.toMatchObject({ errorCode: "PROJECT_ACCESS_DENIED" });
    expect(ownership.canWriteProject).toHaveBeenCalledWith(7, "proj-other");
    await controller.record(dto({ projectId: "proj-editor" }), reqOf(KEY7));
    expect(repo.rows[1]).toMatchObject({
      userId: 7,
      username: null,
      projectId: "proj-editor",
    });
    expect(repo.rows).toHaveLength(2);
  });

  it("API Key scope 闸仍先于主体绑定：readonly/trigger 拒绝，manage 放行", async () => {
    const scopeGate = {
      canInvokeWithScope: jest.fn(capabilityScopeGate.canInvokeWithScope),
      shouldDisableOnRevoke: jest.fn(capabilityScopeGate.shouldDisableOnRevoke),
    };
    const { controller, repo } = makeHarness(
      makeOwnership(),
      undefined,
      scopeGate,
    );
    await expect(
      controller.record(base, reqOf({ ...KEY7, scope: "readonly" })),
    ).rejects.toMatchObject({ errorCode: "API_KEY_SCOPE_DENIED" });
    expect(repo.rows).toHaveLength(0);
    await controller.record(base, reqOf(KEY7));
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].userId).toBe(7);
  });

  it("配额 usage 不被越权行推高：硬阈 1 下越权灌包零落库，本人激活仍放行，第 2 次被 gate 429", async () => {
    const ownership = makeOwnership({
      canWriteProject: jest.fn(
        async (_u: number, pid: string) => pid === "proj-editor",
      ),
    });
    let gateCalls = 0;
    const gate: QuotaHardLimitGate = {
      evaluateHardLimit: async (target: HardLimitTarget) => {
        gateCalls += 1;
        // 与 QuotaService 同源口径：usage 来自已落库的 activation 行
        const usage = repo.rows.filter(
          (r) => r.projectId === target.projectId && r.result !== "blocked",
        ).length;
        return { blocked: usage >= 1 };
      },
    };
    const { controller, repo, svc } = makeHarness(ownership, gate);
    for (const bad of [
      dto({ userId: 8, projectId: "proj-editor" }),
      dto({ projectId: "proj-other" }),
      dto({ sessionId: "not-mine" }),
      dto({ userId: 8 }),
      dto({ projectId: "proj-editor", result: "blocked" as const }),
    ]) {
      await expect(controller.record(bad, reqOf(JWT7))).rejects.toMatchObject({
        errorCode: expect.stringMatching(
          /USER_UPDATE_SELF_ONLY|PROJECT_ACCESS_DENIED|WORKBENCH_RUN_DRAFT_FORBIDDEN|VALIDATION_FAILED/,
        ),
      });
    }
    expect(gateCalls).toBe(0);
    expect(repo.rows).toHaveLength(0);
    expect((await svc.stats()).byProject).toEqual([]);

    await controller.record(dto({ projectId: "proj-editor" }), reqOf(JWT7));
    expect(repo.rows).toHaveLength(1);
    await expect(
      controller.record(dto({ projectId: "proj-editor" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "RATE_LIMITED" });
    expect(repo.rows).toHaveLength(2);
    expect(repo.rows[1].result).toBe("blocked");
  });

  it("归属端口缺席时 projectId / sessionId fail-closed（403），无归属本人记录仍可用", async () => {
    const { controller, repo } = makeHarness(null);
    await expect(
      controller.record(dto({ projectId: "proj-a" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "PROJECT_ACCESS_DENIED" });
    await expect(
      controller.record(dto({ sessionId: "s-1" }), reqOf(JWT7)),
    ).rejects.toMatchObject({ errorCode: "WORKBENCH_RUN_DRAFT_FORBIDDEN" });
    expect(repo.rows).toHaveLength(0);
    await controller.record(base, reqOf(JWT7));
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].userId).toBe(7);
  });

  it("req.user 缺席 → 401 INVALID_CREDENTIALS，零落行", async () => {
    const { controller, repo } = makeHarness(makeOwnership());
    await expect(
      controller.record(base, { user: undefined } as never),
    ).rejects.toMatchObject({
      errorCode: "INVALID_CREDENTIALS",
    });
    expect(repo.rows).toHaveLength(0);
  });
});
