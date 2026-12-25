/**
 * Wave 21（w21-workspace-instructions）· WorkspaceInstructionService 单测
 * （内存 Repository 替身，不连 PG）。
 */
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { WorkspaceInstructionDoc } from "../entities/workspace-instruction-doc.entity";
import { WorkspaceInstructionService } from "../workspace-instruction.service";
import { sha256Content } from "../workspace-instruction.util";

const ADMIN: AuthUser = {
  id: 1,
  username: "admin",
  email: "admin@example.com",
  role: UserRole.ADMIN,
  isActive: true,
};
const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};

class InMemoryInstructionRepo {
  rows: WorkspaceInstructionDoc[] = [];
  private seq = 0;

  create(input: Partial<WorkspaceInstructionDoc>): WorkspaceInstructionDoc {
    this.seq += 1;
    return {
      id: input.id ?? `doc-${this.seq}`,
      scopeType: input.scopeType ?? "user",
      scopeId: input.scopeId ?? "",
      path: input.path ?? "",
      content: input.content ?? "",
      contentHash: input.contentHash ?? "",
      enabled: input.enabled ?? true,
      updatedBy: input.updatedBy ?? null,
      createdAt: new Date("2026-12-25T00:00:00.000Z"),
      updatedAt: new Date("2026-12-25T00:00:00.000Z"),
      ...input,
    } as WorkspaceInstructionDoc;
  }

  async save(row: WorkspaceInstructionDoc): Promise<WorkspaceInstructionDoc> {
    const index = this.rows.findIndex((r) => r.id === row.id);
    const copy = { ...row };
    if (index >= 0) this.rows[index] = copy;
    else this.rows.push(copy);
    return { ...copy };
  }

  private matches(
    row: WorkspaceInstructionDoc,
    where: Record<string, unknown>,
  ): boolean {
    return Object.entries(where).every(
      ([key, value]) =>
        (row as unknown as Record<string, unknown>)[key] === value,
    );
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<WorkspaceInstructionDoc | null> {
    const where = options?.where ?? {};
    return this.rows.find((row) => this.matches(row, where)) ?? null;
  }

  async find(options?: {
    where?: Record<string, unknown>;
  }): Promise<WorkspaceInstructionDoc[]> {
    const where = options?.where ?? {};
    return this.rows
      .filter((row) => this.matches(row, where))
      .map((r) => ({ ...r }));
  }

  async update(
    criteria: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    let affected = 0;
    this.rows = this.rows.map((row) => {
      if (!this.matches(row, criteria)) return row;
      affected += 1;
      return { ...row, ...patch } as WorkspaceInstructionDoc;
    });
    return { affected };
  }

  async delete(
    criteria: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => !this.matches(row, criteria));
    return { affected: before - this.rows.length };
  }
}

function makeSessions(known: Record<string, Record<string, unknown>> = {}): {
  service: AgentSessionService;
  requireById: jest.Mock;
} {
  const requireById = jest.fn(async (id: string) => {
    const row = known[id];
    if (!row) throw new Error(`unknown session ${id}`);
    return row;
  });
  return {
    service: { requireById } as unknown as AgentSessionService,
    requireById,
  };
}

function makeService(
  repo: InMemoryInstructionRepo,
  sessions: AgentSessionService = makeSessions().service,
): WorkspaceInstructionService {
  return new WorkspaceInstructionService(
    repo as unknown as Repository<WorkspaceInstructionDoc>,
    sessions,
  );
}

function row(
  overrides: Partial<WorkspaceInstructionDoc> = {},
): WorkspaceInstructionDoc {
  const content = overrides.content ?? "规则正文";
  return {
    id: overrides.id ?? "doc-1",
    scopeType: "user",
    scopeId: "alice",
    path: "AGENTS.md",
    content,
    contentHash: sha256Content(content),
    enabled: true,
    updatedBy: "admin",
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
    ...overrides,
  } as WorkspaceInstructionDoc;
}

