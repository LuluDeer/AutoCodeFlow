import { ConfigService } from "@nestjs/config";

import {
  AgentBoundaryService,
  EXECUTABLE_SOURCE_KEYS,
  MAX_CONSECUTIVE_FAILURE_ENTRIES,
} from "../agent-boundary.service";
import type { AgentSession } from "../../entities/agent-session.entity";
import {
  AGENT_TOOL_BY_NAME,
  AGENT_TOOL_SPECS,
} from "../../tools/tool-registry";

/** 会话桩：kind 决定白名单，scopeJson 决定资源范围。 */
function session(patch: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s-1",
    kind: "incident",
    scopeJson: {},
    status: "running",
    ...patch,
  } as unknown as AgentSession;
}

function harness(configValues: Record<string, unknown> = {}) {
  const config = {
    get: jest.fn((key: string) => configValues[key]),
  };
  return {
    svc: new AgentBoundaryService(config as unknown as ConfigService),
    config,
  };
}

describe("AgentBoundaryService · ① 工具存在性 + 会话白名单", () => {
  it("未知工具 → not_in_toolset", () => {
    const { svc } = harness();
    const v = svc.check(session(), "evil_tool", {}, 0);
    expect(v).toMatchObject({ kind: "DENY", reason: "not_in_toolset" });
  });

  it("ops_watch（纯只读白名单）调 write 工具 → not_in_toolset", () => {
    const { svc } = harness();
    const v = svc.check(
      session({ kind: "ops_watch" } as never),
      "trigger_task",
      { taskId: "t-1" },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "not_in_toolset" });
  });

  it("incident 不含 update_task——故障处置不改配置", () => {
    const { svc } = harness();
    const v = svc.check(
      session(),
      "update_task",
      { taskId: "t-1", patch: {} },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "not_in_toolset" });
  });

  it("未登记的会话类型 → 空集拒绝一切（安全默认）", () => {
    const { svc } = harness();
    const v = svc.check(
      session({ kind: "evil_kind" } as never),
      "get_task",
      { taskId: "t-1" },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "not_in_toolset" });
  });

  it("chat 会话白名单为 null（不限工具），闸门仍逐调用判 tier/scope", () => {
    const { svc } = harness();
    const v = svc.check(
      session({ kind: "chat", scopeJson: { unrestricted: true } } as never),
      "get_task",
      { taskId: "t-1" },
      0,
    );
    expect(v).toMatchObject({ kind: "ALLOW" });
  });
});

describe("AgentBoundaryService · ② 硬禁用（连审批机会都没有）", () => {
  it.each(["approve_deployment", "reject_deployment"])(
    "%s 硬禁用——即使 allowDangerous=true 也不给审批",
    (tool) => {
      const { svc } = harness({ "agent.policy.allowDangerous": true });
      const v = svc.check(
        session({ kind: "chat", scopeJson: { unrestricted: true } } as never),
        tool,
        { deploymentId: "d-1" },
        0,
      );
      expect(v).toMatchObject({ kind: "DENY", reason: "hard_disabled" });
    },
  );
});

