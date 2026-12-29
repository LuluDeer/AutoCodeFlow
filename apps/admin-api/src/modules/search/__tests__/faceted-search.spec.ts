import { Brackets } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../users/entities/user.entity";
import {
  TaskRuntime,
  TaskStatus,
  TaskTriggerType,
} from "../../task/entities/task.entity";
import { FacetedSearchService } from "../faceted-search.service";
import {
  buildFacetLikePattern,
  escapeFacetLikeTerm,
  extractFacetedSnippet,
  FACETED_MAX_KEYWORDS_LENGTH,
  parseExplicitFacetedKinds,
  parseFacetedSearchQuery,
  parseIsoDateBoundary,
  rankFacetedItems,
  resolveEffectiveKinds,
  SEARCH_FACET_TOKENS,
  type RankableFacetedItem,
} from "../search-facets.util";

const ALICE: AuthUser = {
  id: 101,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

interface RecordedClause {
  op: "where" | "andWhere" | "orWhere";
  sql: string;
  params: Record<string, unknown>;
}

interface FakeQueryBuilder {
  alias: string;
  joins: Array<{ kind: "left" | "inner"; alias: string; condition: string }>;
  clauses: RecordedClause[];
  params: Record<string, unknown>;
  takeCount?: number;
  limitCount?: number;
  select: jest.Mock;
  leftJoin: jest.Mock;
  innerJoin: jest.Mock;
  where: jest.Mock;
  andWhere: jest.Mock;
  orWhere: jest.Mock;
  orderBy: jest.Mock;
  addOrderBy: jest.Mock;
  take: jest.Mock;
  limit: jest.Mock;
  getMany: jest.Mock;
  getRawMany: jest.Mock;
}

function makeFakeQb(
  alias: string,
  rows: unknown[],
  opts: { throwError?: Error } = {},
): FakeQueryBuilder {
  const clauses: RecordedClause[] = [];
  const allParams: Record<string, unknown> = {};
  const joins: FakeQueryBuilder["joins"] = [];

  const recordCondition = (
    op: "where" | "andWhere" | "orWhere",
    cond: unknown,
    params?: Record<string, unknown>,
  ) => {
    if (cond instanceof Brackets) {
      const nestedClauses: string[] = [];
      const sub = {
        where: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("WHERE", c, p, nestedClauses);
          return sub;
        },
        andWhere: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("AND", c, p, nestedClauses);
          return sub;
        },
        orWhere: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("OR", c, p, nestedClauses);
          return sub;
        },
      };
      cond.whereFactory(sub as never);
      clauses.push({
        op,
        sql: `(${nestedClauses.join(" ")})`,
        params: params ?? {},
      });
    } else if (typeof cond === "string") {
      clauses.push({ op, sql: cond, params: params ?? {} });
      if (params) Object.assign(allParams, params);
    }
  };

  const recordNested = (
    prefix: string,
    cond: unknown,
    params: Record<string, unknown> | undefined,
    out: string[],
  ) => {
    if (cond instanceof Brackets) {
      const inner: string[] = [];
      const sub = {
        where: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("WHERE", c, p, inner);
          return sub;
        },
        andWhere: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("AND", c, p, inner);
          return sub;
        },
        orWhere: (c: unknown, p?: Record<string, unknown>) => {
          recordNested("OR", c, p, inner);
          return sub;
        },
      };
      cond.whereFactory(sub as never);
      out.push(`${out.length === 0 ? "" : prefix + " "}(${inner.join(" ")})`);
      return;
    }
    if (typeof cond === "string") {
      out.push(`${out.length === 0 ? "" : prefix + " "}${cond}`);
      if (params) Object.assign(allParams, params);
    }
  };

  const qb: FakeQueryBuilder = {
    alias,
    joins,
    clauses,
    params: allParams,
    select: jest.fn(() => qb),
    leftJoin: jest.fn((_e: unknown, a: string, condition: string) => {
      joins.push({ kind: "left", alias: a, condition });
      return qb;
    }),
    innerJoin: jest.fn((_e: unknown, a: string, condition: string) => {
      joins.push({ kind: "inner", alias: a, condition });
      return qb;
    }),
    where: jest.fn((cond: unknown, params?: Record<string, unknown>) => {
      recordCondition("where", cond, params);
      return qb;
    }),
    andWhere: jest.fn((cond: unknown, params?: Record<string, unknown>) => {
      recordCondition("andWhere", cond, params);
      return qb;
    }),
    orWhere: jest.fn((cond: unknown, params?: Record<string, unknown>) => {
      recordCondition("orWhere", cond, params);
      return qb;
    }),
    orderBy: jest.fn(() => qb),
    addOrderBy: jest.fn(() => qb),
    take: jest.fn((n: number) => {
      qb.takeCount = n;
      return qb;
    }),
    limit: jest.fn((n: number) => {
      qb.limitCount = n;
      return qb;
    }),
    getMany: jest.fn(async () => {
      if (opts.throwError) throw opts.throwError;
      return rows;
    }),
    getRawMany: jest.fn(async () => {
      if (opts.throwError) throw opts.throwError;
      return rows;
    }),
  };
  return qb;
}

