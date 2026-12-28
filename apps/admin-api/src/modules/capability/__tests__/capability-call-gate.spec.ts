/**
 * Wave 33 / C09 —— 能力调用闸的单测（CapabilityService 用内存替身）。
 *
 * 断言的是**结论与副作用**：check() 的 allowed/verdict/reason、能力源被调用次数、
 * 观测钩子收到什么、端口装配后是否真被委托；「返回 200 / 不抛错」本身不是结论。
 *
 * 验收级别：单测 / 内存替身（真 PG / 真 Nest DI 由主控收口）。
 */
jest.mock("@nestjs/common", () => ({
  Injectable: () => () => undefined,
  Optional: () => () => undefined,
  Inject: () => () => undefined,
  Logger: class Logger {
    warn(): void {
      // noop
    }
    log(): void {
      // noop
    }
    error(): void {
      // noop
    }
  },
}));

jest.mock("../../audit/audit.service", () => ({
  AuditService: class AuditService {},
}));

jest.mock("../capability.service", () => ({
  CapabilityService: class CapabilityService {},
}));

import {
  checkCapabilityCall,
  createCapabilityCallGate,
  getCapabilityCallGate,
  hasConfiguredScopePolicy,
  projectManagedLayerConfig,
  resetCapabilityCallGate,
  setCapabilityCallGate,
  type CapabilityCallGate,
  type CapabilityCallGateOptions,
  type CapabilityCallRowLike,
} from "../capability-call-gate";
import { classifyCapabilityPermission } from "../inprocess-gate";

/**
 * 内存替身能力源：`findAll` 返回固定行；`resolveFor` 只做「单层 managed 合并」
 * （等价 CapabilityService.resolveFor 在 1 层输入下的 effective），不重写策略。
 */
function stubSource(rows: readonly CapabilityCallRowLike[]) {
  return {
    findAll: jest.fn().mockResolvedValue(rows),
    resolveFor: jest.fn(
      async (dto: {
        key: string;
        layers: readonly { name: string; config: Record<string, unknown> }[];
      }) => ({
        key: dto.key,
        effective: { ...dto.layers[0].config },
        decision: "allow" as const,
      }),
    ),
  };
}

function gateOf(
  rows: readonly CapabilityCallRowLike[],
  options: CapabilityCallGateOptions = {},
) {
  const source = stubSource(rows);
  const gate = createCapabilityCallGate({
    capabilities: source as never,
    options,
  });
  return { gate, source };
}

const blockedPolicy: CapabilityCallRowLike = {
  key: "browser",
  kind: "agent",
  scope: { mode: "managed", guidance: "L3" },
};
const unconfigured: CapabilityCallRowLike = { key: "browser", kind: "agent" };
const permissive: CapabilityCallRowLike = {
  key: "browser",
  kind: "agent",
  scope: { mode: "self_service", guidance: "L3" },
};

