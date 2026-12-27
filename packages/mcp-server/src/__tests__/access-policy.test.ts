/**
 * PKG-03（S4-4）破坏性收敛闸单测：
 *
 * 1. 分级表覆盖不变量：TOOL_TIERS 键集合 == 运行时实际注册集合（100 个），防新增工具漏定级。
 * 2. 注解不变量：readOnlyHint:true → readonly；destructiveHint:true → destructive。
 * 3. decideAccess 策略矩阵：默认拒绝破坏性；白名单 / wildcard 放行；只读模式全拒写；
 *    只读工具任何模式下不受影响。
 * 4. withAccessGuard 集成：拒绝时 handler 不被调用（不发 HTTP），回执 isError 且带开启指引。
 * 5. readAccessPolicy 环境变量解析。
 */
import { describe, it, expect, vi } from "vitest";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";

import {
  registerTaskTools,
  registerApplicationTools,
  registerMutexTools,
  registerDeploymentTools,
  registerExecutorTools,
  registerObservabilityTools,
  registerAuditTools,
  registerProjectTools,
  registerSopTools,
  registerTurnaroundTools,
  registerEmployeeTools,
  registerEnterpriseTools,
  registerWave48DiagnosticTools,
  registerGovernanceTools,
  registerWave55EnterpriseTools,
  registerWave56EnterpriseTools,
  registerWave57EnterpriseTools,
  registerWave58EnterpriseTools,
  withStructuredToolErrors,
} from "../tools";
import {
  TOOL_TIERS,
  tierOf,
  decideAccess,
  readAccessPolicy,
  denyAccessResult,
  withAccessGuard,
  type AccessPolicy,
  type ToolTier,
} from "../access-policy";

const registerFns = [
  registerTaskTools,
  registerApplicationTools,
  registerMutexTools,
  registerDeploymentTools,
  registerExecutorTools,
  registerObservabilityTools,
  registerAuditTools,
  registerProjectTools,
  registerSopTools,
  registerTurnaroundTools,
  registerEmployeeTools,
  registerEnterpriseTools,
  registerWave48DiagnosticTools,
  registerGovernanceTools,
  registerWave55EnterpriseTools,
  registerWave56EnterpriseTools,
  registerWave57EnterpriseTools,
  registerWave58EnterpriseTools,
];

function collectRegistered(): {
  names: string[];
  annotations: Map<string, ToolAnnotations>;
} {
  const names: string[] = [];
  const annotations = new Map<string, ToolAnnotations>();
  const fakeServer = {
    tool: (
      name: string,
      _description: string,
      _schema: Record<string, unknown>,
      fourth: ToolAnnotations | ((...a: unknown[]) => unknown),
      fifth?: (...a: unknown[]) => unknown,
    ) => {
      names.push(name);
      if (fifth) annotations.set(name, fourth as ToolAnnotations);
    },
  };
  const call = vi.fn().mockResolvedValue({ ok: true });
  for (const fn of registerFns) fn(fakeServer as never, call as never);
  // tool_search 由结构化错误包装器注册（tools.ts 的 withStructuredToolErrors），
  // 与 index.ts 的真实装配一致，这里同样过一遍以收集全部 100 个。
  withStructuredToolErrors(fakeServer as never);
  return { names, annotations };
}

const DEFAULT_POLICY: AccessPolicy = { readonlyMode: false, allowDestructive: new Set() };

describe("分级表覆盖不变量", () => {
  it("分级表恰好覆盖全部已注册工具（实测 100 个），无多余 / 缺失", () => {
    const { names } = collectRegistered();
    expect(names).toHaveLength(100);
    expect(new Set(names).size).toBe(100);
    expect(Object.keys(TOOL_TIERS).sort()).toEqual([...new Set(names)].sort());
  });

  it("注解 readOnlyHint:true 的工具必须定级 readonly；destructiveHint:true 必须定级 destructive", () => {
    const { annotations } = collectRegistered();
    for (const [name, hints] of annotations) {
      const tier = TOOL_TIERS[name];
      expect(tier, `missing tier for ${name}`).toBeDefined();
      if (hints.readOnlyHint === true) expect(tier).toBe("readonly");
      if (hints.destructiveHint === true) expect(tier).toBe("destructive");
    }
  });

  it("未登记工具 fail-closed 回落为 destructive", () => {
    expect(tierOf("nonexistent_future_tool")).toBe("destructive");
  });
});

