/**
 * Phase 2 · role / task 两域记忆服务单测（第 2 级：内存替身）。
 *
 * 覆盖面：
 *  ① role：ADMIN 跳过 grant / 有 grant 可读 / 无 grant 403；q 的 LIKE 元字符转义；
 *  ② role 写：public/internal 允许、sensitive 400、content>4000 400、审计 scope；
 *  ③ task：8 条读 SQL 的 WHERE 同时含 employee + scope + 线程归属 + TTL（先过滤后召回）；
 *  ④ task 读：参数顺序、threadId 定向、q 转义；
 *  ⑤ task 写：线程归属校验失败零落库、ttlSeconds 1..2592000、INSERT 列形态、审计 scope。
 */
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import {
  ACTIVE_EMPLOYEE_GRANT_SQL,
  escapeLikePattern,
  ROLE_MEMORY_INSERT_SQL,
  ROLE_MEMORY_LIST_COUNT_SQL,
  ROLE_MEMORY_LIST_SQL,
  ROLE_MEMORY_PREDICATE,
  ROLE_MEMORY_SEARCH_COUNT_SQL,
  ROLE_MEMORY_SEARCH_SQL,
  TEAM_MEMORY_PREDICATE,
  MemoryService,
  TASK_MEMORY_INSERT_SQL,
  TASK_MEMORY_LIST_COUNT_SQL,
  TASK_MEMORY_LIST_SQL,
  TASK_MEMORY_PREDICATE,
  TASK_MEMORY_SEARCH_COUNT_SQL,
  TASK_MEMORY_SEARCH_SQL,
  TASK_MEMORY_THREAD_LIST_COUNT_SQL,
  TASK_MEMORY_THREAD_LIST_SQL,
  TASK_MEMORY_THREAD_SEARCH_COUNT_SQL,
  TASK_MEMORY_THREAD_SEARCH_SQL,
  TASK_THREAD_OWNERSHIP_SQL,
} from "../memory.service";

const EMP = "11111111-1111-4111-8111-111111111111";
const THREAD = "22222222-2222-4222-8222-222222222222";

function makeService(withAudit = false): {
  service: MemoryService;
  query: jest.Mock;
  auditLog: jest.Mock;
} {
  const query = jest.fn();
  const repo = { manager: { query } } as unknown as ConstructorParameters<
    typeof MemoryService
  >[0];
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const audit = withAudit
    ? ({ log: auditLog } as unknown as AuditService)
    : null;
  return { service: new MemoryService(repo, audit), query, auditLog };
}

async function expectAppError(
  promise: Promise<unknown>,
  code: ErrorCode,
  status: number,
): Promise<AppError> {
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(Error);
  const appError = caught as AppError;
  expect(appError.errorCode).toBe(code);
  expect(appError.getStatus()).toBe(status);
  return appError;
}

const TASK_SQLS = [
  TASK_MEMORY_LIST_SQL,
  TASK_MEMORY_LIST_COUNT_SQL,
  TASK_MEMORY_SEARCH_SQL,
  TASK_MEMORY_SEARCH_COUNT_SQL,
  TASK_MEMORY_THREAD_LIST_SQL,
  TASK_MEMORY_THREAD_LIST_COUNT_SQL,
  TASK_MEMORY_THREAD_SEARCH_SQL,
  TASK_MEMORY_THREAD_SEARCH_COUNT_SQL,
];