describe("createCapabilityCallGate —— 默认放行面", () => {
  it("未装配能力源：allow，且不解析任何 key（不改变既有行为）", async () => {
    const gate = createCapabilityCallGate({});
    const decision = await gate.check("browser", {});
    expect(decision.allowed).toBe(true);
    expect(decision.verdict).toBe("allow");
    expect(decision.judged).toBeNull();
    expect(decision.capabilityKey).toBeNull();
    expect(decision.reason).toContain("未接线");
  });

  it("工具名为空/非字符串：allow，不报错", async () => {
    const { gate, source } = gateOf([blockedPolicy]);
    const decision = await gate.check("   " as string);
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("工具名为空");
    expect(source.findAll).not.toHaveBeenCalled();
  });

  it("工具未映射能力 key（显式映射表缺项）：allow 且不查注册表", async () => {
    const { gate, source } = gateOf([blockedPolicy], {
      capabilityKeysByTool: { "notify.send": "notify.send" },
    });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.capabilityKey).toBeNull();
    expect(decision.reason).toContain("未映射能力 key");
    expect(source.findAll).not.toHaveBeenCalled();
  });

  it("能力 key 未在注册表登记：allow（没配置就没有约束）", async () => {
    const { gate, source } = gateOf([]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.capabilityKey).toBe("browser");
    expect(decision.reason).toContain("未在能力注册表登记");
    expect(source.findAll).toHaveBeenCalledTimes(1);
    expect(source.resolveFor).not.toHaveBeenCalled();
  });

  it("能力行未声明 scope：allow，即使 classify 本身是 fail-closed deny", async () => {
    // 反证：把未配置的能力直接送 classify，它给的是 deny（scope 畸形 ⇒ deny）。
    expect(classifyCapabilityPermission({ key: "browser" }, "write")).toBe(
      "deny",
    );
    const { gate, source } = gateOf([unconfigured]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.verdict).toBe("allow");
    expect(decision.reason).toContain("未声明合法 scope 策略");
    expect(source.resolveFor).not.toHaveBeenCalled();
  });

  it("scope 枚举非法（mode/guidance 不认识）：按未配置放行", async () => {
    const { gate } = gateOf([
      { key: "browser", scope: { mode: "chaos", guidance: "L9" } },
    ]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("未声明合法 scope 策略");
  });

  it("能力行 enabled=false：allow，不参与治理判定", async () => {
    const { gate, source } = gateOf([{ ...blockedPolicy, enabled: false }]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("已停用");
    expect(source.resolveFor).not.toHaveBeenCalled();
  });

  it("self_service + L3：judged allow（真跑一次 resolveFor + classify）", async () => {
    const { gate, source } = gateOf([permissive], {
      modeOf: () => "read",
    });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.verdict).toBe("allow");
    expect(decision.judged).toBe("allow");
    expect(decision.reason).toContain("治理判据为 allow");
    expect(source.resolveFor).toHaveBeenCalledTimes(1);
    // managed 层投影逐字段传给 resolveFor（不丢 scope/attestation）
    const dto = source.resolveFor.mock.calls[0][0];
    expect(dto.key).toBe("browser");
    expect(dto.layers[0].name).toBe("managed");
    expect(dto.layers[0].config.scope).toEqual({
      mode: "self_service",
      guidance: "L3",
    });
  });

  it("ask 默认不拦：self_service + L3 的写调用 ⇒ allow，judged 保留 ask", async () => {
    const { gate } = gateOf([permissive]); // defaultMode=write ⇒ 判据 ask
    const decision = await gate.check("browser");
    expect(decision.judged).toBe("ask");
    expect(decision.verdict).toBe("allow");
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("ask");
    expect(decision.reason).toContain("denyOnAsk=false");
  });
});

