import type { DataSource, Repository } from "typeorm";

import type { AuditService } from "../../audit/audit.service";
import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import { KB_RETRIEVAL_NO_GROUNDING_ANSWER } from "../dto/kb-retrieval.dto";
import {
  EMPLOYEE_NO_OWNER_REASON,
  actorSubject,
  employeeSubject,
  isRetrievalSubject,
  subjectAuditIdentity,
  subjectIsAdmin,
  subjectUserId,
  toRetrievalSubject,
  userSubject,
  type RetrievalSubject,
} from "../kb-retrieval-subject";
import { KbRetrievalService } from "../kb-retrieval.service";

/**
 * C04 · 检索主体抽象的契约与反证。
 *
 * 钉三件事：
 *  ① 兼容：旧 `query(user: AuthUser)` 与 `userSubject(user)` 的 SQL/参数逐字相同，
 *     返回体不多字段 ⇒ 现有 controller 与调用方零改动、行为不变；
 *  ② 员工可见性：只按 ownerUserId 收敛（owner / ACL / authenticated / project），
 *     **永不** TRUE、**不查 users.role** ⇒ 不因为 employee 就放大到全库；
 *  ③ fail-closed：无 owner（或非法 owner）⇒ 空结果 + 可读 reason + **不查库**。
 *
 * 全部用内存替身（假 DataSource），证明的是分支逻辑，不是真实 PG 行为。
 */

const DOC_ID = "11111111-1111-4111-8111-111111111111";
const CHUNK_ID = "22222222-2222-4222-8222-222222222222";

/** 一条命中候选行（`retrieve` 的 SELECT 形状）。 */
const candidateRow = {
  chunkId: CHUNK_ID,
  docId: DOC_ID,
  ordinal: 2,
  text: "报销流程：先填单再交主管审批，policy v3。",
  startOffset: 40,
  endOffset: 76,
  title: "报销制度",
};

interface RecordedQuery {
  sql: string;
  params: unknown[];
}

function makeService(options?: { rows?: unknown[]; projectIds?: string[] }) {
  const queries: RecordedQuery[] = [];
  const query = jest.fn(async (sql: string, params?: unknown[]) => {
    queries.push({ sql, params: params ?? [] });
    if (sql.includes('FROM "project_members"')) {
      return (options?.projectIds ?? []).map((projectId) => ({ projectId }));
    }
    return options?.rows ?? [candidateRow];
  });
  const dataSource = { query } as unknown as DataSource;
  const chunks = {} as Repository<never>;
  const service = new KbRetrievalService(chunks as never, dataSource, null);
  return { service, queries, query };
}

function makeAuditedService() {
  const log = jest.fn(async (_payload: unknown) => undefined);
  const query = jest.fn(async (_sql: string, _params?: unknown[]) => [
    candidateRow,
  ]);
  const service = new KbRetrievalService(
    {} as never,
    { query } as unknown as DataSource,
    { log } as unknown as AuditService,
  );
  return { service, log };
}

function makeUser(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: 7,
    username: "alice",
    email: "alice@example.com",
    role: UserRole.USER,
    isActive: true,
    ...overrides,
  };
}

