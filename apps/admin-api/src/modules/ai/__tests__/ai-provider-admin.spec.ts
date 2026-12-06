/**
 * 模型接入的**写面**（设置页"接入端点 / 按用途分配"）。
 *
 * 这里的每条断言都对应一个"写错了不报错、只会悄悄坏"的形态：
 *  · 密钥 `***` 被当成真实密钥写库 → 用户下次调用 401；
 *  · 清空密钥时把整条配置删掉 → 历史不可追溯（应写空串）；
 *  · 删除条目留下孤儿密钥 → 纯负债；
 *  · 用途分配写错键名（routes.xxx）→ 路由静默不生效；
 *  · 配了 `SEC_SECRETS_KEY` 却仍把 apiKey 明文落库（= C4 没生效）；
 *  · 没配 `SEC_SECRETS_KEY` 却写不进明文（= 降级面被改坏，存量部署升级即坏）。
 */
import { Test, type TestingModule } from "@nestjs/testing";
import { getRepositoryToken } from "@nestjs/typeorm";
import { ConfigService } from "@nestjs/config";
import { AiService } from "../ai.service";
import { SystemConfigService } from "../../config/config.service";
import { SystemConfig } from "../../config/entities/system-config.entity";
import { ConfigHistory } from "../../config/entities/config-history.entity";

jest.mock("axios");

interface Harness {
  service: AiService;
  store: Map<string, string>;
  upserts: Array<Record<string, unknown>>;
  removes: string[];
}

async function harness(
  values: Record<string, string> = {},
  /**
   * SEC-02：配置即模拟 env `SEC_SECRETS_KEY`（配置键 `secrets.key`）。缺省
   * 不配置 ⇒ 降级模式（明文落库）——既有用例全部走的正是这条路径，所以它们
   * 同时是「无 key 时行为逐字节不变」的回归证据。
   */
  secretsKey?: string,
): Promise<Harness> {
  const store = new Map<string, string>(Object.entries(values));
  const upserts: Array<Record<string, unknown>> = [];
  const removes: string[] = [];
  const systemConfig = {
    findOne: jest.fn(async (key: string) =>
      store.has(key) ? { key, value: store.get(key) } : null,
    ),
    // 单线程语义：立即执行回调，读面走同一份内存 store（锁的真实跨实例语义
    // 在 config.service 侧验证）。
    withAdvisoryLock: jest.fn(
      async (
        _key: string,
        fn: (
          read: (k: string) => Promise<{ key: string; value?: string } | null>,
        ) => Promise<void>,
      ) =>
        fn(async (k: string) =>
          store.has(k) ? { key: k, value: store.get(k) } : null,
        ),
    ),
    upsert: jest.fn(async (dto: Record<string, unknown>) => {
      upserts.push(dto);
      store.set(String(dto.key), String(dto.value ?? ""));
      return dto;
    }),
    remove: jest.fn(async (key: string, opts?: unknown) => {
      removes.push(key);
      store.delete(key);
      return { deleted: true, key, opts };
    }),
  };
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      AiService,
      {
        provide: ConfigService,
        useValue: {
          // 只有 `secrets.key` 需要真实回值；其余键沿用既有「回落缺省」替身。
          get: (key: string, def?: unknown) =>
            key === "secrets.key" ? (secretsKey ?? def ?? "") : def,
        },
      },
      { provide: SystemConfigService, useValue: systemConfig },
    ],
  }).compile();
  return { service: module.get(AiService), store, upserts, removes };
}

const validProvider = {
  id: "qwen-vl",
  label: "通义千问 VL",
  baseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
  model: "qwen-vl-max",
  maxTokens: 8192,
  timeoutMs: 120_000,
  supportsVideo: true,
};

afterEach(() => jest.clearAllMocks());

