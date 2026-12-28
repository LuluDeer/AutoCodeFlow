import { LEGACY_DEFAULTS } from "../../ai/ai-providers";
import type { AiService, MultimodalPart } from "../../ai/ai.service";
import type { SystemConfigService } from "../../config/config.service";
import { SystemConfig } from "../../config/entities/system-config.entity";
import {
  LlmGatewayRoutingService,
  stickyRedisKey,
  validateCapabilityKey,
  type StickyBindingRedisPort,
} from "../llm-gateway-routing.service";

const caps = "llmGateway.capabilities";
const bindings = "llmGateway.routeBindings";
const target = { providerId: "p", model: "m" };
const now = 1700000000000;
type Registry = ReturnType<AiService["listProviderViews"]>;
const provider = {
  ...LEGACY_DEFAULTS.openai,
  id: "p",
  hasApiKey: true,
  legacy: false,
  deniedForUse: false,
};

function setup(withRegistry = false) {
  const store = new Map<string, string>();
  const findOne = jest.fn(async (key: string) =>
    Object.assign(new SystemConfig(), { key, value: store.get(key) }),
  );
  const upsert = jest.fn(async (dto: { key: string; value?: string }) => {
    store.set(dto.key, dto.value ?? "");
    return Object.assign(new SystemConfig(), dto);
  });
  const config: Pick<SystemConfigService, "findOne" | "upsert"> = {
    findOne,
    upsert,
  };
  const listProviderViews = jest.fn<Registry, []>();
  const registry: Pick<AiService, "listProviderViews"> = { listProviderViews };
  const service = new LlmGatewayRoutingService(
    config as SystemConfigService,
    withRegistry ? (registry as AiService) : undefined,
  );
  return { service, store, findOne, upsert, listProviderViews };
}

describe("LlmGatewayRoutingService 能力筛选", () => {
  it.each(["m", " /m", "p/ ", "p/m/v2"])("拒绝无效能力键 %s", (key) => {
    expect(() => validateCapabilityKey(key)).toThrow(
      expect.objectContaining({ errorCode: "LLM_GATEWAY_REQUEST_INVALID" }),
    );
  });

  it("整体替换只保留非空键和有效窗口，保存值与重读一致", async () => {
    validateCapabilityKey("p/m");
    const { service, store } = setup();
    store.set(caps, '{"old":{}}');
    const unlimited = { contextWindow: null, visionSupported: false };
    const expected = {
      "p/m": { contextWindow: 4, visionSupported: true },
      zero: unlimited,
      infinite: unlimited,
      unset: unlimited,
    };
    await expect(
      service.saveCapabilities({
        " ": unlimited,
        " p/m ": { contextWindow: 4.8, visionSupported: true },
        zero: { ...unlimited, contextWindow: 0 },
        infinite: { ...unlimited, contextWindow: Infinity },
        unset: unlimited,
      }),
    ).resolves.toEqual(expected);
    expect(JSON.parse(store.get(caps)!)).toEqual(expected);
    await expect(service.readCapabilities()).resolves.toEqual(expected);
  });

  it("读取历史配置时不把负数窗口和字符串标记当作有效能力", async () => {
    const { service, store } = setup();
    store.set(caps, '{"m":{"contextWindow":-1,"visionSupported":"true"}}');
    await expect(service.readCapabilities()).resolves.toEqual({
      m: { contextWindow: null, visionSupported: false },
    });
  });

  const media: MultimodalPart[] = [
    { type: "image_url", image_url: { url: "data:image/png;base64,AA==" } },
    { type: "video_url", video_url: { url: "data:video/mp4;base64,AA==" } },
  ];
  it.each(media)(
    "$type：优先用供应商能力，视觉不支持先于超窗拒绝",
    async (part) => {
      const { service } = setup();
      await service.saveCapabilities({
        "p/m": { contextWindow: 1, visionSupported: false },
        m: { contextWindow: 2, visionSupported: true },
      });
      const assess = (id: string | null, model: string, text: string) =>
        service.assessTarget(id, model, [
          { role: "system", content: "abcd" },
          { role: "user", content: [{ type: "text", text }, part] },
        ]);
      const allowed = { eligible: true, reason: null };
      await expect(assess("p", "m", "efgh")).resolves.toEqual({
        eligible: false,
        reason: "vision-unsupported",
      });
      await expect(assess("other", "m", "efgh")).resolves.toEqual(allowed);
      await expect(assess(null, "m", "efghi")).resolves.toEqual({
        eligible: false,
        reason: "context-window-exceeded",
      });
      await expect(assess("p", "unknown", "efghi")).resolves.toEqual(allowed);
    },
  );

  it.each(["null", "1", "[]", "{"])(
    "非配置对象 %s 回退到空表",
    async (value) => {
      const { service, store } = setup();
      store.set(caps, value);
      await expect(service.readCapabilities()).resolves.toEqual({});
    },
  );

  it("配置暂不可读时放行，恢复后文本请求无需视觉能力", async () => {
    const { service, findOne, store } = setup();
    store.set(caps, '{"m":{"contextWindow":1}}');
    findOne.mockRejectedValueOnce("offline");
    const assess = () =>
      service.assessTarget(null, "m", [{ role: "user", content: "abcde" }]);
    await expect(assess()).resolves.toEqual({ eligible: true, reason: null });
    await expect(assess()).resolves.toEqual({
      eligible: false,
      reason: "context-window-exceeded",
    });
  });
});

