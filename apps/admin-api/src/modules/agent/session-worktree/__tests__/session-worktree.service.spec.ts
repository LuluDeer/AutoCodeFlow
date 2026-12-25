/**
 * Wave 20（w20-session-worktree）· AgentSessionWorktreeService 单测
 * （内存 Repository 替身 + 可替换 runner，不连 PG / 不跑真 git）。
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { Repository } from "typeorm";

import { AppError } from "../../../../common/errors/app-error";
import type { AuthUser } from "../../../../common/interfaces/auth-user.interface";
import { UserRole } from "../../../users/entities/user.entity";
import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { AgentSessionWorktree } from "../entities/agent-session-worktree.entity";
import {
  AgentSessionWorktreeService,
  type SessionWorktreeGitRunner,
} from "../session-worktree.service";

const SESSION_ID = "12345678-1234-4123-8123-123456789012";
const OTHER_SESSION_ID = "abcdef12-1234-4123-8123-123456789012";
const WORKTREE_ID = "11111111-1111-4111-8111-111111111111";

const ALICE: AuthUser = {
  id: 11,
  username: "alice",
  email: "alice@example.com",
  role: UserRole.USER,
  isActive: true,
};
const BOB: AuthUser = {
  id: 12,
  username: "bob",
  email: "bob@example.com",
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

class InMemoryWorktreeRepository {
  rows: AgentSessionWorktree[] = [];
  saves = 0;
  updates: Array<{
    criteria: Record<string, unknown>;
    patch: Record<string, unknown>;
  }> = [];

  create(input: Partial<AgentSessionWorktree>): AgentSessionWorktree {
    return {
      id: input.id ?? `wt-${this.rows.length + 1}`,
      sessionId: input.sessionId ?? "",
      repoPath: input.repoPath ?? "",
      worktreePath: input.worktreePath ?? "",
      branch: input.branch ?? "",
      baseCommit: input.baseCommit ?? null,
      state: input.state ?? "active",
      createdAt: input.createdAt ?? new Date("2026-12-25T00:00:00.000Z"),
      updatedAt: input.updatedAt ?? new Date("2026-12-25T00:00:00.000Z"),
    } as AgentSessionWorktree;
  }

  async save(row: AgentSessionWorktree): Promise<AgentSessionWorktree> {
    this.saves += 1;
    const index = this.rows.findIndex((r) => r.id === row.id);
    const copy = { ...row };
    if (index >= 0) this.rows[index] = copy;
    else this.rows.push(copy);
    return { ...copy };
  }

  async findOne(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionWorktree | null> {
    const where = options?.where ?? {};
    return (
      this.rows.find((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      ) ?? null
    );
  }

  async find(options: {
    where?: Record<string, unknown>;
  }): Promise<AgentSessionWorktree[]> {
    const where = options?.where ?? {};
    return this.rows
      .filter((row) =>
        Object.entries(where).every(
          ([key, value]) =>
            (row as unknown as Record<string, unknown>)[key] === value,
        ),
      )
      .map((row) => ({ ...row }));
  }

  async update(
    criteria: Record<string, unknown>,
    patch: Record<string, unknown>,
  ): Promise<{ affected: number }> {
    this.updates.push({ criteria, patch });
    let affected = 0;
    this.rows = this.rows.map((row) => {
      const match = Object.entries(criteria).every(
        ([key, value]) =>
          (row as unknown as Record<string, unknown>)[key] === value,
      );
      if (!match) return row;
      affected += 1;
      return { ...row, ...patch } as AgentSessionWorktree;
    });
    return { affected };
  }
}

function makeSessions() {
  const known = new Map<string, { id: string; createdBy: string | null }>([
    [SESSION_ID, { id: SESSION_ID, createdBy: "user:alice" }],
    [OTHER_SESSION_ID, { id: OTHER_SESSION_ID, createdBy: "user:bob" }],
  ]);
  const requireById = jest.fn(
    async (id: string): Promise<{ id: string; createdBy: string | null }> => {
      const row = known.get(id);
      if (!row)
        throw new AppError("AGENT_SESSION_NOT_FOUND", { sessionId: id });
      return row;
    },
  );
  return { requireById } as unknown as AgentSessionService;
}

function makeRow(
  overrides: Partial<AgentSessionWorktree> = {},
): AgentSessionWorktree {
  return {
    id: WORKTREE_ID,
    sessionId: SESSION_ID,
    repoPath: "/repo/app",
    worktreePath: "/repo/app/.agents/worktrees/12345678",
    branch: "agent-session/12345678",
    baseCommit: null,
    state: "active",
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
    ...overrides,
  } as AgentSessionWorktree;
}

function makeService(
  repo: InMemoryWorktreeRepository,
  runGit: jest.Mock,
): AgentSessionWorktreeService {
  return new AgentSessionWorktreeService(
    repo as unknown as Repository<AgentSessionWorktree>,
    makeSessions(),
    runGit as unknown as SessionWorktreeGitRunner,
  );
}

describe("AgentSessionWorktreeService · create", () => {
  let repoDir: string;

  beforeEach(() => {
    repoDir = fs.mkdtempSync(path.join(os.tmpdir(), "session-worktree-"));
    fs.mkdirSync(path.join(repoDir, ".git"));
  });

  afterEach(() => {
    fs.rmSync(repoDir, { recursive: true, force: true });
  });

  it("create 调 runner 的 worktree add 并落 state=active 的 record", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const row = await service.create(SESSION_ID, { repoPath: repoDir }, ALICE);

    const expectedPath = path.join(repoDir, ".agents", "worktrees", "12345678");
    expect(runGit).toHaveBeenCalledTimes(1);
    expect(runGit).toHaveBeenCalledWith([
      "-C",
      repoDir,
      "worktree",
      "add",
      "-b",
      "agent-session/12345678",
      expectedPath,
      "HEAD",
    ]);
    expect(repo.rows).toHaveLength(1);
    expect(row.state).toBe("active");
    expect(row.sessionId).toBe(SESSION_ID);
    expect(row.repoPath).toBe(repoDir);
    expect(row.worktreePath).toBe(expectedPath);
    expect(row.branch).toBe("agent-session/12345678");
    expect(row.baseCommit).toBeNull();
  });

  it("create 支持 baseCommit 并原样进 argv / 落列", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async (_args: string[]) => ({
      stdout: "",
      stderr: "",
    }));
    const service = makeService(repo, runGit);

    const row = await service.create(
      SESSION_ID,
      { repoPath: repoDir, baseCommit: "abc1234deadbeef" },
      ALICE,
    );

    const args = runGit.mock.calls[0][0];
    expect(args[args.length - 1]).toBe("abc1234deadbeef");
    expect(row.baseCommit).toBe("abc1234deadbeef");
  });

  it("create 支持 baseBranch：argv 用分支名，baseCommit 列为空", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async (_args: string[]) => ({
      stdout: "",
      stderr: "",
    }));
    const service = makeService(repo, runGit);

    const row = await service.create(
      SESSION_ID,
      { repoPath: repoDir, baseBranch: "origin/main" },
      ALICE,
    );

    const args = runGit.mock.calls[0][0];
    expect(args[args.length - 1]).toBe("origin/main");
    expect(row.baseCommit).toBeNull();
  });

  it("已有 active 时幂等返回已有，不调 runner 也不新增 record", async () => {
    const repo = new InMemoryWorktreeRepository();
    const existing = makeRow({ repoPath: repoDir });
    repo.rows.push(existing);
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const row = await service.create(SESSION_ID, { repoPath: repoDir }, ALICE);

    expect(row.id).toBe(existing.id);
    expect(row.state).toBe("active");
    expect(runGit).not.toHaveBeenCalled();
    expect(repo.rows).toHaveLength(1);
    expect(repo.saves).toBe(0);
  });

  it("repoPath 不是真实目录 / 没有 .git → INVALID_REPO，且不调 runner、不落库", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    await expect(
      service.create(
        SESSION_ID,
        { repoPath: path.join(repoDir, "nope") },
        ALICE,
      ),
    ).rejects.toMatchObject({ errorCode: "SESSION_WORKTREE_INVALID_REPO" });

    const noGit = fs.mkdtempSync(path.join(os.tmpdir(), "no-git-"));
    try {
      await expect(
        service.create(SESSION_ID, { repoPath: noGit }, ALICE),
      ).rejects.toMatchObject({ errorCode: "SESSION_WORKTREE_INVALID_REPO" });
    } finally {
      fs.rmSync(noGit, { recursive: true, force: true });
    }

    expect(runGit).not.toHaveBeenCalled();
    expect(repo.rows).toHaveLength(0);
  });

  it("runner 抛异常 → SESSION_WORKTREE_GIT_FAILED，且不写 record / 不写 state", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async () => {
      throw Object.assign(new Error("fatal"), { stderr: "fatal: exists" });
    });
    const service = makeService(repo, runGit);

    await expect(
      service.create(SESSION_ID, { repoPath: repoDir }, ALICE),
    ).rejects.toMatchObject({ errorCode: "SESSION_WORKTREE_GIT_FAILED" });

    expect(repo.rows).toHaveLength(0);
    expect(repo.saves).toBe(0);
    expect(repo.updates).toHaveLength(0);
  });

  it("越权（非本人 USER）→ AGENT_SESSION_NOT_FOUND，runner 不调、零写入", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    await expect(
      service.create(SESSION_ID, { repoPath: repoDir }, BOB),
    ).rejects.toMatchObject({ errorCode: "AGENT_SESSION_NOT_FOUND" });
    expect(runGit).not.toHaveBeenCalled();
    expect(repo.rows).toHaveLength(0);
  });

  it("ADMIN 可跨会话创建", async () => {
    const repo = new InMemoryWorktreeRepository();
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const row = await service.create(SESSION_ID, { repoPath: repoDir }, ADMIN);
    expect(row.state).toBe("active");
  });
});

describe("AgentSessionWorktreeService · remove / list / getActive", () => {
  it("remove 调 worktree remove 并把 state 置 removed（软删，不删行，条件写带 state=active）", async () => {
    const repo = new InMemoryWorktreeRepository();
    const row = makeRow();
    repo.rows.push(row);
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const result = await service.remove(row.id, ALICE);

    expect(runGit).toHaveBeenCalledWith([
      "-C",
      row.repoPath,
      "worktree",
      "remove",
      row.worktreePath,
    ]);
    expect(result.state).toBe("removed");
    expect(repo.rows).toHaveLength(1);
    expect(repo.rows[0].state).toBe("removed");
    expect(repo.updates[0].criteria).toEqual({ id: row.id, state: "active" });
  });

  it("remove 的 git 异常 → GIT_FAILED，state 仍 active 且零 update", async () => {
    const repo = new InMemoryWorktreeRepository();
    repo.rows.push(makeRow());
    const runGit = jest.fn(async () => {
      throw new Error("remove failed");
    });
    const service = makeService(repo, runGit);

    await expect(service.remove(WORKTREE_ID, ALICE)).rejects.toMatchObject({
      errorCode: "SESSION_WORKTREE_GIT_FAILED",
    });
    expect(repo.rows[0].state).toBe("active");
    expect(repo.updates).toHaveLength(0);
  });

  it("remove 不存在 → SESSION_WORKTREE_NOT_FOUND", async () => {
    const repo = new InMemoryWorktreeRepository();
    const service = makeService(
      repo,
      jest.fn(async () => ({ stdout: "", stderr: "" })),
    );
    await expect(service.remove(WORKTREE_ID, ALICE)).rejects.toMatchObject({
      errorCode: "SESSION_WORKTREE_NOT_FOUND",
    });
  });

  it("remove 越权 → AGENT_SESSION_NOT_FOUND，不调 runner，state 不变", async () => {
    const repo = new InMemoryWorktreeRepository();
    repo.rows.push(makeRow());
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    await expect(service.remove(WORKTREE_ID, BOB)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    expect(runGit).not.toHaveBeenCalled();
    expect(repo.rows[0].state).toBe("active");
  });

  it("remove 已 removed 幂等返回，不调 runner；条件写 affected=0 → STATE_CONFLICT", async () => {
    const repo = new InMemoryWorktreeRepository();
    repo.rows.push(makeRow({ state: "removed" }));
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const already = await service.remove(WORKTREE_ID, ALICE);
    expect(already.state).toBe("removed");
    expect(runGit).not.toHaveBeenCalled();

    const repo2 = new InMemoryWorktreeRepository();
    repo2.rows.push(makeRow());
    const service2 = makeService(
      repo2,
      jest.fn(async () => ({ stdout: "", stderr: "" })),
    );
    repo2.update = async () => ({ affected: 0 });
    await expect(service2.remove(WORKTREE_ID, ALICE)).rejects.toMatchObject({
      errorCode: "SESSION_WORKTREE_STATE_CONFLICT",
    });
  });

  it("list 只返回该会话（倒序）且要过归属；getActive 只回 active", async () => {
    const repo = new InMemoryWorktreeRepository();
    repo.rows.push(
      makeRow({
        id: "id-old",
        state: "removed",
        createdAt: new Date("2026-12-24T00:00:00.000Z"),
      }),
      makeRow({
        id: "id-new",
        createdAt: new Date("2026-12-25T00:00:00.000Z"),
      }),
      makeRow({
        id: "id-removed",
        state: "removed",
        createdAt: new Date("2026-12-26T00:00:00.000Z"),
      }),
      makeRow({ id: "id-other", sessionId: OTHER_SESSION_ID }),
    );
    const runGit = jest.fn(async () => ({ stdout: "", stderr: "" }));
    const service = makeService(repo, runGit);

    const listed = await service.list(SESSION_ID, ALICE);
    expect(listed.map((r) => r.id)).toEqual(["id-removed", "id-new", "id-old"]);
    expect((await service.getActive(SESSION_ID))?.id).toBe("id-new");
    await expect(service.list(SESSION_ID, BOB)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
    await expect(service.list(OTHER_SESSION_ID, ALICE)).rejects.toMatchObject({
      errorCode: "AGENT_SESSION_NOT_FOUND",
    });
  });
});
