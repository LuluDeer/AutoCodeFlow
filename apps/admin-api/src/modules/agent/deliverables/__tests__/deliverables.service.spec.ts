import type { Repository } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentTurnDeliverable } from "../entities/agent-turn-deliverable.entity";
import { AgentDeliverablesService } from "../deliverables.service";
import {
  DELIVERABLES_SUMMARY_SCAN_ROWS,
  type DeliverableTurnAggregateRow,
} from "../deliverables-turns.util";

const SID = "11111111-1111-4111-8111-111111111111";

const alice: AuthUser = {
  id: 1,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

const bob: AuthUser = {
  id: 2,
  username: "bob",
  email: "bob@example.com",
  role: UserRole.USER,
  isActive: true,
};

const admin: AuthUser = {
  id: 9,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};

class InMemoryDeliverableRepository {
  rows: AgentTurnDeliverable[] = [];
  private seq = 0;

  async find(options?: {
    where?: Partial<AgentTurnDeliverable>;
  }): Promise<AgentTurnDeliverable[]> {
    const where = options?.where ?? {};
    return this.rows.filter((row) =>
      Object.entries(where).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      ),
    );
  }

  async upsert(
    entities: Array<Partial<AgentTurnDeliverable>>,
    conflictPaths: string[],
  ): Promise<unknown> {
    const list = Array.isArray(entities) ? entities : [entities];
    for (const entity of list) {
      const existing = this.rows.find((row) =>
        conflictPaths.every(
          (key) =>
            (row as unknown as Record<string, unknown>)[key] ===
            (entity as unknown as Record<string, unknown>)[key],
        ),
      );
      if (existing) {
        Object.assign(existing, entity);
        continue;
      }
      this.seq += 1;
      this.rows.push({
        id: `00000000-0000-4000-8000-${String(this.seq).padStart(12, "0")}`,
        createdAt: new Date(1_700_000_000_000 + this.seq),
        ...entity,
      } as AgentTurnDeliverable);
    }
    return {};
  }
}

function buildService() {
  const repo = new InMemoryDeliverableRepository();
  const session = { id: SID, createdBy: "user:alice" };
  const sessions = {
    requireById: jest.fn(async (id: string) => {
      if (id === SID) return session;
      throw new Error(`no session: ${id}`);
    }),
  };
  // Wave 38：员工产出读面新增两个只读仓储；既有写入用例不触达它们。
  const employees = { findOne: jest.fn(async () => null) };
  const grants = { findOne: jest.fn(async () => null) };
  const service = new AgentDeliverablesService(
    repo as unknown as Repository<AgentTurnDeliverable>,
    sessions as unknown as AgentSessionService,
    employees as never,
    grants as never,
  );
  return { service, repo, sessions };
}

/**
 * 聚合查询的最小替身：只记录链上参数并回预置 raw 行。
 * 真 SQL（GROUP BY / LIMIT 的 PG 语义）不在单测范围——本 spec 证明的是
 * 「service 把哪条查询发出去」与「raw 行怎么投影」，不是第 3 级的真库行为。
 */
class AggregateQueryBuilder {
  calls: Array<{ method: string; args: unknown[] }> = [];
  private readonly record =
    (method: string) =>
    (...args: unknown[]): AggregateQueryBuilder => {
      this.calls.push({ method, args });
      return this;
    };

  select = this.record("select");
  addSelect = this.record("addSelect");
  where = this.record("where");
  groupBy = this.record("groupBy");
  addGroupBy = this.record("addGroupBy");
  orderBy = this.record("orderBy");
  limit = this.record("limit");

  constructor(private readonly rows: DeliverableTurnAggregateRow[]) {}

  async getRawMany(): Promise<DeliverableTurnAggregateRow[]> {
    return this.rows;
  }

  method(name: string): Array<unknown[]> {
    return this.calls
      .filter((call) => call.method === name)
      .map((call) => call.args);
  }
}