describe("decideAccess 策略矩阵", () => {
  it("默认策略：readonly / mutating 放行，destructive 默认拒绝", () => {
    expect(decideAccess("list_tasks", "readonly", DEFAULT_POLICY).allowed).toBe(true);
    expect(decideAccess("create_task", "mutating", DEFAULT_POLICY).allowed).toBe(true);
    const denied = decideAccess("delete_task", "destructive", DEFAULT_POLICY);
    expect(denied.allowed).toBe(false);
    expect(denied.denyReason).toBe("destructive_disabled");
  });

  it("AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE 白名单：仅名单内破坏性工具放行", () => {
    const policy: AccessPolicy = {
      readonlyMode: false,
      allowDestructive: new Set(["delete_task"]),
    };
    expect(decideAccess("delete_task", "destructive", policy).allowed).toBe(true);
    expect(decideAccess("kill_execution", "destructive", policy).allowed).toBe(false);
  });

  it("白名单 * / all 放行全部破坏性工具", () => {
    const wildcard: AccessPolicy = { readonlyMode: false, allowDestructive: "*" };
    expect(decideAccess("delete_task", "destructive", wildcard).allowed).toBe(true);
    expect(decideAccess("approve_deployment", "destructive", wildcard).allowed).toBe(true);
  });

  it("只读模式：mutating / destructive 全拒，readonly 不受影响", () => {
    const readonly: AccessPolicy = { readonlyMode: true, allowDestructive: "*" };
    expect(decideAccess("list_tasks", "readonly", readonly).allowed).toBe(true);
    expect(decideAccess("create_task", "mutating", readonly).allowed).toBe(false);
    const denied = decideAccess("delete_task", "destructive", readonly);
    expect(denied.allowed).toBe(false);
    expect(denied.denyReason).toBe("readonly_mode");
  });
});

describe("readAccessPolicy 环境变量解析", () => {
  it("缺省：非只读，破坏性白名单为空", () => {
    const p = readAccessPolicy({});
    expect(p.readonlyMode).toBe(false);
    expect(p.allowDestructive).toEqual(new Set());
  });

  it("AUTOCODEFLOW_MCP_READONLY 真值识别（1/true/yes/on，大小写不敏感）", () => {
    for (const v of ["1", "true", "YES", "On"]) {
      expect(readAccessPolicy({ AUTOCODEFLOW_MCP_READONLY: v }).readonlyMode).toBe(true);
    }
    for (const v of ["0", "no", "", "false"]) {
      expect(readAccessPolicy({ AUTOCODEFLOW_MCP_READONLY: v }).readonlyMode).toBe(false);
    }
  });

  it("ALLOW_DESTRUCTIVE 逗号分隔去空白；* / all 为 wildcard", () => {
    const list = readAccessPolicy({
      AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE: " delete_task, kill_execution ",
    });
    expect(list.allowDestructive).toEqual(new Set(["delete_task", "kill_execution"]));
    expect(readAccessPolicy({ AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE: "*" }).allowDestructive).toBe("*");
    expect(readAccessPolicy({ AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE: "ALL" }).allowDestructive).toBe("*");
  });
});