describe("saveProvider", () => {
  it("写入注册表 JSON（**不含密钥**）", async () => {
    const h = await harness();
    await h.service.saveProvider(validProvider);

    const registry = JSON.parse(h.store.get("ai.providers") ?? "[]");
    const saved = registry.find((e: { id: string }) => e.id === "qwen-vl");
    expect(saved).toMatchObject({ supportsVideo: true, maxTokens: 8192 });
    // 首次保存会把旧键合成的三条一并物化（此后以注册表为准，见 service 注释）
    expect(registry.map((e: { id: string }) => e.id).sort()).toEqual([
      "ollama",
      "openai",
      "qwen",
      "qwen-vl",
    ]);
    expect(JSON.stringify(registry)).not.toContain("apiKey");
  });

  it("apiKey 传 *** → 不写密钥（回显掩码不该覆盖真密钥）", async () => {
    const h = await harness();
    await h.service.saveProvider({ ...validProvider, apiKey: "***" });
    expect(h.upserts.map((u) => u.key)).toEqual(["ai.providers"]);
  });

  it("apiKey 传真实值 → 单独写 isSecret 键", async () => {
    const h = await harness();
    await h.service.saveProvider({ ...validProvider, apiKey: "sk-real" });
    const keyDto = h.upserts.find(
      (u) => u.key === "ai.providers.qwen-vl.apiKey",
    );
    expect(keyDto).toMatchObject({ value: "sk-real", isSecret: true });
  });

  it("apiKey 传空串 → 写空值（保留 isSecret 元数据，不删行）", async () => {
    const h = await harness();
    await h.service.saveProvider({ ...validProvider, apiKey: "" });
    const keyDto = h.upserts.find(
      (u) => u.key === "ai.providers.qwen-vl.apiKey",
    );
    expect(keyDto).toMatchObject({ value: "", isSecret: true });
    expect(h.removes).toHaveLength(0);
  });

  it("apiKey 省略（undefined）→ 不触碰密钥行（PUT 只改 model 不得清空凭据）", async () => {
    const h = await harness();
    await h.service.saveProvider({ ...validProvider, apiKey: undefined });
    // 只写注册表，不得出现 apiKey 的 upsert（否则等于把真密钥写成空串）
    expect(h.upserts.map((u) => u.key)).toEqual(["ai.providers"]);
    expect(h.upserts.some((u) => u.key === "ai.providers.qwen-vl.apiKey")).toBe(
      false,
    );
  });

  it("非法 id / 非 http baseUrl / 空模型名 → 400 语义的可读错误", async () => {
    const h = await harness();
    await expect(
      h.service.saveProvider({ ...validProvider, id: "Bad ID" }),
    ).rejects.toThrow(/模型接入配置不合法/);
    await expect(
      h.service.saveProvider({ ...validProvider, baseUrl: "ftp://x" }),
    ).rejects.toThrow(/baseUrl/);
    await expect(
      h.service.saveProvider({ ...validProvider, model: "  " }),
    ).rejects.toThrow(/模型名/);
    expect(h.upserts).toHaveLength(0);
  });

  it("同名重复保存 = 覆盖（不是重复追加）", async () => {
    const h = await harness();
    await h.service.saveProvider(validProvider);
    await h.service.saveProvider({ ...validProvider, model: "qwen-vl-plus" });
    const registry = JSON.parse(h.store.get("ai.providers") ?? "[]");
    const same = registry.filter((e: { id: string }) => e.id === "qwen-vl");
    expect(same).toHaveLength(1);
    expect(same[0].model).toBe("qwen-vl-plus");
  });
});

/**
 * 并发反证（audit-tx-isolation 残留）：`saveProvider` / `deleteProvider` 对
 * `ai.providers` 是跨请求 read-modify-write。修复前无锁 ⇒ 两笔保存都从同一
 * 旧快照出发，后写整份覆盖先写（丢一条 provider）。
 *
 * 这里用 mock 精确制造危险交错：
 *  ① 第一笔进入锁后，卡在第一次读（`ai.providers`）上；
 *  ② 第二笔发起，必须**在锁外等待**（回调不得启动）；
 *  ③ 放行第一笔读 ⇒ 它写完注册表；
 *  ④ 第二笔拿到锁后从持锁 master 连接读到第一笔的结果 ⇒ 两笔都落库。
 *
 * 若锁被拿掉，第 ② 步第二笔会同时读旧快照，第 ④ 步写出的 JSON 只有第二笔
 * —— 断言会失败。单线程行为由上面的既有用例覆盖（harness 里锁立即执行）。
 */
