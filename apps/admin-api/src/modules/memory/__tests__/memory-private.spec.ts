/**
 * R285-C · 私人记忆（private 域）单元测试。
 *
 * 覆盖面：
 *  ① 写入：trim / 非空 / 长度上限 / sensitivity 白名单 / employee 不存在；
 *     落库参数必须是 scope='private'、owner_user_id=当前用户、team/thread 为 NULL。
 *  ② 检索：list/search SQL **同时**携带 employee_id + owner_user_id +
 *     scope='private' 三个谓词（静态断言；红队用例证明缺 owner 谓词会被判红）。
 *  ③ 搜索：LIKE 元字符（% / _ / \）按字面量转义。
 *  ④ 删除：0 行统一 404（MEMORY_NOT_FOUND），不区分「不存在/别人的」。
 *  ⑤ 契约：CreateMemoryDto 不接受 ownerUserId（剥注释后源码无该标识符）。
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Logger } from "@nestjs/common";
import { Repository } from "typeorm";

import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import {
  escapeLikePattern,
  MEMORY_DELETE_SQL,
  MEMORY_INSERT_SQL,
  MEMORY_LIST_COUNT_SQL,
  MEMORY_LIST_SQL,
  MEMORY_SEARCH_COUNT_SQL,
  MEMORY_SEARCH_SQL,
  MemoryService,
} from "../memory.service";
import { Memory } from "../entities/memory.entity";

function makeService(): {
  service: MemoryService;
  query: jest.Mock;
} {
  const query = jest.fn();
  const repo = { manager: { query } } as unknown as Repository<Memory>;
  return { service: new MemoryService(repo), query };
}

function makeServiceWithAudit(): {
  service: MemoryService;
  query: jest.Mock;
  auditLog: jest.Mock;
} {
  const query = jest.fn();
  const repo = { manager: { query } } as unknown as Repository<Memory>;
  const auditLog = jest.fn().mockResolvedValue(undefined);
  const audit = { log: auditLog } as unknown as AuditService;
  return { service: new MemoryService(repo, audit), query, auditLog };
}

/** 红队判据：一条 private 检索 SQL 必须同时带 employee+owner+scope 三个谓词。 */
function hasPrivateIsolationPredicates(sql: string): boolean {
  return (
    /"employee_id"\s*=\s*\$1/.test(sql) &&
    /"owner_user_id"\s*=\s*\$2/.test(sql) &&
    /"scope"\s*=\s*'private'/.test(sql)
  );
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
  // AppError 构造器会把原型挂到对应 Nest 内置异常上（保住既有 instanceof
  // 断言），故这里不断言 `instanceof AppError`，只断言稳定业务码 + HTTP 状态。
  expect(caught).toBeInstanceOf(Error);
  const appError = caught as AppError;
  expect(appError.errorCode).toBe(code);
  expect(appError.getStatus()).toBe(status);
  return appError;
}