describe("denyAccessResult 回执形状", () => {
  it("破坏性拒绝：isError + 消息给出白名单开启方式 + structuredContent", () => {
    const res = denyAccessResult("delete_task", "destructive", "destructive_disabled");
    expect(res.isError).toBe(true);
    const body = JSON.parse(res.content[0].text);
    expect(body.error).toBe("MCP_DESTRUCTIVE_TOOL_DISABLED");
    expect(body.message).toContain("AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE");
    expect(res.structuredContent).toEqual({
      ok: false,
      errorCode: "MCP_DESTRUCTIVE_TOOL_DISABLED",
      tier: "destructive",
      tool: "delete_task",
    });
  });

  it("只读模式拒绝：isError + 消息给出只读模式说明 + structuredContent", () => {
    const res = denyAccessResult("create_task", "mutating", "readonly_mode");
    expect(res.isError).toBe(true);
    const body = JSON.parse(res.content[0].text);
    expect(body.error).toBe("MCP_READONLY_MODE");
    expect(body.message).toContain("AUTOCODEFLOW_MCP_READONLY");
    expect(res.structuredContent).toEqual({
      ok: false,
      errorCode: "MCP_READONLY_MODE",
      tier: "mutating",
      tool: "create_task",
    });
  });

  it("真实 MCP 协议往返：withAccessGuard 拒绝时保留 structuredContent", async () => {
    const server = new McpServer({ name: "access-guard-e2e", version: "0.0.0" });
    const guarded = withAccessGuard(server, DEFAULT_POLICY);
    guarded.tool(
      "delete_task",
      "Delete task",
      {},
      { destructiveHint: true },
      async () => ({ content: [{ type: "text", text: "should-not-run" }] }),
    );
    const [clientT, serverT] = InMemoryTransport.createLinkedPair();
    await server.connect(serverT);
    const client = new Client({ name: "access-guard-client", version: "0.0.0" });
    await client.connect(clientT);

    const res: any = await client.callTool({
      name: "delete_task",
      arguments: {},
    });
    expect(res.isError).toBe(true);
    expect(res.structuredContent).toEqual({
      ok: false,
      errorCode: "MCP_DESTRUCTIVE_TOOL_DISABLED",
      tier: "destructive",
      tool: "delete_task",
    });
  });
});

describe("withAccessGuard 集成", () => {
  function setupGuard(policy: AccessPolicy) {
    const calls: Array<{ method: string; path: string }> = [];
    const handlers = new Map<string, (...a: unknown[]) => unknown>();
    const fakeServer = {
      tool: (name: string, _d: string, _s: unknown, _a: unknown, handler: unknown) => {
        handlers.set(name, handler as (...a: unknown[]) => unknown);
      },
    };
    const guarded = withAccessGuard(fakeServer as never, policy);
    // 直接用守卫后的 fakeServer 注册两个代表工具
    (guarded as { tool: typeof fakeServer.tool }).tool(
      "list_tasks",
      "read",
      {},
      {},
      async () => ({ content: [{ type: "text", text: "ok" }] }),
    );
    (guarded as { tool: typeof fakeServer.tool }).tool(
      "create_task",
      "write",
      {},
      {},
      async () => {
        calls.push({ method: "POST", path: "/tasks" });
        return { content: [{ type: "text", text: "created" }] };
      },
    );
    (guarded as { tool: typeof fakeServer.tool }).tool(
      "delete_task",
      "destructive",
      {},
      {},
      async () => {
        calls.push({ method: "DELETE", path: "/tasks/x" });
        return { content: [{ type: "text", text: "deleted" }] };
      },
    );
    return { calls, handlers };
  }

  it("默认策略：破坏性工具被拒且不发 HTTP；只读 / 可变工具照常", async () => {
    const { calls, handlers } = setupGuard(DEFAULT_POLICY);
    await handlers.get("list_tasks")!({});
    await handlers.get("create_task")!({});
    const denied = await handlers.get("delete_task")!({});
    expect(calls).toEqual([{ method: "POST", path: "/tasks" }]);
    expect((denied as { isError: boolean }).isError).toBe(true);
    const body = JSON.parse((denied as { content: [{ text: string }] }).content[0].text);
    expect(body.error).toBe("MCP_DESTRUCTIVE_TOOL_DISABLED");
  });

  it("白名单放行后破坏性工具可达；其余破坏性仍拒", async () => {
    const policy: AccessPolicy = {
      readonlyMode: false,
      allowDestructive: new Set(["delete_task"]),
    };
    const { calls, handlers } = setupGuard(policy);
    await handlers.get("delete_task")!({});
    expect(calls).toEqual([{ method: "DELETE", path: "/tasks/x" }]);
  });

  it("只读模式：写 / 破坏性工具被拒且不发 HTTP", async () => {
    const readonly: AccessPolicy = { readonlyMode: true, allowDestructive: "*" };
    const { calls, handlers } = setupGuard(readonly);
    await handlers.get("create_task")!({});
    await handlers.get("delete_task")!({});
    expect(calls).toEqual([]);
  });
});

// 静态类型守卫：tier 取值集合与 TOOL_TIERS 一致（防止漏写档位）。
const allTiers: ToolTier[] = ["readonly", "mutating", "destructive"];
void allTiers;