describe("WorkspaceInstructionService · list", () => {
  it("无过滤返回全部并按级联顺序排；可按 scopeType/scopeId 过滤", async () => {
    const repo = new InMemoryInstructionRepo();
    repo.rows = [
      row({
        id: "p1",
        scopeType: "project",
        scopeId: "p1",
        path: "AGENTS.md",
        content: "项目",
      }),
      row({ id: "u2", scopeType: "user", scopeId: "bob", content: "用户二" }),
      row({ id: "u1", scopeType: "user", scopeId: "alice", content: "用户一" }),
    ];
    const service = makeService(repo);

    expect((await service.list()).map((r) => r.id)).toEqual(["u1", "u2", "p1"]);
    expect((await service.list("project")).map((r) => r.id)).toEqual(["p1"]);
    expect((await service.list("user", "alice")).map((r) => r.id)).toEqual([
      "u1",
    ]);
    await expect(service.list("bogus" as never)).rejects.toMatchObject({
      errorCode: "WORKSPACE_INSTRUCTION_INVALID_SCOPE",
    });
  });
});

describe("WorkspaceInstructionService · upsert", () => {
  it("新建时计算 contentHash、默认启用、记录 updatedBy", async () => {
    const repo = new InMemoryInstructionRepo();
    const service = makeService(repo);
    const saved = await service.upsert(
      "user",
      "alice",
      "AGENTS.md",
      "第一版规则",
      undefined,
      ADMIN,
    );
    expect(saved.contentHash).toBe(sha256Content("第一版规则"));
    expect(saved.contentHash).toHaveLength(64);
    expect(saved.enabled).toBe(true);
    expect(saved.updatedBy).toBe("admin");
    expect(repo.rows).toHaveLength(1);
  });

  it("同 scopeId+path 第二次 upsert 更新同一行，内容变更后 hash 变了", async () => {
    const repo = new InMemoryInstructionRepo();
    const service = makeService(repo);
    const first = await service.upsert(
      "user",
      "alice",
      "AGENTS.md",
      "旧内容",
      true,
      ADMIN,
    );
    const second = await service.upsert(
      "user",
      "alice",
      "AGENTS.md",
      "新内容",
      true,
      ADMIN,
    );
    expect(second.id).toBe(first.id);
    expect(repo.rows).toHaveLength(1);
    expect(second.contentHash).toBe(sha256Content("新内容"));
    expect(second.contentHash).not.toBe(first.contentHash);
  });

  it("enabled=false 可停用；再次 upsert 不传 enabled 时保持原值", async () => {
    const repo = new InMemoryInstructionRepo();
    const service = makeService(repo);
    await service.upsert("user", "alice", "AGENTS.md", "停用", false, ADMIN);
    const kept = await service.upsert(
      "user",
      "alice",
      "AGENTS.md",
      "新正文",
      undefined,
      ADMIN,
    );
    expect(kept.enabled).toBe(false);
    expect((await service.resolveFor("user", "alice")).text).toBe("");
  });

  it("普通用户或无主体写请求被拒（越权）", async () => {
    const repo = new InMemoryInstructionRepo();
    const service = makeService(repo);
    await expect(
      service.upsert("user", "alice", "AGENTS.md", "规则", true, ALICE),
    ).rejects.toMatchObject({ errorCode: "WORKSPACE_INSTRUCTION_FORBIDDEN" });
    await expect(
      service.upsert("user", "alice", "AGENTS.md", "规则", true, null),
    ).rejects.toMatchObject({ errorCode: "WORKSPACE_INSTRUCTION_FORBIDDEN" });
    expect(repo.rows).toHaveLength(0);
  });

  it("空路径与非法作用域被拒", async () => {
    const service = makeService(new InMemoryInstructionRepo());
    await expect(
      service.upsert("user", "alice", "   ", "规则", true, ADMIN),
    ).rejects.toMatchObject({
      errorCode: "WORKSPACE_INSTRUCTION_INVALID_ARGUMENT",
    });
    await expect(
      service.upsert(
        "global" as never,
        "alice",
        "AGENTS.md",
        "规则",
        true,
        ADMIN,
      ),
    ).rejects.toMatchObject({
      errorCode: "WORKSPACE_INSTRUCTION_INVALID_SCOPE",
    });
  });
});