function makeMockRepo(rows: unknown[] = [], opts: { throwError?: Error } = {}) {
  const created: FakeQueryBuilder[] = [];
  return {
    created,
    createQueryBuilder: jest.fn((alias: string) => {
      const qb = makeFakeQb(alias, rows, opts);
      created.push(qb);
      return qb;
    }),
    find: jest.fn(async () => {
      if (opts.throwError) throw opts.throwError;
      return rows;
    }),
  };
}

function makeService(
  over: {
    tasks?: unknown[];
    sops?: unknown[];
    kbDocs?: unknown[];
    employees?: unknown[];
    sessions?: unknown[];
    artifacts?: unknown[];
    projects?: unknown[];
    projectMembers?: unknown[];
    kbError?: Error;
  } = {},
) {
  const tasks = makeMockRepo(over.tasks ?? []);
  const sops = makeMockRepo(over.sops ?? []);
  const kbDocs = makeMockRepo(over.kbDocs ?? [], { throwError: over.kbError });
  const employees = makeMockRepo(over.employees ?? []);
  const sessions = makeMockRepo(over.sessions ?? []);
  const artifacts = makeMockRepo(over.artifacts ?? []);
  const projects = makeMockRepo(over.projects ?? []);
  const projectMembers = makeMockRepo(over.projectMembers ?? []);

  const service = new FacetedSearchService(
    tasks as never,
    sops as never,
    kbDocs as never,
    employees as never,
    sessions as never,
    artifacts as never,
    projects as never,
    projectMembers as never,
  );
  return {
    service,
    tasks,
    sops,
    kbDocs,
    employees,
    sessions,
    artifacts,
    projects,
    projectMembers,
  };
}

function combinedSql(qb: FakeQueryBuilder): string {
  return qb.clauses.map((c) => c.sql).join(" AND ");
}

/* ─────────────────────────── 1. 分面解析与转义单测 ─────────────────────────── */

