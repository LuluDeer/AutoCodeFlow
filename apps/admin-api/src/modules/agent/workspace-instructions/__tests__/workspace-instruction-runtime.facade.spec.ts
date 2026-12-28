/**
 * Wave 45（W45-4）· 工作区指令运行时注入门面单测。
 */
import type { Repository } from "typeorm";

import type { AgentSessionService } from "../../runtime/agent-session.service";
import type { WorkspaceInstructionDoc } from "../entities/workspace-instruction-doc.entity";
import {
  clearWorkspaceInstructionRuntimePort,
  getWorkspaceInstructionRuntimePort,
  resolveInstructionPromptBlock,
  setWorkspaceInstructionRuntimePort,
  withWorkspaceInstructionPromptBlock,
} from "../workspace-instruction-runtime.facade";
import { WorkspaceInstructionService } from "../workspace-instruction.service";
import {
  WORKSPACE_INSTRUCTION_TRUNCATION_MARKER,
  buildInstructionPromptBlock,
  sha256Content,
} from "../workspace-instruction.util";
import { WorkspaceInstructionsModule } from "../workspace-instructions.module";

function makeDoc(
  overrides: Partial<WorkspaceInstructionDoc>,
): WorkspaceInstructionDoc {
  return {
    id: overrides.id ?? "doc-1",
    scopeType: overrides.scopeType ?? "project",
    scopeId: overrides.scopeId ?? "proj-1",
    path: overrides.path ?? "AGENTS.md",
    content: overrides.content ?? "规则正文",
    contentHash: sha256Content(overrides.content ?? "规则正文"),
    enabled: overrides.enabled ?? true,
    updatedBy: null,
    createdAt: new Date("2026-12-25T00:00:00.000Z"),
    updatedAt: new Date("2026-12-25T00:00:00.000Z"),
  };
}

