import {
  detectAliasCycle,
  isKnownProviderTarget,
  resolveAliasChain,
  validateAliasTargetShape,
  type LlmGatewayAliasMap,
} from "../llm-gateway-alias";
import type { AiProviderEntry } from "../../ai/ai-providers";

const OPENAI_ENTRY: AiProviderEntry = {
  id: "openai",
  label: "OpenAI",
  transport: "openai",
  baseUrl: "https://api.openai.com",
  model: "gpt-4o-mini",
  maxTokens: 4096,
  timeoutMs: 60000,
  supportsVideo: false,
  enabled: true,
};

describe("resolveAliasChain", () => {
  it("未命中别名时原样回传真实模型名", () => {
    const out = resolveAliasChain({}, "gpt-4o-mini");
    expect(out.providerId).toBeNull();
    expect(out.model).toBe("gpt-4o-mini");
    expect(out.aliasKey).toBeNull();
  });

  it("直连别名解析出 providerId 与模型", () => {
    const map: LlmGatewayAliasMap = {
      fast: { providerId: "openai", model: "gpt-4o-mini" },
    };
    const out = resolveAliasChain(map, "fast");
    expect(out.providerId).toBe("openai");
    expect(out.model).toBe("gpt-4o-mini");
    expect(out.aliasKey).toBe("fast");
  });

  it("别名指向别名时沿链解引用（最多 8 层）", () => {
    const map: LlmGatewayAliasMap = {
      fast: { providerId: "balanced", model: "x" },
      balanced: { providerId: "openai", model: "gpt-4o-mini" },
    };
    const out = resolveAliasChain(map, "fast");
    expect(out.providerId).toBe("openai");
    expect(out.model).toBe("gpt-4o-mini");
    expect(out.aliasKey).toBe("fast");
  });

  it("别名环 A→B→A 拒绝", () => {
    const map: LlmGatewayAliasMap = {
      fast: { providerId: "balanced", model: "x" },
      balanced: { providerId: "fast", model: "y" },
    };
    let err: unknown;
    try {
      resolveAliasChain(map, "fast");
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ errorCode: "LLM_GATEWAY_ALIAS_INVALID" });
  });

  it("空模型名抛请求非法", () => {
    let err: unknown;
    try {
      resolveAliasChain({}, "");
    } catch (e) {
      err = e;
    }
    expect(err).toMatchObject({ errorCode: "LLM_GATEWAY_REQUEST_INVALID" });
  });
});

describe("detectAliasCycle", () => {
  it("无环返回 null", () => {
    const map: LlmGatewayAliasMap = {
      fast: { providerId: "openai", model: "m" },
    };
    expect(detectAliasCycle(map)).toBeNull();
  });

  it("双向环返回路径文案", () => {
    const map: LlmGatewayAliasMap = {
      fast: { providerId: "balanced", model: "x" },
      balanced: { providerId: "fast", model: "y" },
    };
    expect(detectAliasCycle(map)).toContain("环");
  });
});

describe("validateAliasTargetShape", () => {
  it("空 providerId / model 给错误文案", () => {
    expect(validateAliasTargetShape({ providerId: "", model: "m" })).toContain(
      "providerId",
    );
    expect(
      validateAliasTargetShape({ providerId: "openai", model: "" }),
    ).toContain("model");
    expect(validateAliasTargetShape(null)).not.toBeNull();
  });

  it("合法目标返回 null", () => {
    expect(
      validateAliasTargetShape({ providerId: "openai", model: "gpt-4o-mini" }),
    ).toBeNull();
  });
});

describe("isKnownProviderTarget", () => {
  it("启用且 OpenAI 传输面且模型可用 → 真", () => {
    expect(isKnownProviderTarget(OPENAI_ENTRY, "gpt-4o-mini")).toBe(true);
  });

  it("停用条目 → 假", () => {
    expect(
      isKnownProviderTarget({ ...OPENAI_ENTRY, enabled: false }, "gpt-4o-mini"),
    ).toBe(false);
  });

  it("ollama 传输面 → 假", () => {
    expect(
      isKnownProviderTarget(
        { ...OPENAI_ENTRY, transport: "ollama" },
        "gpt-4o-mini",
      ),
    ).toBe(false);
  });

  it("黑名单模型 → 假", () => {
    expect(
      isKnownProviderTarget(
        { ...OPENAI_ENTRY, deniedModels: ["gpt-4o-mini"] },
        "gpt-4o-mini",
      ),
    ).toBe(false);
  });
});