describe("C04 主体抽象 · 纯函数", () => {
  it("① toRetrievalSubject：AuthUser 自动包成 user 主体，已抽象的主体原样透传", () => {
    const user = makeUser();
    expect(toRetrievalSubject(user)).toEqual({ kind: "user", user });

    const subject: RetrievalSubject = employeeSubject("emp-1", 42);
    expect(toRetrievalSubject(subject)).toBe(subject);

    // actorSubject：审批重放注入的 operator 只有 { id, role, username? }，
    // 映射后不编造 email / isActive（可见性只读 id 与 role）。
    expect(actorSubject({ id: 9, role: "user", username: "bob" })).toEqual({
      kind: "user",
      user: { id: 9, role: UserRole.USER, username: "bob" },
    });
  });

  it("② isRetrievalSubject：只认两种合法形状（AuthUser / 半成品不算主体）", () => {
    expect(isRetrievalSubject({ kind: "user", user: makeUser() })).toBe(true);
    expect(isRetrievalSubject(employeeSubject("emp-1", 42))).toBe(true);
    expect(isRetrievalSubject(employeeSubject("emp-1", null))).toBe(true);

    expect(isRetrievalSubject(null)).toBe(false);
    expect(isRetrievalSubject(makeUser())).toBe(false);
    expect(isRetrievalSubject({ kind: "user" })).toBe(false);
    expect(isRetrievalSubject({ kind: "employee", employeeId: "e" })).toBe(
      false,
    );
    expect(isRetrievalSubject({ kind: "system", employeeId: "e" })).toBe(false);
  });

  it("③ employeeSubject：owner 只接受正整数，其余一律收敛为 null（不抛错）", () => {
    expect(subjectUserId(employeeSubject("emp-1", 42))).toBe(42);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(subjectUserId(employeeSubject("emp-1", bad))).toBeNull();
    }
    expect(subjectUserId(employeeSubject("emp-1", undefined))).toBeNull();
    // 员工 id 不可证明时 owner 一并作废（不放宽可见性）。
    expect(subjectUserId(employeeSubject("   ", 42))).toBeNull();
  });

  it("④ subjectIsAdmin：员工主体恒 false（即使 owner 本身是 ADMIN）", () => {
    expect(
      subjectIsAdmin(userSubject(makeUser({ role: UserRole.ADMIN }))),
    ).toBe(true);
    expect(subjectIsAdmin(userSubject(makeUser({ role: UserRole.USER })))).toBe(
      false,
    );
    expect(subjectIsAdmin(employeeSubject("admin", 1))).toBe(false);
    // ctx.actor.role 与 UserRole 取值域逐字相同：只有 "admin" 才算 ADMIN。
    expect(subjectIsAdmin(actorSubject({ id: 1, role: "admin" }))).toBe(true);
    expect(subjectIsAdmin(actorSubject({ id: 2, role: "user" }))).toBe(false);
  });

  it("⑤ subjectAuditIdentity：user 逐字沿用 id/username，员工记 owner id + employee:<id>", () => {
    expect(subjectAuditIdentity(userSubject(makeUser()))).toEqual({
      userId: 7,
      username: "alice",
    });
    expect(subjectAuditIdentity(employeeSubject("emp-1", 42))).toEqual({
      userId: 42,
      username: "employee:emp-1",
    });
    expect(subjectAuditIdentity(employeeSubject("emp-1", null))).toEqual({
      userId: undefined,
      username: "employee:emp-1",
    });
  });
});

describe("C04 主体抽象 · 兼容旧签名", () => {
  it("⑥ 旧 AuthUser 入参与 userSubject 入参的 SQL/参数逐字相同，返回体不多 note 字段", async () => {
    const legacy = makeService();
    const wrapped = makeService();

    const legacyResult = await legacy.service.query(makeUser(), {
      query: "报销",
      limit: 5,
    });
    const wrappedResult = await wrapped.service.query(userSubject(makeUser()), {
      query: "报销",
      limit: 5,
    });

    expect(wrapped.queries.map((q) => q.sql)).toEqual(
      legacy.queries.map((q) => q.sql),
    );
    expect(wrapped.queries.map((q) => q.params)).toEqual(
      legacy.queries.map((q) => q.params),
    );
    expect(wrappedResult).toEqual(legacyResult);
    expect(legacyResult).not.toHaveProperty("note");
    // 引用溯源口径不变：编号、分块 id 与原文锚点都还在。
    expect(legacyResult.citations).toHaveLength(1);
    expect(legacyResult.citations[0]).toMatchObject({
      citationNo: 1,
      docId: DOC_ID,
      chunkId: CHUNK_ID,
      ordinal: 2,
      startOffset: 40,
      endOffset: 76,
      title: "报销制度",
    });
  });

  it("⑦ ADMIN 主体仍走 visibilitySql = TRUE，且不查 project_members", async () => {
    const admin = makeService();
    await admin.service.query(makeUser({ role: UserRole.ADMIN }), {
      query: "报销",
    });

    expect(admin.queries).toHaveLength(1);
    const chunkQuery = admin.queries[0];
    expect(chunkQuery.sql).toContain("TRUE");
    expect(chunkQuery.sql).not.toContain('"ownerUserId" =');
  });
});