describe("provider 注册表并发写（advisory lock 反证）", () => {
  it("两笔交错 saveProvider 都成功，最终注册表包含两者", async () => {
    const store = new Map<string, string>();
    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });

    let lockDepth = 0;
    let overlapViolation = false;
    const lockReads: string[] = [];
    let firstReadGated = false;
    let firstCallbackStarted!: () => void;
    const firstCallbackGate = new Promise<void>((resolve) => {
      firstCallbackStarted = resolve;
    });
    let callbackStartedCount = 0;
    // 真 advisory lock 的替身：锁住的是「回调执行权」，后到者在锁外排队，
    // 前一个回调 return（或 throw）后才启动自己的回调。
    let lockChain: Promise<unknown> = Promise.resolve();
    const withAdvisoryLock = jest.fn(
      async (
        _key: string,
        fn: (
          read: (k: string) => Promise<{ key: string; value?: string } | null>,
        ) => Promise<void>,
      ): Promise<void> => {
        const previous = lockChain;
        let release!: () => void;
        lockChain = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        if (lockDepth > 0) overlapViolation = true;
        lockDepth += 1;
        callbackStartedCount += 1;
        if (callbackStartedCount === 1) firstCallbackStarted();
        const read = async (k: string) => {
          lockReads.push(k);
          if (k === "ai.providers" && !firstReadGated) {
            firstReadGated = true;
            await firstReadGate;
          }
          return store.has(k) ? { key: k, value: store.get(k) } : null;
        };
        try {
          return await fn(read);
        } finally {
          lockDepth -= 1;
          release();
        }
      },
    );

    const systemConfig = {
      findOne: jest.fn(async (key: string) =>
        store.has(key) ? { key, value: store.get(key) } : null,
      ),
      withAdvisoryLock,
      upsert: jest.fn(async (dto: { key: string; value?: string }) => {
        store.set(dto.key, String(dto.value ?? ""));
        return dto;
      }),
      remove: jest.fn(async (key: string) => {
        store.delete(key);
        return { deleted: true };
      }),
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AiService,
        {
          provide: ConfigService,
          useValue: { get: (_key: string, def?: unknown) => def },
        },
        { provide: SystemConfigService, useValue: systemConfig },
      ],
    }).compile();
    const service = module.get(AiService);

    const first = service.saveProvider({
      ...validProvider,
      id: "provider-a",
    });
    // 第一笔已进入回调并卡在第一次读（ai.providers）上。
    await firstCallbackGate;
    const second = service.saveProvider({
      ...validProvider,
      id: "provider-b",
    });
    // 第二笔不得在第一笔持锁期间启动回调，也不得先读到旧快照。
    await Promise.resolve();
    expect(systemConfig.withAdvisoryLock).toHaveBeenCalledTimes(2);
    expect(callbackStartedCount).toBe(1);
    expect(overlapViolation).toBe(false);
    releaseFirstRead();
    await Promise.all([first, second]);

    const ids = JSON.parse(store.get("ai.providers") ?? "[]").map(
      (e: { id: string }) => e.id,
    );
    expect(ids).toContain("provider-a");
    expect(ids).toContain("provider-b");
    // 锁内所有读都走持锁读面（master），而不是 findOne（缓存/副本）。
    expect(lockReads).toContain("ai.providers");
    expect(systemConfig.findOne).not.toHaveBeenCalled();
  });
});

describe("deleteProvider", () => {
  it("删除条目并清掉它的密钥行（孤儿密钥是纯负债）", async () => {
    const h = await harness();
    await h.service.saveProvider({ ...validProvider, apiKey: "sk-real" });
    await h.service.deleteProvider("qwen-vl");

    const ids = JSON.parse(h.store.get("ai.providers") ?? "[]").map(
      (e: { id: string }) => e.id,
    );
    expect(ids).not.toContain("qwen-vl");
    expect(h.removes).toEqual(["ai.providers.qwen-vl.apiKey"]);
  });

  it("删除不存在的 id → 404 语义", async () => {
    const h = await harness();
    await expect(h.service.deleteProvider("nope")).rejects.toThrow(/不存在/);
  });
});

describe("assignRoute", () => {
  it("写 purpose 的 provider/model 两个键（空 = 跟随全局）", async () => {
    const h = await harness();
    await h.service.assignRoute("video", "qwen-vl", "qwen-vl-max");

    expect(h.store.get("ai.routes.video.provider")).toBe("qwen-vl");
    expect(h.store.get("ai.routes.video.model")).toBe("qwen-vl-max");
  });

  it("清空分配 = 写空串（回到跟随全局）", async () => {
    const h = await harness({ "ai.routes.agent.provider": "cheap" });
    await h.service.assignRoute("agent", "", "");
    expect(h.store.get("ai.routes.agent.provider")).toBe("");
  });
});

