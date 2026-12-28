/**
 * C05 · 运行期受控写入口 `rememberFact` 的单测（第 2 级：内存替身）。
 *
 * 覆盖面：
 *  ① 入参校验：text 1..500、scope 白名单（team 拒绝且文案给理由）、kind 值域、
 *    ownerUserId 必须来自会话主体、sourceSessionId 必填 uuid；
 *  ② 去重：同 (员工, 域, 属主维度, 正文) 二次写入返回既有行 + duplicate=true，
 *    且**零 INSERT**；属主/域不同则不命中（private 的属主隔离）；
 *  ③ 落库形态：三类 INSERT 的 scope/owner/thread 字面量与参数顺序；
 *  ④ 溯源：`memory_origins` 落来源会话 + 步骤；写失败不阻断；
 *  ⑤ 审计：detail 只含元数据（不含正文），写失败不阻断。
 */
import { AppError } from "../../../common/errors/app-error";
import { ErrorCode } from "../../../common/errors/error-codes";
import type { AuditService } from "../../audit/audit.service";
import {
  REMEMBER_FACT_SOURCE_TYPE,
  REMEMBER_FACT_TEXT_MAX_LENGTH,
  RememberFactService,
  computeRememberFactKey,
  normalizeRememberText,
  type RememberFactInput,
} from "../remember-fact.service";

const EMP = "11111111-1111-4111-8111-111111111111";
const SESSION = "22222222-2222-4222-8222-222222222222";
const STEP = "33333333-3333-4333-8333-333333333333";
const THREAD = "44444444-4444-4444-8444-444444444444";
const OTHER_EMP = "55555555-5555-4555-8555-555555555555";

type Kind = "employee" | "grant" | "dedup" | "thread" | "insert" | "origin";

/** SQL 分类：只按被测服务自己的语句形态分类，不猜别的 SQL。 */
function classify(sql: string): Kind {
  if (sql.includes('INSERT INTO "memory_origins"')) return "origin";
  if (sql.includes('INSERT INTO "memory"')) return "insert";
  if (/FROM "employee_grant"/.test(sql)) return "grant";
  if (/FROM "employee"/.test(sql)) return "employee";
  if (/FROM "agent_thread"/.test(sql)) return "thread";
  if (/FROM "memory"/.test(sql)) return "dedup";
  throw new Error(`unexpected SQL: ${sql.slice(0, 60)}`);
}

interface FakeDb {
  query: jest.Mock;
  calls: { kind: Kind; sql: string; params: unknown[] }[];
  callsOf(kind: Kind): { kind: Kind; sql: string; params: unknown[] }[];
}

function makeDb(
  options: {
    employeeRows?: unknown[];
    grantRows?: unknown[];
    dedupRows?: unknown[];
    threadRows?: unknown[];
    insertRows?: unknown[];
    failOrigin?: boolean;
  } = {},
): FakeDb {
  const calls: FakeDb["calls"] = [];
  const query = jest.fn(async (sql: string, params: unknown[] = []) => {
    const kind = classify(sql);
    calls.push({ kind, sql, params });
    switch (kind) {
      case "employee":
        return options.employeeRows ?? [{ id: EMP }];
      case "grant":
        return options.grantRows ?? [{ "?column?": 1 }];
      case "dedup":
        return options.dedupRows ?? [];
      case "thread":
        return options.threadRows ?? [{ id: THREAD }];
      case "insert":
        return (
          options.insertRows ?? [
            {
              id: "mem-new",
              employeeId: EMP,
              scope: "private",
              kind: "fact",
              content: "正文",
              createdAt: new Date("2026-01-01T00:00:00Z"),
            },
          ]
        );
      case "origin":
        if (options.failOrigin) throw new Error("origin table missing");
        return [];
    }
  });
  return {
    query,
    calls,
    callsOf: (kind: Kind) => calls.filter((c) => c.kind === kind),
  };
}