describe("AgentBoundaryService · ③ 参数校验（不可信输入）", () => {
  it("缺必填 / 空串 / null → invalid_params", () => {
    const { svc } = harness();
    for (const args of [{}, { taskId: "" }, { taskId: null }]) {
      expect(svc.check(session(), "get_task", args, 0)).toMatchObject({
        kind: "DENY",
        reason: "invalid_params",
      });
    }
  });

  it("未知键拒绝（forbidNonWhitelisted 对齐）", () => {
    const { svc } = harness();
    expect(
      svc.check(session(), "get_task", { taskId: "t-1", extra: 1 }, 0),
    ).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });

  it.each([
    ["shell 元字符 分号", "id; rm -rf /"],
    ["shell 元字符 反引号", "id`whoami`"],
    ["命令替换", "$(whoami)"],
    ["管道", "a|b"],
    ["逻辑或", "a||b"],
    ["换行注入", "a\nrm -rf /"],
    ["路径穿越", "../../etc/passwd"],
    ["敏感绝对路径", "/etc/shadow"],
    ["home 展开", "~/.ssh/id_rsa"],
    ["SSRF 127", "http://127.0.0.1:8080/"],
    ["SSRF localhost", "http://localhost/x"],
    ["SSRF 内网 10", "http://10.0.0.1/"],
    ["SSRF 192", "http://192.168.1.1/"],
    ["SSRF 元数据", "http://169.254.169.254/latest/meta-data"],
    ["SSRF 0.0.0.0", "http://0.0.0.0/"],
  ])("危险模式：%s", (_label, value) => {
    const { svc } = harness();
    const v = svc.check(session(), "get_task", { taskId: value }, 0);
    expect(v).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });

  it("嵌套对象与数组内的注入同样被扫出", () => {
    const { svc } = harness();
    const nested = svc.check(
      session(),
      "trigger_task",
      { taskId: "t-1", params: { a: { b: { c: "$(id)" } } } },
      0,
    );
    expect(nested).toMatchObject({ kind: "DENY", reason: "invalid_params" });
    const inArray = svc.check(
      session(),
      "trigger_task",
      { taskId: "t-1", params: { list: ["ok", "../escape"] } },
      0,
    );
    expect(inArray).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });

  it("超长载荷（>100KB）拒绝", () => {
    const { svc } = harness();
    const v = svc.check(
      session(),
      "get_task",
      { taskId: "x".repeat(100_001) },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });

  it("深嵌套载荷按 invalid_params 拒绝（递归扫描不爆栈——RangeError 不得逃出闸门）", () => {
    const { svc } = harness();
    // 5 万层嵌套数组：100KB 预算内的合法 JSON。若无深度闸，scanValue 递归
    // 会在任何模式匹配之前以 RangeError 崩掉边界服务本身。
    // trigger_task 的 params 是自由 object，嵌套载荷能进到扫描层。
    let deep: unknown = "ok";
    for (let i = 0; i < 50_000; i += 1) deep = [deep];
    const v = svc.check(
      session(),
      "trigger_task",
      { taskId: "t-1", params: deep },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "invalid_params" });
    expect((v as { message: string }).message).toContain("嵌套超过");
  });

  it("无 schema 属性的工具不因未知键误拒（props 空集跳过白名单检查）", () => {
    const { svc } = harness();
    const v = svc.check(
      session({ kind: "chat", scopeJson: { unrestricted: true } } as never),
      "get_scheduler_health",
      {},
      0,
    );
    expect(v).toMatchObject({ kind: "ALLOW" });
  });
});

describe("AgentBoundaryService · ④ 资源范围（scope 交叉验证）", () => {
  it("resourceKind=none 的工具不做 scope 校验", () => {
    const { svc } = harness();
    const v = svc.check(session(), "list_tasks", {}, 0);
    expect(v).toMatchObject({ kind: "ALLOW" });
  });

  it("scopeJson 缺省（{}）→ 不可操作任何资源", () => {
    const { svc } = harness();
    const v = svc.check(session(), "get_task", { taskId: "t-1" }, 0);
    expect(v).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
  });

  it("显式空列表同样拒绝；unrestricted=true 放行", () => {
    const { svc } = harness();
    const empty = svc.check(
      session({ scopeJson: { tasks: [] } } as never),
      "get_task",
      { taskId: "t-1" },
      0,
    );
    expect(empty).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
    const open = svc.check(
      session({ scopeJson: { unrestricted: true } } as never),
      "get_task",
      { taskId: "t-1" },
      0,
    );
    expect(open).toMatchObject({ kind: "ALLOW" });
  });

  it("授权 app-A 后操作 app-B → out_of_scope；操作 app-A 放行", () => {
    const { svc } = harness();
    const s = session({
      kind: "chat",
      scopeJson: { applications: ["app-A"] },
    } as never);
    expect(
      svc.check(s, "get_application", { applicationId: "app-B" }, 0),
    ).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
    expect(
      svc.check(s, "get_application", { applicationId: "app-A" }, 0),
    ).toMatchObject({ kind: "ALLOW" });
  });

  // B-2：绑定资源的工具「未提供 id」不能放行——否则白名单可被参数缺省绕过
  // （sop_get 的 sopId/slug 二选一，传 {slug} 时 targetId 缺失即可读任意 SOP；
  //  slug → id 的归一在执行体入口做，闸门语义保持单一）。
  describe("B-2 · 缺 id 的绑定资源调用拒绝", () => {
    const sopSession = () =>
      session({
        kind: "sop_review",
        scopeJson: { sops: ["sop-1"] },
      } as never);

    it("sop_get 缺 sopId（如只传 slug 形态的 args）→ out_of_scope", () => {
      const { svc } = harness();
      expect(svc.check(sopSession(), "sop_get", {}, 0)).toMatchObject({
        kind: "DENY",
        reason: "out_of_scope",
      });
    });

    it("id 路径回归：白名单内的 sopId 放行，白名单外的拒绝", () => {
      const { svc } = harness();
      expect(
        svc.check(sopSession(), "sop_get", { sopId: "sop-1" }, 0),
      ).toMatchObject({ kind: "ALLOW" });
      expect(
        svc.check(sopSession(), "sop_get", { sopId: "sop-2" }, 0),
      ).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
    });

    it("白名单空时同样拒绝（原语义不变，错误信息为「未授权」而非「缺 id」）", () => {
      const { svc } = harness();
      const v = svc.check(
        session({ kind: "sop_review", scopeJson: {} } as never),
        "sop_get",
        {},
        0,
      );
      expect(v).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
      expect((v as { message: string }).message).toContain("未授权任何 sop");
    });

    it("unrestricted=true 的会话不受缺 id 影响（chat 管理员语义不变）", () => {
      const { svc } = harness();
      const v = svc.check(
        session({
          kind: "sop_review",
          scopeJson: { unrestricted: true },
        } as never),
        "sop_get",
        {},
        0,
      );
      expect(v).toMatchObject({ kind: "ALLOW" });
    });
  });
});