describe("search-facets.util", () => {
  it("解析可重复 kind、ISO 日期、状态、多标签、员工、带引号 in: 与自由文本", () => {
    const parsed = parseFacetedSearchQuery(
      'kind:session kind:kb,tasks after:2026-01-15 before:2026-03-31 status:Failed tag:prod tag:"Q1 Report" emp:"财务 小美" in:"人事/考勤" 报销 审批',
    );

    expect(parsed.kinds).toEqual(["session", "kb", "task"]);
    expect(parsed.after).toBe("2026-01-15");
    expect(parsed.before).toBe("2026-03-31");
    expect(parsed.status).toBe("failed");
    expect(parsed.statuses).toEqual(["failed"]);
    expect(parsed.tags).toEqual(["prod", "Q1 Report"]);
    expect(parsed.emp).toBe("财务 小美");
    expect(parsed.inScope).toBe("人事/考勤");
    expect(parsed.keywords).toBe("报销 审批");
    expect(parsed.keywordTokens).toEqual(["报销", "审批"]);
    expect(parsed.hasFacets).toBe(true);
    expect(parsed.invalidTokens).toEqual([]);
  });

  it("拒绝伪 ISO 日期（如 2026-02-30）与未知 kind，不崩溃且不污染关键词", () => {
    const parsed = parseFacetedSearchQuery(
      "after:2026-02-30 before:2026-13-01 kind:bogus 告警",
    );

    expect(parsed.after).toBeUndefined();
    expect(parsed.before).toBeUndefined();
    expect(parsed.kinds).toEqual([]);
    expect(parsed.keywords).toBe("告警");
    expect(parsed.invalidTokens).toEqual([
      "after:2026-02-30",
      "before:2026-13-01",
      "kind:bogus",
    ]);

    expect(parseIsoDateBoundary("2026-02-29", "start")).toBeNull();
    expect(parseIsoDateBoundary("2024-02-29", "start")?.toISOString()).toBe(
      "2024-02-29T00:00:00.000Z",
    );
    expect(parseIsoDateBoundary("2026-03-15", "end")?.toISOString()).toBe(
      "2026-03-15T23:59:59.999Z",
    );
  });

  it("整段引号内容与非分面冒号词（URL）作为自由文本保留，并封顶关键词长度", () => {
    const longWord = "x".repeat(FACETED_MAX_KEYWORDS_LENGTH + 40);
    const parsed = parseFacetedSearchQuery(
      `"status:draft" https://example.com ${longWord}`,
    );

    expect(parsed.status).toBeUndefined();
    expect(parsed.hasFacets).toBe(false);
    expect(parsed.keywords.length).toBeLessThanOrEqual(
      FACETED_MAX_KEYWORDS_LENGTH,
    );
    expect(parsed.keywordTokens[0]).toBe("status:draft");
    expect(parsed.keywordTokens[1]).toBe("https://example.com");
  });

  it("安全转义 ILIKE 元字符（\\、%、_）", () => {
    expect(escapeFacetLikeTerm("50%_test\\path")).toBe("50\\%\\_test\\\\path");
    expect(buildFacetLikePattern("100%_raw")).toBe("%100\\%\\_raw%");
  });

  it("显式 kinds 非法值抛 SEARCH_INVALID_TYPE（400），合法值与内联 kind: 取交集", () => {
    expect(() => parseExplicitFacetedKinds("task,unknown")).toThrow(
      expect.objectContaining({ errorCode: "SEARCH_INVALID_TYPE" }),
    );
    expect(parseExplicitFacetedKinds("tasks,kbDocs")).toEqual(["kb", "task"]);
    expect(resolveEffectiveKinds(["sop", "kb"], ["task", "sop"])).toEqual([
      "sop",
    ]);
    expect(resolveEffectiveKinds([], [])).toEqual([
      "session",
      "kb",
      "sop",
      "task",
      "employee",
      "artifact",
    ]);
  });

  it("相关性排序：精确标题 > 标题包含 > 正文命中，同分较新优先，摘要居中截窗", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");
    const parsed = parseFacetedSearchQuery("报销流程");
    const items: RankableFacetedItem[] = [
      {
        id: "body-hit",
        kind: "kb",
        title: "财务制度汇总",
        snippet: "关于差旅与报销流程的详细说明",
        updatedAt: "2026-06-01T00:00:00.000Z",
        route: "/knowledge-base",
      },
      {
        id: "exact-title",
        kind: "sop",
        title: "报销流程",
        snippet: "标准操作手册",
        updatedAt: "2026-05-01T00:00:00.000Z",
        route: "/sops?sop=exact-title",
      },
      {
        id: "partial-title-old",
        kind: "sop",
        title: "2025 差旅报销流程指南",
        snippet: "旧版指南",
        updatedAt: "2025-12-01T00:00:00.000Z",
        route: "/sops?sop=partial-title-old",
      },
      {
        id: "partial-title-new",
        kind: "sop",
        title: "2026 差旅报销流程指南",
        snippet: "新版指南",
        updatedAt: "2026-05-30T00:00:00.000Z",
        route: "/sops?sop=partial-title-new",
      },
    ];

    const ranked = rankFacetedItems(items, parsed, 10, now);
    expect(ranked.map((r) => r.id)).toEqual([
      "exact-title",
      "partial-title-new",
      "partial-title-old",
      "body-hit",
    ]);

    const longBody = `${"前言铺垫内容。".repeat(25)}这里出现目标关键字：报销流程审批单需要财务总监复核。${"尾部补充。".repeat(20)}`;
    const snippet = extractFacetedSnippet(longBody, ["报销流程"], 80);
    expect(snippet).toContain("报销流程");
    expect(snippet.startsWith("…")).toBe(true);
    expect(snippet.length).toBeLessThanOrEqual(82);
  });
});

/* ─────────────────────────── 2. 服务层 RBAC / 隔离 / 降级单测 ─────────────────────────── */