describe("createCapabilityCallGate —— 显式 deny", () => {
  it("managed + L3：拦，allowed=false 且 reason 可读（含 key 与 mode）", async () => {
    const { gate } = gateOf([blockedPolicy]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(false);
    expect(decision.verdict).toBe("deny");
    expect(decision.judged).toBe("deny");
    expect(decision.capabilityKey).toBe("browser");
    expect(decision.mode).toBe("write");
    expect(decision.reason).toContain("拒绝");
    expect(decision.reason).toContain("browser");
    expect(decision.reason).toContain("mode=write");
  });

  it("managed 无背书 signer：拦（restrict deny 不可被下层撤销）", async () => {
    const { gate } = gateOf([
      {
        key: "browser",
        kind: "agent",
        scope: { mode: "managed", guidance: "L2" },
        attestation: null,
      },
    ]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(false);
    expect(decision.verdict).toBe("deny");
    expect(decision.judged).toBe("deny");
  });

  it("managed + 已背书 signer ⇒ 不拦（ask 走默认放行）", async () => {
    const { gate } = gateOf([
      {
        key: "browser",
        kind: "agent",
        scope: { mode: "managed", guidance: "L2" },
        attestation: { signer: "acf-managed" },
      },
    ]);
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.verdict).toBe("allow");
    expect(decision.judged).toBe("ask");
  });

  it("denyOnAsk=true：ask 收紧为拦，reason 点名开关", async () => {
    const { gate } = gateOf([permissive], { denyOnAsk: true });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(false);
    expect(decision.judged).toBe("ask");
    expect(decision.reason).toContain("denyOnAsk=true");
  });

  it("只读能力承接写调用：accessOf 提示 read + mode=write ⇒ 拦", async () => {
    const { gate } = gateOf([permissive], {
      modeOf: () => "write",
      accessOf: () => "read",
    });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(false);
    expect(decision.reason).toContain("拒绝");
  });

  it("resolveCapabilityKey 优先于映射表：自定义解析命中登记行 ⇒ 按该 key 判定", async () => {
    const { gate, source } = gateOf([blockedPolicy], {
      resolveCapabilityKey: (toolName) =>
        toolName === "browser.open" ? "browser" : null,
      capabilityKeysByTool: { "browser.open": "ignored" },
    });
    const decision = await gate.check("browser.open");
    expect(source.resolveFor).toHaveBeenCalledTimes(1);
    expect(source.resolveFor.mock.calls[0][0].key).toBe("browser");
    expect(decision.allowed).toBe(false);
  });
});

describe("createCapabilityCallGate —— 异常与观测", () => {
  it("能力源抛错：默认向上抛（不静默吞掉部署级故障）", async () => {
    const source = {
      findAll: jest.fn().mockRejectedValue(new Error("pg down")),
      resolveFor: jest.fn(),
    };
    const gate = createCapabilityCallGate({ capabilities: source as never });
    await expect(gate.check("browser")).rejects.toThrow("pg down");
  });

  it("failOpenOnError=true：异常降级为 allow 并 warn", async () => {
    const warn = jest.fn();
    const source = {
      findAll: jest.fn().mockRejectedValue(new Error("pg down")),
      resolveFor: jest.fn(),
    };
    const gate = createCapabilityCallGate({
      capabilities: source as never,
      options: { failOpenOnError: true, warn },
    });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("fail-open");
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("browser");
  });

  it("onDecision 钩子抛错：只 warn，不改变判定", async () => {
    const warn = jest.fn();
    const seen: string[] = [];
    const { gate } = gateOf([blockedPolicy], {
      warn,
      onDecision: (decision) => {
        seen.push(decision.verdict);
        throw new Error("hook boom");
      },
    });
    const decision = await gate.check("browser");
    expect(decision.allowed).toBe(false);
    expect(seen).toEqual(["deny"]);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("端口装配（工具执行处的注入口）", () => {
  afterEach(() => {
    resetCapabilityCallGate();
  });

  it("未接线：checkCapabilityCall 返回 allow 兜底结论", async () => {
    resetCapabilityCallGate();
    expect(getCapabilityCallGate()).toBeNull();
    const decision = await checkCapabilityCall("browser", {});
    expect(decision.allowed).toBe(true);
    expect(decision.reason).toContain("未接线");
  });

  it("装配后委托给真闸；拆卸后回到 allow", async () => {
    const { gate } = gateOf([blockedPolicy]);
    setCapabilityCallGate(gate);
    expect(getCapabilityCallGate()).toBe(gate);
    const blocked = await checkCapabilityCall("browser", {});
    expect(blocked.allowed).toBe(false);

    setCapabilityCallGate(null);
    const allowed = await checkCapabilityCall("browser", {});
    expect(allowed.allowed).toBe(true);
  });

  it("setCapabilityCallGate 接收任意实现（接口足够窄）", async () => {
    const custom: CapabilityCallGate = {
      check: async (toolName: string) => ({
        allowed: true,
        verdict: "allow" as const,
        judged: null,
        reason: `custom:${toolName}`,
        toolName,
        capabilityKey: null,
        mode: "read" as const,
      }),
    };
    setCapabilityCallGate(custom);
    const decision = await checkCapabilityCall("anything");
    expect(decision.reason).toBe("custom:anything");
  });
});

describe("导出的小工具（判据前置条件）", () => {
  it("hasConfiguredScopePolicy：合法三态 × 三档 guidance 才为 true", () => {
    expect(hasConfiguredScopePolicy({ mode: "managed", guidance: "L1" })).toBe(
      true,
    );
    expect(
      hasConfiguredScopePolicy({ mode: "supervised", guidance: "L2" }),
    ).toBe(true);
    expect(
      hasConfiguredScopePolicy({ mode: "self_service", guidance: "L3" }),
    ).toBe(true);
    expect(hasConfiguredScopePolicy(null)).toBe(false);
    expect(hasConfiguredScopePolicy({ mode: "managed" })).toBe(false);
    expect(hasConfiguredScopePolicy({ mode: "managed", guidance: "L4" })).toBe(
      false,
    );
    expect(hasConfiguredScopePolicy(["managed"])).toBe(false);
  });

  it("projectManagedLayerConfig：只搬运存在的字段，空串不落层", () => {
    expect(
      projectManagedLayerConfig({
        kind: "agent",
        scope: { mode: "self_service", guidance: "L3" },
        version: "v1",
        versionPin: " ",
        attestation: { signer: "s" },
      }),
    ).toEqual({
      kind: "agent",
      scope: { mode: "self_service", guidance: "L3" },
      version: "v1",
      attestation: { signer: "s" },
    });
    expect(projectManagedLayerConfig({})).toEqual({});
  });
});