describe("WorkspaceInstructionService · remove", () => {
  it("管理员按 id 删除：先查存在再删", async () => {
    const repo = new InMemoryInstructionRepo();
    const service = makeService(repo);
    const saved = await service.upsert(
      "user",
      "alice",
      "AGENTS.md",
      "规则",
      true,
      ADMIN,
    );
    await expect(service.remove(saved.id, ADMIN)).resolves.toEqual({
      id: saved.id,
      removed: true,
    });
    expect(repo.rows).toHaveLength(0);
    await expect(service.remove(saved.id, ADMIN)).rejects.toMatchObject({
      errorCode: "WORKSPACE_INSTRUCTION_NOT_FOUND",
    });
  });

  it("普通用户不能删除", async () => {
    const repo = new InMemoryInstructionRepo();
    repo.rows = [row()];
    const service = makeService(repo);
    await expect(service.remove("doc-1", ALICE)).rejects.toMatchObject({
      errorCode: "WORKSPACE_INSTRUCTION_FORBIDDEN",
    });
    expect(repo.rows).toHaveLength(1);
  });
});

describe("WorkspaceInstructionService · resolveFor", () => {
  it("只解析 enabled=true 的文档，返回 text/block/contentHash 与计数", async () => {
    const repo = new InMemoryInstructionRepo();
    repo.rows = [
      row({ id: "on", content: "启用的规则", enabled: true }),
      row({
        id: "off",
        path: "other.md",
        content: "停用的规则",
        enabled: false,
      }),
    ];
    const resolution = await makeService(repo).resolveFor("user", "alice");
    expect(resolution.text).toContain("启用的规则");
    expect(resolution.text).not.toContain("停用的规则");
    expect(resolution.block.startsWith("## 工作区指令\n")).toBe(true);
    expect(resolution.contentHash).toBe(sha256Content(resolution.text));
    expect(resolution.included).toBe(1);
    expect(resolution.truncated).toBe(0);
  });

  it("无文档时 text/block 为空串、contentHash 为 null", async () => {
    const resolution = await makeService(
      new InMemoryInstructionRepo(),
    ).resolveFor("user", "alice");
    expect(resolution).toEqual({
      text: "",
      block: "",
      contentHash: null,
      included: 0,
      dropped: 0,
      truncated: 0,
    });
  });
});

describe("WorkspaceInstructionService · loadForSession", () => {
  it("用 requireById 取会话，按 createdBy/contextJson.projectId 合并 user→project", async () => {
    const repo = new InMemoryInstructionRepo();
    repo.rows = [
      row({
        id: "u",
        scopeType: "user",
        scopeId: "alice",
        content: "用户级规则",
      }),
      row({
        id: "p",
        scopeType: "project",
        scopeId: "p1",
        path: "AGENTS.md",
        content: "项目级规则",
      }),
      row({
        id: "other",
        scopeType: "project",
        scopeId: "p2",
        content: "别的项目规则",
      }),
      row({
        id: "bob",
        scopeType: "user",
        scopeId: "bob",
        content: "别人的规则",
      }),
      row({
        id: "off",
        scopeType: "user",
        scopeId: "alice",
        path: "off.md",
        content: "停用规则",
        enabled: false,
      }),
    ];
    const sessions = makeSessions({
      s1: {
        id: "s1",
        createdBy: "user:alice",
        contextJson: { projectId: "p1" },
      },
    });
    const result = await makeService(repo, sessions.service).loadForSession(
      "s1",
    );

    expect(sessions.requireById).toHaveBeenCalledWith("s1");
    expect(result.text.indexOf("用户级规则")).toBeLessThan(
      result.text.indexOf("项目级规则"),
    );
    expect(result.text).not.toContain("别的项目规则");
    expect(result.text).not.toContain("别人的规则");
    expect(result.text).not.toContain("停用规则");
    expect(result.scopes).toEqual([
      { scopeType: "user", scopeId: "alice" },
      { scopeType: "project", scopeId: "p1" },
    ]);
    expect(result.contentHash).toBe(sha256Content(result.text));
    expect(result.included).toBe(2);
  });

  it("没有项目上下文时只加载用户级；仍返回会话标识", async () => {
    const repo = new InMemoryInstructionRepo();
    repo.rows = [
      row({
        id: "u",
        scopeType: "user",
        scopeId: "alice",
        content: "用户级规则",
      }),
    ];
    const sessions = makeSessions({
      s1: { id: "s1", createdBy: "user:alice", contextJson: null },
    });
    const result = await makeService(repo, sessions.service).loadForSession(
      "s1",
    );
    expect(result.sessionId).toBe("s1");
    expect(result.scopes).toEqual([{ scopeType: "user", scopeId: "alice" }]);
    expect(result.documentIds).toEqual(["u"]);
  });
});