describe("MemoryService · role 读面授权与 SQL 谓词", () => {
  it("静态：role 谓词把 employee_id 与 scope='role' 写死在 SQL WHERE", () => {
    expect(ROLE_MEMORY_PREDICATE).toMatch(/"employee_id"\s*=\s*\$1/);
    expect(ROLE_MEMORY_PREDICATE).toMatch(/"scope"\s*=\s*'role'/);
    for (const sql of [
      ROLE_MEMORY_LIST_SQL,
      ROLE_MEMORY_LIST_COUNT_SQL,
      ROLE_MEMORY_SEARCH_SQL,
      ROLE_MEMORY_SEARCH_COUNT_SQL,
    ]) {
      expect(sql).toContain(ROLE_MEMORY_PREDICATE);
    }
  });

  it("审阅门：各召回谓词只认 active，不纳入 pending_review", () => {
    for (const predicate of [
      TEAM_MEMORY_PREDICATE,
      ROLE_MEMORY_PREDICATE,
      TASK_MEMORY_PREDICATE,
    ]) {
      expect(predicate).toMatch(/"status"\s*=\s*'active'/);
      expect(predicate).not.toContain("pending_review");
    }
  });

  it("ADMIN 列表：跳过 grant 查询，直接走 list SQL", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ id: "role-1" }])
      .mockResolvedValueOnce([{ total: 1 }]);

    const page = await service.listRole(EMP, 7, true, 2, 10);

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toBe(ROLE_MEMORY_LIST_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, 10, 10]);
    expect(query.mock.calls[1][0]).toBe(ROLE_MEMORY_LIST_COUNT_SQL);
    expect(page).toMatchObject({ total: 1, page: 2, pageSize: 10 });
  });

  it("普通用户：先查 active grant，再查列表（grant 参数 employee+user）", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ 1: 1 }])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ total: 0 }]);

    await service.listRole(EMP, 7, false);

    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toBe(ACTIVE_EMPLOYEE_GRANT_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, 7]);
    expect(query.mock.calls[1][0]).toBe(ROLE_MEMORY_LIST_SQL);
  });

  it("无 active grant → 403 EMPLOYEE_GRANT_MISSING，且不查记忆表", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]);

    const error = await expectAppError(
      service.listRole(EMP, 7, false),
      ErrorCode.EMPLOYEE_GRANT_MISSING,
      403,
    );
    expect(query).toHaveBeenCalledTimes(1);
    expect(error.params).toMatchObject({ employeeId: EMP });
  });

  it("q 搜索：参数走 $2，$%_\\ 字面量转义，ILIKE 出现在 WHERE 之后", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

    await service.searchRole(EMP, 7, true, "  50%_a\\b  ", 1, 20);

    expect(query.mock.calls[0][0]).toBe(ROLE_MEMORY_SEARCH_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, "50\\%\\_a\\\\b", 20, 0]);
    expect(query.mock.calls[1][0]).toBe(ROLE_MEMORY_SEARCH_COUNT_SQL);
    expect(query.mock.calls[1][1]).toEqual([EMP, "50\\%\\_a\\\\b"]);
    const select = ROLE_MEMORY_SEARCH_SQL.slice(
      0,
      ROLE_MEMORY_SEARCH_SQL.indexOf("ORDER BY"),
    );
    expect(select.indexOf("ILIKE")).toBeGreaterThan(select.indexOf("WHERE"));
  });
});