function buildAggregateService(rows: DeliverableTurnAggregateRow[]) {
  const base = buildService();
  const builder = new AggregateQueryBuilder(rows);
  (
    base.repo as unknown as {
      createQueryBuilder: (alias: string) => AggregateQueryBuilder;
    }
  ).createQueryBuilder = () => builder;
  return { ...base, builder };
}

describe("AgentDeliverablesService · recordDeclared 去重", () => {
  it("同轮同路径多种写法只落一行，重复提交也幂等", async () => {
    const { service, repo } = buildService();
    const first = await service.recordDeclared(
      SID,
      1,
      [
        { path: "src/a.ts", display: "A 文件" },
        { path: "./src/a.ts" },
        { path: "src\\a.ts" },
      ],
      alice,
    );
    expect(first.recorded).toBe(1);
    expect(first.duplicates).toBe(2);
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].source).toBe("declared");
    expect(repo.rows[0].path).toBe("src/a.ts");
    expect(repo.rows[0].display).toBe("A 文件");

    const again = await service.recordDeclared(
      SID,
      1,
      [{ path: "src/a.ts" }],
      alice,
    );
    expect(again.recorded).toBe(1);
    expect(repo.rows).toHaveLength(1);
  });

  it("不同轮次互不影响", async () => {
    const { service, repo } = buildService();
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], alice);
    await service.recordDeclared(SID, 2, [{ path: "a.ts" }], alice);
    expect(repo.rows).toHaveLength(2);
  });
});

describe("AgentDeliverablesService · 200 文件 cap", () => {
  it("超 200 的唯一路径只落前 200 行，其余记 truncated", async () => {
    const { service, repo } = buildService();
    const files = Array.from({ length: 250 }, (_, index) => ({
      path: `src/f${index}.ts`,
    }));
    const result = await service.recordDeclared(SID, 1, files, alice);
    expect(result.recorded).toBe(200);
    expect(result.truncated).toBe(50);
    expect(result.items).toHaveLength(200);
    expect(repo.rows).toHaveLength(200);
    expect(result.summary.total).toBe(200);
  });

  it("cap 是整轮总数：已有行占名额，新来源不能突破 200", async () => {
    const { service, repo } = buildService();
    await service.recordDeclared(
      SID,
      1,
      Array.from({ length: 150 }, (_, index) => ({ path: `d${index}.ts` })),
      alice,
    );
    const changed = await service.recordWorkspaceChanges(
      SID,
      1,
      Array.from({ length: 100 }, (_, index) => ({
        path: `c${index}.ts`,
        added: 1,
      })),
      alice,
    );
    expect(changed.recorded).toBe(50);
    expect(changed.truncated).toBe(50);
    expect(repo.rows).toHaveLength(200);
  });
});

describe("AgentDeliverablesService · 路径逃逸与参数校验", () => {
  it("拒绝 .. 逃逸：不落库并抛 DELIVERABLES_INVALID_PATH", async () => {
    const { service, repo } = buildService();
    await expect(
      service.recordDeclared(SID, 1, [{ path: "../etc/passwd" }], alice),
    ).rejects.toMatchObject({ errorCode: "DELIVERABLES_INVALID_PATH" });
    await expect(
      service.recordWorkspaceChanges(SID, 1, [{ path: "src/../../x" }], alice),
    ).rejects.toMatchObject({ errorCode: "DELIVERABLES_INVALID_PATH" });
    expect(repo.rows).toHaveLength(0);
  });

  it("turnSeq 非非负整数被拒；files 非数组被拒", async () => {
    const { service } = buildService();
    await expect(
      service.getTurnDeliverables(SID, -1, alice),
    ).rejects.toMatchObject({ errorCode: "DELIVERABLES_INVALID_TURN" });
    await expect(
      service.recordDeclared(SID, 1, null as never, alice),
    ).rejects.toMatchObject({ errorCode: "DELIVERABLES_INVALID_FILE" });
  });
});

