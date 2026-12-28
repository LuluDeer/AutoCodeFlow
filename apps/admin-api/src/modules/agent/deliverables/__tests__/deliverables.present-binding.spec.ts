/**
 * Wave 38（W38-1 · r74 P0-1）：`present` 的**接线级**单测（真 AgentApiClient +
 * 真 ToolBinderService + 假服务/假仓储）。
 *
 * 验证级别：内存替身级。证明的四件事：
 *   ① 注册表与执行面一致：present 进了 ALL_AGENT_TOOL_SPECS、binder 真的 register 了
 *      （`unboundDeclaredTools` 为空——「声明了却没有执行体」的既有守卫判据）；
 *   ② 暴露面：employee_run / employee_chat 白名单 + chat 的 null 可见；ops_watch /
 *      plan / incident / sop_authoring / sop_review / app_scaffold 刻意不可见；
 *      能力投影按 deliverable.declare 只做减法（未授予 ⇒ 模型看不见）；
 *   ③ handler 调 recordDeclared 的实参：sessionId 来自 ctx（不是参数）、turnSeq 来自
 *      台账回查（`agent_tool_calls.stepId` → `agent_steps.seq`）；
 *   ④ 拿不到 turnSeq / 空 files / 参数带 sessionId 时：**零写入** + 可读错误。
 *
 * 不证明：真 PG 落行、真 Nest 装配（AgentDeliverablesModule 的实际 provider 解析）。
 */
import { AgentApiClient } from "../../tools/agent-api.client";
import { ToolBinderService } from "../../tools/tool-binder.service";
import {
  AGENT_TOOL_BY_NAME,
  ALL_AGENT_TOOL_SPECS,
  toolsForSessionKind,
} from "../../tools/tool-registry";
import {
  CAPABILITY_TO_TOOLS,
  projectToolsForCapabilities,
} from "../../tools/tool-surface-projection";
import { unboundDeclaredTools } from "../../tools/gate-inventory";
import {
  mappedToolNames,
  resolveToolCapability,
} from "../../../employee/evaluation/tool-capability-map";
import { AgentDeliverablesService } from "../deliverables.service";
import { PRESENT_TOOL_NAME } from "../deliverables.tool-handler";

type Item = { name: string; tier: string };

/** 真实注册表里某会话类型的候选面（= specsForSession 的第一维）。 */
function candidatesOf(kind: string): Item[] {
  const allowed = toolsForSessionKind(kind) ?? [];
  return ALL_AGENT_TOOL_SPECS.filter((s) => allowed.includes(s.name)).map(
    (s) => ({ name: s.name, tier: s.tier }),
  );
}

describe("present · 注册面（规格 / 白名单 / 能力投影）", () => {
  const spec = AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME);

  it("已进入注册表，且是 Wave 21 那份 PRESENT_TOOL_SPEC 本身（没有第二份规格）", () => {
    expect(spec).toBeDefined();
    expect(
      ALL_AGENT_TOOL_SPECS.filter((s) => s.name === "present"),
    ).toHaveLength(1);
    expect(spec).toMatchObject({
      name: "present",
      tier: "write",
      effectBound: "call",
      resourceKind: "none",
    });
    // 参数里**只能**有 files；不得出现 sessionId（会话身份只来自执行上下文）
    expect(Object.keys(spec?.parameters ?? {})).toEqual([
      "type",
      "properties",
      "required",
      "additionalProperties",
    ]);
    expect(spec?.parameters).toMatchObject({
      required: ["files"],
      additionalProperties: false,
    });
  });

  it("两个员工面白名单可见；ops_watch / plan / incident / sop_* / app_scaffold 刻意不可见", () => {
    for (const kind of ["employee_run", "employee_chat"]) {
      expect(toolsForSessionKind(kind)).toContain(PRESENT_TOOL_NAME);
    }
    // chat 的类型级就是 null（管理员直连，等价于本人操作）⇒ 全集可见
    expect(toolsForSessionKind("chat")).toBeNull();
    for (const kind of [
      "ops_watch",
      "plan",
      "incident",
      "sop_authoring",
      "sop_review",
      "app_scaffold",
    ]) {
      expect(toolsForSessionKind(kind)).not.toContain(PRESENT_TOOL_NAME);
    }
  });

  it("能力映射：present ⇒ deliverable.declare（求值侧与投影侧同一份真值）", () => {
    expect(CAPABILITY_TO_TOOLS["deliverable.declare"]).toEqual([
      PRESENT_TOOL_NAME,
    ]);
    expect(resolveToolCapability(PRESENT_TOOL_NAME, "write")).toEqual({
      status: "mapped",
      capabilityKey: "deliverable.declare",
    });
    expect(mappedToolNames()).toContain(PRESENT_TOOL_NAME);
  });

  it("投影只做减法：授予 deliverable.declare 才看得见；未授予/未知 key 看不见", () => {
    const granted = projectToolsForCapabilities(candidatesOf("employee_run"), [
      "deliverable.declare",
    ]);
    expect(granted.tools.map((t) => t.name)).toContain(PRESENT_TOOL_NAME);
    expect(granted.granted).toEqual(["deliverable.declare"]);

    const empty = projectToolsForCapabilities(candidatesOf("employee_run"), []);
    expect(empty.tools.map((t) => t.name)).not.toContain(PRESENT_TOOL_NAME);
    expect(empty.tools.every((t) => t.tier === "read")).toBe(true);

    const unknown = projectToolsForCapabilities(candidatesOf("employee_run"), [
      "made.up.capability",
    ]);
    expect(unknown.tools.map((t) => t.name)).not.toContain(PRESENT_TOOL_NAME);
    expect(unknown.unmapped).toEqual(["made.up.capability"]);
  });
});