describe("MemoryService · role 写面", () => {
  it("public/internal 允许写入：scope/owner/team/thread 全为 SQL 字面量", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([{ id: EMP }]).mockResolvedValueOnce([
      {
        id: "role-1",
        employeeId: EMP,
        scope: "role",
        content: "岗位共享知识",
        sensitivity: "internal",
        createdAt: new Date(),
      },
    ]);

    const row = await service.createRole({
      employeeId: EMP,
      content: "  岗位共享知识  ",
      sensitivity: "internal",
    });

    expect(row.id).toBe("role-1");
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toBe(ROLE_MEMORY_INSERT_SQL);
    expect(query.mock.calls[1][1]).toEqual([EMP, "岗位共享知识", "internal"]);
    expect(ROLE_MEMORY_INSERT_SQL).toContain("'role'");
    expect(ROLE_MEMORY_INSERT_SQL).toContain("NULL, NULL, NULL");
  });

  it("sensitive → 400 VALIDATION_FAILED，零查库", async () => {
    const { service, query } = makeService();
    await expectAppError(
      service.createRole({
        employeeId: EMP,
        content: "x",
        sensitivity: "sensitive",
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it("content 超过 4000 → 400；恰好 4000 允许", async () => {
    const tooLong = makeService();
    await expectAppError(
      tooLong.service.createRole({
        employeeId: EMP,
        content: "x".repeat(4001),
        sensitivity: "public",
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(tooLong.query).not.toHaveBeenCalled();

    const ok = makeService();
    ok.query.mockResolvedValueOnce([{ id: EMP }]).mockResolvedValueOnce([
      {
        id: "role-2",
        employeeId: EMP,
        scope: "role",
        content: "x".repeat(4000),
        sensitivity: "public",
        createdAt: new Date(),
      },
    ]);
    await expect(
      ok.service.createRole({
        employeeId: EMP,
        content: "x".repeat(4000),
        sensitivity: "public",
      }),
    ).resolves.toMatchObject({ id: "role-2" });
  });

  it("审计复用 employee.memory.create，detail.scope='role' 且不落正文", async () => {
    const { service, query, auditLog } = makeService(true);
    query.mockResolvedValueOnce([{ id: EMP }]).mockResolvedValueOnce([
      {
        id: "role-1",
        employeeId: EMP,
        scope: "role",
        content: "岗位知识",
        sensitivity: "public",
        createdAt: new Date(),
      },
    ]);

    await service.createRole(
      { employeeId: EMP, content: "岗位知识", sensitivity: "public" },
      { id: 1, username: "admin" },
    );

    expect(auditLog).toHaveBeenCalledTimes(1);
    const payload = auditLog.mock.calls[0][0] as {
      action: string;
      detail: Record<string, unknown>;
    };
    expect(payload.action).toBe("employee.memory.create");
    expect(payload.detail.scope).toBe("role");
    expect(payload.detail).not.toHaveProperty("content");
  });
});

describe("MemoryService · task 读面（先过滤后召回）", () => {
  it("静态：8 条读 SQL 都同时带 employee + scope + 线程归属 + TTL 谓词", () => {
    expect(TASK_MEMORY_PREDICATE).toMatch(/m\."employee_id"\s*=\s*\$1/);
    expect(TASK_MEMORY_PREDICATE).toMatch(/m\."scope"\s*=\s*'task'/);
    expect(TASK_MEMORY_PREDICATE).toMatch(/t\."user_id"\s*=\s*\$2/);
    expect(TASK_MEMORY_PREDICATE).toMatch(/t\."principal_kind"\s*=\s*'user'/);
    expect(TASK_MEMORY_PREDICATE).toMatch(
      /m\."ttl_at" IS NULL OR m\."ttl_at" > now\(\)/,
    );
    for (const sql of TASK_SQLS) {
      expect(sql).toContain(TASK_MEMORY_PREDICATE);
      expect(sql).toContain('JOIN "agent_thread" t');
    }
  });

  it("搜索 SQL 的 ILIKE 在 WHERE 之后（过滤在 SQL 层，不是内存召回）", () => {
    for (const sql of [TASK_MEMORY_SEARCH_SQL, TASK_MEMORY_THREAD_SEARCH_SQL]) {
      const select = sql.slice(0, sql.indexOf("ORDER BY"));
      expect(select.indexOf("ILIKE")).toBeGreaterThan(select.indexOf("WHERE"));
      expect(sql).toMatch(/ESCAPE/);
    }
  });

  it("listTasks 参数顺序 = employee, userId, pageSize, offset", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ id: "task-1" }])
      .mockResolvedValueOnce([{ total: 1 }]);

    const page = await service.listTasks(EMP, 7, 3, 5);

    expect(query.mock.calls[0][0]).toBe(TASK_MEMORY_LIST_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, 7, 5, 10]);
    expect(query.mock.calls[1][0]).toBe(TASK_MEMORY_LIST_COUNT_SQL);
    expect(page).toMatchObject({ total: 1, page: 3, pageSize: 5 });
  });

  it("searchTasks 对 % / _ / \\ 做字面量转义（$3），count 复用同一参数", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

    await service.searchTasks(EMP, 7, "  50%_a\\b  ");

    expect(query.mock.calls[0][0]).toBe(TASK_MEMORY_SEARCH_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, 7, "50\\%\\_a\\\\b", 20, 0]);
    expect(query.mock.calls[1][1]).toEqual([EMP, 7, "50\\%\\_a\\\\b"]);
    expect(escapeLikePattern("%")).toBe("\\%");
  });

  it("threadId 定向查：$3 是 threadId，$4 才是转义关键词", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

    await service.searchTasks(EMP, 7, "kw%", 1, 20, THREAD);

    expect(query.mock.calls[0][0]).toBe(TASK_MEMORY_THREAD_SEARCH_SQL);
    expect(query.mock.calls[0][1]).toEqual([EMP, 7, THREAD, "kw\\%", 20, 0]);
    expect(query.mock.calls[1][0]).toBe(TASK_MEMORY_THREAD_SEARCH_COUNT_SQL);

    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);
    await service.listTasks(EMP, 7, 1, 20, THREAD);
    expect(query.mock.calls[2][0]).toBe(TASK_MEMORY_THREAD_LIST_SQL);
    expect(query.mock.calls[2][1]).toEqual([EMP, 7, THREAD, 20, 0]);
  });
});

