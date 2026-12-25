import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import { AgentTurnDeliverable } from "../entities/agent-turn-deliverable.entity";
import { AgentDeliverablesService } from "../deliverables.service";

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
  const service = new AgentDeliverablesService(
    repo as unknown as Repository<AgentTurnDeliverable>,
    sessions as unknown as AgentSessionService,
  );
  return { service, repo, sessions };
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
