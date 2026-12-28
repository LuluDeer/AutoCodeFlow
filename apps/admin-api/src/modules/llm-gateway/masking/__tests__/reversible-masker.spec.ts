import type { AuditService } from "../../../audit/audit.service";
import type { SystemConfigService } from "../../../config/config.service";
import { LlmGatewayError } from "../../llm-gateway.errors";
import { LlmMaskingService } from "../llm-masking.service";
import {
  computePolicyFingerprint,
  DEFAULT_MASKING_POLICY,
  MaskingSessionContext,
  type MaskingPolicy,
} from "../masking.types";
import {
  isValidBankCard,
  isValidCnId,
  isValidPrivateIp,
  maskMessages,
  maskOutboundText,
  StreamingUnmasker,
  unmaskInboundText,
  unmaskToolCalls,
  validateAllowlistPattern,
} from "../reversible-masker.util";

function enabledPolicy(overrides: Partial<MaskingPolicy> = {}): MaskingPolicy {
  return {
    ...DEFAULT_MASKING_POLICY,
    enabled: true,
    categories: {
      ...DEFAULT_MASKING_POLICY.categories,
      ...(overrides.categories ?? {}),
    },
    ...overrides,
    ...(overrides.categories
      ? {
          categories: {
            ...DEFAULT_MASKING_POLICY.categories,
            ...overrides.categories,
          },
        }
      : {}),
  };
}