describe("MemoryService · task 写面归属与 TTL", () => {
  it("校验线程归属后写入：thread_id/source_thread_id 同源、owner/team NULL、TTL 默认 7 天", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ 1: 1 }]) // active grant
      .mockResolvedValueOnce([{ id: THREAD }]) // 线程归属
      .mockResolvedValueOnce([
        {
          id: "task-1",
          employeeId: EMP,
          scope: "task",
          content: "任务记忆",
          sensitivity: "internal",
          createdAt: new Date(),
          ttlAt: new Date(),
        },
      ]);

    const row = await service.createTask({
      employeeId: EMP,
      userId: 7,
      isAdmin: false,
      threadId: THREAD,
      content: "  任务记忆  ",
    });

    expect(row.id).toBe("task-1");
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toBe(ACTIVE_EMPLOYEE_GRANT_SQL);
    expect(query.mock.calls[1][0]).toBe(TASK_THREAD_OWNERSHIP_SQL);
    expect(query.mock.calls[1][1]).toEqual([THREAD, EMP, 7]);
    expect(query.mock.calls[2][0]).toBe(TASK_MEMORY_INSERT_SQL);
    const params = query.mock.calls[2][1] as unknown[];
    expect(params.slice(0, 4)).toEqual([EMP, THREAD, "任务记忆", "internal"]);
    expect(params[4]).toBeInstanceOf(Date);
    const ttlMs = (params[4] as Date).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(604800_000 - 5000);
    expect(ttlMs).toBeLessThanOrEqual(604800_000);
    expect(TASK_MEMORY_INSERT_SQL).toContain("$2, $2");
    expect(TASK_MEMORY_INSERT_SQL).toContain("'task', NULL, NULL");
  });

  it("ADMIN 跳过 grant；ttlSeconds 显式值进入 ttl_at", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ id: THREAD }])
      .mockResolvedValueOnce([
        { id: "task-2", employeeId: EMP, scope: "task", sensitivity: "public" },
      ]);

    await service.createTask({
      employeeId: EMP,
      userId: 1,
      isAdmin: true,
      threadId: THREAD,
      content: "x",
      sensitivity: "public",
      ttlSeconds: 2,
    });

    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[0][0]).toBe(TASK_THREAD_OWNERSHIP_SQL);
    const ttlMs = (query.mock.calls[1][1] as unknown[])[4] as Date;
    expect(ttlMs.getTime() - Date.now()).toBeGreaterThan(1000);
    expect(ttlMs.getTime() - Date.now()).toBeLessThanOrEqual(2000);
  });

  it("他人/不存在/系统主体线程 → 404 MEMORY_NOT_FOUND，零 INSERT", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([{ 1: 1 }]).mockResolvedValueOnce([]);

    await expectAppError(
      service.createTask({
        employeeId: EMP,
        userId: 7,
        isAdmin: false,
        threadId: THREAD,
        content: "x",
      }),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls[1][0]).toBe(TASK_THREAD_OWNERSHIP_SQL);
  });

  it("ttlSeconds 越界 / 非整数 → 400，零查库", async () => {
    for (const ttlSeconds of [0, -1, 2592001, 1.5]) {
      const { service, query } = makeService();
      await expectAppError(
        service.createTask({
          employeeId: EMP,
          userId: 7,
          isAdmin: false,
          threadId: THREAD,
          content: "x",
          ttlSeconds,
        }),
        ErrorCode.VALIDATION_FAILED,
        400,
      );
      expect(query).not.toHaveBeenCalled();
    }
  });

  it("审计 detail.scope='task' 且带 threadId，正文不落审计", async () => {
    const { service, query, auditLog } = makeService(true);
    query
      .mockResolvedValueOnce([{ 1: 1 }])
      .mockResolvedValueOnce([{ id: THREAD }])
      .mockResolvedValueOnce([
        {
          id: "task-3",
          employeeId: EMP,
          scope: "task",
          sensitivity: "internal",
        },
      ]);

    await service.createTask(
      {
        employeeId: EMP,
        userId: 7,
        isAdmin: false,
        threadId: THREAD,
        content: "机密正文",
      },
      { id: 7, username: "alice" },
    );

    expect(auditLog).toHaveBeenCalledTimes(1);
    const payload = auditLog.mock.calls[0][0] as {
      action: string;
      detail: Record<string, unknown>;
    };
    expect(payload.action).toBe("employee.memory.create");
    expect(payload.detail.scope).toBe("task");
    expect(payload.detail.threadId).toBe(THREAD);
    expect(JSON.stringify(payload.detail)).not.toContain("机密正文");
  });
});
