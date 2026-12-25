/**
 * Wave 33 · C01/C16：能力集 → 工具面投影的纯函数单测。
 *
 * 覆盖任务书要求的 8 类判据（null / 空 / 部分 / 未知 key / 只减不加 / 排序稳定 /
 * 上限截断 / 映射同源），全部是**内存替身级别**的验证：只证明纯函数分支逻辑成立，
 * 不证明真实进程里 availableTools 的输出（那一层需要真 PG + 真 Nest）。
 *
 * 反证一律用**真实注册表**（ALL_AGENT_TOOL_SPECS / SESSION_TOOL_ALLOWLIST）而不只是
 * 手搓的假 spec：只测假数据很容易写出「逻辑自洽但和仓库现实无关」的绿。
 */
import {
  CAPABILITY_FREE_TOOLS,
  CAPABILITY_TO_TOOLS,
  MAX_PROJECTED_TOOLS,
  projectToolsForCapabilities,
} from "../tool-surface-projection";
import { ALL_AGENT_TOOL_SPECS, toolsForSessionKind } from "../tool-registry";
import {
  mappedToolNames,
  resolveToolCapability,
} from "../../../employee/evaluation/tool-capability-map";
import { ToolExecutorService } from "../tool-executor.service";
import type { AgentSession } from "../../entities/agent-session.entity";

type Item = { name: string; tier: string };

const names = (tools: readonly Item[]): string[] => tools.map((t) => t.name);
const spec = (name: string, tier = "read"): Item => ({ name, tier });

/** 真实注册表里某会话类型的候选面（= specsForSession 的第一维）。 */
function candidatesOf(kind: string): Item[] {
  const allowed = toolsForSessionKind(kind) ?? [];
  return ALL_AGENT_TOOL_SPECS.filter((s) => allowed.includes(s.name)).map(
    (s) => ({
      name: s.name,
      tier: s.tier,
    }),
  );
}

describe("projectToolsForCapabilities · 未授予（null / undefined）不改行为", () => {
  it("capabilitySet === null ⇒ 成员集合与 candidates 逐字相同", () => {
    const candidates = candidatesOf("employee_run");
    const out = projectToolsForCapabilities(candidates, null);
    expect(new Set(names(out.tools))).toEqual(new Set(names(candidates)));
    expect(out.tools).toHaveLength(candidates.length);
    expect(out.granted).toEqual([]);
    expect(out.unmapped).toEqual([]);
    expect(out.truncated).toBe(false);
  });

  it("capabilitySet === undefined ⇒ 与 null 同语义（不给能力集不等于不给能力）", () => {
    const candidates = [spec("get_task"), spec("notify.send", "write")];
    expect(
      names(projectToolsForCapabilities(candidates, undefined).tools),
    ).toEqual(names(projectToolsForCapabilities(candidates, null).tools));
  });

  it("chat 的全集在缺省上限下不被截断（改造不波及非员工会话）", () => {
    const all = ALL_AGENT_TOOL_SPECS.filter((s) => !s.hardDisabled).map(
      (s) => ({
        name: s.name,
        tier: s.tier,
      }),
    );
    const out = projectToolsForCapabilities(all, null);
    expect(out.tools).toHaveLength(all.length);
    expect(out.truncated).toBe(false);
    // 装配假设：今天 MAX_PROJECTED_TOOLS 覆盖完整全集。这条变红说明注册表长过了上限，
    // 届时必须显式决定「截断哪一类工具」，而不是让上限静默生效。
    expect(MAX_PROJECTED_TOOLS).toBeGreaterThanOrEqual(all.length);
  });
});

describe("projectToolsForCapabilities · 空能力集只保留基础工具", () => {
  it("[] ⇒ 只留 CAPABILITY_FREE_TOOLS（写工具被裁掉）", () => {
    const out = projectToolsForCapabilities(
      [spec("get_task"), spec("list_tasks"), spec("notify.send", "write")],
      [],
    );
    expect(names(out.tools)).toEqual(["get_task", "list_tasks"]);
    expect(out.granted).toEqual([]);
    expect(out.unmapped).toEqual([]);
  });

  it("[] 作用于真实 employee_run 候选面：两个受控写例外都看不见", () => {
    const out = projectToolsForCapabilities(candidatesOf("employee_run"), []);
    expect(names(out.tools)).not.toContain("notify.send");
    expect(names(out.tools)).not.toContain("resolve_subordinate_decision");
    expect(names(out.tools)).toContain("get_task");
    expect(out.tools.every((t) => t.tier === "read")).toBe(true);
  });
});