describe("reversible-masker.util", () => {
  it("masks and transparently restores secrets, PII, private IPs, and custom glossary terms", () => {
    const policy = enabledPolicy({
      customGlossary: [
        { term: "天穹计划", replacementPrefix: "PROJ", action: "mask" },
        { term: "Project Aurora", action: "mask" },
      ],
    });
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));

    const sample = [
      "部署 天穹计划 (Project Aurora) 到 10.24.8.12/24，联系 alice.wang@corp.com 或 13812345678。",
      "客户证件 11010519491231002X，结算卡 6222 0212 3456 7890 128，不合法卡 6222 0212 3456 7890 129。",
      "数据库 DSN postgres://app:SuperPass99@192.168.10.5:5432/prod，密钥 sk-proj-1234567890abcdef1234。",
      "重复引用 alice.wang@corp.com 必须映射为同一占位符。",
    ].join("\n");

    const out = maskOutboundText(sample, policy, ctx);
    expect(out.blocked).toBe(false);
    expect(out.masked).toContain("[ACF_PROJ_1]");
    expect(out.masked).toContain("[ACF_TERM_1]");
    expect(out.masked).toContain("[ACF_NET_IP_1]");
    expect(out.masked).toContain("[ACF_NET_IP_2]");
    expect(out.masked).toContain("[ACF_PII_EMAIL_1]");
    expect(out.masked).toContain("[ACF_PII_PHONE_1]");
    expect(out.masked).toContain("[ACF_PII_CNID_1]");
    expect(out.masked).toContain("[ACF_PII_CARD_1]");
    expect(out.masked).toContain(
      "postgres://app:[ACF_SECRET_1]@[ACF_NET_IP_2]:5432/prod",
    );
    expect(out.masked).toContain("[ACF_SECRET_2]");
    // 不合法 Luhn 银行卡不被误伤
    expect(out.masked).toContain("6222 0212 3456 7890 129");
    // 原文敏感内容全部从出站文本消失
    expect(out.masked).not.toContain("alice.wang@corp.com");
    expect(out.masked).not.toContain("SuperPass99");
    expect(out.masked).not.toContain("sk-proj-1234567890abcdef1234");
    expect(out.masked).not.toContain("11010519491231002X");
    expect(out.masked).not.toContain("天穹计划");
    expect(out.masked).not.toContain("Project Aurora");

    // 同一邮箱两次出现复用同一占位符
    const emailMatches = out.masked.match(/\[ACF_PII_EMAIL_1\]/g) ?? [];
    expect(emailMatches).toHaveLength(2);
    expect(out.stats.hitsByCategory.email).toBe(2);
    expect(out.stats.maskedByCategory.email).toBe(2);
    expect(out.stats.hitsByCategory.customGlossary).toBe(2);
    expect(out.stats.hitsByCategory.secret).toBe(2);

    // 入站还原：逐字节恢复原始明文
    const restored = unmaskInboundText(out.masked, ctx);
    expect(restored).toBe(sample);

    // 序列化上下文绝不泄露明文
    const serializedCtx = JSON.stringify(ctx);
    expect(serializedCtx).not.toContain("alice.wang@corp.com");
    expect(serializedCtx).not.toContain("SuperPass99");
    expect(serializedCtx).not.toContain("天穹计划");

    ctx.destroy();
    expect(ctx.isDestroyed()).toBe(true);
    expect(ctx.tokenCount()).toBe(0);
    expect(ctx.resolveToken("[ACF_SECRET_1]")).toBeUndefined();
  });

  it("handles allowlist globs, exact matches, and safe regexes while rejecting ReDoS patterns", () => {
    expect(validateAllowlistPattern("*@example.com")).toBeNull();
    expect(validateAllowlistPattern("10.0.0.1")).toBeNull();
    expect(
      validateAllowlistPattern("/^dev-[a-z0-9]+@acme\\.test$/i"),
    ).toBeNull();

    // ReDoS / unsafe regexes rejected
    expect(validateAllowlistPattern("/(a+)+$/")).not.toBeNull();
    expect(validateAllowlistPattern("/([a-z]+){2,10}/")).not.toBeNull();
    expect(validateAllowlistPattern("/(foo)\\1/")).not.toBeNull();
    expect(validateAllowlistPattern("/(?=abc)def/")).not.toBeNull();

    const policy = enabledPolicy({
      allowlistPatterns: ["*@example.com", "10.0.0.1"],
    });
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));
    const text =
      "public demo@example.com and 10.0.0.1 stay; private ceo@realcorp.io and 10.0.0.99 get masked.";

    const res = maskOutboundText(text, policy, ctx);
    expect(res.masked).toContain("demo@example.com");
    expect(res.masked).toContain("10.0.0.1");
    expect(res.masked).not.toContain("ceo@realcorp.io");
    expect(res.masked).not.toContain("10.0.0.99");
    expect(res.masked).toContain("[ACF_PII_EMAIL_1]");
    expect(res.masked).toContain("[ACF_NET_IP_1]");
    ctx.destroy();
  });

  it("supports warn-only mode and block mode without leaking plaintext in blockedReason", () => {
    const secretText =
      "Use token sk-live-1234567890abcdef123456 with bob@corp.com";

    // warn mode: counts hits without mutating or blocking
    const warnPolicy = enabledPolicy({ mode: "warn" });
    const warnCtx = new MaskingSessionContext(
      computePolicyFingerprint(warnPolicy),
    );
    const warnRes = maskOutboundText(secretText, warnPolicy, warnCtx);
    expect(warnRes.blocked).toBe(false);
    expect(warnRes.masked).toBe(secretText);
    expect(warnRes.stats.totalWarned).toBe(2);
    expect(warnRes.stats.totalMasked).toBe(0);
    warnCtx.destroy();

    // per-category block inside mask mode
    const blockSecretPolicy = enabledPolicy({
      mode: "mask",
      categories: { ...DEFAULT_MASKING_POLICY.categories, secret: "block" },
    });
    const blockCtx = new MaskingSessionContext(
      computePolicyFingerprint(blockSecretPolicy),
    );
    const blockRes = maskOutboundText(secretText, blockSecretPolicy, blockCtx);
    expect(blockRes.blocked).toBe(true);
    expect(blockRes.masked).toBe("");
    expect(blockRes.blockedReason).toContain("secret");
    expect(blockRes.blockedReason).not.toContain("sk-live");
    expect(blockRes.blockedReason).not.toContain("bob@corp.com");
    expect(blockRes.stats.blockedByCategory.secret).toBe(1);
    blockCtx.destroy();
  });

  it("avoids placeholder collisions when input already contains literal [ACF_SECRET_1]", () => {
    const policy = enabledPolicy();
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));
    const input =
      "Format example: [ACF_SECRET_1]. Real key: sk-proj-99998888777766665555.";

    const out = maskOutboundText(input, policy, ctx);
    expect(out.masked).toContain("Format example: [ACF_SECRET_1].");
    expect(out.masked).toContain("Real key: [ACF_SECRET_2].");
    expect(unmaskInboundText(out.masked, ctx)).toBe(input);
    ctx.destroy();
  });

  it("masks multimodal messages and tool_calls immutably, and restores tool_calls JSON safely", () => {
    const policy = enabledPolicy();
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));
    const pemSecret =
      "-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEAtestline\n-----END RSA PRIVATE KEY-----";
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: `Query user alice@corp.com with key:\n${pemSecret}`,
          },
          {
            type: "image_url",
            image_url: { url: "https://example.com/a.png" },
          },
        ],
      },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "call_1",
            type: "function" as const,
            function: {
              name: "lookup",
              arguments: JSON.stringify({ email: "alice@corp.com" }),
            },
          },
        ],
      },
    ];

    const res = maskMessages(messages, policy, ctx);
    expect(res.blocked).toBe(false);
    // 原对象未被就地修改
    expect((messages[0].content[0] as { text: string }).text).toContain(
      "alice@corp.com",
    );
    // 跨消息复用同一占位符
    expect(res.masked[1].tool_calls?.[0].function.arguments).toBe(
      '{"email":"[ACF_PII_EMAIL_1]"}',
    );

    const restoredCalls = unmaskToolCalls(
      [
        {
          id: "call_2",
          type: "function",
          function: {
            name: "save_secret",
            arguments: JSON.stringify({
              email: "[ACF_PII_EMAIL_1]",
              pem: "[ACF_SECRET_1]",
            }),
          },
        },
      ],
      ctx,
    );
    expect(restoredCalls).toBeDefined();
    // 含换行符的多行 PEM 私钥还原后依然保持合法 JSON
    const parsedArgs = JSON.parse(restoredCalls![0].function.arguments);
    expect(parsedArgs.email).toBe("alice@corp.com");
    expect(parsedArgs.pem).toBe(pemSecret);
    ctx.destroy();
  });

  it("validates CN ID checksum, Luhn bank card, and private IPv4 ranges accurately", () => {
    expect(isValidCnId("11010519491231002X")).toBe(true);
    expect(isValidCnId("110105194912310021")).toBe(false); // bad checksum
    expect(isValidCnId("110105199902300011")).toBe(false); // Feb 30 invalid

    expect(isValidBankCard("6222 0212 3456 7890 128")).toBe(true);
    expect(isValidBankCard("4532-0151-1283-0366")).toBe(true);
    expect(isValidBankCard("6222 0212 3456 7890 129")).toBe(false);
    expect(isValidBankCard("0000000000000000")).toBe(false);

    expect(isValidPrivateIp("10.0.1.5/24")).toBe(true);
    expect(isValidPrivateIp("172.16.0.1")).toBe(true);
    expect(isValidPrivateIp("172.32.0.1")).toBe(false);
    expect(isValidPrivateIp("192.168.1.10")).toBe(true);
    expect(isValidPrivateIp("127.0.0.1")).toBe(false);
    expect(isValidPrivateIp("8.8.8.8")).toBe(false);
  });

  it("StreamingUnmasker restores tokens split arbitrarily across SSE chunks without re-expansion", () => {
    const policy = enabledPolicy();
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));
    const source =
      "Email alice@corp.com and key sk-ant-abcdef1234567890abcdef and IP 10.10.20.30";
    const { masked } = maskOutboundText(source, policy, ctx);

    // 1) 逐字节（1 char/chunk）流式还原测试
    const charUnmasker = new StreamingUnmasker(ctx);
    let rebuiltByChar = "";
    for (const ch of masked) {
      rebuiltByChar += charUnmasker.push(ch);
    }
    rebuiltByChar += charUnmasker.flush();
    expect(rebuiltByChar).toBe(source);

    // 2) 普通 `[0]` 不扣留，含嵌套 `[ACF_[ACF_SECRET_1]` 与截断尾部正确处理
    const stream = new StreamingUnmasker(ctx);
    expect(stream.push("arr[0] = 1; ")).toBe("arr[0] = 1; ");
    expect(stream.pendingLength).toBe(0);

    const p1 = stream.push("prefix [ACF_[ACF_PII_");
    expect(p1).toBe("prefix [ACF_");
    expect(stream.pendingLength).toBe("[ACF_PII_".length);

    const p2 = stream.push("EMAIL_1] tail [ACF_SE");
    expect(p2).toBe("alice@corp.com tail ");
    expect(stream.pendingLength).toBe("[ACF_SE".length);

    // 流在未闭合前缀处结束：flush 原样吐出不丢字节
    expect(stream.flush()).toBe("[ACF_SE");
    expect(stream.pendingLength).toBe(0);

    ctx.destroy();
  });

  it("StreamingUnmasker jsonStringEscape keeps streamed tool-call JSON valid for multi-line PEM keys, quotes, and backslashes", () => {
    const policy = enabledPolicy();
    const ctx = new MaskingSessionContext(computePolicyFingerprint(policy));

    const pemKey = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAtestLineOne",
      "MIIEowIBAAKCAQEAtestLineTwo",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const quotedSecret = `pass"with\\slash\nline2`;

    const pemToken = ctx.getOrCreateToken(
      "SECRET",
      pemKey,
      "secret",
      200,
    ).token!;
    const quoteToken = ctx.getOrCreateToken(
      "SECRET",
      quotedSecret,
      "secret",
      200,
    ).token!;

    const streamedRawArgs = JSON.stringify({
      privateKey: pemToken,
      password: quoteToken,
      nested: { ok: true },
    });

    // Stream 1 char at a time to test chunk boundary slicing inside placeholders
    const unmasker = new StreamingUnmasker(ctx, { jsonStringEscape: true });
    let rebuilt = "";
    for (const ch of streamedRawArgs) {
      rebuilt += unmasker.push(ch);
    }
    rebuilt += unmasker.flush();

    const parsed = JSON.parse(rebuilt) as {
      privateKey: string;
      password: string;
      nested: { ok: boolean };
    };
    expect(parsed.privateKey).toBe(pemKey);
    expect(parsed.password).toBe(quotedSecret);
    expect(parsed.nested).toEqual({ ok: true });

    ctx.destroy();
  });
});

