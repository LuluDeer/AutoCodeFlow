import { DataSource } from "typeorm";

import { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  DESK_MEMORY_LIST_SQL,
  DESK_SESSION_ARTIFACTS_SQL,
  EmployeeDeskReadService,
} from "../employee-desk-read.service";

/**
 * 员工二期只读面单测（内存替身 DataSource，按 SQL 标记路由）。
 *
 * 证明范围：service 分支逻辑与 SQL 谓词形状（先过滤后召回的谓词必须在
 * WHERE 里、参数顺序正确）；不证明真实 PG 执行（谓词语义与既有
 * memory/task-board 读面同源，真实集成待 e2e）。
 */

const EMP = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const USER: AuthUser = {
  id: 7,
  username: "alice",
  email: "alice@autoflow.local",
  role: UserRole.USER,
  isActive: true,
};
const ADMIN: AuthUser = {
  ...USER,
  id: 1,
  username: "admin",
  role: UserRole.ADMIN,
};

interface FakeState {
  employeeExists: boolean;
  hasGrant: boolean;
  ownsSession: boolean;
}

function makeService(state: FakeState) {
  const calls: { sql: string; params: unknown[] }[] = [];
  const createdAt = new Date("2026-12-23T00:00:00Z");
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    calls.push({ sql, params });
    if (sql.includes('FROM "employee"')) {
      return state.employeeExists ? [{ id: EMP }] : [];
    }
    if (sql.includes('FROM "employee_grant"')) {
      return state.hasGrant ? [{ "?column?": 1 }] : [];
    }
    if (sql.includes('FROM "memory" m')) {
      if (sql.includes("count(*)")) return [{ total: 2 }];
      return [
        {
          id: "m-1",
          employeeId: EMP,
          scope: "private",
          content: "偏好简洁汇报",
          sensitivity: "internal",
          createdAt,
          ttlAt: null,
        },
        {
          id: "m-2",
          employeeId: EMP,
          scope: "team",
          content: "团队周会周三",
          sensitivity: "public",
          createdAt,
          ttlAt: null,
        },
      ];
    }
    if (sql.includes('FROM "agent_thread" t')) {
      return state.ownsSession ? [{ id: "thread-1" }] : [];
    }
    if (sql.includes('FROM "execution_artifacts" a')) {
      if (sql.includes("count(*)")) return [{ total: 1 }];
      return [
        {
          id: "a-1",
          executionId: "exec-1",
          name: "报告 final.pdf",
          size: 1234,
          createdAt,
        },
      ];
    }
    throw new Error(`unexpected SQL: ${sql.slice(0, 80)}`);
  });
  const service = new EmployeeDeskReadService({
    query,
  } as unknown as DataSource);
  return { service, calls, createdAt };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: string,
): Promise<void> {
  try {
    await promise;
    throw new Error(`expected AppError ${code}, but promise resolved`);
  } catch (err: any) {
    expect(err?.errorCode).toBe(code);
  }
}