describe("projectToolsForCapabilities · 部分授予", () => {
  it("授予 notify.send ⇒ 该写工具留在工具面里", () => {
    const out = projectToolsForCapabilities(candidatesOf("employee_run"), [
      "notify.send",
    ]);
    expect(names(out.tools)).toContain("notify.send");
    expect(names(out.tools)).not.toContain("resolve_subordinate_decision");
    expect(out.granted).toEqual(["notify.send"]);
  });

  it("授予多个能力 ⇒ granted 按字典序回报，且只含真正贡献了工具的 key", () => {
    const out = projectToolsForCapabilities(candidatesOf("employee_chat"), [
      "notify.send",
      "decision.resolve",
      "node.dispatch",
    ]);
    expect(out.granted).toEqual([
      "decision.resolve",
      "node.dispatch",
      "notify.send",
    ]);
    expect(names(out.tools)).toEqual(
      expect.arrayContaining([
        "notify.send",
        "resolve_subordinate_decision",
        "dispatch_to_my_node",
      ]),
    );
  });

  it("已知能力但候选面里没有它的工具 ⇒ 既不算 granted 也不算 unmapped", () => {
    // node.dispatch 是已登记能力，但 employee_run 白名单里没有 dispatch_to_my_node。
    const out = projectToolsForCapabilities(candidatesOf("employee_run"), [
      "node.dispatch",
    ]);
    expect(out.granted).toEqual([]);
    expect(out.unmapped).toEqual([]);
    expect(names(out.tools)).not.toContain("dispatch_to_my_node");
  });
});

describe("projectToolsForCapabilities · 未知能力 key 不授予也不报错", () => {
  it("未登记 key ⇒ unmapped 回报，工具面退化为基础集", () => {
    const out = projectToolsForCapabilities(
      [spec("get_task"), spec("notify.send", "write")],
      ["made.up.capability", "  "],
    );
    expect(out.unmapped).toEqual(["made.up.capability"]);
    expect(names(out.tools)).toEqual(["get_task"]);
  });

  it("坏元素（非字符串 / 空白）被跳过，不因此退化成「不裁剪」", () => {
    const out = projectToolsForCapabilities(
      [spec("get_task"), spec("notify.send", "write")],
      [null as unknown as string, 42 as unknown as string, "  "],
    );
    expect(out.tools.map((t) => t.name)).toEqual(["get_task"]);
    expect(out.unmapped).toEqual([]);
  });
});

describe("projectToolsForCapabilities · 权限只做减法（永不加法）", () => {
  it("授予白名单之外的能力 ⇒ 结果仍是 candidates 的子集", () => {
    const candidates = candidatesOf("employee_run");
    const out = projectToolsForCapabilities(candidates, ["node.dispatch"]);
    const allowed = new Set(names(candidates));
    for (const t of out.tools) expect(allowed.has(t.name)).toBe(true);
    expect(names(out.tools)).not.toContain("dispatch_to_my_node");
  });

  it("授予任意能力都不会让工具面变大：|结果| ≤ |candidates| 且全集内不存在新增", () => {
    const candidates = candidatesOf("employee_run");
    for (const capabilitySet of [
      [],
      ["notify.send"],
      ["notify.send", "decision.resolve", "node.dispatch"],
      Object.keys(CAPABILITY_TO_TOOLS),
    ]) {
      const out = projectToolsForCapabilities(candidates, capabilitySet);
      expect(out.tools.length).toBeLessThanOrEqual(candidates.length);
    }
  });
});