describe("providerAdminView", () => {
  it("回带注册表 + 各用途当前指向（前端据此画「继承/覆盖」）", async () => {
    const h = await harness({
      "ai.providers": JSON.stringify([{ ...validProvider, enabled: true }]),
      "ai.providers.qwen-vl.apiKey": "sk-x",
      "ai.routes.video.provider": "qwen-vl",
    });
    const view = await h.service.providerAdminView();
    expect(view.providers).toHaveLength(1);
    expect(view.providers[0].hasApiKey).toBe(true);
    expect(view.routes.video.provider).toBe("qwen-vl");
    expect(view.routes.agent.provider).toBe("");
    expect(JSON.stringify(view)).not.toContain("sk-x");
  });
});

/**
 * C4（ADR-028 的窄口径收窄）：provider apiKey 落库前套仓库既有的 SEC-02
 * `enc:v1:` AES-256-GCM 信封。
 *
 * 这里钉的是「加密生效 + 降级面不变」两侧：
 *  ① 配 key ⇒ 库里是信封、明文不落盘；
 *  ② 读回真值（路由拿到的必须是明文，否则 Bearer 直接 401）；
 *  ③ 不配 key ⇒ 逐字节仍是明文（存量部署升级零破坏）；
 *  ④ `***` 哨兵仍「保持原值」，绝不把哨兵或空值写进去；
 *  ⑤ 存量明文行在配 key 后仍读得回（零迁移、双读共存）。
 */
describe("provider apiKey 的 SEC-02 信封", () => {
  /** 64 hex = 32 字节，parseSecretsKey 认的规范形态之一。 */
  const SEC_KEY =
    "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";

  const readKeys = (service: AiService): Promise<Record<string, string>> =>
    (
      service as unknown as {
        loadProviders(): Promise<{ keys: Record<string, string> }>;
      }
    )
      .loadProviders()
      .then((r) => r.keys);

  it("① 配了 SEC_SECRETS_KEY：保存后 system_configs 的值以 enc:v1: 开头", async () => {
    const h = await harness({}, SEC_KEY);
    await h.service.saveProvider({
      ...validProvider,
      apiKey: "sk-real-secret",
    });

    const stored = h.store.get("ai.providers.qwen-vl.apiKey") ?? "";
    expect(stored.startsWith("enc:v1:")).toBe(true);
    // 明文绝不出现在落库值里；isSecret 元数据不变（读面仍掩码 ***）
    expect(stored).not.toContain("sk-real-secret");
    expect(
      h.upserts.find((u) => u.key === "ai.providers.qwen-vl.apiKey"),
    ).toMatchObject({ isSecret: true });
  });

  it("② 读回真值：解密结果与写入的明文完全一致", async () => {
    const h = await harness({}, SEC_KEY);
    await h.service.saveProvider({
      ...validProvider,
      apiKey: "sk-real-secret",
    });

    const keys = await readKeys(h.service);
    expect(keys["qwen-vl"]).toBe("sk-real-secret");
  });

  it("③ 无 SEC_SECRETS_KEY：落明文、读回明文（降级面逐字节不变）", async () => {
    const h = await harness(); // 不配 key
    await h.service.saveProvider({
      ...validProvider,
      apiKey: "sk-real-secret",
    });

    const stored = h.store.get("ai.providers.qwen-vl.apiKey");
    expect(stored).toBe("sk-real-secret");
    expect(stored?.startsWith("enc:v1:")).toBe(false);
    expect(await readKeys(h.service)).toMatchObject({
      "qwen-vl": "sk-real-secret",
    });
  });

  it("③b 降级写明文时 warn 一次（与 SEC-02 一次性告警同口径）", async () => {
    const h = await harness();
    const logger = (
      h.service as unknown as { logger: { warn: (m: string) => void } }
    ).logger;
    const warn = jest.spyOn(logger, "warn");

    await h.service.saveProvider({ ...validProvider, apiKey: "sk-1" });
    await h.service.saveProvider({ ...validProvider, apiKey: "sk-2" });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]?.[0])).toContain("SEC_SECRETS_KEY");
  });

  it("④ 提交 ***：不覆盖真值（密文原样保留，读回仍是原值）", async () => {
    const h = await harness({}, SEC_KEY);
    await h.service.saveProvider({ ...validProvider, apiKey: "sk-original" });
    const before = h.store.get("ai.providers.qwen-vl.apiKey");
    expect(before?.startsWith("enc:v1:")).toBe(true);

    await h.service.saveProvider({ ...validProvider, apiKey: "***" });

    // 没有新的密钥 upsert，库里的密文逐字节不变，读回仍是原始明文
    expect(h.store.get("ai.providers.qwen-vl.apiKey")).toBe(before);
    expect((await readKeys(h.service))["qwen-vl"]).toBe("sk-original");
  });

  it("⑤ 存量明文行：配了 key 也能原样读回（零迁移、不报错）", async () => {
    const h = await harness(
      {
        "ai.providers": JSON.stringify([{ ...validProvider, enabled: true }]),
        "ai.providers.qwen-vl.apiKey": "sk-legacy-plain",
      },
      SEC_KEY,
    );

    expect(await readKeys(h.service)).toMatchObject({
      "qwen-vl": "sk-legacy-plain",
    });
    // 且读路径不写库（双读是只读的：不会把存量明文顺手加密）
    expect(h.upserts).toHaveLength(0);
  });
});