describe("FacetedSearchService", () => {
  it("GET /search/facets 目录包含完整 7 个分面契约字段", () => {
    const { service } = makeService();
    const catalog = service.getFacetCatalog();

    expect(catalog.facets).toHaveLength(SEARCH_FACET_TOKENS.length);
    expect(catalog.facets.map((f) => f.token)).toEqual([
      "kind:",
      "after:",
      "before:",
      "status:",
      "tag:",
      "emp:",
      "in:",
    ]);
    for (const facet of catalog.facets) {
      expect(typeof facet.label).toBe("string");
      expect(typeof facet.example).toBe("string");
      expect(typeof facet.description).toBe("string");
    }
  });

  it("空查询且无分面/无 kinds 直接短路返回空结果，不触达数据库", async () => {
    const mocks = makeService();
    const res = await mocks.service.search(ALICE, { q: "   " });

    expect(res).toEqual({
      query: "",
      parsedFacets: { kinds: [], tags: [], keywords: "" },
      items: [],
      total: 0,
      countsByKind: {},
      degradedKinds: [],
      degradations: [],
    });
    expect(mocks.tasks.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.sessions.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.kbDocs.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("非 ADMIN 检索严格施加各域 RBAC / 属主 / 项目隔离谓词，绝不泄露私密会话与知识库", async () => {
    const mocks = makeService({
      projectMembers: [
        { projectId: "proj-viewer", role: "viewer" },
        { projectId: "proj-editor", role: "editor" },
      ],
      sessions: [
        {
          id: "sess-1",
          kind: "chat",
          status: "succeeded",
          title: "财务对账会话",
          summary: "已完成对账",
          waitingFor: null,
          contextJson: { tags: ["finance"] },
          updatedAt: new Date("2026-05-20T08:00:00Z"),
        },
      ],
      kbDocs: [
        {
          id: "kb-1",
          title: "财务报销手册",
          content: "详细财务流程",
          folder: "财务/报销",
          tags: ["finance"],
          visibility: "project",
          sensitivity: "internal",
          projectId: "proj-viewer",
          updatedAt: new Date("2026-05-19T08:00:00Z"),
        },
      ],
      artifacts: [
        {
          id: "art-1",
          executionId: "exec-1",
          taskId: "task-1",
          name: "finance_report.csv",
          size: 2048,
          sha256: "abc",
          createdAt: new Date("2026-05-18T08:00:00Z"),
          taskName: "财务日报",
          taskStatus: TaskStatus.ACTIVE,
          projectId: "proj-editor",
        },
      ],
    });

    const res = await mocks.service.search(ALICE, { q: "财务_50%" });

    // 1. 会话隔离：仅本人 createdBy tokens 或 assignedToUserId
    const sessQb = mocks.sessions.created[0];
    expect(combinedSql(sessQb)).toContain("s.createdBy IN (:...ownerTokens)");
    expect(combinedSql(sessQb)).toContain("s.assignedToUserId = :viewerId");
    expect(sessQb.params.viewerId).toBe(ALICE.id);
    expect(sessQb.params.ownerTokens).toEqual(
      expect.arrayContaining(["alice", "user:alice", "101", "user:101"]),
    );
    // ILIKE 通配符已转义并参数化
    expect(sessQb.params.kw_0).toBe("%财务\\_50\\%%");

    // 2. 知识库隔离：排除归档 + authenticated / owner / private ACL / 成员项目
    const kbQb = mocks.kbDocs.created[0];
    expect(combinedSql(kbQb)).toContain("doc.archivedAt IS NULL");
    expect(combinedSql(kbQb)).toContain("doc.ownerUserId = :viewerId");
    expect(combinedSql(kbQb)).toContain(
      'doc."aclUserIds" @> CAST(:aclParam AS jsonb)',
    );
    expect(kbQb.params.aclParam).toBe(JSON.stringify([ALICE.id]));
    expect(kbQb.params.memberProjectIds).toEqual([
      "proj-viewer",
      "proj-editor",
    ]);

    // 3. 任务隔离：仅 ownerUserId = 自己，且排除软删与 deleted 状态
    const taskQb = mocks.tasks.created[0];
    expect(combinedSql(taskQb)).toContain("t.deletedAt IS NULL");
    expect(combinedSql(taskQb)).toContain("t.status <> :deletedStatus");
    expect(combinedSql(taskQb)).toContain("t.ownerUserId = :viewerId");

    // 4. SOP 隔离：仅 published 或本人创建
    const sopQb = mocks.sops.created[0];
    expect(combinedSql(sopQb)).toContain("sop.status = :publishedStatus");
    expect(combinedSql(sopQb)).toContain("sop.createdBy = :creatorToken");
    expect(sopQb.params.creatorToken).toBe("user:101");

    // 5. 数字员工隔离：仅 published
    const empQb = mocks.employees.created[0];
    expect(combinedSql(empQb)).toContain("e.status = :publishedStatus");

    // 6. 产物隔离：INNER JOIN tasks，且仅放行 editor+ 项目（viewer 角色项目被剔除！）
    const artQb = mocks.artifacts.created[0];
    expect(artQb.joins[0]).toMatchObject({ kind: "inner", alias: "t" });
    expect(combinedSql(artQb)).toContain("t.ownerUserId IS NOT NULL");
    expect(combinedSql(artQb)).toContain("t.ownerUserId = :viewerId");
    expect(artQb.params.editorProjectIds).toEqual(["proj-editor"]);

    // 验证响应契约字段（ISO updatedAt / route / countsByKind / total）
    expect(res.total).toBe(3);
    expect(res.degradedKinds).toEqual([]);
    expect(res.countsByKind).toEqual({
      session: 1,
      kb: 1,
      sop: 0,
      task: 0,
      employee: 0,
      artifact: 1,
    });
    const artItem = res.items.find((i) => i.kind === "artifact");
    expect(artItem).toMatchObject({
      id: "art-1",
      route: "/tasks/task-1/executions/exec-1",
      updatedAt: "2026-05-18T08:00:00.000Z",
      tags: ["csv"],
    });
  });

  it("ADMIN 全量放行，不附加非 ADMIN 归属收窄条件，且不查 project_members", async () => {
    const mocks = makeService();
    await mocks.service.search(ADMIN, { q: "kind:session,kb,artifact 巡检" });

    expect(mocks.projectMembers.find).not.toHaveBeenCalled();
    expect(combinedSql(mocks.sessions.created[0])).not.toContain("createdBy");
    expect(combinedSql(mocks.kbDocs.created[0])).not.toContain("ownerUserId");
    expect(mocks.artifacts.created[0].joins[0].kind).toBe("left");
  });

  it("status:failed 跨全类搜索时安全跳过 PG enum 不兼容的域（零枚举异常）", async () => {
    const mocks = makeService({
      sessions: [
        {
          id: "sess-fail",
          kind: "ops_watch",
          status: "failed",
          title: "节点离线排查",
          summary: "连接超时",
          waitingFor: null,
          contextJson: null,
          updatedAt: new Date("2026-05-21T00:00:00Z"),
        },
      ],
    });

    const res = await mocks.service.search(ALICE, { q: "status:failed" });

    expect(res.items).toHaveLength(1);
    expect(res.items[0].id).toBe("sess-fail");
    expect(mocks.sessions.createQueryBuilder).toHaveBeenCalledTimes(1);
    expect(mocks.tasks.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.sops.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.kbDocs.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.employees.createQueryBuilder).not.toHaveBeenCalled();
    expect(mocks.artifacts.createQueryBuilder).not.toHaveBeenCalled();
  });

  it("单源查询故障时安全降级到 degradedKinds，其它源结果照常返回", async () => {
    const mocks = makeService({
      kbError: new Error("simulated pg timeout"),
      tasks: [
        {
          id: "task-ok",
          name: "磁盘巡检任务",
          description: "每日巡检",
          runbook: null,
          status: TaskStatus.ACTIVE,
          runtime: TaskRuntime.PYTHON,
          triggerType: TaskTriggerType.CRON,
          executorTags: ["ops"],
          executorAffinityTags: null,
          projectId: null,
          updatedAt: new Date("2026-05-22T00:00:00Z"),
        },
      ],
    });

    const res = await mocks.service.search(ALICE, {
      q: "kind:kb,task 巡检",
    });

    expect(res.degradedKinds).toEqual(["kb"]);
    expect(res.degradations).toEqual([
      {
        kind: "kb",
        reason: "timeout",
        severity: "warning",
        repair: "retry",
      },
    ]);
    expect(res.items.map((i) => i.id)).toEqual(["task-ok"]);
    expect(res.countsByKind).toEqual({ kb: 0, task: 1 });
    expect(res.total).toBe(1);
  });

  it("全源成功时 degradations 为空数组（与 degradedKinds 一致）", async () => {
    const mocks = makeService({
      tasks: [
        {
          id: "task-ok",
          name: "磁盘巡检任务",
          description: "每日巡检",
          runbook: null,
          status: TaskStatus.ACTIVE,
          runtime: TaskRuntime.PYTHON,
          triggerType: TaskTriggerType.CRON,
          executorTags: ["ops"],
          executorAffinityTags: null,
          projectId: null,
          updatedAt: new Date("2026-05-22T00:00:00Z"),
        },
      ],
    });

    const res = await mocks.service.search(ALICE, { q: "巡检" });

    expect(res.degradedKinds).toEqual([]);
    expect(res.degradations).toEqual([]);
  });

  it("无合法用户 ID 的非 ADMIN 主体严格 fail-closed", async () => {
    const mocks = makeService();
    const brokenUser = {
      id: Number.NaN,
      username: "",
      email: "",
      role: UserRole.USER,
      isActive: true,
    } as AuthUser;

    const res = await mocks.service.search(brokenUser, {
      q: "kind:session test",
    });
    expect(res.items).toEqual([]);
    expect(mocks.sessions.createQueryBuilder).not.toHaveBeenCalled();
  });
});