function makeService(
  db: FakeDb,
  audit: AuditService | null = null,
): RememberFactService {
  const repo = {
    manager: { query: db.query },
  } as unknown as ConstructorParameters<typeof RememberFactService>[0];
  return new RememberFactService(repo, audit);
}

function baseInput(
  overrides: Partial<RememberFactInput> = {},
): RememberFactInput {
  return {
    employeeId: EMP,
    ownerUserId: 7,
    scope: "private",
    kind: "fact",
    text: "结账日固定在每月 5 号",
    sourceSessionId: SESSION,
    sourceStepId: STEP,
    ...overrides,
  };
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

describe("rememberFact — 入参校验（零落库）", () => {
  it.each([
    ["空串", ""],
    ["纯空白", "   \n\t "],
  ])("text %s → 400 且一条 SQL 都不发", async (_label, text) => {
    const db = makeDb();
    const service = makeService(db);
    await expectAppError(
      service.rememberFact(baseInput({ text })),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(db.query).not.toHaveBeenCalled();
  });

  it(`text 超过 ${REMEMBER_FACT_TEXT_MAX_LENGTH} 字符 → 400`, async () => {
    const db = makeDb();
    const service = makeService(db);
    const error = await expectAppError(
      service.rememberFact(baseInput({ text: "甲".repeat(501) })),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(error.message).toContain("500");
    expect(db.query).not.toHaveBeenCalled();
  });

  it("text 恰好 500 字符放行（边界不差一）", async () => {
    const db = makeDb();
    const service = makeService(db);
    await expect(
      service.rememberFact(baseInput({ text: "甲".repeat(500) })),
    ).resolves.toMatchObject({ scope: "private" });
  });

  it("scope=team → 400，文案直说只能由人经升格审批写", async () => {
    const db = makeDb();
    const service = makeService(db);
    const error = await expectAppError(
      service.rememberFact(baseInput({ scope: "team" as never })),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(error.message).toContain("team");
    expect(error.message).toContain("升格");
    expect(db.query).not.toHaveBeenCalled();
  });

  it.each([["public"], ["PRIVATE"], [""], ["private2"]])(
    "scope=%s 不在白名单 → 400",
    async (scope) => {
      const db = makeDb();
      const service = makeService(db);
      await expectAppError(
        service.rememberFact(baseInput({ scope: scope as never })),
        ErrorCode.VALIDATION_FAILED,
        400,
      );
      expect(db.query).not.toHaveBeenCalled();
    },
  );

  it.each([["note"], ["Experience"], [""]])(
    "kind=%s 不在值域 → 400",
    async (kind) => {
      const db = makeDb();
      const service = makeService(db);
      await expectAppError(
        service.rememberFact(baseInput({ kind: kind as never })),
        ErrorCode.VALIDATION_FAILED,
        400,
      );
      expect(db.query).not.toHaveBeenCalled();
    },
  );

  it.each([[""], ["abc"], [SESSION.toUpperCase().replace(/-/g, "")]])(
    "sourceSessionId=%s 不是 uuid → 400（记忆必须可溯源）",
    async (sourceSessionId) => {
      const db = makeDb();
      const service = makeService(db);
      await expectAppError(
        service.rememberFact(baseInput({ sourceSessionId })),
        ErrorCode.VALIDATION_FAILED,
        400,
      );
      expect(db.query).not.toHaveBeenCalled();
    },
  );

  it.each([[0], [-1], [1.5], [Number.NaN], [undefined as never]])(
    "ownerUserId=%s → 400",
    async (ownerUserId) => {
      const db = makeDb();
      const service = makeService(db);
      await expectAppError(
        service.rememberFact(baseInput({ ownerUserId })),
        ErrorCode.VALIDATION_FAILED,
        400,
      );
      expect(db.query).not.toHaveBeenCalled();
    },
  );

  it("employee 不存在 → 422 且不写任何记忆行", async () => {
    const db = makeDb({ employeeRows: [] });
    const service = makeService(db);
    await expectAppError(
      service.rememberFact(baseInput()),
      ErrorCode.RELATED_RESOURCE_NOT_FOUND,
      422,
    );
    expect(db.callsOf("insert")).toHaveLength(0);
  });
});

describe("computeRememberFactKey — 确定性去重键", () => {
  it("同参数可复算，且是 64 位小写 hex", () => {
    const key = computeRememberFactKey({
      employeeId: EMP,
      scope: "role",
      text: "同一句话",
    });
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeRememberFactKey({
        employeeId: EMP,
        scope: "role",
        text: "同一句话",
      }),
    ).toBe(key);
  });

  it("正文 / 域 / 员工 / 属主任意维度变化 → 键变化", () => {
    const base = { employeeId: EMP, scope: "private" as const, text: "A" };
    const key = computeRememberFactKey({ ...base, ownerUserId: 7 });
    expect(computeRememberFactKey({ ...base, ownerUserId: 8 })).not.toBe(key);
    expect(
      computeRememberFactKey({ ...base, ownerUserId: 7, text: "B" }),
    ).not.toBe(key);
    expect(
      computeRememberFactKey({ ...base, scope: "role", ownerUserId: 7 }),
    ).not.toBe(key);
    expect(
      computeRememberFactKey({
        ...base,
        ownerUserId: 7,
        employeeId: OTHER_EMP,
      }),
    ).not.toBe(key);
  });

  it("role 域不串属主：键与 ownerUserId 无关（岗位共享事实）", () => {
    const one = computeRememberFactKey({
      employeeId: EMP,
      scope: "role",
      text: "岗位事实",
      ownerUserId: null,
    });
    const two = computeRememberFactKey({
      employeeId: EMP,
      scope: "role",
      text: "岗位事实",
    });
    expect(one).toBe(two);
  });

  it("\u0000 分隔防止字段拼接碰撞", () => {
    // 裸拼接下 ("ab","c") 与 ("a","bc") 会撞同一键；分隔后必须不同。
    const a = computeRememberFactKey({
      employeeId: "ab",
      scope: "role",
      text: "c",
    });
    const b = computeRememberFactKey({
      employeeId: "a",
      scope: "role",
      text: "bc",
    });
    expect(a).not.toBe(b);
  });
});

describe("normalizeRememberText", () => {
  it("trim 后返回正文", () => {
    expect(normalizeRememberText("  hello  ")).toBe("hello");
  });
});

describe("rememberFact — 去重口径", () => {
  it("首次写入：查重 → INSERT private（scope 字面量、owner 参数、internal）→ 溯源 → 审计", async () => {
    const db = makeDb();
    const auditLog = jest.fn().mockResolvedValue(undefined);
    const service = makeService(db, {
      log: auditLog,
    } as unknown as AuditService);

    const result = await service.rememberFact(baseInput());

    expect(result.duplicate).toBe(false);
    expect(result.scope).toBe("private");
    expect(db.calls.map((c) => c.kind)).toEqual([
      "employee",
      "dedup",
      "insert",
      "origin",
    ]);
    const insert = db.callsOf("insert")[0];
    expect(insert.sql).toContain("'private'");
    expect(insert.params[0]).toBe(EMP);
    expect(insert.params[1]).toBe(7);
    expect(insert.params[2]).toBe("结账日固定在每月 5 号");
    expect(insert.params[3]).toBe("fact");
    expect(insert.params[4]).toBe(REMEMBER_FACT_SOURCE_TYPE);
    expect(insert.params[5]).toBe(result.dedupeKey);

    const origin = db.callsOf("origin")[0];
    expect(origin.params).toEqual([
      result.id,
      SESSION,
      REMEMBER_FACT_SOURCE_TYPE,
      STEP,
    ]);

    // 审计只记元数据：正文不得进 detail。
    expect(auditLog).toHaveBeenCalledTimes(1);
    const payload = auditLog.mock.calls[0][0] as {
      action: string;
      detail: Record<string, unknown>;
    };
    expect(payload.action).toBe("employee.memory.remember");
    expect(payload.detail).toMatchObject({
      employeeId: EMP,
      memoryId: result.id,
      scope: "private",
      kind: "fact",
      duplicate: false,
      sourceSessionId: SESSION,
    });
    expect(JSON.stringify(payload.detail)).not.toContain("结账日");
  });

  it("二次写入同键：返回既有行 + duplicate=true，且零 INSERT / 零溯源", async () => {
    const db = makeDb({
      dedupRows: [
        {
          id: "mem-existing",
          employeeId: EMP,
          scope: "private",
          kind: "fact",
          content: "结账日固定在每月 5 号",
          createdAt: "2025-12-01T00:00:00.000Z",
        },
      ],
    });
    const service = makeService(db);

    const result = await service.rememberFact(baseInput());

    expect(result).toMatchObject({
      id: "mem-existing",
      duplicate: true,
      scope: "private",
    });
    expect(result.createdAt).toBeInstanceOf(Date);
    expect(db.callsOf("insert")).toHaveLength(0);
    expect(db.callsOf("origin")).toHaveLength(0);
  });

  it("查读用的键与写入用的键同源（同一次调用的 dedupeKey 一致）", async () => {
    const db = makeDb();
    const service = makeService(db);
    const result = await service.rememberFact(baseInput());
    const dedup = db.callsOf("dedup")[0];
    expect(dedup.params).toEqual([REMEMBER_FACT_SOURCE_TYPE, result.dedupeKey]);
  });

  it("private 的键含属主：换用户同文本 → 键不同（不会命中别人的行）", async () => {
    const db = makeDb();
    const service = makeService(db);
    const first = await service.rememberFact(baseInput({ ownerUserId: 7 }));
    const second = await service.rememberFact(baseInput({ ownerUserId: 8 }));
    expect(second.dedupeKey).not.toBe(first.dedupeKey);
  });

  it("并发同键：INSERT 撞 23505 → 回读既有行并按 duplicate 返回", async () => {
    const db = makeDb();
    const existing = {
      id: "mem-race",
      employeeId: EMP,
      scope: "private",
      kind: "fact",
      content: "结账日固定在每月 5 号",
      createdAt: new Date("2026-02-02T00:00:00Z"),
    };
    let dedupCount = 0;
    db.query.mockImplementation(async (sql: string, params: unknown[] = []) => {
      const kind = classify(sql);
      db.calls.push({ kind, sql, params });
      if (kind === "employee") return [{ id: EMP }];
      if (kind === "dedup") {
        dedupCount += 1;
        return dedupCount === 1 ? [] : [existing];
      }
      if (kind === "insert") {
        const err = Object.assign(new Error("duplicate key"), {
          code: "23505",
        });
        throw err;
      }
      return [];
    });
    const service = makeService(db);

    const result = await service.rememberFact(baseInput());
    expect(result).toMatchObject({ id: "mem-race", duplicate: true });
  });
});

describe("rememberFact — 三类域的落库形态", () => {
  it("role 无 active grant → 403 且零 INSERT（岗位域是共享写面）", async () => {
    const db = makeDb({ grantRows: [] });
    const service = makeService(db);
    await expectAppError(
      service.rememberFact(baseInput({ scope: "role" })),
      ErrorCode.EMPLOYEE_GRANT_MISSING,
      403,
    );
    expect(db.callsOf("grant")[0].params).toEqual([EMP, 7]);
    expect(db.callsOf("insert")).toHaveLength(0);
    expect(db.callsOf("dedup")).toHaveLength(0);
  });

  it("role：owner 不落库（owner_user_id 恒 NULL），参数不含属主", async () => {
    const db = makeDb();
    const service = makeService(db);
    const result = await service.rememberFact(baseInput({ scope: "role" }));
    const insert = db.callsOf("insert")[0];
    expect(insert.sql).toContain("'role'");
    expect(insert.sql).toContain('"owner_user_id", "team_id", "thread_id"');
    expect(insert.params).toEqual([
      EMP,
      "结账日固定在每月 5 号",
      "fact",
      REMEMBER_FACT_SOURCE_TYPE,
      result.dedupeKey,
    ]);
    expect(insert.params).not.toContain(7);
    // 授权先于任何读/写：grant → 去重 → INSERT → 溯源。
    expect(db.calls.map((c) => c.kind)).toEqual([
      "employee",
      "grant",
      "dedup",
      "insert",
      "origin",
    ]);
  });

  it("task：先按来源会话解析线程，再按线程+属主算键，INSERT 带 thread 与 TTL", async () => {
    const db = makeDb();
    const service = makeService(db);
    const result = await service.rememberFact(baseInput({ scope: "task" }));

    const thread = db.callsOf("thread")[0];
    expect(thread.params).toEqual([SESSION, EMP, 7]);
    expect(result.threadId).toBe(THREAD);

    const insert = db.callsOf("insert")[0];
    expect(insert.sql).toContain("'task'");
    expect(insert.params[0]).toBe(EMP);
    expect(insert.params[1]).toBe(THREAD);
    expect(insert.params[2]).toBe("结账日固定在每月 5 号");
    expect(insert.params[4]).toBe(REMEMBER_FACT_SOURCE_TYPE);
    expect(insert.params[5]).toBe(result.dedupeKey);
    expect(insert.params[6]).toBeInstanceOf(Date);
  });

  it("task 但会话没有可归属线程 → 400 且零 INSERT", async () => {
    const db = makeDb({ threadRows: [] });
    const service = makeService(db);
    const error = await expectAppError(
      service.rememberFact(baseInput({ scope: "task" })),
      ErrorCode.VALIDATION_FAILED,
      400,
    );
    expect(error.message).toContain("agent_thread");
    expect(db.callsOf("insert")).toHaveLength(0);
  });

  it("task 的键含线程：同文本换线程 → 键不同（任务记忆按线程归属）", async () => {
    const db = makeDb();
    const service = makeService(db);
    const one = await service.rememberFact(baseInput({ scope: "task" }));
    const twoDb = makeDb({ threadRows: [{ id: OTHER_EMP }] });
    const two = await makeService(twoDb).rememberFact(
      baseInput({ scope: "task" }),
    );
    expect(two.dedupeKey).not.toBe(one.dedupeKey);
  });
});

describe("rememberFact — 旁路失败不阻断", () => {
  it("审计写失败：仍返回成功行（fail-open）", async () => {
    const db = makeDb();
    const audit = {
      log: jest.fn().mockRejectedValue(new Error("audit down")),
    } as unknown as AuditService;
    const service = makeService(db, audit);
    const result = await service.rememberFact(baseInput());
    expect(result.duplicate).toBe(false);
    expect(audit.log).toHaveBeenCalledTimes(1);
    // 记忆行与溯源都已写成功。
    expect(db.callsOf("insert")).toHaveLength(1);
    expect(db.callsOf("origin")).toHaveLength(1);
  });

  it("溯源写失败：记忆行仍是成功结果（fail-open）", async () => {
    const db = makeDb({ failOrigin: true });
    const service = makeService(db);
    const result = await service.rememberFact(baseInput());
    expect(result.id).toBe("mem-new");
    expect(db.callsOf("origin")).toHaveLength(1);
  });

  it("无 AuditModule 装配（audit=null）：写入照常成功", async () => {
    const db = makeDb();
    const service = makeService(db);
    await expect(service.rememberFact(baseInput())).resolves.toMatchObject({
      duplicate: false,
    });
  });
});