describe("EmployeeDeskReadService.listMemories", () => {
  it("本人有 grant：返回可见记忆，updatedAt=createdAt，不含系统面字段", async () => {
    const { service, calls, createdAt } = makeService({
      employeeExists: true,
      hasGrant: true,
      ownsSession: true,
    });
    const result = await service.listMemories(EMP, USER, {
      page: 1,
      pageSize: 20,
    });
    expect(result.total).toBe(2);
    expect(result.data[0]).toMatchObject({
      scope: "private",
      content: "偏好简洁汇报",
      createdAt,
      updatedAt: createdAt,
      ttlAt: null,
    });
    expect(Object.keys(result.data[0])).not.toContain("personaPrompt");
    expect(Object.keys(result.data[0])).not.toContain("ownerUserId");
    // 谓词形状：private 锁本人、task 锁本人线程+TTL、共享域靠 grant 门控。
    expect(DESK_MEMORY_LIST_SQL).toContain(
      `m."scope" = 'private' AND m."owner_user_id" = $2`,
    );
    expect(DESK_MEMORY_LIST_SQL).toContain(`m."scope" IN ('team', 'role')`);
    expect(DESK_MEMORY_LIST_SQL).toContain(`t."user_id" = $2`);
    expect(DESK_MEMORY_LIST_SQL).toContain(`m."ttl_at" > now()`);
    const listCall = calls.find((c) => c.sql === DESK_MEMORY_LIST_SQL);
    expect(listCall?.params).toEqual([EMP, USER.id, null, 20, 0]);
  });

  it("scope 收窄作为参数下推（不改谓词结构）", async () => {
    const { service, calls } = makeService({
      employeeExists: true,
      hasGrant: true,
      ownsSession: true,
    });
    await service.listMemories(EMP, USER, { scope: "private" });
    const listCall = calls.find((c) => c.sql === DESK_MEMORY_LIST_SQL);
    expect(listCall?.params).toEqual([EMP, USER.id, "private", 20, 0]);
  });

  it("无 grant：403 EMPLOYEE_GRANT_MISSING 且不查记忆表", async () => {
    const { service, calls } = makeService({
      employeeExists: true,
      hasGrant: false,
      ownsSession: true,
    });
    await expectAppError(
      service.listMemories(EMP, USER),
      "EMPLOYEE_GRANT_MISSING",
    );
    expect(calls.some((c) => c.sql.includes('FROM "memory"'))).toBe(false);
  });

  it("员工不存在：404 EMPLOYEE_NOT_FOUND", async () => {
    const { service } = makeService({
      employeeExists: false,
      hasGrant: true,
      ownsSession: true,
    });
    await expectAppError(service.listMemories(EMP, USER), "EMPLOYEE_NOT_FOUND");
  });

  it("ADMIN 跳过 grant，但 private 谓词仍锁本人（D-41 无旁路）", async () => {
    const { service, calls } = makeService({
      employeeExists: true,
      hasGrant: false,
      ownsSession: true,
    });
    const result = await service.listMemories(EMP, ADMIN);
    expect(result.total).toBe(2);
    expect(calls.some((c) => c.sql.includes('FROM "employee_grant"'))).toBe(
      false,
    );
    const listCall = calls.find((c) => c.sql === DESK_MEMORY_LIST_SQL);
    expect(listCall?.params[1]).toBe(ADMIN.id);
  });
});

describe("EmployeeDeskReadService.listSessionArtifacts", () => {
  it("本人会话：经 agentSessionId 反查，downloadUrl 复用既有下载端点", async () => {
    const { service, calls } = makeService({
      employeeExists: true,
      hasGrant: true,
      ownsSession: true,
    });
    const result = await service.listSessionArtifacts(SESSION, USER);
    expect(result.total).toBe(1);
    expect(result.data[0]).toMatchObject({
      name: "报告 final.pdf",
      size: 1234,
      contentType: "application/pdf",
      downloadUrl: `/api/tasks/executions/exec-1/artifacts/${encodeURIComponent("报告 final.pdf")}`,
    });
    expect(DESK_SESSION_ARTIFACTS_SQL).toContain(`e."agentSessionId" = $1`);
    // 当前写路径只落 trigger_context 快照，双通道缺一即恒空/漏行。
    expect(DESK_SESSION_ARTIFACTS_SQL).toContain(
      `e."trigger_context"->>'agentSessionId' = $1::text`,
    );
    const listCall = calls.find((c) => c.sql === DESK_SESSION_ARTIFACTS_SQL);
    expect(listCall?.params).toEqual([SESSION, 20, 0]);
  });

  it("他人/不存在会话：统一 404 AGENT_SESSION_NOT_FOUND 且不查产物表", async () => {
    const { service, calls } = makeService({
      employeeExists: true,
      hasGrant: true,
      ownsSession: false,
    });
    await expectAppError(
      service.listSessionArtifacts(SESSION, USER),
      "AGENT_SESSION_NOT_FOUND",
    );
    expect(
      calls.some((c) => c.sql.includes('FROM "execution_artifacts"')),
    ).toBe(false);
  });

  it("ADMIN 非本人会话同样 404（本人会话口径不随角色放宽）", async () => {
    const { service } = makeService({
      employeeExists: true,
      hasGrant: true,
      ownsSession: false,
    });
    await expectAppError(
      service.listSessionArtifacts(SESSION, ADMIN),
      "AGENT_SESSION_NOT_FOUND",
    );
  });
});
