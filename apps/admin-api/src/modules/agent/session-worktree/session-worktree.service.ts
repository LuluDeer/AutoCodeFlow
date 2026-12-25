import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import { Inject, Injectable, Optional } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import type { Repository } from "typeorm";

import type { AuthUser } from "../../../common/interfaces/auth-user.interface";
import { AgentSessionService } from "../runtime/agent-session.service";
import { assertAgentSessionAccess } from "../runtime/agent-session-ownership";
import { AgentSessionWorktree } from "./entities/agent-session-worktree.entity";
import { sessionWorktreeError } from "./session-worktree.errors";
import {
  assertInsideRepo,
  buildSessionWorktreeBranch,
  buildSessionWorktreePath,
  buildWorktreeAddArgs,
  buildWorktreeRemoveArgs,
} from "./session-worktree.util";

export interface SessionWorktreeGitResult {
  stdout: string;
  stderr: string;
}

/** 可替换的 git 执行器：单测注入内存替身，生产默认走 execFile('git')。 */
export type SessionWorktreeGitRunner = (
  args: string[],
) => Promise<SessionWorktreeGitResult>;

export const SESSION_WORKTREE_GIT_RUNNER = Symbol(
  "SESSION_WORKTREE_GIT_RUNNER",
);

const execFileAsync = promisify(execFile);

/** 默认 runner：node:child_process.execFile promisify('git')。 */
export async function defaultSessionWorktreeGitRunner(
  args: string[],
): Promise<SessionWorktreeGitResult> {
  const result = await execFileAsync("git", args, {
    timeout: 60_000,
    maxBuffer: 4 * 1024 * 1024,
  });
  return {
    stdout: String(result.stdout ?? ""),
    stderr: String(result.stderr ?? ""),
  };
}

export interface CreateSessionWorktreeInput {
  repoPath: string;
  baseBranch?: string | null;
  baseCommit?: string | null;
}

function gitFailureDetail(error: unknown): string {
  if (error && typeof error === "object") {
    const stderr = (error as { stderr?: unknown }).stderr;
    if (typeof stderr === "string" && stderr.trim()) {
      return stderr.trim().slice(0, 500);
    }
    if (Buffer.isBuffer(stderr) && stderr.toString("utf8").trim()) {
      return stderr.toString("utf8").trim().slice(0, 500);
    }
  }
  if (error instanceof Error) return error.message.slice(0, 500);
  return String(error).slice(0, 500);
}

/**
 * Wave 20（w20-session-worktree）：会话隔离工作树服务。
 *
 * - `create`：会话归属 → （已有 active 直接返回，幂等）→ 校验仓库目录 →
 *   `git worktree add -b` → 落 `agent_session_worktrees` 行（state=active）。
 * - `remove`：`git worktree remove` 成功后用**条件写** `where state='active'`
 *   置 state='removed'（软删，不删行）；git 失败时零写入。
 * - `list` / `getActive`：按会话读；list 走会话归属。
 */
@Injectable()
export class AgentSessionWorktreeService {
  private readonly runGit: SessionWorktreeGitRunner;

  constructor(
    @InjectRepository(AgentSessionWorktree)
    private readonly worktrees: Repository<AgentSessionWorktree>,
    private readonly sessions: AgentSessionService,
    @Optional()
    @Inject(SESSION_WORKTREE_GIT_RUNNER)
    runGit?: SessionWorktreeGitRunner,
  ) {
    this.runGit = runGit ?? defaultSessionWorktreeGitRunner;
  }