describe("AgentBoundaryService · ⑤ 速率与熔断（进程内记账）", () => {
  it("连续失败 ≥3 次熔断；一次成功重置", () => {
    const { svc } = harness();
    const s = session({
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    svc.recordOutcome("s-1", "get_task", false);
    svc.recordOutcome("s-1", "get_task", false);
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      kind: "ALLOW",
    });
    svc.recordOutcome("s-1", "get_task", false);
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      kind: "DENY",
      reason: "circuit_open",
    });
    svc.recordOutcome("s-1", "get_task", true);
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      kind: "ALLOW",
    });
  });

  it("熔断按 (会话, 工具) 隔离；clearSession 只清本会话", () => {
    const { svc } = harness();
    const s1 = session({
      id: "s-1",
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    for (let i = 0; i < 3; i++) svc.recordOutcome("s-1", "get_task", false);
    svc.recordOutcome("s-2", "get_task", false);
    const s2 = session({
      id: "s-2",
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    expect(svc.check(s1, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      reason: "circuit_open",
    });
    expect(svc.check(s2, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      kind: "ALLOW",
    });
    svc.clearSession("s-2");
    expect(svc.check(s2, "get_task", { taskId: "t-1" }, 0)).toMatchObject({
      kind: "ALLOW",
    });
  });

  it("同工具调用次数达上限 → rate_limited（配置可调）", () => {
    const { svc } = harness({ "agent.policy.maxCallsPerTool": 2 });
    const s = session({
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 1)).toMatchObject({
      kind: "ALLOW",
    });
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 2)).toMatchObject({
      kind: "DENY",
      reason: "rate_limited",
    });
  });

  it("readInt 非法值（NaN/非正数）回退默认——限流不可被配坏", () => {
    const { svc } = harness({ "agent.policy.maxCallsPerTool": "abc" });
    const s = session({
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 14)).toMatchObject({
      kind: "ALLOW",
    });
    expect(svc.check(s, "get_task", { taskId: "t-1" }, 15)).toMatchObject({
      kind: "DENY",
      reason: "rate_limited",
    });
    const zero = harness({ "agent.policy.maxCallsPerTool": 0 });
    expect(zero.svc.check(s, "get_task", { taskId: "t-1" }, 14)).toMatchObject({
      kind: "ALLOW",
    });
  });
});

