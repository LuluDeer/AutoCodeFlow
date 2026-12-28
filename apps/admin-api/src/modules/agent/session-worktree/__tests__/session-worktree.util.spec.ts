import * as path from "node:path";
import {
  assertInsideRepo,
  buildSessionWorktreeBranch,
  buildSessionWorktreePath,
  buildWorktreeAddArgs,
  buildWorktreeRemoveArgs,
  safeSessionPrefix,
} from "../session-worktree.util";

const SESSION_ID = "12345678-1234-4123-8123-123456789012";

describe("session-worktree.util · 路径与分支派生", () => {
  it("worktree path = <repoPath>/.agents/worktrees/<safe session 前缀>", () => {
    expect(buildSessionWorktreePath("/repo/app", SESSION_ID)).toBe(
      path.join("/repo/app", ".agents", "worktrees", "12345678"),
    );
  });

  it("branch = agent-session/<sessionId 前 8 位>", () => {
    expect(buildSessionWorktreeBranch(SESSION_ID)).toBe(
      "agent-session/12345678",
    );
  });

  it("safeSessionPrefix 清洗不安全字符并截前 8 位；空标识报参数错", () => {
    expect(safeSessionPrefix("  abcd-EF12-9999  ")).toBe(
      "abcd-EF1".slice(0, 8),
    );
    expect(safeSessionPrefix("../../etc/passwd")).toBe("etcpassw");
    expect(() => safeSessionPrefix("   ")).toThrow();
  });
});

describe("session-worktree.util · assertInsideRepo 路径逃逸防护", () => {
  it("接受仓库内的工作树路径", () => {
    expect(() =>
      assertInsideRepo("/repo/app", "/repo/app/.agents/worktrees/12345678"),
    ).not.toThrow();
  });

  it("拒绝 .. 逃逸、绝对路径、仓库自身与前缀混淆", () => {
    for (const bad of [
      "/repo/app/../outside",
      "/other/outside",
      "/repo/app",
      "/repo/app-other/.agents/worktrees/12345678",
      path.resolve("/repo/app", "../outside"),
    ]) {
      expect(() => assertInsideRepo("/repo/app", bad)).toThrow();
    }
  });

  it("逃逸错误带 SESSION_WORKTREE_PATH_ESCAPE 码", () => {
    try {
      assertInsideRepo("/repo/app", "/other/x");
      throw new Error("expected to throw");
    } catch (error) {
      expect((error as { errorCode?: string }).errorCode).toBe(
        "SESSION_WORKTREE_PATH_ESCAPE",
      );
    }
  });
});

describe("session-worktree.util · git 参数 builder", () => {
  it("buildWorktreeAddArgs 无 base 时末尾用 HEAD", () => {
    expect(
      buildWorktreeAddArgs(
        "/repo/app",
        "/repo/app/.agents/worktrees/12345678",
        "agent-session/12345678",
      ),
    ).toEqual([
      "-C",
      "/repo/app",
      "worktree",
      "add",
      "-b",
      "agent-session/12345678",
      "/repo/app/.agents/worktrees/12345678",
      "HEAD",
    ]);
  });

  it("buildWorktreeAddArgs 带 base 时用 base 替换 HEAD", () => {
    const args = buildWorktreeAddArgs(
      "/repo",
      "/repo/wt",
      "agent-session/x",
      "main",
    );
    expect(args[args.length - 1]).toBe("main");
    expect(args).toEqual([
      "-C",
      "/repo",
      "worktree",
      "add",
      "-b",
      "agent-session/x",
      "/repo/wt",
      "main",
    ]);
  });

  it("buildWorktreeRemoveArgs 拼 -C repo worktree remove path", () => {
    expect(buildWorktreeRemoveArgs("/repo/app", "/repo/app/wt")).toEqual([
      "-C",
      "/repo/app",
      "worktree",
      "remove",
      "/repo/app/wt",
    ]);
  });
});