describe("projectToolsForCapabilities · 确定性排序", () => {
  it("基础工具在前，组内按名字字典序（码点序，不依赖 locale）", () => {
    const out = projectToolsForCapabilities(
      [
        spec("notify.send", "write"),
        spec("get_task"),
        spec("dispatch_to_my_node", "write"),
        spec("list_tasks"),
      ],
      ["notify.send", "node.dispatch"],
    );
    expect(names(out.tools)).toEqual([
      "get_task",
      "list_tasks",
      "dispatch_to_my_node",
      "notify.send",
    ]);
  });

  it("输入顺序不同 ⇒ 输出顺序相同（排序稳定，不随入参抖动）", () => {
    const a = [
      spec("notify.send", "write"),
      spec("list_tasks"),
      spec("get_task"),
    ];
    const b = [
      spec("get_task"),
      spec("notify.send", "write"),
      spec("list_tasks"),
    ];
    expect(
      names(projectToolsForCapabilities(a, ["notify.send"]).tools),
    ).toEqual(names(projectToolsForCapabilities(b, ["notify.send"]).tools));
  });

  it("重名条目去重（重名会让上限被重复项吃掉，也让排序不再稳定）", () => {
    const out = projectToolsForCapabilities(
      [spec("get_task"), spec("get_task")],
      null,
    );
    expect(names(out.tools)).toEqual(["get_task"]);
  });
});

describe("projectToolsForCapabilities · 上限与截断", () => {
  it("超限截断，且截掉的是排在后面的（能力解锁的写工具）", () => {
    const out = projectToolsForCapabilities(
      [spec("notify.send", "write"), spec("get_task"), spec("list_tasks")],
      ["notify.send"],
      { maxTools: 2 },
    );
    expect(names(out.tools)).toEqual(["get_task", "list_tasks"]);
    expect(out.truncated).toBe(true);
    // 截断后 notify.send 不在结果里 ⇒ granted 也不再声称它贡献了工具。
    expect(out.granted).toEqual([]);
  });

  it("候选数恰好等于上限 ⇒ truncated=false（边界不虚报）", () => {
    const out = projectToolsForCapabilities(
      [spec("get_task"), spec("list_tasks")],
      null,
      { maxTools: 2 },
    );
    expect(out.truncated).toBe(false);
  });

  it("非法上限（0 / 负数 / 小数 / NaN）直接抛，不静默退化成「无上限」", () => {
    for (const maxTools of [0, -1, 1.5, Number.NaN]) {
      expect(() =>
        projectToolsForCapabilities([spec("get_task")], null, { maxTools }),
      ).toThrow(/正整数/);
    }
  });
});

describe("映射同源：投影表与求值侧反向表是同一份真值", () => {
  it("CAPABILITY_TO_TOOLS 的每个工具都在 mappedToolNames 里，且反解析回同一个 key", () => {
    const known = new Set(mappedToolNames());
    for (const [capabilityKey, tools] of Object.entries(CAPABILITY_TO_TOOLS)) {
      for (const toolName of tools) {
        expect(known.has(toolName)).toBe(true);
        expect(resolveToolCapability(toolName, "write")).toEqual({
          status: "mapped",
          capabilityKey,
        });
      }
    }
  });

  it("mappedToolNames 的每个工具都能被某个能力映射到（不存在只在一侧登记的工具）", () => {
    const fromProjection = new Set(
      Object.values(CAPABILITY_TO_TOOLS).flatMap((tools) => [...tools]),
    );
    for (const toolName of mappedToolNames()) {
      expect(fromProjection.has(toolName)).toBe(true);
    }
  });

  it("基础集与求值侧口径一致：基础工具一律 not-required，三个受控写工具一律 mapped", () => {
    for (const tool of ALL_AGENT_TOOL_SPECS) {
      const inFree = CAPABILITY_FREE_TOOLS.has(tool.name);
      expect(inFree).toBe(tool.tier === "read");
      if (inFree) {
        expect(resolveToolCapability(tool.name, tool.tier)).toEqual({
          status: "not-required",
        });
      }
    }
    for (const toolName of [
      "notify.send",
      "resolve_subordinate_decision",
      "dispatch_to_my_node",
    ]) {
      expect(CAPABILITY_FREE_TOOLS.has(toolName)).toBe(false);
    }
  });
});