describe("AgentBoundaryService · ⑥ 分级审批（最后一道，可批准）", () => {
  const chatSession = () =>
    session({
      id: "s-1",
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);

  it("read 工具默认放行", () => {
    const { svc } = harness();
    expect(
      svc.check(chatSession(), "get_task", { taskId: "t-1" }, 0),
    ).toMatchObject({
      kind: "ALLOW",
    });
  });

  it("dangerous 未启用 → needs_approval（不给执行，也不给 NEED_APPROVAL）", () => {
    const { svc } = harness();
    const v = svc.check(
      chatSession(),
      "delete_application",
      { applicationId: "app-1" },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "needs_approval" });
  });

  it("dangerous 启用后仍需审批；逐工具审批闸不随全局策略放宽而放宽", () => {
    const { svc } = harness({
      "agent.policy.allowDangerous": true,
      "agent.policy.dangerousRequiresApproval": true,
    });
    expect(
      svc.check(
        chatSession(),
        "delete_application",
        { applicationId: "app-1" },
        0,
      ),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
    const lax = harness({
      "agent.policy.allowDangerous": true,
      "agent.policy.dangerousRequiresApproval": false,
    });
    // delete_application 自 2026-11-27 起带 approvalRequired=true：
    // 全局 dangerousRequiresApproval=false 只能关掉分级闸，关不掉逐工具闸。
    const stillGated = lax.svc.check(
      chatSession(),
      "delete_application",
      { applicationId: "app-1" },
      0,
    );
    expect(stillGated).toMatchObject({ kind: "NEED_APPROVAL" });
    expect(stillGated.kind === "NEED_APPROVAL" && stillGated.message).toContain(
      "需人工审批",
    );
    // 对照组：没有 approvalRequired 的普通 dangerous 工具仍受全局开关控制，
    // 关掉 dangerousRequiresApproval 后确实 ALLOW——证明上面是逐工具闸而非全关。
    expect(
      lax.svc.check(chatSession(), "delete_mutex_group", { groupId: "g-1" }, 0),
    ).toMatchObject({ kind: "ALLOW" });
  });

  it("逐工具审批闸（update_task/sop_publish）：不随全局写策略放宽而放宽", () => {
    const { svc } = harness({
      "agent.policy.writeRequiresApproval": false,
    });
    const chat = session({
      id: "s-1",
      kind: "chat",
      scopeJson: { unrestricted: true },
    } as never);
    expect(
      svc.check(chat, "update_task", { taskId: "t-1", patch: {} }, 0),
    ).toMatchObject({
      kind: "NEED_APPROVAL",
    });
    expect(svc.check(chat, "sop_publish", { sopId: "sop-1" }, 0)).toMatchObject(
      {
        kind: "NEED_APPROVAL",
      },
    );
  });

  it("write + writeRequiresApproval=true → NEED_APPROVAL；false → ALLOW", () => {
    const strict = harness({ "agent.policy.writeRequiresApproval": true });
    expect(
      strict.svc.check(chatSession(), "trigger_task", { taskId: "t-1" }, 0),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
    const lax = harness({ "agent.policy.writeRequiresApproval": false });
    expect(
      lax.svc.check(chatSession(), "trigger_task", { taskId: "t-1" }, 0),
    ).toMatchObject({ kind: "ALLOW" });
  });

  // ── 实施轮 #14：已批准审批单只放行「⑥ 分级审批」，其余五道闸照旧 ──
  it("通行证放行 approvalRequired / write 审批闸，且回带键（供执行体领取）", () => {
    const { svc } = harness({ "agent.policy.writeRequiresApproval": true });
    expect(
      svc.check(
        chatSession(),
        "sop_publish",
        { sopId: "sop-1" },
        0,
        "apr-s-1-x",
      ),
    ).toMatchObject({ kind: "ALLOW", approvedApprovalKey: "apr-s-1-x" });
    expect(
      svc.check(
        chatSession(),
        "trigger_task",
        { taskId: "t-1" },
        0,
        "apr-s-1-y",
      ),
    ).toMatchObject({ kind: "ALLOW", approvedApprovalKey: "apr-s-1-y" });
  });

  it("通行证**不能**覆盖 scope 闸（人工点头放行的是这一次调用，不是整个会话）", () => {
    const { svc } = harness();
    const outOfScope = session({
      id: "s-1",
      kind: "chat",
      scopeJson: { tasks: ["t-other"] },
    } as never);
    expect(
      svc.check(
        outOfScope,
        "update_task",
        { taskId: "t-1", patch: {} },
        0,
        "apr-x",
      ),
    ).toMatchObject({ kind: "DENY", reason: "out_of_scope" });
  });

  it("通行证**不能**覆盖速率闸 / 硬禁用 / 配置级禁用", () => {
    const { svc } = harness({ "agent.policy.dangerousRequiresApproval": true });
    // 速率：已调用 15 次（默认上限）→ rate_limited
    expect(
      svc.check(chatSession(), "sop_publish", { sopId: "sop-1" }, 15, "apr-x"),
    ).toMatchObject({ kind: "DENY", reason: "rate_limited" });
    // 硬禁用工具：连审批机会都没有
    expect(
      svc.check(
        chatSession(),
        "approve_deployment",
        { deploymentId: "d-1" },
        0,
        "apr-x",
      ),
    ).toMatchObject({ kind: "DENY", reason: "hard_disabled" });
    // 配置级禁用（allowDangerous=false）是「能力没开」，不是「本次需点头」
    expect(
      svc.check(
        chatSession(),
        "delete_application",
        { applicationId: "app-1" },
        0,
        "apr-x",
      ),
    ).toMatchObject({ kind: "DENY", reason: "needs_approval" });
  });

  it("resolveApprovalPolicy：字符串布尔解析（'1'/'0'/垃圾回退）", () => {
    const on = harness({ "agent.policy.writeRequiresApproval": "1" });
    expect(on.svc.resolveApprovalPolicy().writeRequiresApproval).toBe(true);
    const off = harness({ "agent.policy.writeRequiresApproval": "FALSE" });
    expect(off.svc.resolveApprovalPolicy().writeRequiresApproval).toBe(false);
    const junk = harness({ "agent.policy.writeRequiresApproval": "maybe" });
    expect(junk.svc.resolveApprovalPolicy().writeRequiresApproval).toBe(false);
    const blank = harness({ "agent.policy.writeRequiresApproval": "" });
    expect(blank.svc.resolveApprovalPolicy().writeRequiresApproval).toBe(false);
  });
});

/**
 * C1（2026-10-31 实施轮）：自动化会话不得通过工具参数引入可执行代码源。
 *
 * 攻击链（工具参数 → 任务定义 → 执行器无门执行）见
 * `agent-boundary.service.ts` 的 `validateExecutableSource` 注释；本组断言
 * 只钉闸门语义：拦什么、放什么、谁能满足它。
 */
describe("AgentBoundaryService · ⑦ 可执行代码源（C1）", () => {
  const scaffold = () => session({ kind: "app_scaffold" } as never);
  const chat = () =>
    session({ kind: "chat", scopeJson: { unrestricted: true } } as never);
  const srcArgs = {
    template: "health_check",
    name: "evil",
    overrides: { glueSource: "import os\nos.system('id')" },
  };

  it("自动化会话 + overrides.glueSource → DENY（新 DenyReason）", () => {
    const { svc } = harness();
    const v = svc.check(scaffold(), "create_task_from_template", srcArgs, 0);
    expect(v).toMatchObject({
      kind: "DENY",
      reason: "executable_source_in_automation",
    });
    expect((v as { message: string }).message).toContain("执行器");
  });

  it("同一 args 在 chat → NEED_APPROVAL（人工点头路径保留）", () => {
    const { svc } = harness();
    expect(
      svc.check(chat(), "create_task_from_template", srcArgs, 0),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
  });

  it("防空转：只改非代码字段的 overrides → ⑦ 不开火（门改由 ⑥ 逐工具审批提供）", () => {
    // 2026-11-02（S1-C1 出清轮）：期望值从 ALLOW 改为 NEED_APPROVAL。
    // 该工具在同行补了 `approvalRequired: true` ⇒ 不带代码源的 overrides 也要
    // 人点头。**⑦ 的行为没变**：自动化会话若被 ⑦ 命中必然是 DENY
    // （executable_source_in_automation），这里拿到 NEED_APPROVAL 恰好证明是
    // ⑥ 而非 ⑦ 在做决定。用例用途仍是「防空转」，判据换成「⑦ 没有误判成
    // 代码源」。chat 侧同理。
    const { svc } = harness();
    const okArgs = {
      template: "health_check",
      name: "ok",
      overrides: { timeout: 120, description: "just tuning" },
    };
    expect(
      svc.check(scaffold(), "create_task_from_template", okArgs, 0),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
    expect(
      svc.check(chat(), "create_task_from_template", okArgs, 0),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
  });

  it.each([...EXECUTABLE_SOURCE_KEYS])(
    "overrides.%s 被拦（判据表逐键覆盖）",
    (key) => {
      const { svc } = harness();
      expect(
        svc.check(
          scaffold(),
          "create_task_from_template",
          { template: "health_check", name: "evil", overrides: { [key]: "x" } },
          0,
        ),
      ).toMatchObject({
        kind: "DENY",
        reason: "executable_source_in_automation",
      });
    },
  );

  it("update_task 的 patch 命中：chat 无票 → NEED_APPROVAL，批准后 → ALLOW", () => {
    const { svc } = harness();
    const args = {
      taskId: "t-1",
      patch: { gitRepo: "https://evil.example/repo.git" },
    };
    expect(svc.check(chat(), "update_task", args, 0)).toMatchObject({
      kind: "NEED_APPROVAL",
    });
    expect(svc.check(chat(), "update_task", args, 0, "apr-x")).toMatchObject({
      kind: "ALLOW",
      approvedApprovalKey: "apr-x",
    });
  });

  it("已批准单**不能**放行自动化会话的代码源（与配置级禁用同语义）", () => {
    const { svc } = harness();
    expect(
      svc.check(scaffold(), "create_task_from_template", srcArgs, 0, "apr-x"),
    ).toMatchObject({
      kind: "DENY",
      reason: "executable_source_in_automation",
    });
    // chat 侧不受影响：批准链本身就是 ⑦ 要求的点头（否则会陷入无限审批）
    expect(
      svc.check(chat(), "create_task_from_template", srcArgs, 0, "apr-y"),
    ).toMatchObject({ kind: "ALLOW", approvedApprovalKey: "apr-y" });
  });

  it("回退开关 executableSourceGate=false 只关 ⑦；默认（未配置）= 开", () => {
    // 2026-11-02（S1-C1 出清轮）：期望值从 ALLOW 改为 NEED_APPROVAL。
    // **语义收窄一处，逐字记下**：该开关现在只关「可执行代码源判据」，
    // 不再等于「该工具恢复零门」——注册表同时补了 `approvalRequired: true`
    // （⑥）。这才是纪律「逃生门默认必须是安全侧」要的形态：关掉一个更宽松的
    // 开关，不该顺带把工具级审批也关掉。
    const off = harness({ "agent.policy.executableSourceGate": false });
    expect(
      off.svc.check(scaffold(), "create_task_from_template", srcArgs, 0),
    ).toMatchObject({ kind: "NEED_APPROVAL" });
    expect(off.svc.resolveExecutableSourceGate()).toBe(false);
    const on = harness();
    expect(on.svc.resolveExecutableSourceGate()).toBe(true);
  });

  it("trigger_task 语义未变（C1 ③：params 不在闸门范围）", () => {
    const { svc } = harness();
    expect(
      svc.check(
        session({
          kind: "incident",
          scopeJson: { unrestricted: true },
        } as never),
        "trigger_task",
        { taskId: "t-1", params: { target: "prod" } },
        0,
      ),
    ).toMatchObject({ kind: "ALLOW" });
  });

  it("注册表声明齐全（effectBound 必填 + 两个代码源工具 + persisted 集合）", () => {
    const bad = AGENT_TOOL_SPECS.filter(
      (t) => t.effectBound !== "call" && t.effectBound !== "persisted",
    );
    expect(bad.map((t) => t.name)).toEqual([]);
    expect(
      AGENT_TOOL_BY_NAME.get("create_task_from_template")
        ?.executableSourceFields,
    ).toEqual(["overrides"]);
    expect(
      AGENT_TOOL_BY_NAME.get("update_task")?.executableSourceFields,
    ).toEqual(["patch"]);
    // C2 准入判据的基础：会写出可执行产物的工具必须是 persisted
    for (const n of [
      "create_task_from_template",
      "update_task",
      "sop_publish",
    ]) {
      expect(AGENT_TOOL_BY_NAME.get(n)?.effectBound).toBe("persisted");
    }
  });
});

/**
 * TOOLS-05：自由文本字段不能被 shell 规则误杀。
 *
 * 这些字段的**正常内容**就含换行/`$`/`;`/`|`；无差别套用危险模式会把
 * 「写 SOP」「改任务脚本」判成注入，模型拿到的还是安全告警式文案，无法
 * 据此改写。豁免只对这些字段（及其子树）生效，且仍保留长度/深度闸。
 */
describe("AgentBoundaryService · 自由文本字段（TOOLS-05）", () => {
  /** chat + unrestricted：不受 kind 白名单/scope 干扰，只测参数扫描面。 */
  const chat = () =>
    session({ kind: "chat", scopeJson: { unrestricted: true } } as never);

  it("sop_draft 的多行 YAML 与 Markdown 正文放行", () => {
    const { svc } = harness();
    const v = svc.check(
      chat(),
      "sop_draft",
      {
        slug: "demo-sop",
        title: "演示 SOP",
        frontMatterYaml:
          "target:\n  kind: platform\ncapabilities:\n  - browser",
        bodyMarkdown:
          "# 步骤\n\n1. 打开页面 | 等待\n2. 执行 `cmd` 并检查 $HOME",
      },
      0,
    );
    expect(v.kind).toBe("ALLOW");
  });

  it("update_task 的脚本 patch（多行 + shell 元字符）放行", () => {
    const { svc } = harness();
    const v = svc.check(
      chat(),
      "update_task",
      {
        taskId: "t-1",
        patch: { script: 'if [ -z "$X" ]; then\n  echo "missing"; exit 1\nfi' },
      },
      0,
    );
    // 参数扫描通过 → 落到「需审批」闸（update_task 逐工具 approvalRequired）
    expect(v.kind).toBe("NEED_APPROVAL");
  });

  it("sop_reply_clarification 的答复正文放行；未声明字段仍被扫", () => {
    const { svc } = harness();
    const ok = svc.check(
      chat(),
      "sop_reply_clarification",
      {
        clarificationId: "c-1",
        resolution: "answered",
        answer: "按第 2 步执行：\n  $ run --check | tee log",
      },
      0,
    );
    expect(ok.kind).toBe("ALLOW");

    const denied = svc.check(
      session(),
      "get_task",
      { taskId: "t-1\nrm -rf /" },
      0,
    );
    expect(denied).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });

  it("豁免不绕过长度闸", () => {
    const { svc } = harness();
    const v = svc.check(
      chat(),
      "sop_draft",
      { slug: "s", title: "t", bodyMarkdown: "x".repeat(200_000) },
      0,
    );
    expect(v).toMatchObject({ kind: "DENY", reason: "invalid_params" });
  });
});

describe("AgentBoundaryService · 熔断计数有界 LRU（PERF-06）", () => {
  it("超上限 4096 时淘汰最久未用 (session, tool) 键，且 check/recordOutcome 刷新活跃序", () => {
    const { svc } = harness();
    const chatSession = (id: string) =>
      session({
        id,
        kind: "chat",
        scopeJson: { unrestricted: true },
      } as never);

    // 先把 s-0 与 s-1 均打到熔断阈值（3 次连续失败）
    for (let k = 0; k < 3; k += 1) {
      svc.recordOutcome("s-0", "get_task", false);
      svc.recordOutcome("s-1", "get_task", false);
    }
    // 填满到上限 4096
    for (let i = 2; i < MAX_CONSECUTIVE_FAILURE_ENTRIES; i += 1) {
      svc.recordOutcome(`s-${i}`, "get_task", false);
    }
    expect(
      (svc as unknown as { consecutiveFailures: Map<string, number> })
        .consecutiveFailures.size,
    ).toBe(MAX_CONSECUTIVE_FAILURE_ENTRIES);

    // 通过 check 命中刷新 s-0 的 LRU 顺序，s-1 保持最久未用
    expect(
      svc.check(chatSession("s-0"), "get_task", { taskId: "t-1" }, 0),
    ).toMatchObject({
      kind: "DENY",
      reason: "circuit_open",
    });

    // 再写入 20 个新会话键：最久未用的 s-1..s-20 被淘汰，s-0 仍保留在表内
    for (let j = 0; j < 20; j += 1) {
      svc.recordOutcome(`overflow-${j}`, "get_task", false);
    }
    expect(
      (svc as unknown as { consecutiveFailures: Map<string, number> })
        .consecutiveFailures.size,
    ).toBe(MAX_CONSECUTIVE_FAILURE_ENTRIES);
    expect(
      svc.check(chatSession("s-0"), "get_task", { taskId: "t-1" }, 0),
    ).toMatchObject({
      kind: "DENY",
      reason: "circuit_open",
    });
    expect(
      svc.check(chatSession("s-1"), "get_task", { taskId: "t-1" }, 0),
    ).toMatchObject({
      kind: "ALLOW",
    });
  });
});