describe("MemoryService.rememberPrivate", () => {
  it("写入参数：content trim、scope='private' 字面量、owner 来自入参、team/thread 为 NULL", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ id: "emp-1" }]) // employee 存在
      .mockResolvedValueOnce([
        {
          id: "mem-1",
          employeeId: "emp-1",
          scope: "private",
          content: "客户偏好邮件",
          sensitivity: "internal",
          createdAt: new Date("2026-12-01T00:00:00Z"),
        },
      ]);

    const row = await service.rememberPrivate({
      employeeId: "emp-1",
      ownerUserId: 7,
      content: "  客户偏好邮件  ",
    });

    expect(row.id).toBe("mem-1");
    expect(query).toHaveBeenCalledTimes(2);
    const [insertSql, insertParams] = query.mock.calls[1] as [
      string,
      unknown[],
    ];
    expect(insertSql).toBe(MEMORY_INSERT_SQL);
    // private 域的隔离键全部是 SQL 字面量：scope/team_id/thread_id 不接受参数。
    expect(insertSql).toContain("'private'");
    expect(insertSql).toContain("NULL, NULL");
    expect(insertParams).toEqual(["emp-1", 7, "客户偏好邮件", "internal"]);
  });

  it("employee 不存在 → RELATED_RESOURCE_NOT_FOUND（422），不写 INSERT", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]);

    await expectAppError(
      service.rememberPrivate({
        employeeId: "missing-emp",
        ownerUserId: 7,
        content: "hello",
      }),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    expect(query).toHaveBeenCalledTimes(1);
  });

  it("sensitivity 只接受 public/internal/sensitive", async () => {
    const { service, query } = makeService();
    await expectAppError(
      service.rememberPrivate({
        employeeId: "emp-1",
        ownerUserId: 7,
        content: "hello",
        sensitivity: "secret" as never,
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it("content trim 后为空 → VALIDATION_FAILED（400）", async () => {
    const { service, query } = makeService();
    await expectAppError(
      service.rememberPrivate({
        employeeId: "emp-1",
        ownerUserId: 7,
        content: "   \n\t  ",
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it("content 超过 8000 字符 → VALIDATION_FAILED（400）", async () => {
    const { service, query } = makeService();
    await expectAppError(
      service.rememberPrivate({
        employeeId: "emp-1",
        ownerUserId: 7,
        content: "x".repeat(8001),
      }),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(query).not.toHaveBeenCalled();
  });

  it("content 恰好 8000 字符 → 允许", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([{ id: "emp-1" }]).mockResolvedValueOnce([
      {
        id: "mem-1",
        employeeId: "emp-1",
        scope: "private",
        content: "x".repeat(8000),
        sensitivity: "internal",
        createdAt: new Date(),
      },
    ]);
    await expect(
      service.rememberPrivate({
        employeeId: "emp-1",
        ownerUserId: 7,
        content: "x".repeat(8000),
      }),
    ).resolves.toMatchObject({ id: "mem-1" });
  });
});

describe("MemoryService 检索 SQL 隔离谓词（红队静态断言）", () => {
  it("list / search / count SQL 都同时带 employee_id + owner_user_id + scope='private'", () => {
    for (const sql of [
      MEMORY_LIST_SQL,
      MEMORY_LIST_COUNT_SQL,
      MEMORY_SEARCH_SQL,
      MEMORY_SEARCH_COUNT_SQL,
    ]) {
      expect(hasPrivateIsolationPredicates(sql)).toBe(true);
    }
  });

  it("红队：删掉 owner_user_id 谓词（先按员工召回再内存过滤的写法）必须被判红", () => {
    const unsafe = MEMORY_SEARCH_SQL.replace(/"owner_user_id" = \$2 AND /, "");
    expect(hasPrivateIsolationPredicates(MEMORY_SEARCH_SQL)).toBe(true);
    expect(hasPrivateIsolationPredicates(unsafe)).toBe(false);
  });

  it("搜索 SQL 使用 content ILIKE '%' || 参数 || '%' 且显式 ESCAPE", () => {
    expect(MEMORY_SEARCH_SQL).toMatch(
      /"content" ILIKE '%' \|\| \$3 \|\| '%' ESCAPE/,
    );
    const selectSql = MEMORY_SEARCH_SQL.slice(
      0,
      MEMORY_SEARCH_SQL.indexOf("ORDER BY"),
    );
    expect(selectSql).toContain("WHERE");
    // 关键词过滤必须出现在 SQL 的 WHERE 段（先过滤后召回），不是 SELECT 之后。
    expect(selectSql.indexOf("ILIKE")).toBeGreaterThan(
      selectSql.indexOf("WHERE"),
    );
  });

  it("删除 SQL 只允许本人 private 行：id + owner_user_id + scope='private'", () => {
    expect(MEMORY_DELETE_SQL).toMatch(/"id" = \$1/);
    expect(MEMORY_DELETE_SQL).toMatch(/"owner_user_id" = \$2/);
    expect(MEMORY_DELETE_SQL).toMatch(/"scope" = 'private'/);
  });

  it("删除 RETURNING 只扩 id/employeeId/sensitivity，仍不返回 content", () => {
    expect(MEMORY_DELETE_SQL).toMatch(
      /RETURNING\s+"id",\s*"employee_id" AS "employeeId",\s*"sensitivity"/,
    );
    expect(MEMORY_DELETE_SQL).not.toMatch(/"content"/);
  });
});

describe("MemoryService.listPrivate / searchPrivate 参数与转义", () => {
  it("listPrivate 参数顺序 = employee, owner, pageSize, offset；返回分页信封", async () => {
    const { service, query } = makeService();
    query
      .mockResolvedValueOnce([{ id: "mem-1" }])
      .mockResolvedValueOnce([{ total: 1 }]);

    const page = await service.listPrivate("emp-1", 7, 2, 10);
    expect(query.mock.calls[0][1]).toEqual(["emp-1", 7, 10, 10]);
    expect(page).toMatchObject({ total: 1, page: 2, pageSize: 10 });
    expect(page.data).toHaveLength(1);
  });

  it("searchPrivate 对 % / _ / \\ 做字面量转义", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([]).mockResolvedValueOnce([{ total: 0 }]);

    await service.searchPrivate("emp-1", 7, "  50%_a\\b  ");
    const params = query.mock.calls[0][1] as unknown[];
    expect(params[0]).toBe("emp-1");
    expect(params[1]).toBe(7);
    expect(params[2]).toBe("50\\%\\_a\\\\b");
  });

  it("escapeLikePattern：先转义反斜杠，再转义 %/_", () => {
    expect(escapeLikePattern("50%")).toBe("50\\%");
    expect(escapeLikePattern("zhang_san")).toBe("zhang\\_san");
    expect(escapeLikePattern("a\\b")).toBe("a\\\\b");
    expect(escapeLikePattern("%_\\")).toBe("\\%\\_\\\\");
    expect(escapeLikePattern("普通中文")).toBe("普通中文");
  });
});

describe("MemoryService.deletePrivate", () => {
  it("0 行 → MEMORY_NOT_FOUND（404），错误文案不区分不存在/别人的", async () => {
    const { service, query } = makeService();
    // PG DELETE 的 TypeORM query 返回 [rows, rowCount] 二元组。
    query.mockResolvedValueOnce([[], 0]);
    const error = await expectAppError(
      service.deletePrivate("mem-x", 7),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
    expect(error.message).toContain("不存在或无权访问");
    expect(query.mock.calls[0][1]).toEqual(["mem-x", 7]);
  });

  it("命中本人行 → 成功删除（DELETE 走 id+owner+scope 条件）", async () => {
    const { service, query } = makeService();
    query.mockResolvedValueOnce([[{ id: "mem-1" }], 1]);
    await expect(service.deletePrivate("mem-1", 7)).resolves.toBeUndefined();
    expect(query.mock.calls[0][0]).toBe(MEMORY_DELETE_SQL);
  });
});

describe("MemoryService 审计（切片 A）", () => {
  it("create 成功写 employee.memory.create：detail 只含元数据，不带 content/ownerUserId", async () => {
    const { service, query, auditLog } = makeServiceWithAudit();
    query.mockResolvedValueOnce([{ id: "emp-1" }]).mockResolvedValueOnce([
      {
        id: "mem-1",
        employeeId: "emp-1",
        scope: "private",
        content: "客户偏好邮件",
        sensitivity: "internal",
        createdAt: new Date("2026-12-10T00:00:00Z"),
      },
    ]);

    const row = await service.rememberPrivate(
      {
        employeeId: "emp-1",
        ownerUserId: 7,
        content: "  客户偏好邮件  ",
        sensitivity: "internal",
      },
      { id: 7, username: "alice" },
    );

    expect(row.id).toBe("mem-1");
    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith({
      action: "employee.memory.create",
      resource: "employee",
      resourceId: "emp-1",
      userId: 7,
      username: "alice",
      detail: {
        employeeId: "emp-1",
        memoryId: "mem-1",
        sensitivity: "internal",
        contentLength: 6,
        tags: undefined,
      },
    });
    const payload = auditLog.mock.calls[0][0] as {
      detail: Record<string, unknown>;
    };
    expect(Object.keys(payload.detail).sort()).toEqual([
      "contentLength",
      "employeeId",
      "memoryId",
      "sensitivity",
      "tags",
    ]);
    expect(payload.detail).not.toHaveProperty("content");
    expect(payload.detail).not.toHaveProperty("ownerUserId");
    expect(JSON.stringify(payload.detail)).not.toContain("客户偏好邮件");
  });

  it("delete 成功写 employee.memory.delete：detail 只含元数据，不带 content/ownerUserId", async () => {
    const { service, query, auditLog } = makeServiceWithAudit();
    query.mockResolvedValueOnce([
      [{ id: "mem-1", employeeId: "emp-9", sensitivity: "sensitive" }],
      1,
    ]);

    await expect(
      service.deletePrivate("mem-1", 7, { id: 7, username: "alice" }),
    ).resolves.toBeUndefined();

    expect(auditLog).toHaveBeenCalledTimes(1);
    expect(auditLog).toHaveBeenCalledWith({
      action: "employee.memory.delete",
      resource: "employee",
      resourceId: "emp-9",
      userId: 7,
      username: "alice",
      detail: {
        employeeId: "emp-9",
        memoryId: "mem-1",
        sensitivity: "sensitive",
      },
    });
    const payload = auditLog.mock.calls[0][0] as {
      detail: Record<string, unknown>;
    };
    expect(Object.keys(payload.detail).sort()).toEqual([
      "employeeId",
      "memoryId",
      "sensitivity",
    ]);
    expect(payload.detail).not.toHaveProperty("content");
    expect(payload.detail).not.toHaveProperty("ownerUserId");
  });

  it("404/422 不写审计：create employee 不存在、delete 0 行", async () => {
    const createCase = makeServiceWithAudit();
    createCase.query.mockResolvedValueOnce([]);
    await expectAppError(
      createCase.service.rememberPrivate({
        employeeId: "missing-emp",
        ownerUserId: 7,
        content: "hello",
      }),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    expect(createCase.auditLog).not.toHaveBeenCalled();

    const deleteCase = makeServiceWithAudit();
    deleteCase.query.mockResolvedValueOnce([[], 0]);
    await expectAppError(
      deleteCase.service.deletePrivate("mem-x", 7),
      ErrorCode.MEMORY_NOT_FOUND,
      404,
    );
    expect(deleteCase.auditLog).not.toHaveBeenCalled();
  });

  it("审计抛错不影响业务：create/delete 仍成功且只 warn", async () => {
    const warn = jest
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => undefined);
    try {
      const createCase = makeServiceWithAudit();
      createCase.auditLog.mockRejectedValueOnce(new Error("audit down"));
      createCase.query
        .mockResolvedValueOnce([{ id: "emp-1" }])
        .mockResolvedValueOnce([
          {
            id: "mem-1",
            employeeId: "emp-1",
            scope: "private",
            content: "hello",
            sensitivity: "internal",
            createdAt: new Date(),
          },
        ]);
      await expect(
        createCase.service.rememberPrivate({
          employeeId: "emp-1",
          ownerUserId: 7,
          content: "hello",
        }),
      ).resolves.toMatchObject({ id: "mem-1" });

      const deleteCase = makeServiceWithAudit();
      deleteCase.auditLog.mockRejectedValueOnce(new Error("audit down"));
      deleteCase.query.mockResolvedValueOnce([
        [{ id: "mem-1", employeeId: "emp-1", sensitivity: "internal" }],
        1,
      ]);
      await expect(
        deleteCase.service.deletePrivate("mem-1", 7),
      ).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledTimes(2);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("契约：DTO 不接受调用方传入 ownerUserId", () => {
  it("memory.dto.ts（剥注释后）不出现 ownerUserId 标识符", () => {
    const raw = readFileSync(join(__dirname, "../dto/memory.dto.ts"), "utf-8");
    const src = raw
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    expect(src).not.toMatch(/ownerUserId/);
  });
});

describe("契约：MemoryController 路由与当前用户来源", () => {
  function controllerSource(): string {
    const raw = readFileSync(
      join(__dirname, "../memory.controller.ts"),
      "utf-8",
    );
    return raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  }

  it("类级 JwtAuthGuard + 三条路由路径与任务书一致", () => {
    const src = controllerSource();
    expect(src).toMatch(/@UseGuards\(JwtAuthGuard\)/);
    expect(src).toMatch(/@Get\("employees\/:id\/memories"\)/);
    expect(src).toMatch(/@Post\("employees\/:id\/memories"\)/);
    expect(src).toMatch(/@Delete\("memories\/:id"\)/);
  });

  it("十个 handler 全部用 @CurrentUser()，ownerUserId 只取 user.id", () => {
    const src = controllerSource();
    const currentUserUses = [...src.matchAll(/@CurrentUser\(\)/g)].length;
    // private 三端点 + Phase 2 role/task 四端点 + R40-S3 PATCH/经验三端点；
    // 所有归属键只来自 JWT。
    expect(currentUserUses).toBe(10);
    expect(src).toMatch(/ownerUserId:\s*user\.id/);
    // 不允许从 body/query 读 ownerUserId。
    expect(src).not.toMatch(/dto\.ownerUserId|query\.ownerUserId/);
  });

  it("create/remove 把 @CurrentUser() 作为 actor 传给 MemoryService", () => {
    const src = controllerSource();
    expect(src).toMatch(/rememberPrivate\([\s\S]*?\},\s*user,\s*\)/);
    expect(src).toMatch(/deletePrivate\(id, user\.id, user\)/);
  });
});