/**
 * SystemConfigService.withAdvisoryLock 的契约（锁内读面 / 失败释放）：
 * 与上面的 AiService 交错用例配套——前者证明 RMW 在锁内串行且读新值，
 * 这里证明锁/解锁/释放严格配平、回调抛错也不留锁。
 */
describe("SystemConfigService.withAdvisoryLock", () => {
  async function makeService() {
    const queries: Array<{ sql: string; params?: unknown[] }> = [];
    let released = 0;
    const runner = {
      query: jest.fn(async (sql: string, params?: unknown[]) => {
        queries.push({ sql, params });
        return [];
      }),
      manager: { findOneBy: jest.fn() },
      release: jest.fn(async () => {
        released += 1;
      }),
    };
    const configRepo = {
      find: jest.fn(),
      findOneBy: jest.fn(),
      upsert: jest.fn(),
      remove: jest.fn(),
      manager: {
        transaction: jest.fn(),
        connection: { createQueryRunner: jest.fn(() => runner) },
      },
    };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        SystemConfigService,
        { provide: getRepositoryToken(SystemConfig), useValue: configRepo },
        {
          provide: getRepositoryToken(ConfigHistory),
          useValue: {
            findOneBy: jest.fn(),
            save: jest.fn(),
            create: jest.fn(),
            createQueryBuilder: jest.fn(),
          },
        },
      ],
    }).compile();
    return {
      service: module.get<SystemConfigService>(SystemConfigService),
      queries,
      runner,
      configRepo,
      released: () => released,
    };
  }

  it("锁 → 回调 → 解锁 → 释放，顺序与键固定；锁内读走持锁 master 连接", async () => {
    const h = await makeService();
    const row = { key: "ai.providers", value: "[]" } as SystemConfig;
    h.runner.manager.findOneBy.mockResolvedValue(row);
    const value = await h.service.withAdvisoryLock(
      "ai.providers",
      async (read) => {
        expect(await read("ai.providers")).toBe(row);
        return 42;
      },
    );
    expect(value).toBe(42);
    expect(h.queries.map((q) => q.sql)).toEqual([
      "SELECT pg_advisory_lock($1)",
      "SELECT pg_advisory_unlock($1)",
    ]);
    const key = SystemConfigService.advisoryLockKey("ai.providers");
    expect(h.queries[0]?.params).toEqual([key]);
    expect(h.queries[1]?.params).toEqual([key]);
    expect(Number.isInteger(key)).toBe(true);
    expect(h.configRepo.findOneBy).not.toHaveBeenCalled();
    expect(h.released()).toBe(1);
  });

  it("回调抛错仍解锁并释放，错误原样上抛", async () => {
    const h = await makeService();
    const boom = new Error("boom");
    await expect(
      h.service.withAdvisoryLock("ai.providers", async () => {
        throw boom;
      }),
    ).rejects.toBe(boom);
    expect(h.queries.map((q) => q.sql)).toEqual([
      "SELECT pg_advisory_lock($1)",
      "SELECT pg_advisory_unlock($1)",
    ]);
    expect(h.released()).toBe(1);
  });
});