describe("AgentDeliverablesService · recordWorkspaceChanges / 二进制", () => {
  it("写入 source=changed 并保留 added/deleted/哈希；二进制清行数", async () => {
    const { service, repo } = buildService();
    const result = await service.recordWorkspaceChanges(SID, 1, [
      {
        path: "src/a.ts",
        display: "a",
        added: 5,
        deleted: 2,
        beforeHash: "before-hash",
        afterHash: "after-hash",
      },
      { path: "assets/logo.png", binary: true, added: 99, deleted: 99 },
    ]);

    expect(result.recorded).toBe(2);
    const text = repo.rows.find((row) => row.path === "src/a.ts");
    expect(text).toMatchObject({
      source: "changed",
      added: 5,
      deleted: 2,
      binary: false,
      beforeHash: "before-hash",
      afterHash: "after-hash",
    });
    const binary = repo.rows.find((row) => row.path === "assets/logo.png");
    expect(binary).toMatchObject({ binary: true, added: 0, deleted: 0 });
    expect(result.summary.added).toBe(5);
    expect(result.summary.deleted).toBe(2);
  });

  it("扩展名二进制自动判定；提供统一 diff 时按 +/- 行统计", async () => {
    const { service } = buildService();
    const result = await service.recordWorkspaceChanges(SID, 1, [
      { path: "assets/pic.PNG" },
      {
        path: "src/diff.ts",
        diff: "--- a/src/diff.ts\n+++ b/src/diff.ts\n@@ -1 +1,2 @@\n-old\n+new\n+more\n",
      },
    ]);
    expect(result.summary.byFile["assets/pic.PNG"].binary).toBe(true);
    expect(result.summary.byFile["src/diff.ts"].added).toBe(2);
    expect(result.summary.byFile["src/diff.ts"].deleted).toBe(1);
  });
});

describe("AgentDeliverablesService · getTurnDeliverables 汇总", () => {
  it("返回 {summary, items}：跨 source 合计 total/added/deleted，并按轮次隔离", async () => {
    const { service } = buildService();
    await service.recordDeclared(SID, 1, [{ path: "src/a.ts" }], alice);
    await service.recordWorkspaceChanges(
      SID,
      1,
      [
        { path: "src/a.ts", added: 4, deleted: 1 },
        { path: "src/b.ts", added: 2, deleted: 0 },
      ],
      alice,
    );

    const view = await service.getTurnDeliverables(SID, 1, alice);
    expect(view.summary.total).toBe(3);
    expect(view.summary.added).toBe(6);
    expect(view.summary.deleted).toBe(1);
    expect(view.items.map((item) => item.source).sort()).toEqual([
      "changed",
      "changed",
      "declared",
    ]);
    expect(view.items.every((item) => typeof item.createdAt === "string")).toBe(
      true,
    );

    const other = await service.getTurnDeliverables(SID, 2, alice);
    expect(other).toEqual({
      summary: { total: 0, added: 0, deleted: 0, byFile: {} },
      items: [],
    });
  });
});

