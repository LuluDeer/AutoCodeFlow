/**
 * Wave 20（w20-session-query）· AgentSessionQueryService 单测（内存替身，不连 PG）。
 *
 * 钉住的核心不变量：
 *  ① 归属：USER 的检索 SQL 带本人归属 token 的谓词；ADMIN 不带；viewer=null fail-closed。
 *  ② 过滤：role / tool / from / to 落进 SQL 谓词与参数；非法值 400。
 *  ③ 游标分页：limit+1 探测，nextCursor 指向第 limit 条；下一页参数带键集二元组，无重。
 *  ④ snippet：命中词带 [[]] 标记且前后约 120 字。
 *  ⑤ sync：listSteps 投影 → 以 (sessionId, seq) 为冲突目标 upsert（幂等）；越权 404。
 */
import { randomUUID } from "node:crypto";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentStep } from "../../entities/agent-step.entity";
import type { AgentSessionSearchDoc } from "../entities/agent-session-search-doc.entity";
import { AgentSessionQueryService } from "../session-query.service";
import { decodeSessionQueryCursor } from "../session-query.util";

const ADMIN: AuthUser = {
  id: 1,
  username: "root",
  email: "root@x",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 2,
  username: "alice",
  email: "alice@x",
  role: UserRole.USER,
  isActive: true,
};

interface Harness {
  service: AgentSessionQueryService;
  docs: { query: jest.Mock; upsert: jest.Mock };
  sessions: { requireById: jest.Mock; listSteps: jest.Mock };
}

function makeHarness(): Harness {
  const docs = { query: jest.fn(), upsert: jest.fn() };
  const sessions = { requireById: jest.fn(), listSteps: jest.fn() };
  const service = new AgentSessionQueryService(
    docs as unknown as Repository<AgentSessionSearchDoc>,
    sessions as unknown as AgentSessionService,
  );
  return { service, docs, sessions };
}

function row(over: Record<string, unknown> = {}) {
  return {
    id: randomUUID(),
    sessionId: "s1",
    seq: 1,
    role: "assistant",
    toolName: null,
    text: "没有命中的文本",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    ...over,
  };
}

/** 让 query 对 page / count 两种 SQL 各自返回。 */
function wireQuery(
  docs: Harness["docs"],
  pageRows: unknown[],
  total: number,
): void {
  docs.query.mockImplementation(async (sql: string) =>
    sql.includes("COUNT(*)") ? [{ total }] : pageRows,
  );
}

describe("AgentSessionQueryService.search · 归属（越权）", () => {
  it("USER 的 SQL 带本人归属 token 谓词；ADMIN 不带", async () => {
    const h = makeHarness();
    wireQuery(h.docs, [], 0);

    await h.service.search({ q: "结论" }, ALICE);
    const [userSql, userParams] = h.docs.query.mock.calls[0] as [
      string,
      unknown[],
    ];
    expect(userSql).toContain('s."createdBy" = ANY(');
    expect(userParams).toContainEqual(["alice", "user:alice", "2", "user:2"]);

    h.docs.query.mockClear();
    wireQuery(h.docs, [], 0);
    await h.service.search({ q: "结论" }, ADMIN);
    const [adminSql] = h.docs.query.mock.calls[0] as [string, unknown[]];
    expect(adminSql).not.toContain("createdBy");
  });

  it("viewer=null 显式无主体 → 空结果且不查库（fail-closed）", async () => {
    const h = makeHarness();
    const result = await h.service.search({ q: "结论" }, null);
    expect(result).toEqual({ items: [], nextCursor: null, total: 0 });
    expect(h.docs.query).not.toHaveBeenCalled();
  });
});