describe("LlmGatewayRoutingService 粘性路由", () => {
  beforeEach(() => {
    jest.spyOn(Date, "now").mockReturnValue(now);
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("Redis 缺席时退化为有界内存 Map：不写 system_configs、默认 TTL 30 分钟、按 apiKeyId 隔离且到期即时失效", async () => {
    const { service, store, upsert } = setup();
    await service.saveBinding("s", 2, target, null);
    expect(upsert).not.toHaveBeenCalled();
    expect(store.get(bindings)).toBeUndefined();
    await expect(service.resolveSticky("s", 2)).resolves.toEqual({
      ...target,
      apiKeyId: 2,
      expiresAt: now + 1800000,
    });
    await expect(service.resolveSticky("s", 99)).resolves.toBeNull();

    // 另一 apiKeyId 同 stickyKey 互不覆盖；小数 TTL 向下取整且边界即刻失效
    await service.saveBinding("s", 3, target, 2.9);
    await expect(service.resolveSticky("s", 2)).resolves.toEqual({
      ...target,
      apiKeyId: 2,
      expiresAt: now + 1800000,
    });
    await expect(service.resolveSticky("s", 3)).resolves.toEqual({
      ...target,
      apiKeyId: 3,
      expiresAt: now + 2000,
    });
    jest.mocked(Date.now).mockReturnValue(now + 2000);
    await expect(service.resolveSticky("s", 3)).resolves.toBeNull();
  });

  it("Redis 在场时使用单键 acf:llm-gw:sticky:<apiKeyId>:<stickyKey> + 原生 EX TTL，零 system_configs 写锁", async () => {
    const { service, upsert } = setup();
    const redisStore = new Map<string, { value: string; ttl: number }>();
    const redis: StickyBindingRedisPort = {
      get: jest.fn(async (key: string) => redisStore.get(key)?.value ?? null),
      set: jest.fn(
        async (key: string, value: string, _mode: "EX", ttl: number) => {
          redisStore.set(key, { value, ttl });
          return "OK";
        },
      ),
    };
    service.setRedis(redis);

    await service.saveBinding("s:conv-1", 7, target, 120);
    const expectedKey = stickyRedisKey(7, "s:conv-1");
    expect(expectedKey).toBe("acf:llm-gw:sticky:7:s:conv-1");
    expect(redis.set).toHaveBeenCalledWith(
      expectedKey,
      JSON.stringify({
        apiKeyId: 7,
        providerId: target.providerId,
        model: target.model,
        expiresAt: now + 120_000,
      }),
      "EX",
      120,
    );
    expect(upsert).not.toHaveBeenCalled();

    await expect(service.resolveSticky("s:conv-1", 7)).resolves.toEqual({
      ...target,
      apiKeyId: 7,
      expiresAt: now + 120_000,
    });
    expect(redis.get).toHaveBeenCalledWith(expectedKey);
    await expect(service.resolveSticky("s:conv-1", 8)).resolves.toBeNull();
  });

  it("Redis 读写异常时优雅退化为有界内存 Map，不抛错也不写 system_configs", async () => {
    const { service, upsert } = setup();
    const failingRedis: StickyBindingRedisPort = {
      get: jest.fn(async () => {
        throw new Error("redis down");
      }),
      set: jest.fn(async () => {
        throw new Error("redis down");
      }),
    };
    service.setRedis(failingRedis);

    await service.saveBinding("s:fallback", 5, target, 60);
    expect(upsert).not.toHaveBeenCalled();
    await expect(service.resolveSticky("s:fallback", 5)).resolves.toEqual({
      ...target,
      apiKeyId: 5,
      expiresAt: now + 60_000,
    });
  });

  it("有界内存 Map 超过 maxSize=2000 时驱逐最老条目，防止内存无界增长", async () => {
    const { service } = setup();
    const max = LlmGatewayRoutingService.LOCAL_STICKY_MAX_SIZE;
    for (let i = 0; i < max + 5; i += 1) {
      await service.saveBinding(`k-${i}`, 1, target, 600);
    }
    // 最老的 5 条已被驱逐，最新条目仍命中
    await expect(service.resolveSticky("k-0", 1)).resolves.toBeNull();
    await expect(service.resolveSticky("k-4", 1)).resolves.toBeNull();
    await expect(
      service.resolveSticky(`k-${max + 4}`, 1),
    ).resolves.toMatchObject({
      ...target,
      apiKeyId: 1,
    });
  });

  type Provider = Awaited<Registry>["providers"][number];
  it.each<[Partial<Provider>, boolean]>([
    [{ id: "other" }, false],
    [{ enabled: false }, false],
    [{ hasApiKey: false }, false],
    [{ deniedForUse: true }, false],
    [{ allowedModels: ["other"] }, false],
    [{ allowedModels: ["m"] }, true],
    [{ allowedModels: [] }, true],
    [{}, true],
  ])("注册表 %j 对粘性目标的可用性为 %s", async (changes, valid) => {
    const { service, listProviderViews } = setup(true);
    listProviderViews.mockResolvedValue({
      providers: [{ ...provider, ...changes }],
      errors: [],
    });
    await service.saveBinding("s", 1, target, 0);
    await expect(service.resolveSticky("s", 1)).resolves.toEqual(
      valid ? { ...target, apiKeyId: 1, expiresAt: now + 1800000 } : null,
    );
  });

  it("纯模型绑定遇空注册表重选；注册表正常或暂不可读时保留", async () => {
    const { service, listProviderViews } = setup(true);
    listProviderViews
      .mockResolvedValueOnce({ providers: [], errors: [] })
      .mockResolvedValueOnce({ providers: [provider], errors: [] })
      .mockRejectedValueOnce(new Error("offline"));
    const model = { providerId: null, model: "m" };
    await service.saveBinding("s", 1, model, 5);
    const binding = { ...model, apiKeyId: 1, expiresAt: now + 5000 };
    await expect(service.resolveSticky("s", 1)).resolves.toBeNull();
    await expect(service.resolveSticky("s", 1)).resolves.toEqual(binding);
    await expect(service.resolveSticky("s", 1)).resolves.toEqual(binding);
  });
});