describe("workspace-instruction-runtime.facade · 确定性拼接、截断与 fail-open", () => {
  afterEach(() => {
    setWorkspaceInstructionRuntimePort(null);
  });

  it("buildInstructionPromptBlock 按 user→project 与路径深度确定性拼接，返回 block / sha256 / matchedDocIds", () => {
    const docProjectDeep = makeDoc({
      id: "doc-p-deep",
      scopeType: "project",
      scopeId: "p1",
      path: "apps/api/AGENTS.md",
      content: "子包规则",
    });
    const docProjectRoot = makeDoc({
      id: "doc-p-root",
      scopeType: "project",
      scopeId: "p1",
      path: "AGENTS.md",
      content: "项目根规则",
    });
    const docUser = makeDoc({
      id: "doc-u-1",
      scopeType: "user",
      scopeId: "alice",
      path: "AGENTS.md",
      content: "个人偏好",
    });
    const docDisabled = makeDoc({
      id: "doc-disabled",
      scopeType: "project",
      scopeId: "p1",
      path: "DISABLED.md",
      content: "停用规则",
      enabled: false,
    });

    const a = buildInstructionPromptBlock([
      docProjectDeep,
      docDisabled,
      docProjectRoot,
      docUser,
    ]);
    const b = buildInstructionPromptBlock([
      docUser,
      docProjectRoot,
      docProjectDeep,
    ]);

    expect(a).toEqual(b);
    expect(a.block).not.toBeNull();
    expect(a.block?.startsWith("## 工作区指令\n\n")).toBe(true);
    expect(a.sha256).toBe(sha256Content(a.block!));
    expect(a.matchedDocIds).toEqual(["doc-u-1", "doc-p-root", "doc-p-deep"]);
    expect(a.block).not.toContain("停用规则");
    expect(a.block!.indexOf("个人偏好")).toBeLessThan(
      a.block!.indexOf("项目根规则"),
    );
    expect(a.block!.indexOf("项目根规则")).toBeLessThan(
      a.block!.indexOf("子包规则"),
    );
  });

  it("超长截断时仅纳入实际进入块内的 matchedDocIds，且总字节不超预算", () => {
    const docs = [
      makeDoc({
        id: "d1",
        scopeType: "user",
        scopeId: "alice",
        path: "a.md",
        content: "A".repeat(40),
      }),
      makeDoc({
        id: "d2",
        scopeType: "project",
        scopeId: "p1",
        path: "b.md",
        content: "中".repeat(200),
      }),
      makeDoc({
        id: "d3",
        scopeType: "project",
        scopeId: "p1",
        path: "c.md",
        content: "C".repeat(40),
      }),
    ];

    const res = buildInstructionPromptBlock(docs, { maxBytes: 180 });
    expect(res.block).not.toBeNull();
    expect(Buffer.byteLength(res.block!, "utf8")).toBeLessThanOrEqual(180);
    expect(res.block).toContain(WORKSPACE_INSTRUCTION_TRUNCATION_MARKER);
    expect(res.block).not.toContain("C".repeat(40));
    expect(res.matchedDocIds).toEqual(["d1", "d2"]);
    expect(res.sha256).toBe(sha256Content(res.block!));
  });

  it("WorkspaceInstructionService.resolveInstructionPromptBlock 直接消费 session（不查 session 表），DB 异常 fail-open", async () => {
    const rows = [
      makeDoc({
        id: "doc-proj",
        scopeType: "project",
        scopeId: "p-9",
        path: "AGENTS.md",
        content: "项目规范",
      }),
      makeDoc({
        id: "doc-user",
        scopeType: "user",
        scopeId: "alice",
        path: "USER.md",
        content: "用户规范",
      }),
    ];
    const find = jest.fn(
      async ({ where }: { where: Record<string, unknown> }) =>
        rows.filter(
          (r) =>
            r.scopeType === where.scopeType &&
            r.scopeId === where.scopeId &&
            r.enabled === where.enabled,
        ),
    );
    const requireById = jest.fn();
    const service = new WorkspaceInstructionService(
      { find } as unknown as Repository<WorkspaceInstructionDoc>,
      { requireById } as unknown as AgentSessionService,
    );

    const out = await service.resolveInstructionPromptBlock({
      createdBy: "user:alice",
      contextJson: { projectId: "p-9" },
    });

    expect(requireById).not.toHaveBeenCalled();
    expect(out.matchedDocIds).toEqual(["doc-user", "doc-proj"]);
    expect(out.block).toContain("用户规范");
    expect(out.block).toContain("项目规范");
    expect(out.sha256).toBe(sha256Content(out.block!));

    // DB 抛错严格 fail-open
    find.mockRejectedValueOnce(new Error("db down"));
    const degraded = await service.resolveInstructionPromptBlock({
      createdBy: "user:alice",
      contextJson: { projectId: "p-9" },
    });
    expect(degraded).toEqual({ block: null, sha256: null, matchedDocIds: [] });
  });

  it("模块初始化自动登记端口 → 单参 resolveInstructionPromptBlock(session) 生效，销毁后注销并 fail-open", async () => {
    const service = {
      resolveInstructionPromptBlock: jest.fn(async () => ({
        block: "## 工作区指令\n\n### AGENTS.md\n遵守发布冻结期",
        sha256: sha256Content("## 工作区指令\n\n### AGENTS.md\n遵守发布冻结期"),
        matchedDocIds: ["doc-42"],
      })),
    } as unknown as WorkspaceInstructionService;

    // 未登记端口前：fail-open
    expect(
      await resolveInstructionPromptBlock({ createdBy: "user:alice" }),
    ).toEqual({ block: null, sha256: null, matchedDocIds: [] });

    const mod = new WorkspaceInstructionsModule(service);
    mod.onModuleInit();
    expect(getWorkspaceInstructionRuntimePort()).toBe(service);

    const resolved = await resolveInstructionPromptBlock({
      createdBy: "user:alice",
      contextJson: { projectId: "p-1" },
    });
    expect(resolved.matchedDocIds).toEqual(["doc-42"]);
    expect(resolved.block).toContain("遵守发布冻结期");

    const combined = await withWorkspaceInstructionPromptBlock(
      { createdBy: "user:alice" },
      "系统基础提示",
    );
    expect(combined.content).toBe(
      "系统基础提示\n\n## 工作区指令\n\n### AGENTS.md\n遵守发布冻结期",
    );
    expect(combined.matchedDocIds).toEqual(["doc-42"]);

    mod.onModuleDestroy();
    expect(getWorkspaceInstructionRuntimePort()).toBeNull();
    expect(
      await resolveInstructionPromptBlock({ createdBy: "user:alice" }),
    ).toEqual({ block: null, sha256: null, matchedDocIds: [] });
  });

  it("端口抛错或 session 为空时门面严格 fail-open，绝不抛错", async () => {
    const onError = jest.fn(() => {
      throw new Error("observer failure");
    });
    const brokenPort = {
      resolveInstructionPromptBlock: jest.fn(async () => {
        throw new Error("boom");
      }),
    };
    setWorkspaceInstructionRuntimePort(brokenPort);

    await expect(
      resolveInstructionPromptBlock({ createdBy: "user:alice" }, { onError }),
    ).resolves.toEqual({ block: null, sha256: null, matchedDocIds: [] });
    expect(onError).toHaveBeenCalledTimes(1);

    await expect(resolveInstructionPromptBlock(null)).resolves.toEqual({
      block: null,
      sha256: null,
      matchedDocIds: [],
    });

    // clearWorkspaceInstructionRuntimePort 不会误清其他实例
    const otherPort = {
      resolveInstructionPromptBlock: jest.fn(async () => ({
        block: null,
        sha256: null,
        matchedDocIds: [],
      })),
    };
    clearWorkspaceInstructionRuntimePort(otherPort);
    expect(getWorkspaceInstructionRuntimePort()).toBe(brokenPort);
  });
});