/** binder 装配：真 AgentApiClient + 真 ToolBinderService，其余全部替身。 */
const RECORDED_VIEW = {
  summary: {
    total: 1,
    added: 0,
    deleted: 0,
    byFile: { "out/report.md": { added: 0, deleted: 0, binary: false } },
  },
  items: [],
  recorded: 1,
  duplicates: 0,
  truncated: 0,
};

function harness() {
  const api = new AgentApiClient();
  const recordDeclared = jest.fn(async () => RECORDED_VIEW);
  const deliverables = { recordDeclared };
  const toolCalls = {
    findOne: jest.fn(async () => ({ id: "row-1", stepId: "step-1" })),
  };
  const steps = { findOne: jest.fn(async () => ({ id: "step-1", seq: 7 })) };
  const moduleRef = {
    get: jest.fn((token: unknown) => {
      if (token === AgentDeliverablesService) return deliverables;
      throw new Error(`provider not registered: ${String(token)}`);
    }),
  };
  const config = { get: jest.fn(() => undefined) };
  const unused = {} as never;

  const binder = new ToolBinderService(
    api,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    unused,
    toolCalls as never,
    steps as never,
    config as never,
    moduleRef as never,
  );
  binder.onModuleInit();
  return {
    api,
    binder,
    deliverables,
    recordDeclared,
    toolCalls,
    steps,
    moduleRef,
  };
}

describe("present · 执行面（真 binder）", () => {
  it("binder 真的注册了 present：声明面 == 执行面（unboundDeclaredTools 为空）", () => {
    const { api } = harness();
    expect(api.implementedTools()).toContain(PRESENT_TOOL_NAME);
    expect(
      unboundDeclaredTools(ALL_AGENT_TOOL_SPECS, api.implementedTools()),
    ).toEqual([]);
  });

  it("正常路径：sessionId 取 ctx、turnSeq 取台账回查，recordDeclared 收到三参", async () => {
    const { api, recordDeclared } = harness();
    const files = [
      { path: "out/report.md", display: "周报" },
      { path: "out/data.csv" },
    ];
    const res = await api.invoke(
      AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME)!,
      { files },
      { sessionId: "s-1", idempotencyKey: "s-1:call-1" },
    );
    expect(res.isError).toBe(false);
    expect(recordDeclared).toHaveBeenCalledTimes(1);
    expect(recordDeclared).toHaveBeenCalledWith("s-1", 7, files);
    // 不传 viewer：undefined = 内部可信调用，不伪造 AuthUser
    expect(recordDeclared.mock.calls[0]).toHaveLength(3);
  });

  it("越权：参数里带 sessionId ⇒ 拒绝，且零查询零写入", async () => {
    const { api, recordDeclared, toolCalls } = harness();
    const res = await api.invoke(
      AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME)!,
      { files: [{ path: "out/report.md" }], sessionId: "s-attacker" },
      { sessionId: "s-1", idempotencyKey: "s-1:call-1" },
    );
    expect(res.isError).toBe(true);
    expect(res.errorMessage).toMatch(/不接受参数 sessionId/);
    expect(toolCalls.findOne).not.toHaveBeenCalled();
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("空 files 被拒（不让「声明 0 个」静默成功）", async () => {
    const { api, recordDeclared } = harness();
    const res = await api.invoke(
      AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME)!,
      { files: [] },
      { sessionId: "s-1", idempotencyKey: "s-1:call-1" },
    );
    expect(res.isError).toBe(true);
    expect(res.errorMessage).toMatch(/files 不能为空/);
    expect(recordDeclared).not.toHaveBeenCalled();
  });

  it("无 turnSeq（台账行缺 step）⇒ 不写库 + 可读错误（不编造第 0 轮）", async () => {
    const api = new AgentApiClient();
    const recordDeclared = jest.fn(async () => ({ recorded: 1 }));
    const deliverables = { recordDeclared };
    const toolCalls = {
      findOne: jest.fn(async () => ({ id: "row-1", stepId: null })),
    };
    const steps = { findOne: jest.fn(async () => null) };
    const moduleRef = {
      get: jest.fn((token: unknown) => {
        if (token === AgentDeliverablesService) return deliverables;
        throw new Error("provider not registered");
      }),
    };
    const binder = new ToolBinderService(
      api,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      toolCalls as never,
      steps as never,
      { get: jest.fn(() => undefined) } as never,
      moduleRef as never,
    );
    binder.onModuleInit();

    const res = await api.invoke(
      AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME)!,
      { files: [{ path: "out/report.md" }] },
      { sessionId: "s-1", idempotencyKey: "s-1:call-1" },
    );
    expect(res.isError).toBe(true);
    expect(res.errorMessage).toMatch(/无法确定本轮轮次号/);
    expect(recordDeclared).not.toHaveBeenCalled();
    expect(steps.findOne).not.toHaveBeenCalled();
  });

  it("ctx 缺 sessionId ⇒ 拒绝（不写入任何会话）", async () => {
    const { api, recordDeclared } = harness();
    const res = await api.invoke(
      AGENT_TOOL_BY_NAME.get(PRESENT_TOOL_NAME)!,
      { files: [{ path: "out/report.md" }] },
      {},
    );
    expect(res.isError).toBe(true);
    expect(res.errorMessage).toMatch(/缺少 sessionId/);
    expect(recordDeclared).not.toHaveBeenCalled();
  });
});