describe("真实会话类型的接口面（回归护栏）", () => {
  it("employee_run / employee_chat 的全能力授予 ⇒ 工具面与 kind 白名单逐字相同", () => {
    for (const kind of ["employee_run", "employee_chat"]) {
      const candidates = candidatesOf(kind);
      const out = projectToolsForCapabilities(
        candidates,
        Object.keys(CAPABILITY_TO_TOOLS),
      );
      expect(new Set(names(out.tools))).toEqual(new Set(names(candidates)));
      expect(out.truncated).toBe(false);
    }
  });

  it("非员工会话（ops_watch / incident / chat / 未登记 kind）不被投影裁剪", () => {
    for (const kind of ["ops_watch", "incident", "chat", "evil_kind"]) {
      const candidates = candidatesOf(kind);
      const out = projectToolsForCapabilities(candidates, null);
      expect(new Set(names(out.tools))).toEqual(new Set(names(candidates)));
    }
  });
});

/**
 * 接线级验证（C01 第 3 条）：`specsForSession` / `availableTools` 真的从会话快照
 * 上的 `context_json.capabilitySet` 取能力集，而不是只躺在纯函数里没人调。
 *
 * 构造器依赖全部用空对象占位：`availableTools` 的这条路径只走
 * 「注册表白名单 → 硬禁用 → 能力投影」，不碰仓储/API/审批（它们出现在 execute 里）。
 */
function executor(): ToolExecutorService {
  return new ToolExecutorService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
  );
}

function employeeSession(
  contextJson: Record<string, unknown> | null,
  kind = "employee_run",
): AgentSession {
  return { id: "s-emp", kind, contextJson } as unknown as AgentSession;
}

describe("ToolExecutorService · 能力集接线（availableTools）", () => {
  it("无 context.capabilitySet（非员工/存量行）⇒ 与 kind 白名单逐字相同", async () => {
    const expected = names(candidatesOf("employee_run"));
    const tools = await executor().availableTools(employeeSession(null));
    expect(tools.map((t) => t.name).sort()).toEqual([...expected].sort());
  });

  it("employee_run + capabilitySet=[] ⇒ 两个受控写例外都不下发，只读面保持", async () => {
    const tools = await executor().availableTools(
      employeeSession({ capabilitySet: [] }),
    );
    const got = tools.map((t) => t.name);
    expect(got).not.toContain("notify.send");
    expect(got).not.toContain("resolve_subordinate_decision");
    expect(got).toContain("get_task");
    expect(tools.every((t) => t.tier === "read")).toBe(true);
  });

  it("employee_run + capabilitySet=[notify.send] ⇒ 只放开它一个", async () => {
    const got = (
      await executor().availableTools(
        employeeSession({ capabilitySet: ["notify.send"] }),
      )
    ).map((t) => t.name);
    expect(got).toContain("notify.send");
    expect(got).not.toContain("resolve_subordinate_decision");
  });

  it("capabilitySet 形状非法（字符串）⇒ fail-closed 成基础工具集，不退化成不裁剪", async () => {
    const got = (
      await executor().availableTools(
        employeeSession({ capabilitySet: "notify.send" }),
      )
    ).map((t) => t.name);
    expect(got).not.toContain("notify.send");
    expect(got).toContain("get_task");
  });

  it("setMaxProjectedTools 生效：上限只留基础工具，且首条是基础工具", async () => {
    const svc = executor();
    svc.setMaxProjectedTools(3);
    const tools = await svc.availableTools(
      employeeSession({ capabilitySet: [] }),
    );
    expect(tools).toHaveLength(3);
    expect(CAPABILITY_FREE_TOOLS.has(tools[0].name)).toBe(true);
  });

  it("setMaxProjectedTools 拒绝非法上限（不静默退化成无上限）", () => {
    expect(() => executor().setMaxProjectedTools(0)).toThrow(/正整数/);
    expect(() => executor().setMaxProjectedTools(2.5)).toThrow(/正整数/);
  });
});
