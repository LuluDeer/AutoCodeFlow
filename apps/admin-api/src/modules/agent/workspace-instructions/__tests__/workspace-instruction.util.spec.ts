/**
 * Wave 21（w21-workspace-instructions）· 工作区指令纯函数单测。
 */
import {
  WORKSPACE_INSTRUCTION_MAX_BYTES,
  WORKSPACE_INSTRUCTION_TRUNCATION_MARKER,
  buildWorkspaceInstructionBlock,
  resolveWorkspaceInstructions,
  sha256Content,
  truncateUtf8ToBytes,
  workspaceInstructionScopesForSession,
} from "../workspace-instruction.util";

describe("workspace-instruction.util · sha256Content", () => {
  it("返回标准 sha256 小写 hex，内容不同则摘要不同", () => {
    expect(sha256Content("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
    expect(sha256Content("abc")).toHaveLength(64);
    expect(sha256Content("abc")).not.toBe(sha256Content("abd"));
    expect(sha256Content("")).toBe(sha256Content(""));
  });
});

describe("resolveWorkspaceInstructions · 级联顺序", () => {
  it("user 级指令永远排在 project 级之前（与入参顺序无关）", () => {
    const result = resolveWorkspaceInstructions([
      {
        scopeType: "project",
        scopeId: "p1",
        path: "AGENTS.md",
        content: "项目级规则",
      },
      {
        scopeType: "user",
        scopeId: "alice",
        path: "AGENTS.md",
        content: "用户级规则",
      },
    ]);

    expect(result.included).toBe(2);
    expect(result.dropped).toBe(0);
    expect(result.truncated).toBe(0);
    expect(result.text.indexOf("用户级规则")).toBeLessThan(
      result.text.indexOf("项目级规则"),
    );
  });

  it("同作用域内路径浅的（宽）在前，深的（窄）在后", () => {
    const result = resolveWorkspaceInstructions([
      {
        scopeType: "project",
        scopeId: "p1",
        path: "packages/AGENTS.md",
        content: "深层规则",
      },
      {
        scopeType: "project",
        scopeId: "p1",
        path: "AGENTS.md",
        content: "根层规则",
      },
    ]);

    expect(result.text.indexOf("根层规则")).toBeLessThan(
      result.text.indexOf("深层规则"),
    );
  });
});

describe("resolveWorkspaceInstructions · 同内容去重", () => {
  it("完全相同内容只保留最先出现的一份，并计入 dropped", () => {
    const same = "同一条规则";
    const result = resolveWorkspaceInstructions([
      { scopeType: "user", scopeId: "alice", path: "a.md", content: same },
      { scopeType: "project", scopeId: "p1", path: "b.md", content: same },
      {
        scopeType: "project",
        scopeId: "p1",
        path: "c.md",
        content: "另一条规则",
      },
    ]);

    expect(result.text.split(same).length - 1).toBe(1);
    expect(result.included).toBe(2);
    expect(result.dropped).toBe(1);
    expect(result.text).not.toContain("### b.md");
  });

  it("只有空白差异不算完全相同，两份都保留", () => {
    const result = resolveWorkspaceInstructions([
      { scopeType: "user", scopeId: "alice", path: "a.md", content: "规则" },
      { scopeType: "user", scopeId: "alice", path: "b.md", content: "规则 " },
    ]);
    expect(result.included).toBe(2);
    expect(result.dropped).toBe(0);
  });
});

describe("resolveWorkspaceInstructions · 预算逐层裁剪", () => {
  it("先收满前一条；第一条放不下时裁剪并带标记，后面的整条 dropped", () => {
    const docs = [
      {
        scopeType: "user",
        scopeId: "u",
        path: "a.md",
        content: "A".repeat(40),
      },
      {
        scopeType: "user",
        scopeId: "u",
        path: "b.md",
        content: "B".repeat(200),
      },
      {
        scopeType: "user",
        scopeId: "u",
        path: "c.md",
        content: "C".repeat(40),
      },
    ];
    const result = resolveWorkspaceInstructions(docs, { maxBytes: 160 });

    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(160);
    expect(result.text).toContain("A".repeat(40));
    expect(result.text).toContain(WORKSPACE_INSTRUCTION_TRUNCATION_MARKER);
    expect(result.text).not.toContain("C".repeat(40));
    expect(result.included).toBe(2);
    expect(result.truncated).toBe(1);
    expect(result.dropped).toBe(1);
  });

  it("默认预算为 64KB，整段 text 的字节数不超 maxBytes", () => {
    const result = resolveWorkspaceInstructions([
      {
        scopeType: "user",
        scopeId: "u",
        path: "big.md",
        content: "字".repeat(40000),
      },
    ]);
    expect(WORKSPACE_INSTRUCTION_MAX_BYTES).toBe(65536);
    expect(Buffer.byteLength(result.text, "utf8")).toBeLessThanOrEqual(
      WORKSPACE_INSTRUCTION_MAX_BYTES,
    );
    expect(result.truncated).toBe(1);
  });

  it("预算为 0 时全部 dropped、text 为空", () => {
    const result = resolveWorkspaceInstructions(
      [{ scopeType: "user", scopeId: "u", path: "a.md", content: "规则" }],
      { maxBytes: 0 },
    );
    expect(result).toEqual({ text: "", included: 0, dropped: 1, truncated: 0 });
  });

  it("停用的文档不参与解析，也不计 dropped", () => {
    const result = resolveWorkspaceInstructions([
      {
        scopeType: "user",
        scopeId: "u",
        path: "a.md",
        content: "启用的",
        enabled: true,
      },
      {
        scopeType: "user",
        scopeId: "u",
        path: "b.md",
        content: "停用的",
        enabled: false,
      },
    ]);
    expect(result.text).toContain("启用的");
    expect(result.text).not.toContain("停用的");
    expect(result.included).toBe(1);
    expect(result.dropped).toBe(0);
  });

  it("truncateUtf8ToBytes 不切坏多字节字符", () => {
    expect(truncateUtf8ToBytes("中文字", 4)).toBe("中");
    expect(truncateUtf8ToBytes("abc", 99)).toBe("abc");
    expect(truncateUtf8ToBytes("中文字", 0)).toBe("");
  });
});

describe("buildWorkspaceInstructionBlock", () => {
  it("生成以 ## 工作区指令 开头的文本段并包含指令正文", () => {
    const block = buildWorkspaceInstructionBlock([
      {
        scopeType: "user",
        scopeId: "alice",
        path: "AGENTS.md",
        content: "记得写测试",
      },
    ]);
    expect(block.startsWith("## 工作区指令\n")).toBe(true);
    expect(block).toContain("记得写测试");
    expect(Buffer.byteLength(block, "utf8")).toBeLessThanOrEqual(65536);
  });

  it("没有文档时返回空串，不注入空段", () => {
    expect(buildWorkspaceInstructionBlock([])).toBe("");
    expect(buildWorkspaceInstructionBlock(null)).toBe("");
  });
});

describe("workspaceInstructionScopesForSession", () => {
  it("从 createdBy 取用户级、从 contextJson.projectId 取项目级，用户在前", () => {
    expect(
      workspaceInstructionScopesForSession({
        createdBy: "user:alice",
        contextJson: { projectId: "p1" },
      }),
    ).toEqual([
      { scopeType: "user", scopeId: "alice" },
      { scopeType: "project", scopeId: "p1" },
    ]);
  });

  it("没有项目上下文时只有用户级；system 前缀不猜成用户", () => {
    expect(
      workspaceInstructionScopesForSession({ createdBy: "user:7" }),
    ).toEqual([{ scopeType: "user", scopeId: "7" }]);
    expect(
      workspaceInstructionScopesForSession({
        createdBy: "system:employee_trigger",
        contextJson: { projectId: "p2" },
      }),
    ).toEqual([{ scopeType: "project", scopeId: "p2" }]);
  });

  it("兼容 contextJson.scope 的 project:<id> 与对象形态", () => {
    expect(
      workspaceInstructionScopesForSession({
        createdBy: "user:alice",
        contextJson: { scope: "project:p3" },
      }),
    ).toContainEqual({ scopeType: "project", scopeId: "p3" });
    expect(
      workspaceInstructionScopesForSession({
        contextJson: { scope: { type: "project", id: "p4" } },
      }),
    ).toContainEqual({ scopeType: "project", scopeId: "p4" });
  });
});