describe("AgentSessionQueryService.search · 角色 / 工具 / 时间过滤", () => {
  it("过滤条件落进 SQL 谓词与参数（$2..$5）", async () => {
    const h = makeHarness();
    wireQuery(h.docs, [], 0);
    await h.service.search(
      {
        q: "结论",
        role: "assistant",
        tool: "kb_search",
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-01-02T00:00:00.000Z",
      },
      ADMIN,
    );
    const [sql, params] = h.docs.query.mock.calls[0] as [string, unknown[]];
    expect(sql).toContain('d."role" = $2');
    expect(sql).toContain('d."toolName" = $3');
    expect(sql).toContain('d."createdAt" >= $4');
    expect(sql).toContain('d."createdAt" <= $5');
    expect(params[1]).toBe("assistant");
    expect(params[2]).toBe("kb_search");
    expect((params[3] as Date).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect((params[4] as Date).toISOString()).toBe("2026-01-02T00:00:00.000Z");
  });

  it("非法角色 / 非法时间 / 空关键词 → 本域 400 错误码", async () => {
    const h = makeHarness();
    await expect(
      h.service.search({ q: "结论", role: "root" }, ADMIN),
    ).rejects.toMatchObject({ errorCode: "SESSION_QUERY_INVALID_ARGUMENT" });
    await expect(
      h.service.search({ q: "结论", from: "昨天" }, ADMIN),
    ).rejects.toMatchObject({ errorCode: "SESSION_QUERY_INVALID_TIME" });
    await expect(h.service.search({ q: "   " }, ADMIN)).rejects.toMatchObject({
      errorCode: "SESSION_QUERY_QUERY_REQUIRED",
    });
    expect(h.docs.query).not.toHaveBeenCalled();
  });
});

describe("AgentSessionQueryService.search · 游标分页与片段", () => {
  it("limit+1 探测：首页 2 条 + nextCursor 指向第 2 条；下一页不重复", async () => {
    const h = makeHarness();
    const rows = [1, 2, 3].map((seq) =>
      row({
        seq,
        text: `结论 ${seq}`,
        createdAt: new Date(`2026-01-0${4 - seq}T00:00:00.000Z`),
      }),
    );
    wireQuery(h.docs, rows, 3);

    const first = await h.service.search({ q: "结论", limit: 2 }, ADMIN);
    expect(first.items.map((i) => i.seq)).toEqual([1, 2]);
    expect(first.total).toBe(3);
    expect(first.nextCursor).toBeTruthy();
    const decoded = decodeSessionQueryCursor(first.nextCursor as string);
    expect(decoded.id).toBe(rows[1].id);
    expect(decoded.createdAt.toISOString()).toBe(
      rows[1].createdAt.toISOString(),
    );
    const [, firstParams] = h.docs.query.mock.calls[0] as [string, unknown[]];
    expect(firstParams[firstParams.length - 1]).toBe(3); // limit + 1

    h.docs.query.mockClear();
    h.docs.query.mockImplementation(async (sql: string) =>
      sql.includes("COUNT(*)") ? [{ total: 3 }] : [rows[2]],
    );
    const second = await h.service.search(
      { q: "结论", limit: 2, cursor: first.nextCursor as string },
      ADMIN,
    );
    const [secondSql, secondParams] = h.docs.query.mock.calls[0] as [
      string,
      unknown[],
    ];
    expect(secondSql).toContain(
      '(d."createdAt", d."id") < ($2::timestamptz, $3::uuid)',
    );
    expect(secondParams[1]).toEqual(rows[1].createdAt);
    expect(secondParams[2]).toBe(rows[1].id);
    expect(second.items.map((i) => i.seq)).toEqual([3]);
    expect(second.nextCursor).toBeNull();
    expect(second.total).toBeUndefined();
    expect(h.docs.query).toHaveBeenCalledTimes(1); // 无游标才 COUNT
  });

  it("snippet 带 [[命中词]] 标记；createdAt 归一为 Date", async () => {
    const h = makeHarness();
    const hit = row({
      seq: 7,
      role: "tool",
      toolName: "kb_search",
      text: `开头 ${"甲".repeat(200)}结论${"乙".repeat(200)} 结尾`,
      createdAt: new Date("2026-02-01T00:00:00.000Z"),
    });
    wireQuery(h.docs, [hit], 1);
    const result = await h.service.search({ q: "结论" }, ADMIN);
    expect(result.items).toHaveLength(1);
    const item = result.items[0];
    expect(item.sessionId).toBe("s1");
    expect(item.seq).toBe(7);
    expect(item.role).toBe("tool");
    expect(item.toolName).toBe("kb_search");
    expect(item.snippet).toContain("[[结论]]");
    expect(item.createdAt instanceof Date).toBe(true);
  });
});

describe("AgentSessionQueryService.syncSession · upsert 与归属", () => {
  const step = (over: Partial<AgentStep>): AgentStep =>
    ({
      id: randomUUID(),
      sessionId: "s1",
      seq: 1,
      role: "user",
      content: null,
      reasoning: null,
      toolCallsJson: null,
      toolCallId: null,
      tokensIn: 0,
      tokensOut: 0,
      latencyMs: 0,
      provider: null,
      model: null,
      summary: null,
      createdAt: new Date("2026-01-01T00:00:00.000Z"),
      ...over,
    }) as AgentStep;

  it("listSteps 投影成文档并按 (sessionId, seq) 冲突目标 upsert", async () => {
    const h = makeHarness();
    h.sessions.requireById.mockResolvedValue({
      id: "s1",
      createdBy: "user:alice",
    });
    h.sessions.listSteps.mockResolvedValue([
      step({ seq: 1, role: "user", content: "  用户提问  " }),
      step({
        seq: 2,
        role: "assistant",
        content: "",
        toolCallsJson: [{ id: "call-1", function: { name: "kb_search" } }],
      }),
      step({
        seq: 3,
        role: "tool",
        content: "工具返回",
        toolCallId: "call-1",
      }),
      step({ seq: 4, role: "assistant", content: "   " }),
    ]);
    h.docs.upsert.mockResolvedValue({});

    const result = await h.service.syncSession("s1", ALICE);
    expect(result).toEqual({ sessionId: "s1", indexed: 3, skipped: 1 });
    expect(h.docs.upsert).toHaveBeenCalledTimes(1);
    const [drafts, options] = h.docs.upsert.mock.calls[0] as [
      Array<Record<string, unknown>>,
      Record<string, unknown>,
    ];
    expect(options).toEqual({ conflictPaths: ["sessionId", "seq"] });
    expect(drafts.map((d) => d.seq)).toEqual([1, 2, 3]);
    expect(drafts.map((d) => d.toolName)).toEqual([
      null,
      "kb_search",
      "kb_search",
    ]);
    expect(drafts[0].text).toBe("用户提问");
    expect(drafts[1].text).toContain("kb_search");
    expect(drafts[0].updatedAt).toBeInstanceOf(Date);
  });

  it("重复 sync 幂等：同 (sessionId, seq) 覆盖写，不产生第二行", async () => {
    const h = makeHarness();
    h.sessions.requireById.mockResolvedValue({
      id: "s1",
      createdBy: "user:alice",
    });
    h.sessions.listSteps.mockResolvedValue([
      step({ seq: 1, content: "第一版" }),
    ]);
    const store = new Map<string, Record<string, unknown>>();
    h.docs.upsert.mockImplementation(
      async (drafts: Array<Record<string, unknown>>) => {
        for (const draft of drafts) {
          store.set(`${draft.sessionId}:${draft.seq}`, draft);
        }
        return {};
      },
    );
    await h.service.syncSession("s1", ALICE);
    h.sessions.listSteps.mockResolvedValue([
      step({ seq: 1, content: "第二版" }),
    ]);
    await h.service.syncSession("s1", ALICE);
    expect(store.size).toBe(1);
    expect(store.get("s1:1")?.text).toBe("第二版");
  });

  it("越权：他人会话（或 viewer=null）→ AGENT_SESSION_NOT_FOUND，且不 listSteps/upsert", async () => {
    const h = makeHarness();
    h.sessions.requireById.mockResolvedValue({
      id: "s1",
      createdBy: "user:bob",
    });
    await expect(h.service.syncSession("s1", ALICE)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    await expect(h.service.syncSession("s1", null)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(h.sessions.listSteps).not.toHaveBeenCalled();
    expect(h.docs.upsert).not.toHaveBeenCalled();

    // 管理员全量：可同步他人会话
    h.sessions.listSteps.mockResolvedValue([]);
    await expect(h.service.syncSession("s1", ADMIN)).resolves.toEqual({
      sessionId: "s1",
      indexed: 0,
      skipped: 0,
    });
    expect(h.docs.upsert).not.toHaveBeenCalled();
  });
});