describe("LlmMaskingService", () => {
  function createServiceHarness() {
    const store = new Map<string, string>();
    const listeners = new Set<(key?: string) => void>();
    const findOne = jest.fn(async (key: string) => {
      const value = store.get(key);
      if (value === undefined) {
        throw new Error("CONFIG_ITEM_NOT_FOUND");
      }
      return { key, value };
    });
    const upsert = jest.fn(async (dto: { key: string; value: string }) => {
      store.set(dto.key, dto.value);
      return { key: dto.key, value: dto.value };
    });
    const registerInvalidationListener = jest.fn(
      (cb: (key?: string) => void) => {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    );
    const auditLog = jest.fn(async (_payload: unknown) => undefined);

    const service = new LlmMaskingService(
      {
        findOne,
        upsert,
        registerInvalidationListener,
      } as unknown as SystemConfigService,
      { log: auditLog } as unknown as AuditService,
    );
    service.onModuleInit();

    return { service, store, listeners, findOne, upsert, auditLog };
  }

  it("caches policy with TTL, invalidates on update/event, audits without plaintext, and runs live preview", async () => {
    const { service, findOne, upsert, auditLog, listeners } =
      createServiceHarness();

    // 默认未落库时安全回落关闭策略，且命中 5s 缓存
    const initial1 = await service.getPolicy();
    const initial2 = await service.getPolicy();
    expect(initial1.enabled).toBe(false);
    expect(initial1.policyFingerprint).toHaveLength(64);
    expect(initial2.policyFingerprint).toBe(initial1.policyFingerprint);
    expect(findOne).toHaveBeenCalledTimes(1);

    // 保存策略并验证审计仅落类别/数量/指纹（不含术语明文）
    const saved = await service.savePolicy(
      {
        enabled: true,
        mode: "mask",
        categories: {
          secret: "mask",
          email: "mask",
          phone: "mask",
          cnId: "block",
          bankCard: "mask",
          privateIp: "mask",
        },
        customGlossary: [
          { term: "机密代号X", replacementPrefix: "CODE", action: "mask" },
        ],
        allowlistPatterns: ["*@example.com"],
        maxReplacementsPerRequest: 100,
      },
      { userId: 7, username: "sec-admin", ip: "127.0.0.1" },
    );

    expect(upsert).toHaveBeenCalledTimes(1);
    expect(saved.enabled).toBe(true);
    expect(saved.policyFingerprint).not.toBe(initial1.policyFingerprint);
    expect(auditLog).toHaveBeenCalledTimes(1);
    const auditSerialized = JSON.stringify(auditLog.mock.calls[0][0]);
    expect(auditSerialized).toContain(saved.policyFingerprint);
    expect(auditSerialized).not.toContain("机密代号X");

    // Try Masking 实时沙箱：带 sampleAssistantReply 验证双向替换与还原
    const preview = await service.preview(
      "请帮我排查 机密代号X 邮箱 ops@corp.com 的 SQL 问题",
      "已为 [ACF_CODE_1] 生成修复脚本，通知 [ACF_PII_EMAIL_1]。",
    );
    expect(preview.blocked).toBe(false);
    expect(preview.maskedOutbound).toContain("[ACF_CODE_1]");
    expect(preview.maskedOutbound).toContain("[ACF_PII_EMAIL_1]");
    expect(preview.restoredInbound).toBe(
      "已为 机密代号X 生成修复脚本，通知 ops@corp.com。",
    );
    expect(preview.stats.maskedByCategory.customGlossary).toBe(1);
    expect(preview.stats.maskedByCategory.email).toBe(1);

    // 预览覆盖（不落库）：测试 block 场景
    const blockPreview = await service.preview(
      "身份证 11010519491231002X",
      undefined,
      { enabled: true },
    );
    expect(blockPreview.blocked).toBe(true);
    expect(blockPreview.maskedOutbound).toBe("");
    expect(blockPreview.blockedReason).toContain("cnId");

    // 跨实例失效监听器触发后重新回源
    for (const listener of listeners) {
      listener(LlmMaskingService.CONFIG_KEY);
    }
    await service.getPolicy();
    expect(findOne).toHaveBeenCalledTimes(2);

    // 非法 ReDoS 白名单规则拒绝保存
    await expect(
      service.savePolicy({
        enabled: true,
        mode: "mask",
        categories: DEFAULT_MASKING_POLICY.categories,
        allowlistPatterns: ["/(a+)+$/"],
      }),
    ).rejects.toBeInstanceOf(LlmGatewayError);

    service.onModuleDestroy();
  });
});