  async create(
    sessionId: string,
    input: CreateSessionWorktreeInput,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionWorktree> {
    await this.assertSessionAccess(sessionId, viewer);

    const active = await this.getActive(sessionId);
    if (active) return active;

    const repoPath = this.requireRepoDirectory(input?.repoPath);
    const baseCommit = this.optionalField(input?.baseCommit, 64, "基线提交");
    const baseBranch = this.optionalField(input?.baseBranch, 255, "基线分支");
    const base = baseCommit ?? baseBranch ?? "HEAD";

    const worktreePath = buildSessionWorktreePath(repoPath, sessionId);
    assertInsideRepo(repoPath, worktreePath);
    const branch = buildSessionWorktreeBranch(sessionId);

    try {
      await this.runGit(
        buildWorktreeAddArgs(repoPath, worktreePath, branch, base),
      );
    } catch (error) {
      throw sessionWorktreeError("SESSION_WORKTREE_GIT_FAILED", {
        detail: gitFailureDetail(error),
      });
    }

    const row = this.worktrees.create({
      id: randomUUID(),
      sessionId,
      repoPath,
      worktreePath,
      branch,
      baseCommit,
      state: "active",
    });
    try {
      // adr-026-exempt: 新建记录的首次落库（插入新行），不存在读旧快照回写。
      return await this.worktrees.save(row);
    } catch (error) {
      // 落库失败：尽力清掉已经建出的工作树，避免留下无主目录。
      try {
        await this.runGit(buildWorktreeRemoveArgs(repoPath, worktreePath));
      } catch {
        // 清理失败不掩盖原始落库错误。
      }
      throw error;
    }
  }

  async remove(
    id: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionWorktree> {
    const row = await this.worktrees.findOne({ where: { id } });
    if (!row) {
      throw sessionWorktreeError("SESSION_WORKTREE_NOT_FOUND", {
        worktreeId: id,
      });
    }
    await this.assertSessionAccess(row.sessionId, viewer);
    if (row.state === "removed") return row;

    try {
      await this.runGit(
        buildWorktreeRemoveArgs(row.repoPath, row.worktreePath),
      );
    } catch (error) {
      throw sessionWorktreeError("SESSION_WORKTREE_GIT_FAILED", {
        detail: gitFailureDetail(error),
      });
    }

    // ADR-026：状态写必须条件化——只从 state='active' 翻到 removed。
    const result = await this.worktrees.update(
      { id, state: "active" },
      { state: "removed", updatedAt: new Date() },
    );
    if ((result?.affected ?? 0) !== 1) {
      const latest = await this.worktrees.findOne({ where: { id } });
      if (latest?.state === "removed") return latest;
      throw sessionWorktreeError("SESSION_WORKTREE_STATE_CONFLICT", {
        worktreeId: id,
      });
    }
    return (
      (await this.worktrees.findOne({ where: { id } })) ?? {
        ...row,
        state: "removed",
      }
    );
  }

  async list(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<AgentSessionWorktree[]> {
    await this.assertSessionAccess(sessionId, viewer);
    const rows = await this.worktrees.find({ where: { sessionId } });
    return [...rows].sort((a, b) => this.timeOf(b) - this.timeOf(a));
  }

  async getActive(sessionId: string): Promise<AgentSessionWorktree | null> {
    return this.worktrees.findOne({
      where: { sessionId, state: "active" },
    });
  }

  private async assertSessionAccess(
    sessionId: string,
    viewer?: AuthUser | null,
  ): Promise<void> {
    const session = await this.sessions.requireById(sessionId);
    assertAgentSessionAccess(viewer, session);
  }

  /** 校验 repoPath：绝对路径 + 真实目录 + 有 .git 标记。 */
  private requireRepoDirectory(raw: unknown): string {
    const repoPath = typeof raw === "string" ? raw.trim() : "";
    if (!repoPath) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_ARGUMENT", {
        detail: "仓库路径不能为空",
      });
    }
    if (repoPath.length > 1024) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_ARGUMENT", {
        detail: "仓库路径超过 1024 字",
      });
    }
    if (!path.isAbsolute(repoPath)) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_ARGUMENT", {
        detail: "仓库路径必须是绝对路径",
      });
    }
    let isDirectory = false;
    try {
      isDirectory = fs.statSync(repoPath).isDirectory();
    } catch {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_REPO", {
        reason: "目录不存在或不可读",
      });
    }
    if (!isDirectory) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_REPO", {
        reason: "不是目录",
      });
    }
    if (!fs.existsSync(path.join(repoPath, ".git"))) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_REPO", {
        reason: "不是有效的仓库目录（缺少 .git）",
      });
    }
    return path.resolve(repoPath);
  }

  private optionalField(
    value: string | null | undefined,
    maxLength: number,
    label: string,
  ): string | null {
    const text = typeof value === "string" ? value.trim() : "";
    if (!text) return null;
    if (text.length > maxLength) {
      throw sessionWorktreeError("SESSION_WORKTREE_INVALID_ARGUMENT", {
        detail: `${label}超过 ${maxLength} 字`,
      });
    }
    return text;
  }

  private timeOf(row: AgentSessionWorktree): number {
    return row.createdAt instanceof Date
      ? row.createdAt.getTime()
      : new Date(row.createdAt).getTime();
  }
}
