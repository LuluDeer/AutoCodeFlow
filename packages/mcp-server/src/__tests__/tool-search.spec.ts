/**
 * N27 — ToolSearch 纯函数契约测试。
 *
 * 覆盖：关键词命中/不命中、tags 过滤、limit 截断（含默认 10 / 上限 50）、
 * 稳定排序（score 降序 → 名称字典序）、空 query 默认前 N、纯函数不改动入参，
 * 以及 `tools.ts` 的 re-export 接线（56 工具面本身由 test:mcp-tool-surface 守）。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { searchTools, type ToolDefinition } from "../tool-search";
import {
  registerApplicationTools,
  registerAuditTools,
  registerDeploymentTools,
  registerExecutorTools,
  registerMutexTools,
  registerObservabilityTools,
  registerProjectTools,
  registerSopTools,
  registerTaskTools,
  registerEmployeeTools,
  registerEnterpriseTools,
  registerWave48DiagnosticTools,
  registerGovernanceTools,
  registerWave55EnterpriseTools,
  registerWave56EnterpriseTools,
  registerWave57EnterpriseTools,
  registerWave58EnterpriseTools,
  registerTurnaroundTools,
  searchTools as reExported,
  withStructuredToolErrors,
} from "../tools";
import { TOOL_TIERS } from "../access-policy";

const TOOLS: ToolDefinition[] = [
  { name: "get_task", description: "Get one task by id", tags: ["read", "task"] },
  { name: "list_tasks", description: "List all tasks", tags: ["read", "task"] },
  { name: "delete_task", description: "Delete a task", tags: ["write", "task"] },
  { name: "deploy_application", description: "Deploy an application", tags: ["write", "deploy"] },
  { name: "list_applications", description: "List all registered applications", tags: ["read", "app"] },
  { name: "get_execution", description: "Get execution detail", tags: ["read", "exec"] },
  { name: "get_execution_stats", description: "Execution statistics", tags: ["read", "exec"] },
  { name: "stop_deployment", description: "Stop a running deployment", tags: ["write", "deploy"] },
];

const names = (tools: ToolDefinition[]): string[] => tools.map((t) => t.name);

describe("searchTools — 关键词", () => {
  it("大小写不敏感，名称与描述都能命中；单复数归一（task ↔ tasks）", () => {
    expect(names(searchTools({ keyword: "TASK" }, TOOLS))).toEqual([
      "delete_task",
      "get_task",
      "list_tasks",
    ]);
  });

  it("只命中描述的关键词也能找到工具", () => {
    expect(names(searchTools({ keyword: "statistics" }, TOOLS))).toEqual([
      "get_execution_stats",
    ]);
  });

  it("完全不相关的关键词返回空数组", () => {
    expect(searchTools({ keyword: "quantum-entanglement" }, TOOLS)).toEqual([]);
  });

  it("多 token 查询按命中 token 数计分（execution stats）", () => {
    expect(names(searchTools({ keyword: "execution stats" }, TOOLS))).toEqual([
      "get_execution_stats",
      "get_execution",
    ]);
  });
});

describe("searchTools — tags 过滤", () => {
  it("命中任一请求 tag（OR），并按名称字典序返回", () => {
    expect(names(searchTools({ tags: ["deploy"] }, TOOLS))).toEqual([
      "deploy_application",
      "stop_deployment",
    ]);
  });

  it("tag 大小写不敏感，且与关键词叠加为 AND", () => {
    expect(names(searchTools({ keyword: "task", tags: ["WRITE"] }, TOOLS))).toEqual([
      "delete_task",
    ]);
  });

  it("不存在的 tag 返回空", () => {
    expect(searchTools({ tags: ["no-such-tag"] }, TOOLS)).toEqual([]);
  });
});

describe("searchTools — limit 与排序", () => {
  const many: ToolDefinition[] = Array.from({ length: 60 }, (_, i) => ({
    name: `tool_${String(i).padStart(2, "0")}`,
    description: "generic utility tool",
  }));

  it("缺省 limit = 10，空 query 返回按名称排序的默认前 N", () => {
    expect(names(searchTools({}, many))).toEqual(
      Array.from({ length: 10 }, (_, i) => `tool_${String(i).padStart(2, "0")}`),
    );
  });

  it("显式 limit 截断到指定数量", () => {
    expect(searchTools({ limit: 3 }, many)).toHaveLength(3);
  });

  it("limit 上限 50", () => {
    expect(searchTools({ limit: 100 }, many)).toHaveLength(50);
  });

  it("limit <= 0 返回空；非法 limit 回落缺省 10", () => {
    expect(searchTools({ limit: 0 }, many)).toEqual([]);
    expect(searchTools({ limit: Number.NaN }, many)).toHaveLength(10);
  });

  it("同分时按名称字典序稳定排序（不用 localeCompare）", () => {
    const tied: ToolDefinition[] = [
      { name: "z_alpha", description: "list" },
      { name: "a_alpha", description: "list" },
      { name: "m_alpha", description: "list" },
    ];
    expect(names(searchTools({ keyword: "list" }, tied))).toEqual([
      "a_alpha",
      "m_alpha",
      "z_alpha",
    ]);
  });

  it("命中数优先、同分再按名称", () => {
    const mixed: ToolDefinition[] = [
      { name: "a_simple", description: "list" },
      { name: "z_simple", description: "list" },
      { name: "m_best", description: "list tasks" },
    ];
    expect(names(searchTools({ keyword: "list tasks" }, mixed))).toEqual([
      "m_best",
      "a_simple",
      "z_simple",
    ]);
  });
});

describe("searchTools — 纯函数与接线", () => {
  it("不修改入参，返回新数组；冻结输入也能正常工作", () => {
    const snapshot = TOOLS.map((t) => ({ ...t, tags: [...(t.tags ?? [])] }));
    const frozen = Object.freeze(TOOLS.map((t) => Object.freeze({ ...t })));
    const result = searchTools({ keyword: "task" }, frozen);
    expect(result).not.toBe(frozen);
    expect(TOOLS).toEqual(snapshot);
    result.pop();
    expect(TOOLS).toHaveLength(snapshot.length);
  });

  it("tools.ts 的 re-export 指向同一实现（注册块单独校验）", () => {
    expect(reExported).toBe(searchTools);
    expect(reExported({ keyword: "task" }, TOOLS)).toEqual(
      searchTools({ keyword: "task" }, TOOLS),
    );
  });
});

describe("tool_search — MCP 注册", () => {
  type RegisteredLike = {
    description?: string;
    annotations?: { readOnlyHint?: boolean };
  };
  type ToolHandler = (args: Record<string, unknown>) => Promise<{
    content: Array<{ type: string; text: string }>;
  }>;
  type CapturedTool = {
    name: string;
    description: string;
    schema: Record<string, unknown>;
    annotations?: RegisteredLike["annotations"];
    handler: ToolHandler;
  };

  function setupRegistered() {
    const registered = new Map<string, CapturedTool>();
    const server = {
      _registeredTools: {} as Record<string, RegisteredLike>,
      tool: (
        name: string,
        description: string,
        schema: Record<string, unknown>,
        fourth: unknown,
        fifth?: unknown,
      ) => {
        const annotations = fifth
          ? (fourth as RegisteredLike["annotations"])
          : undefined;
        server._registeredTools[name] = { description, annotations };
        registered.set(name, {
          name,
          description,
          schema,
          annotations,
          handler: (fifth ?? fourth) as ToolHandler,
        });
      },
    };
    withStructuredToolErrors(server as never);
    return { registered, server };
  }

  type PolicyToolRow = ToolDefinition & {
    allowed: boolean;
    tier: "readonly" | "mutating" | "destructive";
    denyReason?: "readonly_mode" | "destructive_disabled";
  };

  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.AUTOCODEFLOW_MCP_READONLY = process.env.AUTOCODEFLOW_MCP_READONLY;
    savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE =
      process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    delete process.env.AUTOCODEFLOW_MCP_READONLY;
    delete process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
  });

  afterEach(() => {
    if (savedEnv.AUTOCODEFLOW_MCP_READONLY === undefined) {
      delete process.env.AUTOCODEFLOW_MCP_READONLY;
    } else {
      process.env.AUTOCODEFLOW_MCP_READONLY = savedEnv.AUTOCODEFLOW_MCP_READONLY;
    }
    if (savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE === undefined) {
      delete process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    } else {
      process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE =
        savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    }
  });

  const rowsOf = async (handler: ToolHandler, args: Record<string, unknown>) => {
    const result = await handler(args);
    return JSON.parse(result.content[0]!.text) as PolicyToolRow[];
  };

  it("生产注册边界把 tool_search 加进工具名集合", () => {
    const { registered } = setupRegistered();
    expect([...registered.keys()]).toContain("tool_search");

    const tool = registered.get("tool_search")!;
    expect(tool.description).toContain("keyword/tag");
    expect(Object.keys(tool.schema).sort()).toEqual([
      "includeBlocked",
      "keyword",
      "limit",
      "tags",
    ]);
    expect(tool.annotations).toEqual({ readOnlyHint: true });
  });

  it("handler 消费真实 _registeredTools，默认隐藏被策略拦截的工具并附带策略注解", async () => {
    const { registered, server } = setupRegistered();
    Object.assign(server._registeredTools, {
      get_task: {
        description: "Get one task by id",
        annotations: { readOnlyHint: true },
      },
      delete_task: {
        description: "Delete a task",
        annotations: { readOnlyHint: false },
      },
    });

    const handler = registered.get("tool_search")!.handler;
    // 默认策略下 delete_task（destructive）被拦截，缺省 includeBlocked=false 不返回它
    const defaultTaskRows = await rowsOf(handler, { keyword: "task" });
    expect(names(defaultTaskRows)).toEqual(["get_task"]);
    expect(defaultTaskRows[0]).toMatchObject({
      name: "get_task",
      allowed: true,
      tier: "readonly",
    });
    expect(defaultTaskRows[0].denyReason).toBeUndefined();

    // includeBlocked=true 返回全部匹配项并标注 blocked 原因
    const allTaskRows = await rowsOf(handler, {
      keyword: "task",
      includeBlocked: true,
    });
    expect(names(allTaskRows)).toEqual(["delete_task", "get_task"]);
    expect(allTaskRows[0]).toMatchObject({
      name: "delete_task",
      allowed: false,
      tier: "destructive",
      denyReason: "destructive_disabled",
    });
    expect(allTaskRows[1]).toMatchObject({
      name: "get_task",
      allowed: true,
      tier: "readonly",
    });

    expect(names(await rowsOf(handler, { tags: ["read"] }))).toEqual([
      "get_task",
      "tool_search",
    ]);
  });

  it("策略感知：READONLY 模式隐藏所有写工具，ALLOW_DESTRUCTIVE 白名单仅放行指定破坏性工具", async () => {
    const { registered, server } = setupRegistered();
    Object.assign(server._registeredTools, {
      get_task: { description: "Get task" },
      create_task: { description: "Create task" },
      delete_task: { description: "Delete task" },
      kill_execution: { description: "Kill execution" },
    });
    const handler = registered.get("tool_search")!.handler;

    // 1. 只读模式
    process.env.AUTOCODEFLOW_MCP_READONLY = "1";
    expect(names(await rowsOf(handler, { keyword: "task" }))).toEqual([
      "get_task",
    ]);
    const roAll = await rowsOf(handler, {
      keyword: "task",
      includeBlocked: true,
    });
    const createRo = roAll.find((r) => r.name === "create_task")!;
    expect(createRo.allowed).toBe(false);
    expect(createRo.tier).toBe("mutating");
    expect(createRo.denyReason).toBe("readonly_mode");

    // 2. 非只读 + 白名单放行 delete_task
    delete process.env.AUTOCODEFLOW_MCP_READONLY;
    process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE = "delete_task";
    const allowedTasks = await rowsOf(handler, { keyword: "task" });
    expect(names(allowedTasks)).toEqual([
      "create_task",
      "delete_task",
      "get_task",
    ]);
    expect(
      allowedTasks.find((r) => r.name === "delete_task"),
    ).toMatchObject({
      allowed: true,
      tier: "destructive",
    });
    // 未在白名单内的 kill_execution 仍被隐藏
    expect(await rowsOf(handler, { keyword: "kill" })).toEqual([]);
    const blockedKill = await rowsOf(handler, {
      keyword: "kill",
      includeBlocked: true,
    });
    expect(blockedKill).toHaveLength(1);
    expect(blockedKill[0]).toMatchObject({
      name: "kill_execution",
      allowed: false,
      tier: "destructive",
      denyReason: "destructive_disabled",
    });
  });
});

/**
 * R35-Q2：真实 76 工具面的 access/domain 标签。
 *
 * 旧实现用 `annotations.readOnlyHint === false` 判 write，但写工具只声明
 * `destructiveHint`，于是 31 个写工具全被标成 read（tags:["write"] 恒空）。
 * 本组测试装配**生产注册集合**，从 tool_search 的 handler 读回真实标签表：
 *  - 每个非 readonly 工具带 write、不带 read；readonly 工具带 read；
 *  - tags:["write"] / tags:["read"] 分别就是 34 / 42 个工具；
 *  - domain 标签 = TOOL_TIERS 的 tier（mutating / destructive / readonly）。
 */