describe("AgentDeliverablesService · 越权", () => {
  it("他人会话同形 AGENT_SESSION_NOT_FOUND：get/declared/changes/diff 都拦", async () => {
    const { service, repo } = buildService();
    await expect(
      service.getTurnDeliverables(SID, 1, bob),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.recordDeclared(SID, 1, [{ path: "a.ts" }], bob),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(
      service.recordWorkspaceChanges(SID, 1, [{ path: "a.ts" }], bob),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    await expect(service.getDiff(SID, 1, "a.ts", bob)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(repo.rows).toHaveLength(0);
  });

  it("管理员可读；无 viewer（内部调用）放行；显式 null 拒绝", async () => {
    const { service } = buildService();
    await service.recordDeclared(SID, 1, [{ path: "a.ts" }], alice);
    await expect(
      service.getTurnDeliverables(SID, 1, admin),
    ).resolves.toBeTruthy();
    await expect(service.getTurnDeliverables(SID, 1)).resolves.toBeTruthy();
    await expect(
      service.getTurnDeliverables(SID, 1, null),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
  });
});

describe("AgentDeliverablesService · getDiff 不编造", () => {
  it("只回已有统计与哈希并说明无全文；未知路径返回 null", async () => {
    const { service } = buildService();
    await service.recordWorkspaceChanges(SID, 1, [
      {
        path: "src/a.ts",
        added: 3,
        deleted: 1,
        beforeHash: "b",
        afterHash: "a",
      },
    ]);
    const diff = await service.getDiff(SID, 1, "./src/a.ts", alice);
    expect(diff).toMatchObject({
      path: "src/a.ts",
      added: 3,
      deleted: 1,
      binary: false,
      beforeHash: "b",
      afterHash: "a",
      hasContent: false,
    });
    expect(diff?.note).toContain("未保存文件全文");
    await expect(
      service.getDiff(SID, 1, "src/none.ts", alice),
    ).resolves.toBeNull();
  });
});

// ── Wave 32（C16）：本会话全部轮次的交付物摘要 ────────────────────────────────
describe("AgentDeliverablesService · getSessionDeliverableTurns 聚合投影", () => {
  it("空会话 ⇒ {turns: [], truncated: false}：不编造一行零计数", async () => {
    const { service } = buildAggregateService([]);
    const view = await service.getSessionDeliverableTurns(SID, alice);
    expect(view).toEqual({ turns: [], truncated: false });
    expect(view.turns).toHaveLength(0);
  });

  it("多轮 / 同一轮多条：raw 行按 turnSeq 聚合，declared 与 changed 合并成一行", async () => {
    const { service } = buildAggregateService([
      {
        turnSeq: 2,
        source: "changed",
        count: 2,
        added: 9,
        deleted: 3,
        recordedAt: "2026-12-26T02:00:00Z",
      },
      {
        turnSeq: 1,
        source: "declared",
        count: 3,
        added: 0,
        deleted: 0,
        recordedAt: "2026-12-26T01:00:00Z",
      },
      {
        turnSeq: 1,
        source: "changed",
        count: 1,
        added: 4,
        deleted: 1,
        recordedAt: "2026-12-26T01:30:00Z",
      },
    ]);
    const view = await service.getSessionDeliverableTurns(SID, alice);
    expect(view.truncated).toBe(false);
    expect(view.turns.map((turn) => turn.turnSeq)).toEqual([1, 2]);
    expect(view.turns[0]).toEqual({
      turnSeq: 1,
      declaredCount: 3,
      changedCount: 1,
      added: 4,
      deleted: 1,
      recordedAt: "2026-12-26T01:30:00.000Z",
    });
    expect(view.turns[1]).toMatchObject({
      declaredCount: 0,
      changedCount: 2,
      added: 9,
      deleted: 3,
    });
  });

  it("只有 declared 记录的轮次：added/deleted 为 null（没有变更记录 ≠ 变更 0 行）", async () => {
    const { service } = buildAggregateService([
      {
        turnSeq: 1,
        source: "declared",
        count: 2,
        added: 0,
        deleted: 0,
        recordedAt: "2026-12-26T01:00:00Z",
      },
    ]);
    const view = await service.getSessionDeliverableTurns(SID, alice);
    expect(view.turns[0]).toMatchObject({
      declaredCount: 2,
      changedCount: 0,
      added: null,
      deleted: null,
    });
  });

  it("SQL 形状：按 (turnSeq, source) 分组、DESC 排序取最新、行数有界、select 不含路径列", async () => {
    const { service, builder } = buildAggregateService([]);
    await service.getSessionDeliverableTurns(SID, alice);

    expect(builder.method("where")).toEqual([
      ["d.sessionId = :sessionId", { sessionId: SID }],
    ]);
    expect(builder.method("groupBy")).toEqual([["d.turnSeq"]]);
    expect(builder.method("addGroupBy")).toEqual([["d.source"]]);
    expect(builder.method("orderBy")).toEqual([["d.turnSeq", "DESC"]]);
    expect(builder.method("limit")).toEqual([[DELIVERABLES_SUMMARY_SCAN_ROWS]]);

    const selected = JSON.stringify(
      builder.method("select").concat(builder.method("addSelect")),
    );
    expect(selected).toContain("d.turnSeq");
    expect(selected).toContain("d.source");
    expect(selected).toContain("COUNT(*)");
    expect(selected).toContain("COALESCE(SUM(d.added), 0)");
    expect(selected).toContain("COALESCE(SUM(d.deleted), 0)");
    expect(selected).toContain("MAX(d.createdAt)");
    // 不回全量文件清单：整条查询不得出现 path / display / beforeHash / afterHash。
    for (const banned of [
      "d.path",
      "d.display",
      "beforeHash",
      "afterHash",
      "binary",
      "d.id",
    ]) {
      expect(selected).not.toContain(banned);
    }
  });

  it("超界截断：raw 行超过上限时只留最新轮次并置 truncated: true", async () => {
    const rows = Array.from({ length: 101 }, (_, index) => ({
      turnSeq: index + 1,
      source: "changed" as const,
      count: 1,
      added: 1,
      deleted: 0,
      recordedAt: "2026-12-26T00:00:00Z",
    }));
    const { service } = buildAggregateService(rows);
    const view = await service.getSessionDeliverableTurns(SID, alice);
    expect(view.truncated).toBe(true);
    expect(view.turns).toHaveLength(100);
    expect(view.turns[view.turns.length - 1].turnSeq).toBe(101);
  });
});

describe("AgentDeliverablesService · getSessionDeliverableTurns 归属（与会话详情同口径）", () => {
  function buildSameShapeSessions() {
    // 真 requireById 对不存在抛 AGENT_SESSION_NOT_FOUND；这里用同一个 AppError 复现，
    // 才能断言「非本人」与「不存在」是**同形**响应而不是两种错误。
    const sessions = {
      requireById: jest.fn(async (id: string) => {
        if (id === SID) return { id: SID, createdBy: "user:alice" };
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      }),
    };
    const repo = new InMemoryDeliverableRepository();
    const builder = new AggregateQueryBuilder([]);
    const createQueryBuilder = jest.fn(() => builder);
    Object.assign(repo as unknown as Record<string, unknown>, {
      createQueryBuilder,
    });
    const service = new AgentDeliverablesService(
      repo as unknown as Repository<AgentTurnDeliverable>,
      sessions as unknown as AgentSessionService,
      { findOne: jest.fn(async () => null) } as never,
      { findOne: jest.fn(async () => null) } as never,
    );
    return { service, createQueryBuilder };
  }

  it("本人/管理员/内部调用可读；他人与不存在同形 AGENT_SESSION_NOT_FOUND", async () => {
    const { service } = buildSameShapeSessions();
    await expect(
      service.getSessionDeliverableTurns(SID, alice),
    ).resolves.toEqual({
      turns: [],
      truncated: false,
    });
    await expect(
      service.getSessionDeliverableTurns(SID, admin),
    ).resolves.toBeTruthy();
    await expect(service.getSessionDeliverableTurns(SID)).resolves.toBeTruthy();

    const otherViewer = await service
      .getSessionDeliverableTurns(SID, bob)
      .catch((err: unknown) => err);
    const missingSession = await service
      .getSessionDeliverableTurns("22222222-2222-4222-8222-222222222222", alice)
      .catch((err: unknown) => err);
    for (const error of [otherViewer, missingSession]) {
      const appError = error as AppError;
      expect(appError.errorCode).toBe("AGENT_SESSION_NOT_FOUND");
      expect(appError.getStatus()).toBe(404);
      // 载荷字段集合完全一致：只差 sessionId 取值（不泄露存在性）。
      expect(Object.keys(appError.params ?? {}).sort()).toEqual(["sessionId"]);
    }
    // 显式 null 主体一律拒绝（fail-closed）。
    await expect(
      service.getSessionDeliverableTurns(SID, null),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });

  it("归属校验在查询之前：被拒时一条聚合查询都不发", async () => {
    const { service, createQueryBuilder } = buildSameShapeSessions();
    await expect(
      service.getSessionDeliverableTurns(SID, bob),
    ).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(createQueryBuilder).not.toHaveBeenCalled();

    await expect(
      service.getSessionDeliverableTurns(
        "22222222-2222-4222-8222-222222222222",
        alice,
      ),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(createQueryBuilder).not.toHaveBeenCalled();
  });
});