describe("C04 主体抽象 · 员工可见性（不放大到全库）", () => {
  it("⑧ 员工主体按 ownerUserId 收敛：owner / ACL / authenticated / project 四条并集", async () => {
    const emp = makeService({ projectIds: ["p-1"] });
    await emp.service.query(employeeSubject("emp-1", 42), { query: "报销" });

    // project 成员集用**owner** 的 id 查，不是员工 id。
    const projectQuery = emp.queries[0];
    expect(projectQuery.sql).toContain('FROM "project_members"');
    expect(projectQuery.params).toEqual([42]);

    const chunkQuery = emp.queries[1];
    expect(chunkQuery.sql).toContain("d.\"visibility\" = 'authenticated'");
    expect(chunkQuery.sql).toContain('d."ownerUserId" = $1');
    expect(chunkQuery.sql).toContain('d."aclUserIds" @> CAST($2 AS jsonb)');
    expect(chunkQuery.sql).toContain("d.\"visibility\" = 'project'");
    expect(chunkQuery.params[0]).toBe(42);
    expect(chunkQuery.params[1]).toBe(JSON.stringify([42]));
    expect(chunkQuery.params[2]).toEqual(["p-1"]);
  });

  it("⑨ 反证：员工主体**永不**取 TRUE，也不读 users.role（owner 是 ADMIN 也不行）", async () => {
    const emp = makeService();
    const userAsAdmin: AuthUser = makeUser({ id: 1, role: UserRole.ADMIN });
    // owner 恰是管理员：员工主体仍按普通用户口径收敛。
    await emp.service.query(employeeSubject("emp-1", userAsAdmin.id), {
      query: "报销",
    });

    const chunkQuery = emp.queries[emp.queries.length - 1];
    expect(chunkQuery.sql).not.toContain("TRUE");
    expect(chunkQuery.sql).toContain('"ownerUserId" =');
    expect(emp.queries.some((q) => /FROM "users"/.test(q.sql))).toBe(false);
  });

  it("⑩ 无 owner：query/answer 都 fail-closed —— 空结果 + 可读 reason + 不查库", async () => {
    const none = makeService();

    const queryResult = await none.service.query(
      employeeSubject("emp-1", null),
      {
        query: "报销",
      },
    );
    expect(queryResult.citations).toEqual([]);
    expect(queryResult.note).toBe(EMPLOYEE_NO_OWNER_REASON);

    const answerResult = await none.service.answer(
      employeeSubject("emp-1", null),
      { query: "报销" },
    );
    expect(answerResult.grounded).toBe(false);
    expect(answerResult.citations).toEqual([]);
    expect(answerResult.answer).toBe(KB_RETRIEVAL_NO_GROUNDING_ANSWER);
    expect(answerResult.note).toBe(EMPLOYEE_NO_OWNER_REASON);

    // 关键反证：空结果不是「查了但没命中」，而是根本没查库。
    expect(none.query).not.toHaveBeenCalled();
  });

  it("⑪ 非法 owner（绕过构造函数手写主体）同样 fail-closed", async () => {
    const svc = makeService();
    for (const bad of [0, -1, 1.5]) {
      const raw: RetrievalSubject = {
        kind: "employee",
        employeeId: "emp-1",
        ownerUserId: bad,
      };
      const result = await svc.service.query(raw, { query: "报销" });
      expect(result.citations).toEqual([]);
      expect(result.note).toBe(EMPLOYEE_NO_OWNER_REASON);
    }
    expect(svc.query).not.toHaveBeenCalled();
  });

  it("⑫ 参数校验先于 fail-closed：无 owner + 非法 query 仍抛 KB_RETRIEVAL_INVALID_QUERY", async () => {
    const svc = makeService();
    await expect(
      svc.service.query(employeeSubject("emp-1", null), { query: "   " }),
    ).rejects.toMatchObject({ errorCode: "KB_RETRIEVAL_INVALID_QUERY" });
    expect(svc.query).not.toHaveBeenCalled();
  });
});

describe("C04 主体抽象 · 审计身份", () => {
  it("⑬ user 主体审计与改造前逐字相同（userId + username）", async () => {
    const { service, log } = makeAuditedService();
    await service.query(makeUser(), { query: "报销" });

    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).toMatchObject({
      userId: 7,
      username: "alice",
      action: "kb_retrieval.query",
      resource: "kb-retrieval",
    });
  });

  it("⑭ 员工主体审计落 owner id + employee:<id>，detail 记主体来源", async () => {
    const { service, log } = makeAuditedService();
    await service.query(employeeSubject("emp-1", 42), { query: "报销" });

    const payload = log.mock.calls[0][0] as {
      userId?: number;
      username?: string;
      detail: Record<string, unknown>;
    };
    expect(payload.userId).toBe(42);
    expect(payload.username).toBe("employee:emp-1");
    expect(payload.detail).toMatchObject({
      subjectKind: "employee",
      employeeId: "emp-1",
    });
  });
});