describe("tool_search — 生产 100 工具面的 access/domain 标签（R35-Q2）", () => {
  type Handler = (
    args: Record<string, unknown>,
  ) => Promise<{ content: Array<{ type: string; text: string }> }>;

  function setupFullSurface(): Map<string, Handler> {
    const handlers = new Map<string, Handler>();
    const registered: Record<
      string,
      { description?: string; annotations?: { readOnlyHint?: boolean } }
    > = {};
    const server = {
      _registeredTools: registered,
      tool: (
        name: string,
        description: string,
        _schema: Record<string, unknown>,
        fourth: unknown,
        fifth?: Handler,
      ) => {
        // 生产注册全部是 5 参（name/description/schema/annotations/handler）。
        const annotations = fifth
          ? (fourth as { readOnlyHint?: boolean })
          : undefined;
        registered[name] = { description, annotations };
        handlers.set(name, (fifth ?? fourth) as Handler);
      },
    };
    // 与 index.ts 的装配顺序一致：先包结构化错误（注册 tool_search），
    // 再把 12 组 register*Tools 注册到这个 server 上。
    const wrapped = withStructuredToolErrors(server as never);
    const call = (async () => ({ ok: true })) as never;
    for (const fn of [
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
    ]) {
      (fn as (s: never, c: never) => void)(wrapped as never, call);
    }
    return handlers;
  }

  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv.AUTOCODEFLOW_MCP_READONLY = process.env.AUTOCODEFLOW_MCP_READONLY;
    savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE =
      process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    delete process.env.AUTOCODEFLOW_MCP_READONLY;
    delete process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
  });

  afterEach(() => {
    if (savedEnv.AUTOCODEFLOW_MCP_READONLY === undefined) {
      delete process.env.AUTOCODEFLOW_MCP_READONLY;
    } else {
      process.env.AUTOCODEFLOW_MCP_READONLY = savedEnv.AUTOCODEFLOW_MCP_READONLY;
    }
    if (savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE === undefined) {
      delete process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    } else {
      process.env.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE =
        savedEnv.AUTOCODEFLOW_MCP_ALLOW_DESTRUCTIVE;
    }
  });

  type PolicyToolRow = ToolDefinition & {
    allowed: boolean;
    tier: "readonly" | "mutating" | "destructive";
    denyReason?: "readonly_mode" | "destructive_disabled";
  };

  const rowsOf = async (handler: Handler, args: Record<string, unknown>) => {
    const result = await handler(args);
    return JSON.parse(result.content[0]!.text) as PolicyToolRow[];
  };

  const namesOfTier = (tier: string): Set<string> =>
    new Set(
      Object.entries(TOOL_TIERS)
        .filter(([, t]) => t === tier)
        .map(([name]) => name),
    );

  it("34 个写工具全部 access=write 且不再带 read；66 个只读工具仍 read（含默认策略过滤与 limit=50 上限验证）", async () => {
    const handler = setupFullSurface().get("tool_search")!;

    // 默认策略下（includeBlocked=false）：write 仅含 15 个 mutating，19 个 destructive 被过滤
    const allowedWriteRows = await rowsOf(handler, { tags: ["write"], limit: 50 });
    expect(new Set(allowedWriteRows.map((r) => r.name))).toEqual(
      namesOfTier("mutating"),
    );
    expect(allowedWriteRows.every((r) => r.allowed)).toBe(true);

    // includeBlocked=true：可检索全部 34 个写工具 + 只读工具按 MAX_LIMIT=50 字典序截断（总只读 66 个）
    const writeRows = await rowsOf(handler, {
      tags: ["write"],
      limit: 50,
      includeBlocked: true,
    });
    const readRows = await rowsOf(handler, { tags: ["read"], limit: 50 });
    const allReadonlyNames = [...namesOfTier("readonly")].sort();

    expect(new Set(writeRows.map((r) => r.name))).toEqual(
      new Set([
        ...namesOfTier("mutating"),
        ...namesOfTier("destructive"),
      ]),
    );
    expect(writeRows).toHaveLength(34);
    expect(allReadonlyNames).toHaveLength(66);
    expect(readRows).toHaveLength(50);
    expect(readRows.map((r) => r.name)).toEqual(allReadonlyNames.slice(0, 50));
    expect(writeRows.length + allReadonlyNames.length).toBe(
      Object.keys(TOOL_TIERS).length,
    );

    // 验证超出 limit=50 的尾部只读工具（含 Wave 55 / Wave 56 / Wave 57 / Wave 58 新增工具）均可通过关键词命中且带 read/readonly 标签
    for (const [toolName, keyword] of [
      ["run_control_plane_doctor", "doctor"],
      ["preview_doctor_fix", "doctor fix"],
      ["preview_env_promotion", "promotion"],
      ["list_orchestration_blueprints", "blueprint"],
      ["classify_shell_readonly", "shell classify"],
      ["inspect_cron_fleet_clashes", "cron clashes"],
      ["inspect_capability_surface", "capability surface"],
      ["search_mcp_tools_bm25", "bm25"],
      ["get_dependency_dag_graph", "dependency dag"],
      ["get_employee_skill_matrix", "skill matrix"],
      ["preflight_tool_call_sandbox", "sandbox preflight"],
      ["simulate_llm_failover_chaos", "failover chaos"],
      ["list_mcp_hub_profiles", "mcp hub profiles"],
      ["list_employee_roundtables", "roundtables"],
      ["get_kb_index_health", "kb index health"],
      ["get_traffic_lanes_status", "traffic lanes"],
    ] as const) {
      const hits = await rowsOf(handler, { keyword, tags: ["read"], limit: 20 });
      const hit = hits.find((r) => r.name === toolName);
      expect(hit, `${toolName} should be discoverable via keyword "${keyword}"`).toBeDefined();
      expect(hit?.tags).toEqual(["read", "readonly"]);
      expect(hit?.allowed).toBe(true);
      expect(hit?.tier).toBe("readonly");
    }

    for (const row of writeRows) {
      expect(row.tags).toContain("write");
      expect(row.tags).not.toContain("read");
      if (row.tier === "destructive") {
        expect(row.allowed).toBe(false);
        expect(row.denyReason).toBe("destructive_disabled");
      } else {
        expect(row.allowed).toBe(true);
        expect(row.denyReason).toBeUndefined();
      }
    }
    for (const row of readRows) {
      expect(row.tags).toContain("read");
      expect(row.allowed).toBe(true);
      expect(row.tier).toBe("readonly");
    }
    // 破坏性工具不能再被当成「只读检索」结果。
    for (const name of [
      "delete_task",
      "kill_execution",
      "deploy_application",
      "create_task_from_template",
      "retry_execution",
    ]) {
      expect(writeRows.some((r) => r.name === name)).toBe(true);
    }
  });

  it("domain 标签取 TOOL_TIERS 的 tier（不再是被当成 domain 的动词前缀）", async () => {
    const handler = setupFullSurface().get("tool_search")!;

    for (const tier of ["readonly", "mutating", "destructive"]) {
      const rows = await rowsOf(handler, {
        tags: [tier],
        limit: 50,
        includeBlocked: true,
      });
      const expectedSorted = [...namesOfTier(tier)].sort().slice(0, 50);
      expect(rows.map((r) => r.name)).toEqual(expectedSorted);
      for (const row of rows) expect(row.tags).toContain(tier);
    }

    // 默认 includeBlocked=false 时 destructive 分组为空
    expect(await rowsOf(handler, { tags: ["destructive"], limit: 50 })).toEqual(
      [],
    );

    // 旧实现的动词 domain 已不存在：create_task 的标签里没有 create。
    const [createTask] = await rowsOf(handler, {
      keyword: "create_task",
      limit: 1,
    });
    expect(createTask?.name).toBe("create_task");
    expect(createTask?.tags).toEqual(["write", "mutating"]);
    expect(createTask?.allowed).toBe(true);
    expect(createTask?.tier).toBe("mutating");
  });
});
